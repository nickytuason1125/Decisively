//! The Decisively Worker: prices, errors, an HTTP client and an SSE reader.
//! Shared by the desktop app, the `firstcut` command line and the MCP server.
//! Nothing here knows about Tauri.

use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fmt;

pub const DEFAULT_API_URL: &str = "https://api.decisively.studio";

/// `FIRSTCUT_API_URL` at run time wins (testing), then the URL baked in at
/// build time, then production.
pub fn api_url() -> String {
    std::env::var("FIRSTCUT_API_URL").ok()
        .filter(|u| !u.trim().is_empty())
        .or_else(|| option_env!("FIRSTCUT_API_URL").map(str::to_string))
        .unwrap_or_else(|| DEFAULT_API_URL.to_string())
        .trim_end_matches('/')
        .to_string()
}

// ─── Rate card (mirrors billing/shared/src/rateCard.ts) ─────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SlotRates {
    pub byok_orchestration_per1000_cents: u64,
    pub managed_all_in_per1000_cents: u64,
    pub allowed_models: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Slots { pub workhorse: SlotRates, pub flagship: SlotRates }

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContestRates {
    pub single_flat_cents: u64,
    pub single_max_frames: u64,
    pub portfolio_flat_cents: u64,
    pub portfolio_min_frames: u64,
    pub portfolio_max_frames: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateCard {
    pub version: String,
    pub slots: Slots,
    pub contest: ContestRates,
    pub minimum_run_cents: u64,
}

impl RateCard {
    /// The card this build shipped with; used only when the Worker can't be reached.
    pub fn builtin() -> Self {
        let models = |a: &[&str]| a.iter().map(|s| s.to_string()).collect();
        RateCard {
            version: "2026-12-15".into(),
            slots: Slots {
                workhorse: SlotRates { byok_orchestration_per1000_cents: 35, managed_all_in_per1000_cents: 75,
                    allowed_models: models(&["gemini-2.5-flash", "claude-haiku-4-5"]) },
                flagship: SlotRates { byok_orchestration_per1000_cents: 75, managed_all_in_per1000_cents: 180,
                    allowed_models: models(&["claude-sonnet-4-5", "gemini-2.5-pro"]) },
            },
            contest: ContestRates { single_flat_cents: 50, single_max_frames: 50, portfolio_flat_cents: 150,
                portfolio_min_frames: 5, portfolio_max_frames: 15 },
            minimum_run_cents: 10,
        }
    }

    pub fn slot(&self, slot: Slot) -> &SlotRates {
        match slot { Slot::Workhorse => &self.slots.workhorse, Slot::Flagship => &self.slots.flagship }
    }

    /// Same maths as quoteRun(): round up to the cent, never below the minimum.
    pub fn quote_run(&self, slot: Slot, byok: bool, images: u64) -> u64 {
        if images == 0 { return 0; }
        let r = self.slot(slot);
        let per = if byok { r.byok_orchestration_per1000_cents } else { r.managed_all_in_per1000_cents };
        self.minimum_run_cents.max((images * per).div_ceil(1000))
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Slot { Workhorse, Flagship }

impl Slot {
    pub fn as_str(self) -> &'static str { match self { Slot::Workhorse => "workhorse", Slot::Flagship => "flagship" } }
}

// ─── Errors and exit codes ──────────────────────────────────────────────────

/// An error with the Worker's semantic code ("402_INSUFFICIENT_WALLET", …).
#[derive(Debug, Clone)]
pub struct FcError {
    pub code: String,
    pub message: String,
    pub extra: Value,
}

impl FcError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        FcError { code: code.into(), message: message.into(), extra: Value::Null }
    }
    pub fn invalid(message: impl Into<String>) -> Self { Self::new("422_INVALID_REQUEST", message) }
    pub fn with_extra(mut self, extra: Value) -> Self { self.extra = extra; self }

    /// Process exit codes stop at 255, so the HTTP-style codes map to small
    /// numbers. The full code is always in the JSON. See SKILL.md.
    pub fn exit_code(&self) -> i32 {
        match self.code.as_str() {
            "422_INVALID_REQUEST" | "400_BAD_REQUEST" => 2,
            "402_INSUFFICIENT_WALLET" => 3,
            "429_BYOK_RATE_LIMITED" => 4,
            "422_MAX_SPEND_EXCEEDED" => 5,
            "422_CONTEST_RULE_VIOLATION" => 6,
            "401_UNAUTHORIZED" => 7,
            _ => 1,
        }
    }

    pub fn to_json(&self) -> Value {
        let mut e = serde_json::json!({ "code": self.code, "message": self.message });
        if let Value::Object(extra) = &self.extra {
            for (k, v) in extra { e[k] = v.clone(); }
        }
        serde_json::json!({ "error": e })
    }
}

impl fmt::Display for FcError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result { write!(f, "{} ({})", self.message, self.code) }
}

impl std::error::Error for FcError {}

impl From<std::io::Error> for FcError {
    fn from(e: std::io::Error) -> Self { FcError::new("IO_ERROR", e.to_string()) }
}

// ─── HTTP client ─────────────────────────────────────────────────────────────

#[derive(Clone)]
pub struct Api {
    pub base: String,
    http: reqwest::Client,
    bearer: Option<String>,
}

impl Api {
    pub fn new(bearer: Option<String>) -> Self {
        let http = reqwest::Client::builder()
            .user_agent(concat!("firstcut/", env!("CARGO_PKG_VERSION")))
            .connect_timeout(std::time::Duration::from_secs(15))
            .build()
            .expect("HTTP client");
        Api { base: api_url(), http, bearer }
    }

    pub fn http(&self) -> &reqwest::Client { &self.http }

    fn req(&self, method: reqwest::Method, path: &str, byok_key: Option<&str>) -> reqwest::RequestBuilder {
        let mut r = self.http.request(method, format!("{}{}", self.base, path));
        if let Some(t) = &self.bearer { r = r.bearer_auth(t); }
        if let Some(k) = byok_key { r = r.header("X-BYOK-Key", k); }
        r
    }

    async fn send(&self, r: reqwest::RequestBuilder) -> Result<reqwest::Response, FcError> {
        let res = r.send().await.map_err(|e| FcError::new("NETWORK",
            format!("Can't reach Decisively at {}: {}", self.base, without_url(&e))))?;
        if res.status().is_success() { return Ok(res); }
        Err(error_from_response(res).await)
    }

    pub async fn get<T: serde::de::DeserializeOwned>(&self, path: &str) -> Result<T, FcError> {
        let res = self.send(self.req(reqwest::Method::GET, path, None)).await?;
        res.json().await.map_err(|e| FcError::new("BAD_RESPONSE", e.to_string()))
    }

    pub async fn post<T: serde::de::DeserializeOwned>(&self, path: &str, body: &Value) -> Result<T, FcError> {
        let res = self.send(self.req(reqwest::Method::POST, path, None).json(body)).await?;
        res.json().await.map_err(|e| FcError::new("BAD_RESPONSE", e.to_string()))
    }

    /// POST and hand back the live response (for the grade-cloud event stream).
    pub async fn post_stream(&self, path: &str, body: &Value, byok_key: Option<&str>) -> Result<reqwest::Response, FcError> {
        self.send(self.req(reqwest::Method::POST, path, byok_key).json(body)).await
    }

    /// Live prices, or the built-in card when offline (marked as such).
    pub async fn rate_card(&self) -> (RateCard, bool) {
        match self.get::<RateCard>("/v1/rate-card").await {
            Ok(c) => (c, true),
            Err(_) => (RateCard::builtin(), false),
        }
    }
}

/// reqwest errors print the URL; a presigned URL carries a signature.
fn without_url(e: &reqwest::Error) -> String {
    let mut s = e.to_string();
    if let Some(u) = e.url() { s = s.replace(u.as_str(), "<url>"); }
    s
}

async fn error_from_response(res: reqwest::Response) -> FcError {
    let status = res.status().as_u16();
    let body: Value = res.json().await.unwrap_or(Value::Null);
    let err = &body["error"];
    let code = err["code"].as_str().map(str::to_string).unwrap_or_else(|| format!("HTTP_{status}"));
    let message = err["message"].as_str().map(str::to_string).unwrap_or_else(|| format!("Request failed ({status})"));
    let mut extra = serde_json::Map::new();
    if let Value::Object(m) = err {
        for (k, v) in m { if k != "code" && k != "message" { extra.insert(k.clone(), v.clone()); } }
    }
    FcError { code, message, extra: Value::Object(extra) }
}

// ─── Server-sent events ─────────────────────────────────────────────────────

#[derive(Debug, Clone, PartialEq)]
pub struct SseEvent { pub event: String, pub data: String }

/// Incremental SSE parser: feed it bytes as they arrive, in any split.
#[derive(Default)]
pub struct SseParser { buf: Vec<u8>, held_cr: bool }

impl SseParser {
    pub fn feed(&mut self, chunk: &[u8]) -> Vec<SseEvent> {
        for &b in chunk {
            if self.held_cr {
                self.held_cr = false;
                self.buf.push(b'\n');
                if b == b'\n' { continue; }        // \r\n is one break
            }
            if b == b'\r' { self.held_cr = true; } else { self.buf.push(b); }
        }
        let mut out = Vec::new();
        while let Some(pos) = self.buf.windows(2).position(|w| w == b"\n\n") {
            let block: Vec<u8> = self.buf.drain(..pos + 2).collect();
            if let Some(ev) = parse_block(&String::from_utf8_lossy(&block[..pos])) { out.push(ev); }
        }
        out
    }
}

fn parse_block(block: &str) -> Option<SseEvent> {
    let mut event = "message".to_string();
    let mut data: Vec<&str> = Vec::new();
    for line in block.split('\n') {
        if line.starts_with(':') { continue; }
        let (field, val) = match line.find(':') {
            Some(i) => (&line[..i], line[i + 1..].strip_prefix(' ').unwrap_or(&line[i + 1..])),
            None => (line, ""),
        };
        match field { "event" => event = val.to_string(), "data" => data.push(val), _ => {} }
    }
    if data.is_empty() { None } else { Some(SseEvent { event, data: data.join("\n") }) }
}

// ─── Grade buckets ───────────────────────────────────────────────────────────

/// The desktop app's absolute thresholds: the photo, not its rank.
pub fn bucket(score: f64) -> &'static str {
    if score >= 0.60 { "Strong" } else if score >= 0.41 { "Mid" } else { "Weak" }
}

/// Dollars from the command line to cents. "5", "5.5", "$5.25".
pub fn parse_usd(s: &str) -> Result<u64, FcError> {
    let v: f64 = s.trim().trim_start_matches('$').parse()
        .map_err(|_| FcError::invalid(format!("'{s}' is not an amount in dollars")))?;
    if !v.is_finite() || v < 0.0 { return Err(FcError::invalid("The spending limit can't be negative")); }
    Ok((v * 100.0).round() as u64)
}

pub fn usd(cents: u64) -> String { format!("${}.{:02}", cents / 100, cents % 100) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn quotes_like_the_worker() {
        let c = RateCard::builtin();
        assert_eq!(c.quote_run(Slot::Workhorse, false, 3000), 225);
        assert_eq!(c.quote_run(Slot::Workhorse, false, 2500), 188);   // rounds up
        assert_eq!(c.quote_run(Slot::Workhorse, true, 10), 10);       // minimum
        assert_eq!(c.quote_run(Slot::Flagship, false, 1000), 180);
        assert_eq!(c.quote_run(Slot::Workhorse, false, 0), 0);
    }

    #[test]
    fn reads_the_live_card_shape() {
        let j = r#"{"version":"x","slots":{"workhorse":{"byokOrchestrationPer1000Cents":1,"managedAllInPer1000Cents":2,"allowedModels":["m"]},
            "flagship":{"byokOrchestrationPer1000Cents":3,"managedAllInPer1000Cents":4,"allowedModels":[]}},
            "contest":{"singleFlatCents":50,"singleMaxFrames":50,"portfolioFlatCents":150,"portfolioMinFrames":5,"portfolioMaxFrames":15},
            "minimumRunCents":10,"starterGrantCents":200,"topupFeeBps":600}"#;
        let c: RateCard = serde_json::from_str(j).unwrap();
        assert_eq!(c.slots.flagship.managed_all_in_per1000_cents, 4);
    }

    #[test]
    fn exit_codes_are_small_and_stable() {
        for (code, exit) in [("422_INVALID_REQUEST", 2), ("402_INSUFFICIENT_WALLET", 3), ("429_BYOK_RATE_LIMITED", 4),
            ("422_MAX_SPEND_EXCEEDED", 5), ("422_CONTEST_RULE_VIOLATION", 6), ("401_UNAUTHORIZED", 7), ("500_INTERNAL", 1)] {
            assert_eq!(FcError::new(code, "").exit_code(), exit, "{code}");
        }
        let j = FcError::new("402_INSUFFICIENT_WALLET", "low").with_extra(serde_json::json!({"need_cents": 5})).to_json();
        assert_eq!(j["error"]["need_cents"], 5);
    }

    #[test]
    fn sse_survives_any_split() {
        let text = b"event: start\ndata: {\"total\":2}\n\n: keepalive\n\nevent: score\r\ndata: a\r\ndata: b\r\n\r\ndata: plain\n\n";
        for step in 1..text.len() {
            let mut p = SseParser::default();
            let mut got = Vec::new();
            for c in text.chunks(step) { got.extend(p.feed(c)); }
            assert_eq!(got, vec![
                SseEvent { event: "start".into(), data: "{\"total\":2}".into() },
                SseEvent { event: "score".into(), data: "a\nb".into() },
                SseEvent { event: "message".into(), data: "plain".into() },
            ], "chunk size {step}");
        }
    }

    #[test]
    fn money() {
        assert_eq!(parse_usd("5").unwrap(), 500);
        assert_eq!(parse_usd("$2.255").unwrap(), 226);
        assert!(parse_usd("-1").is_err());
        assert!(parse_usd("lots").is_err());
        assert_eq!(usd(1234), "$12.34");
        assert_eq!(bucket(0.6), "Strong");
        assert_eq!(bucket(0.4099), "Weak");
    }
}
