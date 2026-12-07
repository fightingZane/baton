use super::{Job, StreamState};
use crate::project::Member;
use serde_json::{json, Value};
use tokio::process::Command;

pub fn configure(command: &mut Command, member: &Member, job: &Job<'_>) {
    let sandbox = match member.perm.as_str() { "ro" => "read-only", "ws" => "workspace-write", _ => "danger-full-access" };
    command.arg("exec");
    let effort = format!("model_reasoning_effort={}", member.effort);
    command.args(["--json", "--ignore-user-config"]);
    #[cfg(windows)]
    {
        command.args(["-c", "windows.sandbox=\"unelevated\""]);
        if let Some(path) = std::env::var_os("PATH") {
            let directories = std::env::split_paths(&path).filter(|part| {
                !part.components().any(|section| section.as_os_str().eq_ignore_ascii_case("WindowsApps"))
            });
            if let Ok(path) = std::env::join_paths(directories) { command.env("PATH", path); }
        }
    }
    if job.model != "default" { command.args(["-m", job.model]); }
    command.args(["-c", &effort,
        "-c", "approval_policy=\"never\"", "-s", sandbox, "-C"])
        .arg(job.cwd).arg("--output-schema").arg(job.schema).arg("-o").arg(job.output);
    if let Some(session) = job.session { command.args(["resume", session]); }
    command.arg("-");
}

pub fn parse(state: &mut StreamState, data: &Value) -> Vec<(&'static str, Value)> {
    match data["type"].as_str().unwrap_or_default() {
        "thread.started" => { state.session(data.get("thread_id")); Vec::new() }
        "turn.started" => vec![("think", json!({"text":"Codex 正在分析任务"}))],
        "turn.completed" => { state.usage(&data["usage"]); Vec::new() }
        "turn.failed" => {
            state.failed = true;
            vec![("error", json!({"text":data["error"]["message"].as_str().unwrap_or("Codex 运行失败")}))]
        }
        "error" => vec![("error", json!({"text":data["message"].as_str().unwrap_or("Codex 报告错误")}))],
        "item.started" | "item.completed" => {
            let complete = data["type"] == "item.completed";
            let item = &data["item"];
            match item["type"].as_str().unwrap_or_default() {
                "reasoning" if complete => vec![("think", json!({"text":item["text"]}))],
                "agent_message" if complete => {
                    state.final_output = item["text"].as_str().map(str::to_owned);
                    vec![("msg", json!({"text":item["text"]}))]
                }
                "command_execution" if !complete => vec![("tool", json!({"name":"Bash","text":item["command"]}))],
                "file_change" if complete => vec![("tool", json!({"name":"Edit","text":item["changes"].to_string()}))],
                "mcp_tool_call" | "web_search" if !complete => vec![("tool", json!({"name":item["type"],"text":item["tool"]}))],
                _ => Vec::new(),
            }
        }
        _ => Vec::new(),
    }
}
