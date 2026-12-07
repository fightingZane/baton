use super::{Job, StreamState};
use crate::project::{Member, HANDOFF_SCHEMA};
use serde_json::{json, Value};
use std::path::Path;
use tokio::process::Command;

fn source_write_rule(path: &Path) -> String {
    let path = path.to_string_lossy().replace('\\', "/");
    let posix = match path.split_once(':') {
        Some((drive, rest)) if drive.len() == 1 => format!("{}{rest}", drive.to_ascii_lowercase()),
        _ => path.trim_start_matches('/').to_owned(),
    };
    let mut pattern = String::new();
    for character in posix.trim_end_matches('/').chars() {
        if matches!(character, '*' | '?' | '[' | ']') { pattern.push('\\'); }
        pattern.push(character);
    }
    format!("Edit(//{pattern}/**)")
}

pub fn configure(command: &mut Command, member: &Member, job: &Job<'_>) {
    let permission = match member.perm.as_str() { "ro" => "plan", "ws" => "acceptEdits", _ => "bypassPermissions" };
    let builtins = member.tools.iter().filter(|tool| tool.as_str() != "MCP").cloned().collect::<Vec<_>>();
    let mut approved = builtins.clone();
    if approved.iter().any(|tool| tool == "Bash") && !member.cmds.is_empty() {
        approved.retain(|tool| tool != "Bash");
        approved.extend(member.cmds.iter().filter(|prefix| {
            !prefix.contains(['(', ')', '*', '\n', '\r'])
        }).map(|prefix| format!("Bash({prefix}:*)")));
    }
    command.args(["-p", "--output-format", "stream-json", "--verbose"]);
    if job.model != "default" { command.args(["--model", job.model]); }
    command.args([
        "--effort", &member.effort, "--permission-mode", permission, "--tools", &builtins.join(","),
        "--append-system-prompt", job.role, "--json-schema", HANDOFF_SCHEMA]);
    let settings = json!({"permissions":{"deny":[source_write_rule(job.source_checkout)]}});
    command.args(["--settings", &settings.to_string()]);
    if !approved.is_empty() { command.args(["--allowedTools", &approved.join(",")]); }
    if !member.tools.iter().any(|tool| tool == "MCP") {
        command.args(["--strict-mcp-config", "--mcp-config", r#"{"mcpServers":{}}"#]);
    }
    if let Some(session) = job.session { command.args(["--resume", session]); }
}

pub fn parse(state: &mut StreamState, data: &Value) -> Vec<(&'static str, Value)> {
    state.session(data.get("session_id"));
    let kind = data["type"].as_str().unwrap_or_default();
    match kind {
        "system" if data["subtype"] == "init" => vec![("think", json!({"text":"Claude 已启动"}))],
        "assistant" => data["message"]["content"].as_array().into_iter().flatten().filter_map(|item| {
            match item["type"].as_str()? {
                "text" => item["text"].as_str().map(|text| ("msg", json!({"text":text}))),
                "thinking" | "redacted_thinking" => Some(("think", json!({"text":"正在分析任务"}))),
                "tool_use" => Some(("tool", json!({"name":item["name"],"text":item["input"].to_string()}))),
                _ => None,
            }
        }).collect(),
        "result" => {
            state.usage(&data["usage"]);
            if let Some(output) = data.get("structured_output") { state.final_output = Some(output.to_string()); }
            if data["is_error"] == true {
                state.failed = true;
                let detail = data["result"].as_str().map(str::to_owned).unwrap_or_else(|| data["errors"].to_string());
                return vec![("error", json!({"text":detail}))];
            }
            if state.final_output.is_none() {
                state.final_output = data["result"].as_str().map(str::to_owned);
            }
            Vec::new()
        }
        _ => Vec::new(),
    }
}

pub fn auth(output: &str) -> bool {
    serde_json::from_str::<Value>(output).ok().is_some_and(|data| {
        data["loggedIn"] == true && data["apiProvider"] == "firstParty"
            && matches!(data["authMethod"].as_str(), Some("oauth_token" | "claude.ai" | "oauth" | "claudeAi"))
    })
}

