//! Which hardware the local engine will grade on. Asks the engine's
//! `runtime_config.py` (CUDA → DirectML → CoreML → ROCm → CPU) without
//! loading a model. Never panics: if the probe can't run, the answer is
//! "CPU", flagged `206_CPU_FALLBACK_ACTIVE`, and grading still works.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

pub const CPU_FALLBACK: &str = "206_CPU_FALLBACK_ACTIVE";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RuntimeStatus {
    pub selected: String,
    #[serde(default)]
    pub providers: Vec<String>,
    pub cpu_fallback: bool,
    #[serde(default)]
    pub code: Option<String>,
    #[serde(default)]
    pub reason: Option<String>,
}

impl RuntimeStatus {
    pub fn cpu(reason: impl Into<String>) -> Self {
        RuntimeStatus {
            selected: "CPUExecutionProvider".into(),
            providers: vec!["CPUExecutionProvider".into()],
            cpu_fallback: true,
            code: Some(CPU_FALLBACK.into()),
            reason: Some(reason.into()),
        }
    }

    /// Parse the probe's stdout; anything unexpected is a CPU fallback.
    pub fn from_probe_output(stdout: &str) -> Self {
        let line = stdout.lines().rev().find(|l| l.trim_start().starts_with('{')).unwrap_or("");
        match serde_json::from_str::<RuntimeStatus>(line) {
            Ok(mut s) => {
                if s.cpu_fallback && s.code.is_none() { s.code = Some(CPU_FALLBACK.into()); }
                s
            }
            Err(_) => RuntimeStatus::cpu("the engine's hardware check gave no answer"),
        }
    }
}

/// How to run the probe: the frozen engine (`<engine> runtime_config.py`,
/// dispatched by local_launcher) or, from source, the venv's Python.
pub enum Engine<'a> { Frozen(&'a Path), Source(&'a Path) }

fn command(engine: &Engine) -> Command {
    let mut cmd = match engine {
        Engine::Frozen(exe) => {
            let mut c = Command::new(exe);
            c.arg("runtime_config.py");
            if let Some(d) = exe.parent() { c.current_dir(d); }
            c
        }
        Engine::Source(root) => {
            let py: PathBuf = if cfg!(windows) { root.join("venv/Scripts/python.exe") } else { root.join("venv/bin/python") };
            let mut c = Command::new(if py.exists() { py } else { PathBuf::from("python") });
            c.arg(root.join("src/runtime_config.py")).current_dir(root);
            c
        }
    };
    cmd.arg("--json");
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    cmd
}

pub fn probe(engine: Engine, timeout: Duration) -> RuntimeStatus {
    let child = command(&engine)
        .stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::null())
        .spawn();
    let mut child = match child {
        Ok(c) => c,
        Err(e) => return RuntimeStatus::cpu(format!("couldn't start the hardware check: {e}")),
    };
    let deadline = Instant::now() + timeout;
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if Instant::now() < deadline => std::thread::sleep(Duration::from_millis(100)),
            _ => {
                let _ = child.kill();
                return RuntimeStatus::cpu("the hardware check timed out");
            }
        }
    }
    let mut out = String::new();
    if let Some(mut s) = child.stdout.take() {
        use std::io::Read;
        let _ = s.read_to_string(&mut out);
    }
    RuntimeStatus::from_probe_output(&out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_a_gpu_answer() {
        let s = RuntimeStatus::from_probe_output(
            "noise\n{\"providers\":[\"DmlExecutionProvider\",\"CPUExecutionProvider\"],\"selected\":\"DmlExecutionProvider\",\"cpu_fallback\":false,\"code\":null,\"reason\":null}\n");
        assert_eq!(s.selected, "DmlExecutionProvider");
        assert!(!s.cpu_fallback);
    }

    #[test]
    fn garbage_or_nothing_means_cpu_not_a_panic() {
        for out in ["", "Traceback (most recent call last):", "{not json"] {
            let s = RuntimeStatus::from_probe_output(out);
            assert!(s.cpu_fallback);
            assert_eq!(s.code.as_deref(), Some(CPU_FALLBACK));
        }
    }

    /// The real engine script (from source) with GPUs switched off: a clean
    /// 206, not a crash. Lists ONNX Runtime providers only; loads no model.
    #[test]
    fn the_engine_reports_206_when_gpus_are_off() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        if !root.join("src/runtime_config.py").exists() { return; }
        std::env::set_var("FIRSTCUT_FORCE_CPU", "1");
        let s = probe(Engine::Source(&root), Duration::from_secs(60));
        std::env::remove_var("FIRSTCUT_FORCE_CPU");
        assert!(s.cpu_fallback);
        assert_eq!(s.code.as_deref(), Some(CPU_FALLBACK));
        assert_eq!(s.selected, "CPUExecutionProvider");
        if root.join("venv").exists() {
            assert!(s.reason.as_deref().unwrap_or("").contains("FIRSTCUT_FORCE_CPU"), "{s:?}");
        }
    }

    #[test]
    fn a_missing_engine_is_a_cpu_fallback() {
        let s = probe(Engine::Frozen(Path::new("definitely-not-here/curator-api.exe")), Duration::from_secs(5));
        assert!(s.cpu_fallback);
        assert!(s.reason.unwrap().contains("couldn't start"));
    }
}
