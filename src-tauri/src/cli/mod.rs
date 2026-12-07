mod claude;
mod codex;
mod gemini;
mod process_tree;

use crate::project::{Member, ProjectError, HANDOFF_SCHEMA};
use process_tree::ProcessTree;
use regex::Regex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, process::Stdio, sync::LazyLock, time::Duration};
use tokio::{io::{AsyncBufReadExt, AsyncWriteExt, BufReader}, process::Command, sync::watch, time};

static SECRET: LazyLock<Regex> = LazyLock::new(|| Regex::new(
    r"(?i)(?:sk-[a-z0-9_-]{10,}|gh[pousr]_[a-z0-9]{12,}|github_pat_[a-z0-9_]{12,}|aiza[a-z0-9_-]{20,}|ya29\.[a-z0-9_.-]{10,}|bearer[ \t]+[a-z0-9_.-]{10,})",
).unwrap());
static HANDOFF_VALIDATOR: LazyLock<jsonschema::Validator> = LazyLock::new(|| {
    jsonschema::validator_for(&serde_json::from_str(HANDOFF_SCHEMA).unwrap()).unwrap()
});
static CODE_FENCE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)```(?:json)?\s*(\{.*?\})\s*```").unwrap());
static CLI_VERSION: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\b(\d+)\.(\d+)\.(\d+)\b").unwrap());

pub fn redact(text: &str) -> String { SECRET.replace_all(text, "[已打码]").into_owned() }

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Provider { Claude, Codex, Gemini }

impl Provider {
    pub const ALL: [Self; 3] = [Self::Claude, Self::Codex, Self::Gemini];

    pub fn name(self) -> &'static str {
        match self { Self::Claude => "claude", Self::Codex => "codex", Self::Gemini => "gemini" }
    }

    pub fn parse(name: &str) -> Result<Self, ProjectError> {
        Self::ALL.into_iter().find(|vendor| vendor.name() == name)
            .ok_or_else(|| ProjectError::message("无法识别成员提供方"))
    }

    fn npm_package(self) -> &'static str {
        match self { Self::Claude => "@anthropic-ai/claude-code", Self::Codex => "@openai/codex", Self::Gemini => "@google/gemini-cli" }
    }

    fn tested_version(self) -> &'static str {
        match self { Self::Claude => "2.1.337", Self::Codex => "0.171.0", Self::Gemini => "0.72.0" }
    }
}

#[derive(Serialize)]
pub struct Detection {
    pub vendor: &'static str,
    pub installed: bool,
    pub version: Option<String>,
    pub logged_in: Option<bool>,
    pub detail: Option<String>,
}

pub fn command_at(program: impl AsRef<std::ffi::OsStr>) -> Command {
    let mut command = Command::new(program);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000);
    for (key, _) in std::env::vars_os() {
        let name = key.to_string_lossy().to_ascii_uppercase();
        if ["_KEY", "_TOKEN", "_SECRET"].iter().any(|suffix| name.ends_with(suffix))
            || name.starts_with("CODEX_") && name != "CODEX_HOME"
            || matches!(name.as_str(), "CLAUDECODE" | "CLAUDE_CODE_ENTRYPOINT" | "ANTHROPIC_BASE_URL" | "OPENAI_BASE_URL" | "GEMINI_API_BASE_URL")
        {
            command.env_remove(key);
        }
    }
    command
}

fn entrypoint(provider: Provider) -> Result<(PathBuf, Option<PathBuf>), ProjectError> {
    let name = provider.name();
    let path = which::which(name).map_err(|_| ProjectError::message(format!("未找到 {name} CLI，请安装并登录")))?;
    #[cfg(windows)]
    if path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("cmd") || ext.eq_ignore_ascii_case("bat")) {
        let root = dunce::canonicalize(path.parent().unwrap().join("node_modules").join(provider.npm_package()))?;
        let manifest: Value = serde_json::from_slice(&std::fs::read(root.join("package.json"))?)
            .map_err(|error| ProjectError::message(format!("无法读取 {name} npm 入口：{error}")))?;
        let bin = manifest["bin"].as_str().or_else(|| manifest["bin"][name].as_str())
            .ok_or_else(|| ProjectError::message(format!("未找到 {name} npm 入口")))?;
        let script = dunce::canonicalize(root.join(bin))?;
        if !script.starts_with(root) || !script.is_file() {
            return Err(ProjectError::message(format!("{name} npm 入口路径不合法")));
        }
        let node = which::which("node").map_err(|_| ProjectError::message("未找到 Node.js"))?;
        return Ok((node, Some(script)));
    }
    Ok((path, None))
}

fn local_command(provider: Provider) -> Result<Command, ProjectError> {
    let (path, script) = entrypoint(provider)?;
    let mut command = command_at(path);
    if let Some(script) = script { command.arg(script); }
    Ok(command)
}

async fn probe(provider: Provider, args: &[&str]) -> Result<(bool, String), ProjectError> {
    let mut command = local_command(provider)?;
    command.args(args).kill_on_drop(true);
    let result = time::timeout(Duration::from_secs(8), command.output()).await
        .map_err(|_| ProjectError::message("CLI 检测超时"))??;
    Ok((result.status.success(), format!("{}\n{}", String::from_utf8_lossy(&result.stdout), String::from_utf8_lossy(&result.stderr))))
}

pub async fn detect(provider: Provider) -> Detection {
    let vendor = provider.name();
    let mut detection = Detection { vendor, installed: entrypoint(provider).is_ok(), version: None, logged_in: None, detail: None };
    if !detection.installed {
        detection.detail = Some(format!("安装命令：npm i -g {}", provider.npm_package()));
        return detection;
    }
    let mut notes = Vec::new();
    if let Ok((true, output)) = probe(provider, &["--version"]).await {
        if let Some(version) = CLI_VERSION.find(&output) {
            detection.version = Some(version.as_str().into());
            if version.as_str() != provider.tested_version() {
                notes.push(format!("本机验收版本为 {}", provider.tested_version()));
            }
        }
    }
    if detection.version.is_none() { notes.push("版本检测失败".into()); }
    match provider {
        Provider::Claude => if let Ok((_, output)) = probe(provider, &["auth", "status", "--json"]).await {
            detection.logged_in = Some(claude::auth(output.trim()));
        },
        Provider::Codex => if let Ok((ok, output)) = probe(provider, &["login", "status"]).await {
            detection.logged_in = Some(ok && output.contains("Logged in using ChatGPT"));
        },
        Provider::Gemini => {
            let cached = gemini::oauth_cached();
            detection.logged_in = Some(cached);
            if !cached { notes.push("在终端运行 gemini 并选择 Sign in with Google".into()); }
        },
    }
    if !notes.is_empty() { detection.detail = Some(notes.join(" · ")); }
    detection
}

#[tauri::command]
pub async fn detect_clis() -> Vec<Detection> {
    let (claude, codex, gemini) = tokio::join!(detect(Provider::Claude), detect(Provider::Codex), detect(Provider::Gemini));
    vec![claude, codex, gemini]
}

pub struct Job<'a> {
    pub cwd: &'a Path,
    pub source_checkout: &'a Path,
    pub schema: &'a Path,
    pub output: &'a Path,
    pub role: &'a str,
    pub model: &'a str,
    pub session: Option<&'a str>,
}

#[derive(Default)]
pub struct StreamState {
    pub session_id: Option<String>,
    pub final_output: Option<String>,
    pub tokens: (u64, u64),
    pub failed: bool,
    pub estimated: bool,
}

impl StreamState {
    fn session(&mut self, value: Option<&Value>) {
        if let Some(id) = value.and_then(Value::as_str) { self.session_id = Some(id.into()); }
    }

    fn usage(&mut self, usage: &Value) {
        self.tokens = (
            usage["input_tokens"].as_u64().unwrap_or(0),
            usage["output_tokens"].as_u64().unwrap_or(0),
        );
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Handoff {
    pub status: String,
    pub summary: String,
    pub files: Vec<String>,
    pub handoffs: Vec<Referral>,
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Referral {
    pub to: String,
    pub kind: String,
    pub task: String,
    pub files: Vec<String>,
}

pub fn parse_handoff(text: &str) -> Option<Handoff> {
    fn parse(text: &str) -> Option<Handoff> {
        let value: Value = serde_json::from_str(text).ok()?;
        if !HANDOFF_VALIDATOR.is_valid(&value) { return None; }
        serde_json::from_value(value).ok()
    }
    parse(text).or_else(|| CODE_FENCE.captures_iter(text).last().and_then(|capture| parse(capture.get(1)?.as_str())))
}

pub enum RunStop { Cancelled, Timeout, Budget, Failed(String) }

impl From<std::io::Error> for RunStop {
    fn from(error: std::io::Error) -> Self { Self::Failed(error.to_string()) }
}

pub async fn run(
    member: &Member, job: Job<'_>, brief: &str, log: &Path, cancel: &mut watch::Receiver<bool>, deadline: time::Instant,
    budget: u64, mut emit: impl FnMut(&str, Value),
) -> Result<StreamState, RunStop> {
    if *cancel.borrow() { return Err(RunStop::Cancelled); }
    let provider = Provider::parse(&member.vendor).map_err(|_| RunStop::Failed("提供方不受支持".into()))?;
    let mut command = local_command(provider).map_err(|_| RunStop::Failed(format!("未找到 {} CLI", provider.name())))?;
    command.current_dir(job.cwd).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped()).kill_on_drop(true);
    let _policy = match provider {
        Provider::Claude => { claude::configure(&mut command, member, &job); None }
        Provider::Codex => { codex::configure(&mut command, member, &job); None }
        Provider::Gemini => Some(gemini::configure(&mut command, member, &job)?),
    };
    let mut child = command.spawn()?;
    let tree = ProcessTree::bind(&child).map_err(|error| RunStop::Failed(format!("无法建立 CLI 进程树：{error}")))?;
    let mut stdin = child.stdin.take().unwrap();
    let input = match provider {
        Provider::Claude => brief.to_owned(),
        Provider::Codex => format!("{}\n\n{}", job.role, brief),
        Provider::Gemini => format!("{}\n\n{}\n\n最终只输出符合这个结构的 JSON：\n{HANDOFF_SCHEMA}", job.role, brief),
    };
    let input_chars = input.chars().count() as u64;
    let input_task = tokio::spawn(async move { stdin.write_all(input.as_bytes()).await });
    let mut stdout = BufReader::new(child.stdout.take().unwrap()).lines();
    let mut stderr = BufReader::new(child.stderr.take().unwrap()).lines();
    let mut log = std::fs::OpenOptions::new().append(true).create(true).open(log)?;
    let mut state = StreamState::default();
    let mut stdout_open = true;
    let mut stderr_open = true;
    let mut last_error = None;
    let mut output_chars = 0u64;
    use std::io::Write;
    while stdout_open || stderr_open {
        tokio::select! {
            biased;
            _ = cancel.changed() => { tree.terminate(); let _ = child.kill().await; return Err(RunStop::Cancelled); }
            _ = time::sleep_until(deadline) => { tree.terminate(); let _ = child.kill().await; return Err(RunStop::Timeout); }
            line = stdout.next_line(), if stdout_open => {
                if let Some(line) = line? {
                    let line = redact(&line);
                    output_chars = output_chars.saturating_add(line.chars().count() as u64);
                    if let Ok(data) = serde_json::from_str::<Value>(&line) {
                        writeln!(log, "{}", json!({"stream":"stdout","data":data}))?;
                        let events = match provider {
                            Provider::Claude => claude::parse(&mut state, &data),
                            Provider::Codex => codex::parse(&mut state, &data),
                            Provider::Gemini => gemini::parse(&mut state, &data),
                        };
                        for (kind, payload) in events {
                            if kind == "error" { last_error = payload["text"].as_str().map(str::to_owned); }
                            emit(kind, payload);
                        }
                    } else {
                        writeln!(log, "{}", json!({"stream":"stdout","text":line}))?;
                    }
                    let spent = state.tokens.0.saturating_add(state.tokens.1);
                    if (if spent == 0 { (input_chars + output_chars).div_ceil(3) } else { spent }) > budget {
                        tree.terminate();
                        let _ = child.kill().await;
                        return Err(RunStop::Budget);
                    }
                } else { stdout_open = false; }
            }
            line = stderr.next_line(), if stderr_open => {
                if let Some(line) = line? {
                    let line = redact(&line);
                    if !line.trim().is_empty() { last_error = Some(line.clone()); }
                    writeln!(log, "{}", json!({"stream":"stderr","text":line}))?;
                } else { stderr_open = false; }
            }
        }
    }
    let status = tokio::select! {
        biased;
        _ = cancel.changed() => { tree.terminate(); let _ = child.kill().await; return Err(RunStop::Cancelled); }
        _ = time::sleep_until(deadline) => { tree.terminate(); let _ = child.kill().await; return Err(RunStop::Timeout); }
        status = child.wait() => status?,
    };
    input_task.abort();
    if !status.success() || state.failed {
        return Err(RunStop::Failed(last_error.unwrap_or_else(|| format!("{} 退出：{status}", provider.name()))));
    }
    if provider == Provider::Codex {
        if let Ok(text) = std::fs::read_to_string(job.output) {
            if !text.trim().is_empty() { state.final_output = Some(redact(&text)); }
        }
    }
    if state.tokens == (0, 0) {
        state.tokens = (input_chars.div_ceil(3), output_chars.div_ceil(3));
        state.estimated = true;
    }
    Ok(state)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_handoff_and_recovers_last_fenced_block() {
        let answer = r#"{"status":"done","summary":"完成","files":["README.md"],"handoffs":[]}"#;
        assert_eq!(parse_handoff(answer).unwrap().summary, "完成");
        assert!(parse_handoff(&format!("message\n```json\n{answer}\n```")).is_some());
        assert!(parse_handoff(r#"{"status":"wrong","summary":"broken","files":[],"handoffs":[]}"#).is_none());
    }

    #[test]
    fn secrets_are_redacted_before_persistence() {
        assert_eq!(redact("token: ghp_123456789ab123456789"), "token: [已打码]");
    }
}
