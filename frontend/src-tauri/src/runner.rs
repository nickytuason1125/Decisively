//! Quote and run a cull. Order matters: everything local (finding photos,
//! making previews) happens first and costs nothing; the wallet is charged
//! only by `/v1/runs/authorize`, and only that response unlocks uploads and
//! grading. The prompt it returns stays in memory and is never written out.

use crate::api::{bucket, usd, Api, FcError, RateCard, SseParser, Slot};
use crate::auth::{byok_key, Provider};
use crate::uploader::{self, Frame, Photo};
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::{Path, PathBuf};

pub type Progress<'a> = &'a (dyn Fn(&str) + Sync);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Mode { Cull, Narrative }

impl Mode {
    pub fn parse(s: &str) -> Result<Self, FcError> {
        match s { "cull" => Ok(Mode::Cull), "narrative" => Ok(Mode::Narrative),
            _ => Err(FcError::invalid("--mode is cull or narrative")) }
    }
    pub fn as_str(self) -> &'static str { match self { Mode::Cull => "cull", Mode::Narrative => "narrative" } }
}

pub struct RunOpts {
    pub dir: PathBuf,
    pub mode: Mode,
    pub slot: Slot,
    pub byok: Option<Provider>,
    pub max_spend_cents: u64,
    pub auto_fallback: bool,
    pub recursive: bool,
    pub sheets_dir: Option<PathBuf>,
}

/// Which model a run uses: ours, or one the user's own key can call.
pub fn pick_model(card: &RateCard, slot: Slot, byok: Option<Provider>) -> Result<(String, Option<&'static str>), FcError> {
    let allowed = &card.slot(slot).allowed_models;
    let find = |prefix: &str| allowed.iter().find(|m| m.starts_with(prefix)).cloned();
    let (model, via) = match byok {
        None => (allowed.first().cloned(), None),
        Some(Provider::Gemini) => (find("gemini"), None),
        Some(Provider::Anthropic) => (find("claude"), None),
        Some(Provider::Openrouter) => (allowed.first().cloned(), Some("openrouter")),
    };
    model.map(|m| (m, via)).ok_or_else(|| FcError::invalid(format!(
        "No {} model in the {} tier for that provider", if byok.is_some() { "BYOK" } else { "" }, slot.as_str())))
}

// ─── Quote (free) ────────────────────────────────────────────────────────────

pub async fn quote(api: &Api, dir: &Path, mode: Mode, slot: Slot, byok: bool, recursive: bool) -> Result<Value, FcError> {
    let photos = uploader::scan(dir, recursive)?;
    let (card, live) = api.rate_card().await;
    let cost = card.quote_run(slot, byok, photos.len() as u64);
    let raws = photos.iter().filter(|p| uploader::is_raw(&p.path)).count();
    Ok(json!({
        "dir": dir, "mode": mode.as_str(), "slot": slot.as_str(), "byok": byok,
        "photos": photos.len(), "raw_files": raws,
        "cost_cents": cost, "cost": usd(cost),
        "rate_card": card.version, "rate_card_live": live,
    }))
}

// ─── Grading stream (shared with contests) ──────────────────────────────────

#[derive(Default)]
pub struct Graded {
    pub scores: HashMap<String, Value>,
    pub errors: HashMap<String, (String, String)>,
    pub clusters: Value,
    pub refunded_cents: u64,
    pub fallback_charged_cents: u64,
    pub stopped: Option<FcError>,
}

pub struct GradeCall<'a> {
    pub permit: &'a str,
    pub keys: Vec<String>,
    pub model: String,
    pub via: Option<&'static str>,
    pub byok_key: Option<String>,
    pub auto_fallback: bool,
}

pub async fn grade(api: &Api, call: GradeCall<'_>, progress: Progress<'_>) -> Result<Graded, FcError> {
    let body = json!({
        "signed_permit": call.permit, "keys": call.keys, "model": call.model,
        "via": call.via, "auto_fallback": call.auto_fallback,
    });
    let res = api.post_stream("/v1/runs/grade-cloud", &body, call.byok_key.as_deref()).await?;
    let total = call.keys.len();
    let mut out = Graded::default();
    let mut parser = SseParser::default();
    let mut stream = res.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|_| FcError::new("NETWORK", "The connection dropped while grading"))?;
        for ev in parser.feed(&chunk) {
            let d: Value = serde_json::from_str(&ev.data).unwrap_or(Value::Null);
            match ev.event.as_str() {
                "score" => {
                    if let Some(k) = d["key"].as_str() { out.scores.insert(k.to_string(), d.clone()); }
                    progress(&format!("graded {}/{}", out.scores.len() + out.errors.len(), total));
                }
                "error" => {
                    let code = d["code"].as_str().unwrap_or("500_INTERNAL").to_string();
                    let msg = d["message"].as_str().unwrap_or("Grading failed").to_string();
                    match d["key"].as_str() {
                        Some(k) => { out.errors.insert(k.to_string(), (code.clone(), msg.clone())); }
                        None => { out.stopped = Some(FcError::new(&code, msg.clone())); }
                    }
                    if code == "429_BYOK_RATE_LIMITED" && out.stopped.is_none() {
                        out.stopped = Some(FcError::new(&code,
                            "Your API key hit its rate limit. Retry later, or rerun with --auto-fallback to finish on Decisively's AI."));
                    }
                }
                "fallback" => {
                    out.fallback_charged_cents = d["charged_cents"].as_u64().unwrap_or(0);
                    progress(&format!("your key was rate-limited; finishing on Decisively's AI (+{})", usd(out.fallback_charged_cents)));
                }
                "clusters" => out.clusters = d["clusters"].clone(),
                "refunded" => out.refunded_cents = d["refunded_cents"].as_u64().unwrap_or(0),
                _ => {}
            }
        }
    }
    Ok(out)
}

// ─── Run ─────────────────────────────────────────────────────────────────────

#[derive(Deserialize)]
struct Authorized {
    run_id: String,
    cost_cents: u64,
    balance_cents: i64,
    signed_permit: String,
    #[serde(default)]
    tiling_spec: Value,
    // `prompt_payload` is deliberately not deserialized: the Worker applies it
    // server-side, and it must never reach a results file or stdout.
}

fn photo_rows(frames: &[Frame], keys: &HashMap<String, String>, g: &Graded) -> Vec<Value> {
    let mut rows: Vec<Value> = frames.iter().map(|f| {
        let key = keys.get(&f.blake3);
        let s = key.and_then(|k| g.scores.get(k));
        match s {
            Some(s) => {
                let score = s["score"].as_f64().unwrap_or(0.0);
                json!({ "path": f.photo.path, "grade": bucket(score), "score": (score * 1000.0).round() / 1000.0,
                    "note": s["one_line"], "eye_sharpness": s["eye_sharpness"], "scene_tag": s["scene_tag"] })
            }
            None => {
                let why = key.and_then(|k| g.errors.get(k)).map(|(_, m)| m.as_str()).unwrap_or("not graded");
                json!({ "path": f.photo.path, "grade": Value::Null, "error": why })
            }
        }
    }).collect();
    rows.sort_by(|a, b| b["score"].as_f64().unwrap_or(-1.0).total_cmp(&a["score"].as_f64().unwrap_or(-1.0)));
    rows
}

pub async fn run(api: &Api, o: RunOpts, progress: Progress<'_>) -> Result<Value, FcError> {
    // 1. Local and free: find the photos and check the price.
    let photos: Vec<Photo> = uploader::scan(&o.dir, o.recursive)?;
    if photos.is_empty() { return Err(FcError::invalid(format!("No photos in {}", o.dir.display()))); }
    let (card, _) = api.rate_card().await;
    let byok_secret = o.byok.map(byok_key).transpose()?;
    let (model, via) = pick_model(&card, o.slot, o.byok)?;
    let estimate = card.quote_run(o.slot, o.byok.is_some(), photos.len() as u64);
    if estimate > o.max_spend_cents {
        return Err(FcError::new("422_MAX_SPEND_EXCEEDED",
            format!("This run costs {}, more than your limit of {}", usd(estimate), usd(o.max_spend_cents)))
            .with_extra(json!({ "cost_cents": estimate, "max_spend_cents": o.max_spend_cents })));
    }

    progress(&format!("preparing {} photos", photos.len()));
    let (frames, unreadable) = uploader::prepare(&photos, o.sheets_dir.is_some(), &|d, t| {
        if d == t || d % 50 == 0 { progress(&format!("prepared {d}/{t}")); }
    });
    if frames.is_empty() { return Err(FcError::invalid("None of the photos could be read")); }
    let unique = frames.iter().map(|f| f.blake3.as_str()).collect::<std::collections::HashSet<_>>().len();

    // 2. Charge. A fresh run id per invocation; the server refuses to spend
    //    more than the cap even if prices moved since the estimate.
    let auth: Authorized = api.post("/v1/runs/authorize", &json!({
        "mode": o.mode.as_str(), "slot": o.slot.as_str(), "is_byok": o.byok.is_some(),
        "image_count": unique, "max_spend_cents": o.max_spend_cents,
        "run_id": uuid::Uuid::new_v4().to_string(),
    })).await?;
    progress(&format!("charged {} (balance {})", usd(auth.cost_cents), usd(auth.balance_cents.max(0) as u64)));

    if let Some(dir) = &o.sheets_dir {
        let grid = auth.tiling_spec["grid"].as_array()
            .map(|g| (g.first().and_then(Value::as_u64).unwrap_or(4) as u32, g.get(1).and_then(Value::as_u64).unwrap_or(4) as u32))
            .unwrap_or((4, 4));
        std::fs::create_dir_all(dir)?;
        for (i, sheet) in uploader::contact_sheets(&frames, grid.0, grid.1).iter().enumerate() {
            sheet.save(dir.join(format!("sheet-{:03}.jpg", i + 1))).map_err(|e| FcError::new("IO_ERROR", e.to_string()))?;
        }
    }

    // 3. Upload what's new, 24 at a time.
    let keys = uploader::upload(api, &auth.signed_permit, &frames, &|d, t| {
        if d == t || d % 100 == 0 { progress(&format!("uploaded {d}/{t}")); }
    }).await?;

    // 4. Grade.
    let mut key_list: Vec<String> = keys.values().cloned().collect();
    key_list.sort();
    let g = grade(api, GradeCall {
        permit: &auth.signed_permit, keys: key_list, model, via,
        byok_key: byok_secret, auto_fallback: o.auto_fallback,
    }, progress).await?;

    let rows = photo_rows(&frames, &keys, &g);
    let count = |grade: &str| rows.iter().filter(|r| r["grade"] == grade).count();
    let mut result = json!({
        "status": "done",
        "run_id": auth.run_id, "mode": o.mode.as_str(), "dir": o.dir,
        "cost_cents": auth.cost_cents, "fallback_charged_cents": g.fallback_charged_cents,
        "refunded_cents": g.refunded_cents,
        "counts": { "Strong": count("Strong"), "Mid": count("Mid"), "Weak": count("Weak"),
            "failed": rows.iter().filter(|r| r["grade"].is_null()).count(), "unreadable": unreadable.len() },
        "photos": rows,
        "unreadable": unreadable.iter().map(|(p, e)| json!({ "path": p, "error": e })).collect::<Vec<_>>(),
    });
    if o.mode == Mode::Narrative { result["clusters"] = g.clusters.clone(); }

    let file = o.dir.join("firstcut-results.json");
    if std::fs::write(&file, serde_json::to_vec_pretty(&result).unwrap_or_default()).is_ok() {
        result["results_file"] = json!(file);
    }

    if let Some(err) = g.stopped {
        return Err(err.with_extra(json!({ "results_file": result["results_file"], "run_id": result["run_id"] })));
    }
    if g.refunded_cents > 0 {
        return Err(FcError::new("502_UPSTREAM_FAILED", format!(
            "Most photos couldn't be graded, so {} was refunded. Try again in a few minutes.", usd(g.refunded_cents)))
            .with_extra(json!({ "refunded_cents": g.refunded_cents, "run_id": result["run_id"] })));
    }
    Ok(result)
}

pub async fn wallet(api: &Api) -> Result<Value, FcError> {
    let v: Value = api.get("/v1/wallet").await?;
    let cents = v["balance_cents"].as_i64().unwrap_or(0);
    Ok(json!({ "balance_cents": cents, "balance": usd(cents.max(0) as u64),
        "topup_url": "https://decisively.studio/dashboard/" }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn byok_uses_a_model_that_key_can_call() {
        let c = RateCard::builtin();
        assert_eq!(pick_model(&c, Slot::Workhorse, None).unwrap().0, "gemini-2.5-flash");
        assert_eq!(pick_model(&c, Slot::Workhorse, Some(Provider::Anthropic)).unwrap().0, "claude-haiku-4-5");
        assert_eq!(pick_model(&c, Slot::Flagship, Some(Provider::Gemini)).unwrap().0, "gemini-2.5-pro");
        assert_eq!(pick_model(&c, Slot::Workhorse, Some(Provider::Openrouter)).unwrap().1, Some("openrouter"));
    }

    #[tokio::test]
    async fn over_the_cap_stops_before_any_charge() {
        let dir = std::env::temp_dir().join(format!("fc-cap-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        for i in 0..3 { std::fs::write(dir.join(format!("{i}.jpg")), b"x").unwrap(); }
        // Point at a closed port: the cap check must fail first, with no request made.
        std::env::set_var("FIRSTCUT_API_URL", "http://127.0.0.1:9");
        let api = Api::new(Some("t".into()));
        let err = run(&api, RunOpts { dir: dir.clone(), mode: Mode::Cull, slot: Slot::Workhorse, byok: None,
            max_spend_cents: 5, auto_fallback: false, recursive: false, sheets_dir: None }, &|_| {}).await.unwrap_err();
        assert_eq!(err.code, "422_MAX_SPEND_EXCEEDED");
        assert_eq!(err.exit_code(), 5);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
