//! `firstcut` on the command line. See web/public/SKILL.md for the contract
//! agents rely on: one JSON object on stdout with --json, progress on
//! stderr, and the exit codes in `FcError::exit_code`.

use crate::api::{parse_usd, usd, Api, FcError, Slot};
use crate::auth::{self, Provider};
use crate::{contest, mcp, runner};
use clap::{Parser, Subcommand, ValueEnum};
use serde_json::Value;
use std::path::PathBuf;

#[derive(Parser)]
#[command(name = "firstcut", version, about = "Cull photo shoots and package contest entries.")]
struct Cli {
    #[command(subcommand)]
    cmd: Cmd,
}

#[derive(Clone, Copy, ValueEnum)]
enum ModeArg { Cull, Narrative }

#[derive(Clone, Copy, ValueEnum)]
enum SlotArg { Workhorse, Flagship }

#[derive(Clone, Copy, ValueEnum)]
enum ByokArg { Gemini, Anthropic, Openrouter }

impl From<ModeArg> for runner::Mode { fn from(m: ModeArg) -> Self { match m { ModeArg::Cull => runner::Mode::Cull, ModeArg::Narrative => runner::Mode::Narrative } } }
impl From<SlotArg> for Slot { fn from(s: SlotArg) -> Self { match s { SlotArg::Workhorse => Slot::Workhorse, SlotArg::Flagship => Slot::Flagship } } }
impl From<ByokArg> for Provider { fn from(b: ByokArg) -> Self { match b { ByokArg::Gemini => Provider::Gemini, ByokArg::Anthropic => Provider::Anthropic, ByokArg::Openrouter => Provider::Openrouter } } }

#[derive(Subcommand)]
enum Cmd {
    /// What a cull would cost. Free; nothing is charged.
    Quote {
        #[arg(long)] dir: PathBuf,
        #[arg(long, value_enum, default_value = "cull")] mode: ModeArg,
        #[arg(long, value_enum, default_value = "workhorse")] slot: SlotArg,
        #[arg(long, value_enum)] byok: Option<ByokArg>,
        #[arg(long)] recursive: bool,
        #[arg(long)] json: bool,
    },
    /// Grade every photo in a folder. Charges the wallet, never above --max-spend.
    Run {
        #[arg(long)] dir: PathBuf,
        /// Spending limit for this run, in dollars. Required.
        #[arg(long)] max_spend: String,
        #[arg(long, value_enum, default_value = "cull")] mode: ModeArg,
        #[arg(long, value_enum, default_value = "workhorse")] slot: SlotArg,
        #[arg(long, value_enum)] byok: Option<ByokArg>,
        /// If your own key is rate-limited, finish on Decisively's AI and charge the difference.
        #[arg(long)] auto_fallback: bool,
        #[arg(long)] recursive: bool,
        /// Also write 4×4 contact sheets of the shoot to this folder.
        #[arg(long)] sheets: Option<PathBuf>,
        #[arg(long)] json: bool,
    },
    /// Shortlist contest frames from an archive; with --approved, write the entry.
    ContestPack {
        #[arg(long)] brief: Option<PathBuf>,
        #[arg(long)] archive: Option<PathBuf>,
        #[arg(long)] out: PathBuf,
        /// Spending limit for the jury fee, in dollars. Required unless --approved.
        #[arg(long)] max_spend: Option<String>,
        /// How many frames to shortlist.
        #[arg(long)] count: Option<u64>,
        /// The photographer approved the shortlist. Writes the JPEGs and submission.json.
        #[arg(long)] approved: bool,
        /// Shortlist ranks to enter, e.g. 1,3,4. Default: all of them.
        #[arg(long, value_delimiter = ',')] pick: Vec<u64>,
        /// The entry's title, as the photographer wants it shown.
        #[arg(long)] title: Option<String>,
        /// The photographer's caption for the entry.
        #[arg(long)] caption: Option<String>,
        #[arg(long)] json: bool,
    },
    /// Your wallet balance.
    Wallet { #[arg(long)] json: bool },
    /// Run the MCP server on stdin/stdout.
    Mcp,
}

fn progress(msg: &str) { eprintln!("firstcut: {msg}"); }

fn print(json: bool, v: &Value, human: impl FnOnce(&Value) -> String) {
    if json { println!("{}", serde_json::to_string(v).unwrap_or_default()); } else { println!("{}", human(v)); }
}

fn human_run(v: &Value) -> String {
    let c = &v["counts"];
    let mut s = format!("{} Strong, {} Mid, {} Weak", c["Strong"], c["Mid"], c["Weak"]);
    if c["failed"].as_u64().unwrap_or(0) > 0 { s += &format!(", {} not graded", c["failed"]); }
    s += &format!("\nCost {}", usd(v["cost_cents"].as_u64().unwrap_or(0)));
    if let Some(f) = v["results_file"].as_str() { s += &format!("\nResults: {f}"); }
    for p in v["photos"].as_array().into_iter().flatten().take(10) {
        s += &format!("\n  {:<6} {:>5}  {}", p["grade"].as_str().unwrap_or("-"), p["score"], p["path"].as_str().unwrap_or(""));
    }
    s
}

fn human_shortlist(v: &Value) -> String {
    let mut s = String::new();
    for f in v["frames"].as_array().into_iter().flatten() {
        s += &format!("{:>2}. {:>5}  {}\n", f["rank"], f["score"], f["path"].as_str().unwrap_or(""));
        if let Some(n) = f["note"].as_str() { s += &format!("      {n}\n"); }
        for i in f["issues"].as_array().into_iter().flatten() { s += &format!("      ! {}\n", i.as_str().unwrap_or("")); }
    }
    match v["status"].as_str() {
        Some("packaged") => s + &format!("Entry written to {}", v["out"].as_str().unwrap_or("")),
        _ => s + "Nothing has been entered. Rerun with --approved once the photographer has chosen.",
    }
}

async fn dispatch(cmd: Cmd) -> Result<(bool, Value, fn(&Value) -> String), FcError> {
    Ok(match cmd {
        Cmd::Quote { dir, mode, slot, byok, recursive, json } => {
            let v = runner::quote(&Api::new(None), &dir, mode.into(), slot.into(), byok.is_some(), recursive).await?;
            (json, v, |v| format!("{} photos: {}", v["photos"], v["cost"].as_str().unwrap_or("")))
        }
        Cmd::Run { dir, max_spend, mode, slot, byok, auto_fallback, recursive, sheets, json } => {
            let max = parse_usd(&max_spend)?;
            let opts = runner::RunOpts { dir, mode: mode.into(), slot: slot.into(), byok: byok.map(Into::into),
                max_spend_cents: max, auto_fallback, recursive, sheets_dir: sheets };
            (json, runner::run(&auth::api().await?, opts, &progress).await?, human_run)
        }
        Cmd::ContestPack { brief, archive, out, max_spend, count, approved, pick, title, caption, json } => {
            if approved {
                let a = contest::Approval { title: title.as_deref(), caption: caption.as_deref() };
                (json, contest::package(&out, true, Some(&pick), a)?, human_shortlist)
            } else {
                let brief = brief.ok_or_else(|| FcError::invalid("--brief is required (download one from decisively.studio/contests/)"))?;
                let archive = archive.ok_or_else(|| FcError::invalid("--archive is required"))?;
                let max = parse_usd(&max_spend.ok_or_else(|| FcError::invalid("--max-spend is required"))?)?;
                let text = std::fs::read_to_string(&brief).map_err(|_| FcError::invalid(format!("Can't read {}", brief.display())))?;
                let brief: Value = serde_json::from_str(&text).map_err(|_| FcError::invalid("The brief isn't valid JSON"))?;
                let v = contest::shortlist(&auth::api().await?, contest::ShortlistOpts {
                    brief, archive, out, max_spend_cents: max, count, catalog: None }, &progress).await?;
                (json, v, human_shortlist)
            }
        }
        Cmd::Wallet { json } => (json, runner::wallet(&auth::api().await?).await?, |v| v["balance"].as_str().unwrap_or("").to_string()),
        Cmd::Mcp => unreachable!(),
    })
}

/// The `firstcut` binary's whole life; returns the exit code.
pub fn main() -> i32 {
    let cli = match Cli::try_parse() {
        Ok(c) => c,
        Err(e) => { let _ = e.print(); return if e.use_stderr() { 2 } else { 0 }; }
    };
    let rt = tokio::runtime::Builder::new_multi_thread().enable_all().build().expect("runtime");
    if matches!(cli.cmd, Cmd::Mcp) {
        rt.block_on(mcp::serve_stdio());
        return 0;
    }
    let json = match &cli.cmd {
        Cmd::Quote { json, .. } | Cmd::Run { json, .. } | Cmd::ContestPack { json, .. } | Cmd::Wallet { json } => *json,
        Cmd::Mcp => false,
    };
    match rt.block_on(dispatch(cli.cmd)) {
        Ok((json, v, human)) => { print(json, &v, human); 0 }
        Err(e) => {
            if json { println!("{}", e.to_json()); }
            eprintln!("firstcut: {}", e.message);
            e.exit_code()
        }
    }
}
