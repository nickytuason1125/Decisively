//! Contest entries in two steps, with a person in between.
//!
//! 1. `shortlist`: take the archive's best already-graded photos, pay the
//!    jury fee (`/v1/contest/match-brief`, which also returns the jury's
//!    rubric, kept in memory only), have each candidate judged against that
//!    rubric, check the contest's rules, and write `shortlist.json`.
//! 2. `package`: only with the photographer's approval, copy the chosen
//!    frames and write `submission.json`. Costs nothing; reads the shortlist.
//!
//! Nothing is ever submitted to the organiser.

use crate::api::{usd, Api, FcError, Slot};
use crate::runner::{grade, GradeCall, Progress};
use crate::uploader::{self, jpeg_has_exif, Photo};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub const SHORTLIST: &str = "shortlist.json";
pub const SUBMISSION: &str = "submission.json";
/// The jury model's call, not a pixel check: shown so a person can overrule it
/// by choosing another frame or removing the mark.
pub const WATERMARK_ISSUE: &str = "The jury sees a watermark, signature, logo or border; contests disqualify those";

#[derive(Debug, Clone, Deserialize)]
pub struct Rules {
    pub format: String,
    pub min_frames: u64,
    pub max_frames: u64,
    pub min_px: Option<u64>,
    pub max_mb: Option<f64>,
    #[serde(default)]
    pub require_exif: bool,
}

/// What a juror would bounce this frame for. Empty means it passes.
pub fn rule_issues(r: &Rules, width: u32, height: u32, bytes: u64, has_exif: bool) -> Vec<String> {
    let mut out = Vec::new();
    let long = width.max(height) as u64;
    if let Some(min) = r.min_px { if long < min { out.push(format!("Long edge is {long}px; the contest needs {min}px")); } }
    if let Some(mb) = r.max_mb {
        if bytes as f64 > mb * 1_048_576.0 { out.push(format!("File is {:.1} MB; the limit is {mb} MB", bytes as f64 / 1_048_576.0)); }
    }
    if r.require_exif && !has_exif { out.push("No camera data (EXIF); the contest requires it".into()); }
    out
}

// ─── Candidates from earlier grading ─────────────────────────────────────────

fn data_root() -> Option<PathBuf> {
    std::env::var("CURATOR_DATA_DIR").ok().filter(|s| !s.is_empty()).map(PathBuf::from)
        .or_else(|| std::env::var("LOCALAPPDATA").ok().map(|d| PathBuf::from(d).join("FirstCut")))
        .or_else(|| std::env::var("HOME").ok().map(|h| PathBuf::from(h).join("Library/Application Support/FirstCut")))
}

fn norm(p: &Path) -> String {
    let s = p.to_string_lossy().replace('\\', "/");
    if cfg!(windows) { s.to_lowercase() } else { s }
}

/// Graded photos under `archive`, best first: from the desktop app's catalog
/// and from `firstcut-results.json` files that `firstcut run` left behind.
pub fn graded_photos(archive: &Path, catalog: Option<&Path>) -> Vec<(PathBuf, f64)> {
    let root = norm(archive).trim_end_matches('/').to_string() + "/";
    let mut best: HashMap<String, (PathBuf, f64)> = HashMap::new();
    let mut add = |path: &str, score: f64| {
        let p = PathBuf::from(path);
        let n = norm(&p);
        if !n.starts_with(&root) || !p.is_file() || !score.is_finite() { return; }
        let e = best.entry(n).or_insert((p, score));
        if score > e.1 { e.1 = score; }
    };

    let catalog_path = catalog.map(Path::to_path_buf).or_else(|| data_root().map(|d| d.join("cache/catalog.json")));
    if let Some(text) = catalog_path.and_then(|p| std::fs::read_to_string(p).ok()) {
        if let Ok(v) = serde_json::from_str::<Value>(&text) {
            for row in v["photos"].as_array().into_iter().flatten() {
                if row["missing"].as_bool() == Some(true) { continue; }
                if let (Some(p), Some(s)) = (row["path"].as_str(), row["score"].as_f64()) { add(p, s); }
            }
        }
    }

    let mut stack = vec![(archive.to_path_buf(), 0)];
    while let Some((d, depth)) = stack.pop() {
        let Ok(rd) = std::fs::read_dir(&d) else { continue };
        for e in rd.flatten() {
            let p = e.path();
            if e.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                if depth < 6 && !e.file_name().to_string_lossy().starts_with('.') { stack.push((p, depth + 1)); }
            } else if e.file_name() == "firstcut-results.json" {
                let Some(v) = std::fs::read_to_string(&p).ok().and_then(|t| serde_json::from_str::<Value>(&t).ok()) else { continue };
                for row in v["photos"].as_array().into_iter().flatten() {
                    if let (Some(path), Some(s)) = (row["path"].as_str(), row["score"].as_f64()) { add(path, s); }
                }
            }
        }
    }
    let mut out: Vec<(PathBuf, f64)> = best.into_values().collect();
    out.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    out
}

// ─── Step 1: shortlist (charges the jury fee) ────────────────────────────────

#[derive(Deserialize)]
struct Matched {
    run_id: String,
    cost_cents: u64,
    signed_permit: String,
    compliance_rules: Rules,
    #[serde(default)]
    callback_url: Option<String>,
    // `winner_rag_rubric` is deliberately not deserialized: the Worker
    // applies it to the jury pass; it is never written to disk.
}

pub struct ShortlistOpts {
    pub brief: Value,
    pub archive: PathBuf,
    pub out: PathBuf,
    pub max_spend_cents: u64,
    pub count: Option<u64>,
    pub catalog: Option<PathBuf>,
}

fn frame_facts(photo: &Photo) -> (u32, u32, u64, bool, &'static str) {
    let from = if uploader::is_raw(&photo.preview_source) { "raw_preview" } else { "original" };
    match uploader::submission_jpeg(&photo.preview_source) {
        Ok(jpeg) => {
            let (w, h) = image::ImageReader::new(std::io::Cursor::new(&jpeg)).with_guessed_format().ok()
                .and_then(|r| r.into_dimensions().ok()).unwrap_or((0, 0));
            (w, h, jpeg.len() as u64, jpeg_has_exif(&jpeg), from)
        }
        Err(_) => (0, 0, 0, false, from),
    }
}

pub async fn shortlist(api: &Api, o: ShortlistOpts, progress: Progress<'_>) -> Result<Value, FcError> {
    let format = o.brief["format"].as_str().unwrap_or("").to_string();
    if format != "single" && format != "portfolio" {
        return Err(FcError::invalid("The brief's format must be single or portfolio"));
    }
    let (card, _) = api.rate_card().await;
    let (cap, fee) = if format == "single" { (card.contest.single_max_frames, card.contest.single_flat_cents) }
        else { (card.contest.portfolio_max_frames, card.contest.portfolio_flat_cents) };
    if fee > o.max_spend_cents {
        return Err(FcError::new("422_MAX_SPEND_EXCEEDED",
            format!("The jury fee is {}, more than your limit of {}", usd(fee), usd(o.max_spend_cents)))
            .with_extra(json!({ "cost_cents": fee, "max_spend_cents": o.max_spend_cents })));
    }

    let candidates: Vec<(PathBuf, f64)> = graded_photos(&o.archive, o.catalog.as_deref()).into_iter().take(cap as usize).collect();
    if candidates.is_empty() {
        return Err(FcError::invalid(format!(
            "No graded photos under {}. Run `firstcut run --dir <folder>` on it first, or grade it in the Decisively app.",
            o.archive.display())));
    }
    if format == "portfolio" && (candidates.len() as u64) < card.contest.portfolio_min_frames {
        return Err(FcError::new("422_CONTEST_RULE_VIOLATION", format!(
            "A portfolio needs at least {} frames; only {} graded photos were found", card.contest.portfolio_min_frames, candidates.len())));
    }
    let photos: Vec<Photo> = candidates.iter().map(|(p, _)| Photo::from_path(p)).collect();
    progress(&format!("preparing {} candidates", photos.len()));
    let (frames, unreadable) = uploader::prepare(&photos, false, &|_, _| {});
    if frames.is_empty() { return Err(FcError::invalid("None of the candidate photos could be read")); }

    // Charge the flat fee; the rubric arrives with the permit.
    let m: Matched = api.post("/v1/contest/match-brief", &json!({
        "brief": o.brief, "frame_count": frames.len(), "run_id": uuid::Uuid::new_v4().to_string(),
    })).await?;
    progress(&format!("jury fee {} charged", usd(m.cost_cents)));

    let keys = uploader::upload(api, &m.signed_permit, &frames, &|_, _| {}).await?;
    let model = card.slot(Slot::Workhorse).allowed_models.first().cloned()
        .ok_or_else(|| FcError::new("BAD_RESPONSE", "No jury model available"))?;
    let mut key_list: Vec<String> = keys.values().cloned().collect();
    key_list.sort();
    let g = grade(api, GradeCall { permit: &m.signed_permit, keys: key_list, model, via: None, byok_key: None, auto_fallback: false }, progress).await?;
    if let Some(err) = g.stopped { return Err(err); }

    let mut judged: Vec<Value> = frames.iter().filter_map(|f| {
        let s = keys.get(&f.blake3).and_then(|k| g.scores.get(k))?;
        let (w, h, bytes, exif, from) = frame_facts(&f.photo);
        let mut issues = rule_issues(&m.compliance_rules, w, h, bytes, exif);
        if s["watermark"].as_bool() == Some(true) { issues.push(WATERMARK_ISSUE.to_string()); }
        Some(json!({
            "path": f.photo.path, "submit_from": from,
            "score": (s["score"].as_f64().unwrap_or(0.0) * 1000.0).round() / 1000.0,
            "note": s["one_line"], "width": w, "height": h,
            "issues": issues,
        }))
    }).collect();
    judged.sort_by(|a, b| b["score"].as_f64().unwrap_or(0.0).total_cmp(&a["score"].as_f64().unwrap_or(0.0)));

    let r = &m.compliance_rules;
    let want = o.count.unwrap_or(if format == "single" { 3 } else { 10 })
        .clamp(r.min_frames.max(1), r.max_frames.max(1)) as usize;
    let frames_out: Vec<Value> = judged.into_iter().take(want).enumerate()
        .map(|(i, mut v)| { v["rank"] = json!(i + 1); v }).collect();

    let result = json!({
        "status": "awaiting_approval",
        "contest_id": o.brief["contest_id"], "theme": o.brief["theme"], "jury_profile_tag": o.brief["jury_profile_tag"], "format": format,
        "run_id": m.run_id, "cost_cents": m.cost_cents,
        "rules": { "min_frames": r.min_frames, "max_frames": r.max_frames, "min_px": r.min_px, "max_mb": r.max_mb, "require_exif": r.require_exif },
        "callback_url": m.callback_url,
        "frames": frames_out,
        "unreadable": unreadable.iter().map(|(p, e)| json!({ "path": p, "error": e })).collect::<Vec<_>>(),
        "next": "Show these frames to the photographer. Only with their approval, rerun with --approved (and --pick 1,2,… to choose).",
    });
    std::fs::create_dir_all(&o.out)?;
    std::fs::write(o.out.join(SHORTLIST), serde_json::to_vec_pretty(&result).unwrap_or_default())?;
    Ok(result)
}

// ─── Step 2: package (approved only, free) ───────────────────────────────────

fn iso_now() -> String {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (secs.div_euclid(86_400), secs.rem_euclid(86_400));
    // Howard Hinnant's civil-from-days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem % 3600 / 60, rem % 60)
}

/// `approved` must come from the photographer. Without it nothing is written.
/// What the photographer adds when approving: the entry's title and caption.
#[derive(Default)]
pub struct Approval<'a> { pub title: Option<&'a str>, pub caption: Option<&'a str> }

pub fn package(out: &Path, approved: bool, pick: Option<&[u64]>, approval: Approval) -> Result<Value, FcError> {
    let text = std::fs::read_to_string(out.join(SHORTLIST)).map_err(|_| FcError::invalid(format!(
        "No {SHORTLIST} in {}. Run contest-pack without --approved first.", out.display())))?;
    let list: Value = serde_json::from_str(&text).map_err(|_| FcError::invalid(format!("{SHORTLIST} is unreadable")))?;
    if !approved {
        let mut v = list.clone();
        v["status"] = json!("awaiting_approval");
        return Ok(v);
    }
    let frames = list["frames"].as_array().cloned().unwrap_or_default();
    let chosen: Vec<Value> = match pick {
        Some(ranks) if !ranks.is_empty() => {
            let mut v = Vec::new();
            for r in ranks {
                let f = frames.iter().find(|f| f["rank"].as_u64() == Some(*r))
                    .ok_or_else(|| FcError::invalid(format!("There's no frame ranked {r} in the shortlist")))?;
                v.push(f.clone());
            }
            v
        }
        _ => frames,
    };
    let rules = &list["rules"];
    let (min, max) = (rules["min_frames"].as_u64().unwrap_or(1), rules["max_frames"].as_u64().unwrap_or(u64::MAX));
    if (chosen.len() as u64) < min || (chosen.len() as u64) > max {
        return Err(FcError::new("422_CONTEST_RULE_VIOLATION", format!(
            "This entry needs {min}–{max} frames; {} were chosen", chosen.len())));
    }
    let broken: Vec<Value> = chosen.iter().filter(|f| f["issues"].as_array().is_some_and(|a| !a.is_empty()))
        .map(|f| json!({ "rank": f["rank"], "path": f["path"], "issues": f["issues"] })).collect();
    if !broken.is_empty() {
        return Err(FcError::new("422_CONTEST_RULE_VIOLATION",
            "Some chosen frames break the contest's rules; pick others or fix the files")
            .with_extra(json!({ "frames": broken })));
    }

    let entry_dir = out.join("entry");
    std::fs::create_dir_all(&entry_dir)?;
    let mut written = Vec::new();
    for (i, f) in chosen.iter().enumerate() {
        let src = PathBuf::from(f["path"].as_str().unwrap_or(""));
        let photo = Photo::from_path(&src);
        let jpeg = uploader::submission_jpeg(&photo.preview_source)
            .map_err(|e| FcError::new("IO_ERROR", format!("{}: {e}", src.display())))?;
        let stem = src.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_else(|| "frame".into());
        let name = format!("{:02}-{stem}.jpg", i + 1);
        std::fs::write(entry_dir.join(&name), &jpeg)?;
        written.push(json!({ "file": format!("entry/{name}"), "source_path": src, "rank": f["rank"],
            "score": f["score"], "blake3": blake3::hash(&jpeg).to_hex().to_string() }));
    }
    // billing/shared SubmissionManifest, plus the per-frame detail.
    let submission = json!({
        "contest_id": list["contest_id"],
        "selected_files": written.iter().map(|w| w["file"].clone()).collect::<Vec<_>>(),
        "title": approval.title.unwrap_or("").trim(),
        "curator_caption": approval.caption.unwrap_or("").trim(),
        "compliance_passed": true,
        "approved_by_human": true,
        "approved_at": iso_now(),
        "jury_profile_tag": list["jury_profile_tag"], "format": list["format"], "run_id": list["run_id"],
        "frames": written,
        "submitted": false,
        "note": "Decisively never submits entries. Upload these files on the organiser's site.",
    });
    std::fs::write(out.join(SUBMISSION), serde_json::to_vec_pretty(&submission).unwrap_or_default())?;
    let mut v = submission;
    v["status"] = json!("packaged");
    v["out"] = json!(out);
    Ok(v)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::RgbImage;

    fn jpeg(w: u32, h: u32) -> Vec<u8> {
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80).encode_image(&RgbImage::new(w, h)).unwrap();
        out
    }

    fn tmp() -> PathBuf {
        let d = std::env::temp_dir().join(format!("fc-contest-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn rules() {
        let r = Rules { format: "single".into(), min_frames: 1, max_frames: 3, min_px: Some(2500), max_mb: Some(5.0), require_exif: true };
        assert!(rule_issues(&r, 4000, 3000, 1_000_000, true).is_empty());
        assert_eq!(rule_issues(&r, 1200, 800, 6 * 1_048_576, false).len(), 3);
    }

    #[test]
    fn candidates_come_from_catalog_and_results_inside_the_archive_only() {
        let root = tmp();
        let archive = root.join("Archive");
        std::fs::create_dir_all(archive.join("2026")).unwrap();
        for n in ["a.jpg", "b.jpg"] { std::fs::write(archive.join("2026").join(n), jpeg(10, 10)).unwrap(); }
        std::fs::write(root.join("outside.jpg"), jpeg(10, 10)).unwrap();
        let catalog = root.join("catalog.json");
        std::fs::write(&catalog, serde_json::to_vec(&json!({ "photos": [
            { "path": archive.join("2026/a.jpg"), "score": 0.5 },
            { "path": root.join("outside.jpg"), "score": 0.99 },
            { "path": archive.join("2026/gone.jpg"), "score": 0.9 },
        ]})).unwrap()).unwrap();
        std::fs::write(archive.join("2026/firstcut-results.json"), serde_json::to_vec(&json!({ "photos": [
            { "path": archive.join("2026/b.jpg"), "score": 0.7 }, { "path": archive.join("2026/a.jpg"), "score": 0.4 },
        ]})).unwrap()).unwrap();
        let got = graded_photos(&archive, Some(&catalog));
        let names: Vec<_> = got.iter().map(|(p, s)| (p.file_name().unwrap().to_string_lossy().to_string(), *s)).collect();
        assert_eq!(names, vec![("b.jpg".into(), 0.7), ("a.jpg".into(), 0.5)]);
        std::fs::remove_dir_all(&root).unwrap();
    }

    fn write_shortlist(out: &Path, src: &Path, issues: Value) {
        std::fs::write(out.join(SHORTLIST), serde_json::to_vec(&json!({
            "status": "awaiting_approval", "contest_id": "wpp", "jury_profile_tag": "wpp_documentary", "format": "single",
            "run_id": "r1", "rules": { "min_frames": 1, "max_frames": 3 },
            "frames": [ { "rank": 1, "path": src, "score": 0.8, "issues": issues },
                        { "rank": 2, "path": src, "score": 0.7, "issues": [] } ],
        })).unwrap()).unwrap();
    }

    #[test]
    fn nothing_is_written_without_approval() {
        let out = tmp();
        let src = out.join("src.jpg");
        std::fs::write(&src, jpeg(64, 48)).unwrap();
        write_shortlist(&out, &src, json!([]));
        let v = package(&out, false, None, Approval::default()).unwrap();
        assert_eq!(v["status"], "awaiting_approval");
        assert!(!out.join(SUBMISSION).exists() && !out.join("entry").exists());
        std::fs::remove_dir_all(&out).unwrap();
    }

    #[test]
    fn approved_entries_with_rule_breaks_are_refused() {
        let out = tmp();
        let src = out.join("src.jpg");
        std::fs::write(&src, jpeg(64, 48)).unwrap();
        write_shortlist(&out, &src, json!(["Long edge is 64px; the contest needs 2500px"]));
        let err = package(&out, true, None, Approval::default()).unwrap_err();
        assert_eq!(err.code, "422_CONTEST_RULE_VIOLATION");
        assert_eq!(err.exit_code(), 6);
        assert!(!out.join(SUBMISSION).exists());

        let ok = package(&out, true, Some(&[2]), Approval { title: Some(" Market day "), caption: None }).unwrap();
        assert_eq!(ok["status"], "packaged");
        assert_eq!(ok["submitted"], false);
        assert!(out.join("entry/01-src.jpg").is_file());
        let sub: Value = serde_json::from_slice(&std::fs::read(out.join(SUBMISSION)).unwrap()).unwrap();
        assert_eq!(sub["frames"][0]["rank"], 2);
        assert_eq!(sub["selected_files"], json!(["entry/01-src.jpg"]));
        assert_eq!((sub["title"].as_str(), sub["curator_caption"].as_str()), (Some("Market day"), Some("")));
        assert_eq!((sub["approved_by_human"].as_bool(), sub["compliance_passed"].as_bool()), (Some(true), Some(true)));
        assert_eq!(sub["approved_at"].as_str().unwrap().len(), 20);
        assert!(package(&out, true, Some(&[9]), Approval::default()).is_err());
        std::fs::remove_dir_all(&out).unwrap();
    }

    #[test]
    fn clock_formats_iso() {
        let s = iso_now();
        assert!(s.starts_with("20") && s.ends_with('Z') && &s[4..5] == "-" && &s[10..11] == "T", "{s}");
    }
}
