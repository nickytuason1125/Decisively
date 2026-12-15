//! Turn a shoot folder into small uploads: find the photos, pull the camera's
//! embedded JPEG preview out of each RAW (no RAW decoding), shrink to 768px,
//! encode WebP (q78, ~45 KB), hash with BLAKE3, and upload only what the
//! server doesn't already have. Originals are never modified or uploaded.

use crate::api::{Api, FcError};
use futures_util::{stream, StreamExt};
use image::{imageops::FilterType, DynamicImage, ImageDecoder, RgbImage};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, HashMap};
use std::io::Cursor;
use std::path::{Path, PathBuf};

pub const LONG_EDGE: u32 = 768;
pub const WEBP_QUALITY: f32 = 78.0;
pub const UPLOAD_STREAMS: usize = 24;

pub const RAW_EXTS: &[&str] = &["cr3", "cr2", "nef", "arw", "raf", "dng", "orf", "rw2", "pef", "srw"];
pub const STILL_EXTS: &[&str] = &["jpg", "jpeg", "png"];

/// One photo as the photographer sees it. A RAW+JPEG pair is one photo,
/// named by the RAW; the JPEG is the quicker source for its preview.
#[derive(Debug, Clone, Serialize)]
pub struct Photo {
    pub path: PathBuf,
    pub preview_source: PathBuf,
}

fn ext_of(p: &Path) -> String {
    p.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase()
}

pub fn is_raw(p: &Path) -> bool { RAW_EXTS.contains(&ext_of(p).as_str()) }

/// Photos in `dir`, sorted by path. Hidden files and folders are skipped.
pub fn scan(dir: &Path, recursive: bool) -> Result<Vec<Photo>, FcError> {
    if !dir.is_dir() {
        return Err(FcError::invalid(format!("{} is not a folder", dir.display())));
    }
    let mut groups: BTreeMap<(PathBuf, String), (Option<PathBuf>, Option<PathBuf>)> = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for entry in std::fs::read_dir(&d)?.flatten() {
            let p = entry.path();
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') { continue; }
            let Ok(ft) = entry.file_type() else { continue };
            if ft.is_dir() {
                if recursive { stack.push(p); }
                continue;
            }
            let ext = ext_of(&p);
            let stem = p.file_stem().map(|s| s.to_string_lossy().to_lowercase()).unwrap_or_default();
            let slot = groups.entry((d.clone(), stem)).or_default();
            if RAW_EXTS.contains(&ext.as_str()) { slot.0 = Some(p); } else if STILL_EXTS.contains(&ext.as_str()) { slot.1 = Some(p); }
        }
    }
    Ok(groups.into_values().filter_map(|(raw, still)| match (raw, still) {
        (Some(r), Some(s)) => Some(Photo { path: r, preview_source: s }),
        (Some(r), None) => Some(Photo { path: r.clone(), preview_source: r }),
        (None, Some(s)) => Some(Photo { path: s.clone(), preview_source: s }),
        (None, None) => None,
    }).collect())
}

impl Photo {
    pub fn from_path(path: &Path) -> Photo {
        if is_raw(path) {
            for ext in ["jpg", "JPG", "jpeg", "JPEG"] {
                let sib = path.with_extension(ext);
                if sib.is_file() { return Photo { path: path.to_path_buf(), preview_source: sib }; }
            }
        }
        Photo { path: path.to_path_buf(), preview_source: path.to_path_buf() }
    }
}

// ─── Embedded JPEG previews ──────────────────────────────────────────────────

/// Where a complete JPEG that starts at `start` ends (one past EOI), by
/// walking its segments. Lossless JPEG (the raw data itself in CR2/DNG) is
/// rejected: it's not a preview and image decoders can't read it.
fn jpeg_end(b: &[u8], start: usize) -> Option<usize> {
    let n = b.len();
    let mut i = start + 2;
    loop {
        if i >= n || b[i] != 0xFF { return None; }
        while i < n && b[i] == 0xFF { i += 1; }
        if i >= n { return None; }
        let marker = b[i];
        i += 1;
        match marker {
            0xD9 => return Some(i),
            0xD8 => return None,
            0x01 | 0xD0..=0xD7 => continue,
            0xC3 | 0xC7 | 0xCB | 0xCF => return None,           // lossless
            _ => {
                if i + 1 >= n { return None; }
                let len = ((b[i] as usize) << 8) | b[i + 1] as usize;
                if len < 2 || i + len > n { return None; }
                i += len;
                if marker == 0xDA {
                    // Entropy-coded data runs until a real marker.
                    loop {
                        if i + 1 >= n { return None; }
                        if b[i] != 0xFF { i += 1; continue; }
                        match b[i + 1] {
                            0x00 | 0xD0..=0xD7 => i += 2,
                            0xFF => i += 1,
                            _ => break,
                        }
                    }
                }
            }
        }
    }
}

/// Every complete JPEG inside `b`, largest first. In a RAW file the largest
/// is the camera's full-size preview; the small ones are thumbnails.
pub fn embedded_jpegs(b: &[u8]) -> Vec<(usize, usize)> {
    let mut found = Vec::new();
    let mut i = 0;
    while i + 3 < b.len() {
        if b[i] == 0xFF && b[i + 1] == 0xD8 && b[i + 2] == 0xFF {
            if let Some(end) = jpeg_end(b, i) {
                found.push((i, end));
                i = end;            // skip what's inside (EXIF thumbnails)
                continue;
            }
        }
        i += 1;
    }
    found.sort_by_key(|&(s, e)| std::cmp::Reverse(e - s));
    found
}

/// True when a JPEG carries an EXIF block before its image data.
pub fn jpeg_has_exif(b: &[u8]) -> bool {
    if b.len() < 4 || b[0] != 0xFF || b[1] != 0xD8 { return false; }
    let mut i = 2;
    while i + 9 < b.len() && b[i] == 0xFF {
        let marker = b[i + 1];
        let len = ((b[i + 2] as usize) << 8) | b[i + 3] as usize;
        if marker == 0xE1 && &b[i + 4..i + 8] == b"Exif" { return true; }
        if marker == 0xDA || len < 2 { break; }
        i += 2 + len;
    }
    false
}

fn decode_jpeg(bytes: &[u8]) -> Result<DynamicImage, String> {
    let mut dec = image::codecs::jpeg::JpegDecoder::new(Cursor::new(bytes)).map_err(|e| e.to_string())?;
    let orientation = dec.orientation().unwrap_or(image::metadata::Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(dec).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    Ok(img)
}

/// The JPEG bytes that stand for this photo: the file itself, or the
/// largest decodable preview inside a RAW.
pub fn submission_jpeg(path: &Path) -> Result<Vec<u8>, String> {
    let bytes = std::fs::read(path).map_err(|e| e.to_string())?;
    if !is_raw(path) { return Ok(bytes); }
    for (s, e) in embedded_jpegs(&bytes) {
        if decode_jpeg(&bytes[s..e]).is_ok() { return Ok(bytes[s..e].to_vec()); }
    }
    Err("no readable preview inside this RAW file".into())
}

// ─── Frames ──────────────────────────────────────────────────────────────────

/// One photo, ready to upload.
pub struct Frame {
    pub photo: Photo,
    pub webp: Vec<u8>,
    pub blake3: String,
    /// Pixel size of the image the preview came from.
    pub width: u32,
    pub height: u32,
    /// Size on disk of the photo itself.
    pub bytes: u64,
    pub has_exif: bool,
    pub thumb: Option<RgbImage>,
}

fn load_preview(photo: &Photo) -> Result<(DynamicImage, bool), String> {
    let src = &photo.preview_source;
    let bytes = std::fs::read(src).map_err(|e| format!("can't read {}: {e}", src.display()))?;
    match ext_of(src).as_str() {
        "png" => image::load_from_memory(&bytes).map(|i| (i, false)).map_err(|e| e.to_string()),
        e if RAW_EXTS.contains(&e) => {
            let mut last = "no embedded preview found".to_string();
            for (s, end) in embedded_jpegs(&bytes) {
                match decode_jpeg(&bytes[s..end]) {
                    Ok(img) => return Ok((img, jpeg_has_exif(&bytes[s..end]))),
                    Err(err) => last = err,
                }
            }
            Err(last)
        }
        _ => decode_jpeg(&bytes).map(|i| (i, jpeg_has_exif(&bytes))),
    }
}

pub fn encode_frame(photo: &Photo, want_thumb: bool) -> Result<Frame, String> {
    let (img, has_exif) = load_preview(photo)?;
    let (w, h) = (img.width(), img.height());
    let scale = (LONG_EDGE as f64 / w.max(h) as f64).min(1.0);
    let (tw, th) = (((w as f64) * scale).round().max(1.0) as u32, ((h as f64) * scale).round().max(1.0) as u32);
    let rgb = img.resize_exact(tw, th, FilterType::Triangle).to_rgb8();
    let webp = webp::Encoder::from_rgb(rgb.as_raw(), tw, th).encode(WEBP_QUALITY).to_vec();
    let thumb = want_thumb.then(|| image::imageops::thumbnail(&rgb, 192, 192 * th / tw.max(1)));
    Ok(Frame {
        photo: photo.clone(),
        blake3: blake3::hash(&webp).to_hex().to_string(),
        webp,
        width: w,
        height: h,
        bytes: std::fs::metadata(&photo.path).map(|m| m.len()).unwrap_or(0),
        has_exif,
        thumb,
    })
}

/// Encode every photo in parallel. Unreadable photos come back as failures
/// with a reason; they never stop the rest.
pub fn prepare(photos: &[Photo], want_thumbs: bool, progress: &(dyn Fn(usize, usize) + Sync))
    -> (Vec<Frame>, Vec<(PathBuf, String)>)
{
    let done = std::sync::atomic::AtomicUsize::new(0);
    let results: Vec<Result<Frame, (PathBuf, String)>> = photos.par_iter().map(|p| {
        let r = encode_frame(p, want_thumbs).map_err(|e| (p.path.clone(), e));
        progress(done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1, photos.len());
        r
    }).collect();
    let mut ok = Vec::new();
    let mut failed = Vec::new();
    for r in results { match r { Ok(f) => ok.push(f), Err(e) => failed.push(e) } }
    (ok, failed)
}

/// 4×4 (or any grid) contact sheets of the thumbnails, in order.
pub fn contact_sheets(frames: &[Frame], cols: u32, rows: u32) -> Vec<RgbImage> {
    let (cell_w, cell_h, gap) = (192u32, 128u32, 8u32);
    let per = (cols * rows) as usize;
    frames.chunks(per.max(1)).map(|chunk| {
        let mut sheet = RgbImage::from_pixel(cols * (cell_w + gap) + gap, rows * (cell_h + gap) + gap, image::Rgb([28, 31, 34]));
        for (k, f) in chunk.iter().enumerate() {
            let Some(t) = &f.thumb else { continue };
            let (cx, cy) = (gap + (k as u32 % cols) * (cell_w + gap), gap + (k as u32 / cols) * (cell_h + gap));
            let fit = image::imageops::thumbnail(t, cell_w, cell_h);
            let (ox, oy) = (cx + (cell_w - fit.width()) / 2, cy + (cell_h - fit.height()) / 2);
            image::imageops::overlay(&mut sheet, &fit, ox as i64, oy as i64);
        }
        sheet
    }).collect()
}

// ─── Upload ──────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct Presigned { blake3: String, cached: bool, key: String, upload_url: Option<String> }

#[derive(Deserialize)]
struct PresignResponse { frames: Vec<Presigned> }

/// Upload the frames the server doesn't have; returns BLAKE3 → storage key.
pub async fn upload(api: &Api, permit: &str, frames: &[Frame], progress: &(dyn Fn(usize, usize) + Sync))
    -> Result<HashMap<String, String>, FcError>
{
    let mut by_hash: HashMap<&str, &Frame> = HashMap::new();
    for f in frames { by_hash.entry(f.blake3.as_str()).or_insert(f); }
    let hashes: Vec<&str> = by_hash.keys().copied().collect();
    let pre: PresignResponse = api.post("/v1/uploads/presign", &json!({ "signed_permit": permit, "hashes": hashes })).await?;

    let keys: HashMap<String, String> = pre.frames.iter().map(|f| (f.blake3.clone(), f.key.clone())).collect();
    let todo: Vec<&Presigned> = pre.frames.iter().filter(|f| !f.cached).collect();
    let total = pre.frames.len();
    let done = std::sync::atomic::AtomicUsize::new(total - todo.len());
    progress(done.load(std::sync::atomic::Ordering::Relaxed), total);

    let results: Vec<Result<(), FcError>> = stream::iter(todo).map(|f| {
        let body = by_hash.get(f.blake3.as_str()).map(|fr| fr.webp.clone());
        let done = &done;
        async move {
            let (Some(url), Some(body)) = (f.upload_url.as_deref(), body) else {
                return Err(FcError::new("BAD_RESPONSE", "The server asked for a frame we didn't send"));
            };
            let mut attempt = 0;
            loop {
                let r = api.http().put(url).body(body.clone()).send().await;
                match r {
                    Ok(res) if res.status().is_success() => break,
                    Ok(res) if res.status().is_client_error() => {
                        return Err(FcError::new("UPLOAD_FAILED", format!("Upload refused ({})", res.status())));
                    }
                    _ if attempt < 2 => { attempt += 1; tokio::time::sleep(std::time::Duration::from_millis(500 * attempt)).await; }
                    _ => return Err(FcError::new("UPLOAD_FAILED", "An upload kept failing; check your connection")),
                }
            }
            progress(done.fetch_add(1, std::sync::atomic::Ordering::Relaxed) + 1, total);
            Ok(())
        }
    }).buffer_unordered(UPLOAD_STREAMS).collect().await;
    results.into_iter().collect::<Result<Vec<_>, _>>()?;
    Ok(keys)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_jpeg(w: u32, h: u32, exif: bool) -> Vec<u8> {
        let img = RgbImage::from_fn(w, h, |x, y| image::Rgb([(x * 7) as u8, (y * 5) as u8, 90]));
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 85).encode_image(&img).unwrap();
        if exif {
            // Insert an APP1 "Exif" segment after SOI.
            let mut seg = vec![0xFF, 0xE1, 0x00, 0x08];
            seg.extend_from_slice(b"Exif\0\0");
            out.splice(2..2, seg);
        }
        out
    }

    #[test]
    fn finds_the_largest_preview_in_a_raw_like_file() {
        let small = tiny_jpeg(16, 12, false);
        let big = tiny_jpeg(900, 600, true);
        let mut raw = b"II*\0 fake tiff header ".to_vec();
        raw.extend(&small);
        raw.extend(vec![0xFFu8, 0xD8, 0x00, 0x11]);          // a false start
        raw.extend(vec![0x42; 300]);
        raw.extend(&big);
        raw.extend(vec![0x00; 50]);
        let found = embedded_jpegs(&raw);
        assert_eq!(found.len(), 2);
        let (s, e) = found[0];
        assert_eq!(&raw[s..e], &big[..]);
        assert!(jpeg_has_exif(&raw[s..e]));
        assert!(!jpeg_has_exif(&small));
    }

    #[test]
    fn rejects_lossless_raw_data() {
        // SOI, SOF3 (lossless), EOI: the raw sensor data in CR2/DNG looks like this.
        let lossless = [0xFF, 0xD8, 0xFF, 0xC3, 0x00, 0x02, 0xFF, 0xD9];
        assert!(embedded_jpegs(&lossless).is_empty());
    }

    #[test]
    fn encodes_a_raw_preview_to_a_768px_webp() {
        let dir = std::env::temp_dir().join(format!("fc-up-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        let mut raw = b"FUJIFILMCCD-RAW ".to_vec();
        raw.extend(tiny_jpeg(1600, 1000, true));
        std::fs::write(dir.join("DSCF0001.RAF"), &raw).unwrap();
        std::fs::write(dir.join("IMG_2.jpg"), tiny_jpeg(400, 300, false)).unwrap();
        std::fs::write(dir.join("IMG_2.CR3"), b"not really").unwrap();     // pairs with the JPEG
        std::fs::write(dir.join("notes.txt"), b"x").unwrap();

        let photos = scan(&dir, false).unwrap();
        assert_eq!(photos.len(), 2);
        let pair = photos.iter().find(|p| p.path.extension().unwrap() == "CR3").unwrap();
        assert_eq!(pair.preview_source.extension().unwrap(), "jpg");

        let (frames, failed) = prepare(&photos, true, &|_, _| {});
        assert!(failed.is_empty(), "{failed:?}");
        let raf = frames.iter().find(|f| f.photo.path.extension().unwrap() == "RAF").unwrap();
        assert_eq!((raf.width, raf.height), (1600, 1000));
        assert!(raf.has_exif);
        assert_eq!(&raf.webp[..4], b"RIFF");
        assert_eq!(&raf.webp[8..12], b"WEBP");
        let back = webp::Decoder::new(&raf.webp).decode().expect("valid WebP");
        assert_eq!((back.width(), back.height()), (768, 480));
        assert!(raf.webp.len() < 120_000);
        assert_eq!(raf.blake3, blake3::hash(&raf.webp).to_hex().to_string());
        let small = frames.iter().find(|f| f.photo.path.extension().unwrap() == "CR3").unwrap();
        assert_eq!((small.width, small.height), (400, 300));     // never upscaled

        let sheets = contact_sheets(&frames, 4, 4);
        assert_eq!(sheets.len(), 1);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn unreadable_photos_fail_alone() {
        let dir = std::env::temp_dir().join(format!("fc-bad-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("broken.jpg"), b"\xFF\xD8 nope").unwrap();
        std::fs::write(dir.join("ok.jpg"), tiny_jpeg(50, 40, false)).unwrap();
        let (ok, failed) = prepare(&scan(&dir, false).unwrap(), false, &|_, _| {});
        assert_eq!((ok.len(), failed.len()), (1, 1));
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
