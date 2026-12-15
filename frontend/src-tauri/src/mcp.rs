//! `firstcut mcp`: a Model Context Protocol server over stdio (JSON-RPC 2.0,
//! one message per line). Five tools with the same rules as the command
//! line: a spending cap on anything that charges, and no contest entry
//! without `approved: true`. Only protocol messages go to stdout.

use crate::api::{parse_usd, Api, FcError, Slot};
use crate::auth::{self, Provider};
use crate::{contest, runner};
use serde_json::{json, Value};
use std::path::PathBuf;
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

const PROTOCOL: &str = "2025-06-18";

pub fn tools() -> Value {
    let spend = json!({ "type": "number", "minimum": 0, "description": "Spending limit in US dollars. The call is refused before charging if it would cost more." });
    json!([
        { "name": "scan_shoot", "description": "Count the photos in a folder and quote a cull. Free.",
          "inputSchema": { "type": "object", "required": ["dir"], "properties": {
              "dir": { "type": "string" }, "mode": { "enum": ["cull", "narrative"] },
              "slot": { "enum": ["workhorse", "flagship"] }, "byok": { "enum": ["gemini", "anthropic", "openrouter"] },
              "recursive": { "type": "boolean" } } } },
        { "name": "run_cull_sequence", "description": "Grade every photo in a folder (Strong/Mid/Weak, ranked). Charges the wallet. Quote first and tell the photographer the cost.",
          "inputSchema": { "type": "object", "required": ["dir", "max_spend_usd"], "properties": {
              "dir": { "type": "string" }, "max_spend_usd": spend,
              "mode": { "enum": ["cull", "narrative"] }, "slot": { "enum": ["workhorse", "flagship"] },
              "byok": { "enum": ["gemini", "anthropic", "openrouter"] },
              "auto_fallback": { "type": "boolean", "description": "Only with the photographer's agreement." },
              "recursive": { "type": "boolean" } } } },
        { "name": "match_contest_brief", "description": "Shortlist archive frames for a contest brief and check its rules. Charges the jury fee. Writes shortlist.json; enters nothing.",
          "inputSchema": { "type": "object", "required": ["brief", "archive", "out", "max_spend_usd"], "properties": {
              "brief": { "type": "object", "description": "A brief from decisively.studio/contests/" },
              "archive": { "type": "string" }, "out": { "type": "string" }, "max_spend_usd": spend,
              "count": { "type": "integer", "minimum": 1 } } } },
        { "name": "package_contest_entry", "description": "Write the entry JPEGs and submission.json from a shortlist. Requires approved: true, which only the photographer can give. Never submits.",
          "inputSchema": { "type": "object", "required": ["out", "approved"], "properties": {
              "out": { "type": "string" }, "approved": { "type": "boolean" },
              "pick": { "type": "array", "items": { "type": "integer", "minimum": 1 } },
              "title": { "type": "string", "description": "The photographer's title for the entry." },
              "caption": { "type": "string", "description": "The photographer's caption. Don't invent one." } } } },
        { "name": "check_wallet_balance", "description": "The wallet balance.",
          "inputSchema": { "type": "object", "properties": {} } },
    ])
}

fn s<'a>(a: &'a Value, k: &str) -> Result<&'a str, FcError> {
    a[k].as_str().ok_or_else(|| FcError::invalid(format!("'{k}' is required")))
}

fn spend(a: &Value) -> Result<u64, FcError> {
    match &a["max_spend_usd"] {
        Value::Number(n) => parse_usd(&n.to_string()),
        Value::String(t) => parse_usd(t),
        _ => Err(FcError::invalid("'max_spend_usd' is required")),
    }
}

fn slot(a: &Value) -> Slot { if a["slot"] == "flagship" { Slot::Flagship } else { Slot::Workhorse } }

fn mode(a: &Value) -> Result<runner::Mode, FcError> { runner::Mode::parse(a["mode"].as_str().unwrap_or("cull")) }

pub async fn call_tool(name: &str, a: &Value) -> Result<Value, FcError> {
    let log = |m: &str| eprintln!("firstcut: {m}");
    match name {
        "scan_shoot" => runner::quote(&Api::new(None), &PathBuf::from(s(a, "dir")?), mode(a)?, slot(a),
            a["byok"].is_string(), a["recursive"] == true).await,
        "run_cull_sequence" => {
            let max = spend(a)?;
            let byok = a["byok"].as_str().map(Provider::parse).transpose()?;
            let opts = runner::RunOpts { dir: PathBuf::from(s(a, "dir")?), mode: mode(a)?, slot: slot(a), byok,
                max_spend_cents: max, auto_fallback: a["auto_fallback"] == true, recursive: a["recursive"] == true, sheets_dir: None };
            runner::run(&auth::api().await?, opts, &log).await
        }
        "match_contest_brief" => {
            let max = spend(a)?;
            if !a["brief"].is_object() { return Err(FcError::invalid("'brief' must be the brief object")); }
            contest::shortlist(&auth::api().await?, contest::ShortlistOpts {
                brief: a["brief"].clone(), archive: PathBuf::from(s(a, "archive")?), out: PathBuf::from(s(a, "out")?),
                max_spend_cents: max, count: a["count"].as_u64(), catalog: None }, &log).await
        }
        "package_contest_entry" => {
            let pick: Vec<u64> = a["pick"].as_array().map(|v| v.iter().filter_map(Value::as_u64).collect()).unwrap_or_default();
            contest::package(&PathBuf::from(s(a, "out")?), a["approved"] == true, Some(&pick),
                contest::Approval { title: a["title"].as_str(), caption: a["caption"].as_str() })
        }
        "check_wallet_balance" => runner::wallet(&auth::api().await?).await,
        _ => Err(FcError::invalid(format!("Unknown tool '{name}'"))),
    }
}

/// One JSON-RPC message in, at most one out (notifications get none).
pub async fn handle(msg: Value) -> Option<Value> {
    let id = msg.get("id").cloned();
    let method = msg["method"].as_str().unwrap_or("");
    let reply = |result: Value| Some(json!({ "jsonrpc": "2.0", "id": id.clone(), "result": result }));
    let fail = |code: i64, message: &str| Some(json!({ "jsonrpc": "2.0", "id": id.clone(), "error": { "code": code, "message": message } }));
    if id.is_none() { return None; }                      // notifications
    match method {
        "initialize" => reply(json!({
            "protocolVersion": msg["params"]["protocolVersion"].as_str().unwrap_or(PROTOCOL),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "firstcut", "version": env!("CARGO_PKG_VERSION") },
            "instructions": "Quote before charging, always pass a spending limit, and never set approved: true without the photographer's say-so.",
        })),
        "ping" => reply(json!({})),
        "tools/list" => reply(json!({ "tools": tools() })),
        "tools/call" => {
            let name = msg["params"]["name"].as_str().unwrap_or("");
            let args = msg["params"].get("arguments").cloned().unwrap_or(json!({}));
            let (body, is_error) = match call_tool(name, &args).await {
                Ok(v) => (v, false),
                Err(e) => (e.to_json(), true),
            };
            reply(json!({ "content": [{ "type": "text", "text": body.to_string() }], "structuredContent": body, "isError": is_error }))
        }
        _ => fail(-32601, "Method not found"),
    }
}

pub async fn serve_stdio() {
    let mut lines = BufReader::new(tokio::io::stdin()).lines();
    let mut out = tokio::io::stdout();
    while let Ok(Some(line)) = lines.next_line().await {
        if line.trim().is_empty() { continue; }
        let resp = match serde_json::from_str::<Value>(&line) {
            Ok(msg) => handle(msg).await,
            Err(_) => Some(json!({ "jsonrpc": "2.0", "id": null, "error": { "code": -32700, "message": "Parse error" } })),
        };
        if let Some(r) = resp {
            let _ = out.write_all(format!("{r}\n").as_bytes()).await;
            let _ = out.flush().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn handshake_and_tool_list() {
        let r = handle(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-03-26" } })).await.unwrap();
        assert_eq!(r["result"]["protocolVersion"], "2025-03-26");
        assert!(handle(json!({ "jsonrpc": "2.0", "method": "notifications/initialized" })).await.is_none());
        let t = handle(json!({ "jsonrpc": "2.0", "id": 2, "method": "tools/list" })).await.unwrap();
        let names: Vec<&str> = t["result"]["tools"].as_array().unwrap().iter().map(|t| t["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["scan_shoot", "run_cull_sequence", "match_contest_brief", "package_contest_entry", "check_wallet_balance"]);
        let e = handle(json!({ "jsonrpc": "2.0", "id": 3, "method": "nope" })).await.unwrap();
        assert_eq!(e["error"]["code"], -32601);
    }

    #[tokio::test]
    async fn charging_tools_need_a_spending_limit() {
        let r = handle(json!({ "jsonrpc": "2.0", "id": 4, "method": "tools/call",
            "params": { "name": "run_cull_sequence", "arguments": { "dir": "." } } })).await.unwrap();
        assert_eq!(r["result"]["isError"], true);
        assert_eq!(r["result"]["structuredContent"]["error"]["code"], "422_INVALID_REQUEST");
    }

    #[tokio::test]
    async fn packaging_without_approval_writes_nothing() {
        let out = std::env::temp_dir().join(format!("fc-mcp-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&out).unwrap();
        std::fs::write(out.join("shortlist.json"), r#"{"frames":[],"rules":{"min_frames":1,"max_frames":3}}"#).unwrap();
        let r = handle(json!({ "jsonrpc": "2.0", "id": 5, "method": "tools/call",
            "params": { "name": "package_contest_entry", "arguments": { "out": out, "approved": false } } })).await.unwrap();
        assert_eq!(r["result"]["structuredContent"]["status"], "awaiting_approval");
        assert!(!out.join("submission.json").exists());
        std::fs::remove_dir_all(&out).unwrap();
    }
}
