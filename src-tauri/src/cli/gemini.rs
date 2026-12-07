use super::{Job, StreamState};
use crate::project::Member;
use serde_json::{json, Value};
use std::{io::{self, Write}, path::PathBuf};
use tempfile::NamedTempFile;
use tokio::process::Command;

const TOOLS: &[(&str, &[&str])] = &[
    ("Read", &["read_file", "read_many_files", "list_directory"]),
    ("Grep", &["grep_search"]),
    ("Glob", &["glob"]),
    ("Edit", &["replace"]),
    ("Write", &["write_file"]),
    ("Bash", &["run_shell_command"]),
    ("WebSearch", &["google_web_search"]),
    ("WebFetch", &["web_fetch"]),
    ("MCP", &["mcp_*"]),
];

pub fn oauth_cached() -> bool {
    std::env::var_os("GEMINI_CLI_HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .or_else(|| std::env::var_os("HOME"))
        .map(PathBuf::from)
        .is_some_and(|home| {
            let storage = home.join(".gemini");
            storage.join("oauth_creds.json").is_file() || storage.join("gemini-credentials.json").is_file()
        })
}

fn rule(file: &mut NamedTempFile, name: &str, action: &str, priority: u32, prefix: Option<&str>) -> io::Result<()> {
    writeln!(file, "[[rule]]\ntoolName = {name:?}\ndecision = {action:?}\npriority = {priority}")?;
    if let Some(prefix) = prefix {
        writeln!(file, "commandPrefix = {}", json!(prefix))?;
    }
    writeln!(file)
}

pub fn configure(command: &mut Command, member: &Member, job: &Job<'_>) -> io::Result<NamedTempFile> {
    let approval = match member.perm.as_str() { "ro" => "plan", "ws" => "auto_edit", _ => "yolo" };
    let mut policy = tempfile::Builder::new().prefix("gemini-policy-").suffix(".toml")
        .tempfile_in(job.schema.parent().expect("schema has a parent"))?;
    rule(&mut policy, "*", "deny", 900, None)?;
    rule(&mut policy, "exit_plan_mode", "allow", 925, None)?;
    for (configured, tools) in TOOLS {
        if !member.tools.iter().any(|tool| tool == configured) { continue; }
        if member.perm == "ro" && matches!(*configured, "Edit" | "Write" | "Bash") { continue; }
        for tool in *tools {
            if *configured == "Bash" && !member.cmds.is_empty() {
                for prefix in &member.cmds { rule(&mut policy, tool, "allow", 930, Some(prefix))?; }
            } else {
                rule(&mut policy, tool, "allow", 930, None)?;
            }
        }
    }
    policy.flush()?;
    command.args(["--output-format", "stream-json", "--approval-mode", approval, "--prompt", ""])
        .arg("--policy").arg(dunce::simplified(policy.path()))
        .env_remove("GOOGLE_APPLICATION_CREDENTIALS").env_remove("GOOGLE_GENAI_USE_VERTEXAI");
    if member.perm == "ws" { command.arg("--sandbox"); }
    if job.model != "default" { command.args(["--model", job.model]); }
    if let Some(session) = job.session { command.args(["--resume", session]); }
    Ok(policy)
}

pub fn parse(state: &mut StreamState, data: &Value) -> Vec<(&'static str, Value)> {
    match data["type"].as_str().unwrap_or_default() {
        "init" => {
            state.session(data.get("session_id"));
            vec![("think", json!({"text":"Gemini 已启动","model":data["model"]}))]
        }
        "message" if data["role"] == "assistant" => {
            let text = data["content"].as_str().unwrap_or_default();
            if data["delta"] == true {
                state.final_output.get_or_insert_with(String::new).push_str(text);
            } else {
                state.final_output = Some(text.into());
            }
            if text.is_empty() { Vec::new() } else { vec![("msg", json!({"text":text}))] }
        }
        "tool_use" => vec![("tool", json!({"name":data["tool_name"],"text":data["parameters"].to_string()}))],
        "error" => vec![("error", json!({"text":data["message"].as_str().unwrap_or("Gemini CLI 报告错误")}))],
        "result" => {
            state.usage(&data["stats"]);
            if data["status"] == "error" {
                state.failed = true;
                return vec![("error", json!({"text":data["error"]["message"].as_str().unwrap_or("Gemini CLI 执行失败")}))];
            }
            Vec::new()
        }
        _ => Vec::new(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn assembles_stream_chunks_and_reads_session_and_usage() {
        let mut state = StreamState::default();
        parse(&mut state, &json!({"type":"init","session_id":"session1","model":"default"}));
        let first = json!({"type":"message","role":"assistant","delta":true,"content":"{\"status\":\"done\","});
        let second = json!({"type":"message","role":"assistant","delta":true,"content":"\"summary\":\"OK\",\"files\":[],\"handoffs\":[]}"});
        parse(&mut state, &first);
        parse(&mut state, &second);
        parse(&mut state, &json!({"type":"result","status":"success","stats":{"input_tokens":120,"output_tokens":23}}));
        assert_eq!(state.session_id.as_deref(), Some("session1"));
        assert_eq!(state.tokens, (120, 23));
        let handoff = super::super::parse_handoff(state.final_output.as_deref().unwrap()).unwrap();
        assert_eq!(handoff.summary, "OK");
    }
}
