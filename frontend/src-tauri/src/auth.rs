//! Sign-in and secrets. Everything secret lives in the OS keychain (Windows
//! Credential Manager, macOS Keychain): the Supabase refresh token, `fc_live`
//! access tokens and users' own AI keys. Never in a config file, never in the
//! webview's localStorage, never in a log line.

use crate::api::{Api, FcError};
use base64::Engine as _;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::Digest;
use std::sync::Mutex;

pub const KEYRING_SERVICE: &str = "com.firstcut.app";
pub const OAUTH_REDIRECT: &str = "firstcut://auth/callback";
const REFRESH: &str = "supabase_refresh_token";
const FC_TOKEN: &str = "fc_live_token";

// ─── Keychain ────────────────────────────────────────────────────────────────

fn entry(name: &str) -> Result<keyring::Entry, FcError> {
    keyring::Entry::new(KEYRING_SERVICE, name).map_err(|e| FcError::new("KEYCHAIN", e.to_string()))
}

pub fn secret_get(name: &str) -> Option<String> {
    entry(name).ok()?.get_password().ok().filter(|s| !s.is_empty())
}

pub fn secret_set(name: &str, value: &str) -> Result<(), FcError> {
    entry(name)?.set_password(value).map_err(|e| FcError::new("KEYCHAIN", e.to_string()))
}

pub fn secret_delete(name: &str) {
    if let Ok(e) = entry(name) { let _ = e.delete_credential(); }
}

// ─── Own AI keys ────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Provider { Gemini, Anthropic, Openrouter }

impl Provider {
    pub fn parse(s: &str) -> Result<Self, FcError> {
        match s.to_ascii_lowercase().as_str() {
            "gemini" | "google" => Ok(Provider::Gemini),
            "anthropic" | "claude" => Ok(Provider::Anthropic),
            "openrouter" => Ok(Provider::Openrouter),
            _ => Err(FcError::invalid(format!("Unknown provider '{s}': use gemini, anthropic or openrouter"))),
        }
    }
    pub fn env_var(self) -> &'static str {
        match self { Provider::Gemini => "GEMINI_API_KEY", Provider::Anthropic => "ANTHROPIC_API_KEY", Provider::Openrouter => "OPENROUTER_API_KEY" }
    }
    pub fn prefix(self) -> &'static str {
        match self { Provider::Gemini => "AIza", Provider::Anthropic => "sk-ant-", Provider::Openrouter => "sk-or-" }
    }
    fn keychain_name(self) -> String { format!("byok_{}", self.env_var().to_ascii_lowercase()) }
}

/// The environment wins (agents set it per run), then the keychain.
pub fn byok_key(p: Provider) -> Result<String, FcError> {
    std::env::var(p.env_var()).ok().map(|k| k.trim().to_string()).filter(|k| !k.is_empty())
        .or_else(|| secret_get(&p.keychain_name()))
        .ok_or_else(|| FcError::invalid(format!("--byok {} needs {} set (or the key saved in the app)",
            serde_json::to_value(p).unwrap().as_str().unwrap_or(""), p.env_var())))
}

pub fn check_key(p: Provider, key: &str) -> Result<(), FcError> {
    let k = key.trim();
    if k.is_empty() || k.contains(char::is_whitespace) || !k.starts_with(p.prefix()) {
        return Err(FcError::invalid(format!("That doesn't look like a {} key (they start with “{}”)", p.env_var(), p.prefix())));
    }
    Ok(())
}

// ─── Supabase sessions ───────────────────────────────────────────────────────

fn supabase() -> Result<(String, String), FcError> {
    let get = |name: &str, baked: Option<&'static str>| std::env::var(name).ok()
        .filter(|v| !v.trim().is_empty()).or_else(|| baked.map(str::to_string));
    match (get("FIRSTCUT_SUPABASE_URL", option_env!("FIRSTCUT_SUPABASE_URL")),
           get("FIRSTCUT_SUPABASE_ANON_KEY", option_env!("FIRSTCUT_SUPABASE_ANON_KEY"))) {
        (Some(u), Some(k)) => Ok((u.trim_end_matches('/').to_string(), k)),
        _ => Err(FcError::new("401_UNAUTHORIZED", "Sign-in isn't configured in this build")),
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Session {
    pub access_token: String,
    pub refresh_token: String,
    #[serde(default)]
    pub expires_in: u64,
    #[serde(default)]
    pub user: Value,
}

impl Session {
    pub fn email(&self) -> Option<&str> { self.user["email"].as_str() }
}

async fn token_request(grant: &str, body: Value) -> Result<Session, FcError> {
    let (url, anon) = supabase()?;
    let res = reqwest::Client::new()
        .post(format!("{url}/auth/v1/token?grant_type={grant}"))
        .header("apikey", &anon)
        .json(&body)
        .send().await
        .map_err(|_| FcError::new("NETWORK", "Can't reach the sign-in service"))?;
    if !res.status().is_success() {
        let v: Value = res.json().await.unwrap_or(Value::Null);
        let msg = v["error_description"].as_str().or(v["msg"].as_str()).unwrap_or("Sign-in failed").to_string();
        return Err(FcError::new("401_UNAUTHORIZED", msg));
    }
    let s: Session = res.json().await.map_err(|e| FcError::new("BAD_RESPONSE", e.to_string()))?;
    secret_set(REFRESH, &s.refresh_token)?;        // Supabase rotates it: always keep the newest
    Ok(s)
}

pub async fn login_with_password(email: &str, password: &str) -> Result<Session, FcError> {
    token_request("password", json!({ "email": email, "password": password })).await
}

pub async fn refresh_session() -> Result<Session, FcError> {
    let rt = secret_get(REFRESH).ok_or_else(|| FcError::new("401_UNAUTHORIZED", "Not signed in"))?;
    token_request("refresh_token", json!({ "refresh_token": rt })).await
}

pub fn sign_out() {
    secret_delete(REFRESH);
}

/// PKCE: a fresh verifier per sign-in, kept in memory only until the
/// browser hands back the code.
static PKCE_VERIFIER: Mutex<Option<String>> = Mutex::new(None);

pub fn pkce_pair() -> (String, String) {
    let verifier = format!("{}{}", uuid::Uuid::new_v4().simple(), uuid::Uuid::new_v4().simple());
    let challenge = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(verifier.as_bytes()));
    (verifier, challenge)
}

/// The URL to open in the system browser for Google or Apple sign-in.
pub fn oauth_url(provider: &str) -> Result<String, FcError> {
    if provider != "google" && provider != "apple" {
        return Err(FcError::invalid("Sign in with google or apple"));
    }
    let (url, _) = supabase()?;
    let (verifier, challenge) = pkce_pair();
    *PKCE_VERIFIER.lock().unwrap() = Some(verifier);
    let mut u = url::Url::parse(&format!("{url}/auth/v1/authorize")).map_err(|e| FcError::invalid(e.to_string()))?;
    u.query_pairs_mut()
        .append_pair("provider", provider)
        .append_pair("redirect_to", OAUTH_REDIRECT)
        .append_pair("code_challenge", &challenge)
        .append_pair("code_challenge_method", "s256");
    Ok(u.to_string())
}

/// Finish sign-in from `firstcut://auth/callback?code=…`.
pub async fn complete_oauth(callback: &url::Url) -> Result<Session, FcError> {
    if let Some((_, d)) = callback.query_pairs().find(|(k, _)| k == "error_description") {
        return Err(FcError::new("401_UNAUTHORIZED", d.to_string()));
    }
    let code = callback.query_pairs().find(|(k, _)| k == "code").map(|(_, v)| v.to_string())
        .ok_or_else(|| FcError::new("401_UNAUTHORIZED", "The sign-in link had no code"))?;
    let verifier = PKCE_VERIFIER.lock().unwrap().take()
        .ok_or_else(|| FcError::new("401_UNAUTHORIZED", "This sign-in wasn't started here; try again"))?;
    token_request("pkce", json!({ "auth_code": code, "code_verifier": verifier })).await
}

// ─── Who is calling the Worker ───────────────────────────────────────────────

pub fn valid_fc_token(t: &str) -> bool {
    t.len() == 8 + 43 && t.starts_with("fc_live_")
        && t[8..].bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

pub fn save_fc_token(token: &str) -> Result<(), FcError> {
    if !valid_fc_token(token.trim()) { return Err(FcError::invalid("Access tokens look like fc_live_ followed by 43 characters")); }
    secret_set(FC_TOKEN, token.trim())
}

/// FIRSTCUT_TOKEN, then a token saved in the keychain, then the app's own
/// sign-in session.
pub async fn bearer() -> Result<String, FcError> {
    if let Ok(t) = std::env::var("FIRSTCUT_TOKEN") {
        let t = t.trim().to_string();
        if !valid_fc_token(&t) {
            return Err(FcError::new("401_UNAUTHORIZED", "FIRSTCUT_TOKEN isn't a valid access token (fc_live_…)"));
        }
        return Ok(t);
    }
    if let Some(t) = secret_get(FC_TOKEN) { return Ok(t); }
    match refresh_session().await {
        Ok(s) => Ok(s.access_token),
        Err(_) => Err(FcError::new("401_UNAUTHORIZED",
            "Not signed in. Create a token at https://decisively.studio/dashboard/ and set FIRSTCUT_TOKEN.")),
    }
}

pub async fn api() -> Result<Api, FcError> { Ok(Api::new(Some(bearer().await?))) }

// ─── Device fingerprint (starter-credit abuse check) ─────────────────────────

#[cfg(target_os = "windows")]
fn machine_id() -> Option<String> {
    use std::os::windows::process::CommandExt;
    let out = std::process::Command::new("reg")
        .args(["query", r"HKLM\SOFTWARE\Microsoft\Cryptography", "/v", "MachineGuid"])
        .creation_flags(0x08000000)
        .output().ok()?;
    String::from_utf8_lossy(&out.stdout).lines().find(|l| l.contains("MachineGuid"))
        .and_then(|l| l.split_whitespace().last()).map(str::to_string)
}

#[cfg(target_os = "macos")]
fn machine_id() -> Option<String> {
    let out = std::process::Command::new("ioreg").args(["-rd1", "-c", "IOPlatformExpertDevice"]).output().ok()?;
    String::from_utf8_lossy(&out.stdout).lines().find(|l| l.contains("IOPlatformUUID"))
        .and_then(|l| l.split('"').nth(3)).map(str::to_string)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn machine_id() -> Option<String> {
    std::fs::read_to_string("/etc/machine-id").ok().map(|s| s.trim().to_string())
}

/// A stable per-device id that reveals nothing about the machine: a keyed
/// hash of the OS install id. The Worker hashes it again before storing.
pub fn hardware_fingerprint() -> Result<String, FcError> {
    let id = machine_id().filter(|s| s.len() >= 8)
        .ok_or_else(|| FcError::new("FINGERPRINT", "Couldn't read this device's id"))?;
    Ok(format!("fcfp1:{}", blake3::keyed_hash(b"firstcut-device-fingerprint-v1!!", id.as_bytes()).to_hex()))
}

pub async fn claim_starter(api: &Api) -> Result<Value, FcError> {
    api.post("/v1/auth/claim-starter", &json!({ "hardware_fingerprint": hardware_fingerprint()? })).await
}

// ─── Desktop app commands ────────────────────────────────────────────────────

pub mod commands {
    use super::*;
    use tauri::{AppHandle, Emitter};

    fn e(err: FcError) -> String { err.to_json().to_string() }

    #[derive(Serialize, Clone)]
    pub struct AuthStatus { signed_in: bool, email: Option<String> }

    #[tauri::command]
    pub async fn login_with_password(email: String, password: String) -> Result<AuthStatus, String> {
        let s = super::login_with_password(&email, &password).await.map_err(e)?;
        Ok(AuthStatus { signed_in: true, email: s.email().map(str::to_string) })
    }

    /// Opens the system browser; the result arrives as `auth-changed`.
    #[tauri::command]
    pub async fn start_oauth(app: AppHandle, provider: String) -> Result<(), String> {
        use tauri_plugin_opener::OpenerExt;
        let url = oauth_url(&provider).map_err(e)?;
        app.opener().open_url(url, None::<&str>).map_err(|x| x.to_string())
    }

    #[tauri::command]
    pub async fn auth_status() -> AuthStatus {
        match refresh_session().await {
            Ok(s) => AuthStatus { signed_in: true, email: s.email().map(str::to_string) },
            Err(_) => AuthStatus { signed_in: false, email: None },
        }
    }

    #[tauri::command]
    pub fn sign_out(app: AppHandle) {
        super::sign_out();
        let _ = app.emit("auth-changed", AuthStatus { signed_in: false, email: None });
    }

    #[tauri::command]
    pub async fn claim_starter_grant() -> Result<Value, String> {
        let s = refresh_session().await.map_err(e)?;
        claim_starter(&Api::new(Some(s.access_token))).await.map_err(e)
    }

    #[tauri::command]
    pub fn save_access_token(token: String) -> Result<(), String> { save_fc_token(&token).map_err(e) }

    #[tauri::command]
    pub fn set_byok_key(provider: String, key: String) -> Result<(), String> {
        let p = Provider::parse(&provider).map_err(e)?;
        check_key(p, &key).map_err(e)?;
        secret_set(&p.keychain_name(), key.trim()).map_err(e)
    }

    #[tauri::command]
    pub fn clear_byok_key(provider: String) -> Result<(), String> {
        let p = Provider::parse(&provider).map_err(e)?;
        secret_delete(&p.keychain_name());
        Ok(())
    }

    #[tauri::command]
    pub fn get_hardware_fingerprint() -> Result<String, String> { hardware_fingerprint().map_err(e) }

    /// Every `firstcut://` link lands here: sign-in callbacks and the
    /// website's "Match my archive" button.
    pub fn handle_deep_link(app: &AppHandle, raw: &str) {
        let Ok(u) = url::Url::parse(raw) else { return };
        if u.scheme() != "firstcut" { return; }
        match (u.host_str(), u.path()) {
            (Some("auth"), "/callback") => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    match complete_oauth(&u).await {
                        Ok(s) => { let _ = app.emit("auth-changed", AuthStatus { signed_in: true, email: s.email().map(str::to_string) }); }
                        Err(err) => { let _ = app.emit("auth-error", err.message); }
                    }
                });
            }
            (Some("contest-match"), _) => {
                let q: serde_json::Map<String, Value> = u.query_pairs()
                    .filter(|(k, _)| k == "contest_id" || k == "jury_profile")
                    .map(|(k, v)| (k.to_string(), Value::String(v.chars().take(80).collect())))
                    .collect();
                let _ = app.emit("contest-match", Value::Object(q));
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pkce_challenge_is_s256_of_the_verifier() {
        let (v, c) = pkce_pair();
        assert_eq!(v.len(), 64);
        let want = base64::engine::general_purpose::URL_SAFE_NO_PAD.encode(sha2::Sha256::digest(v.as_bytes()));
        assert_eq!(c, want);
        assert!(!c.contains('=') && !c.contains('+') && !c.contains('/'));
    }

    #[test]
    fn token_shape() {
        assert!(valid_fc_token(&format!("fc_live_{}", "a".repeat(43))));
        assert!(!valid_fc_token(&format!("fc_live_{}", "a".repeat(42))));
        assert!(!valid_fc_token(&format!("fc_test_{}", "a".repeat(43))));
        assert!(!valid_fc_token(&format!("fc_live_{}!", "a".repeat(42))));
    }

    #[test]
    fn provider_keys_are_checked_before_use() {
        assert!(check_key(Provider::Anthropic, "AIzaSyX").is_err());
        assert!(check_key(Provider::Gemini, "AIzaSyX").is_ok());
        assert!(check_key(Provider::Openrouter, "sk-or-v1 x").is_err());
        assert_eq!(Provider::parse("Claude").unwrap(), Provider::Anthropic);
    }

    #[test]
    fn fingerprint_is_stable_and_matches_the_worker_pattern() {
        if let Ok(a) = hardware_fingerprint() {
            assert_eq!(a, hardware_fingerprint().unwrap());
            assert!(a.len() >= 16 && a.len() <= 256);
            assert!(a.bytes().all(|b| b.is_ascii_alphanumeric() || b == b':' || b == b'_' || b == b'-'));
        }
    }
}
