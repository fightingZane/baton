use crate::{
    cli::{self, Handoff, Job, RunStop}, git,
    project::{self, Member, ProjectError, Registry, HANDOFF_SCHEMA},
    scheduler::{Engine, Inputs, Slots}, scope, store::{self, Task},
};
use serde_json::json;
use std::{collections::HashMap, fs, path::{Path, PathBuf}, sync::{Arc, Mutex}};
use tauri::{AppHandle, Manager, State};
use tokio::{sync::{oneshot, watch}, time::Instant};

pub struct Runtime {
    root: PathBuf,
    active: Mutex<HashMap<String, (String, watch::Sender<bool>)>>,
    pub(crate) waiting: Mutex<HashMap<String, (String, oneshot::Sender<bool>)>>,
    pub(crate) slots: Arc<Slots>,
}

impl Runtime {
    pub fn new(root: PathBuf, max: usize) -> Self {
        Self { root, active: Mutex::new(HashMap::new()), waiting: Mutex::new(HashMap::new()), slots: Slots::new(max) }
    }
}

fn task_dir(project: &project::Project, task: &str) -> PathBuf {
    Path::new(&project.path).join(".baton").join("tasks").join(task)
}

#[tauri::command]
pub fn start_task(project_id: String, brief: String, app: AppHandle, runtime: State<'_, Runtime>, registry: State<'_, Registry>) -> Result<Task, ProjectError> {
    let brief = cli::redact(brief.trim());
    if brief.is_empty() || brief.chars().count() > 16000 {
        return Err(ProjectError::message("任务须包含 1 至 16000 字"));
    }
    let project = project::project_by_id(&*registry.connection()?, &project_id)?;
    let team = project::runtime_team(&project)?;
    for member in &team.members { scope::validate(member)?; }
    let mut active = runtime.active.lock().map_err(|_| ProjectError::message("任务运行状态不可用"))?;
    if active.values().any(|(running_project, _)| running_project == &project_id) {
        return Err(ProjectError::message("该项目已有任务在运行"));
    }
    let id = uuid::Uuid::new_v4().to_string();
    let branch = format!("baton/{}", &id[..12]);
    let target = git::current_branch(Path::new(&project.path))?;
    let task = Task { id: id.clone(), project_id: project_id.clone(), title: brief.chars().take(32).collect(),
        brief, branch: Some(branch), status: "queued".into(), started_at: store::now(), ended_at: None };
    store::insert_task(&registry, &task)?;
    store::save_base(&registry, &task.id, &target)?;
    let (send, _) = watch::channel(false);
    active.insert(id.clone(), (project_id, send.clone()));
    let task_to_run = task.clone();
    let worktrees = runtime.root.join("worktrees");
    tauri::async_runtime::spawn(async move {
        run_task(app, project, task_to_run, team, worktrees, send).await;
    });
    Ok(task)
}

#[tauri::command]
pub fn stop_task(task_id: String, runtime: State<'_, Runtime>) -> Result<(), ProjectError> {
    let active = runtime.active.lock().map_err(|_| ProjectError::message("任务运行状态不可用"))?;
    if let Some((_, stop)) = active.get(&task_id) { stop.send_replace(true); }
    Ok(())
}

#[tauri::command]
pub fn answer_limit(task_id: String, request_id: String, proceed: bool, runtime: State<'_, Runtime>) -> Result<(), ProjectError> {
    let mut waiting = runtime.waiting.lock().map_err(|_| ProjectError::message("确认请求不可用"))?;
    if waiting.get(&request_id).is_some_and(|(task, _)| task == &task_id) {
        if let Some((_, reply)) = waiting.remove(&request_id) { let _ = reply.send(proceed); }
        return Ok(());
    }
    Err(ProjectError::message("确认请求已结束"))
}

#[tauri::command]
pub fn get_concurrency(runtime: State<'_, Runtime>) -> usize { runtime.slots.max() }

#[tauri::command]
pub fn set_concurrency(value: usize, runtime: State<'_, Runtime>, registry: State<'_, Registry>) -> Result<(), ProjectError> {
    if !(1..=16).contains(&value) { return Err(ProjectError::message("并发上限须在 1 至 16 之间")); }
    store::set_concurrency(&registry, value)?;
    runtime.slots.resize(value);
    Ok(())
}

#[tauri::command]
pub fn get_diff(task_id: String, registry: State<'_, Registry>) -> Result<String, ProjectError> {
    let task = store::get_task(&registry, &task_id)?;
    let project = project::project_by_id(&*registry.connection()?, &task.project_id)?;
    let patch = task_dir(&project, &task_id).join("changes.diff");
    Ok(if patch.is_file() { fs::read_to_string(patch)? } else { String::new() })
}

#[tauri::command]
pub fn merge_task(task_id: String, confirmed: bool, runtime: State<'_, Runtime>, registry: State<'_, Registry>, app: AppHandle) -> Result<String, ProjectError> {
    let task = store::get_task(&registry, &task_id)?;
    if task.status != "done" { return Err(ProjectError::message("仅能合并已完成的任务")); }
    let project = project::project_by_id(&*registry.connection()?, &task.project_id)?;
    if !confirmed {
        let guard = project::runtime_team(&project)?.guard;
        let message = if guard.confirm_merge { "项目护栏要求确认合并" } else { "请先确认本次合并" };
        return Err(ProjectError::message(message));
    }
    let target = store::base(&registry, &task.id)?;
    let active = runtime.active.lock().map_err(|_| ProjectError::message("任务运行状态不可用"))?;
    if active.values().any(|(project, _)| project == &task.project_id) {
        return Err(ProjectError::message("请等当前项目任务结束后再合并"));
    }
    if !store::merged(&registry, &task.id)? {
        let branch = task.branch.as_deref().ok_or_else(|| ProjectError::message("任务缺少 Git 分支"))?;
        git::merge(Path::new(&project.path), &target, branch)?;
        store::record_merge(&registry, &task.id)?;
        store::event(&app, &task.id, None, "merge", json!({"text":format!("已合并到 {target}"),"branch":target}))?;
    }
    Ok(target)
}

async fn run_task(app: AppHandle, project: project::Project, task: Task, team: project::Team, worktrees: PathBuf,
                  cancel: watch::Sender<bool>) {
    let result = run(&app, &project, &task, team, worktrees, cancel).await;
    let registry = app.state::<Registry>();
    let (status, message) = match result {
        Ok(handoff) if handoff.status == "done" => ("done", handoff.summary),
        Ok(handoff) => ("failed", handoff.summary),
        Err(RunStop::Cancelled) => ("stopped", "任务已停止".into()),
        Err(RunStop::Timeout) => ("stopped", "任务达到时长上限".into()),
        Err(RunStop::Budget) => ("stopped", "任务达到成员预算上限".into()),
        Err(RunStop::Failed(message)) => ("failed", message),
    };
    let _ = store::set_status(&registry, &task.id, status);
    let kind = if status == "done" { "done" } else { "error" };
    let _ = store::event(&app, &task.id, None, kind, json!({"text": message, "status": status, "branch": task.branch}));
    if let Ok(mut active) = app.state::<Runtime>().active.lock() { active.remove(&task.id); }
}

pub(crate) fn task_error(error: ProjectError) -> RunStop {
    RunStop::Failed(serde_json::to_value(error).ok().and_then(|value| value["message"].as_str().map(str::to_owned))
        .unwrap_or_else(|| "任务失败".into()))
}

async fn run(app: &AppHandle, project: &project::Project, task: &Task, team: project::Team, worktrees: PathBuf,
             cancel: watch::Sender<bool>) -> Result<Handoff, RunStop> {
    let registry = app.state::<Registry>();
    store::set_status(&registry, &task.id, "running").map_err(task_error)?;
    store::event(app, &task.id, None, "user", json!({"text":task.brief})).map_err(task_error)?;
    if *cancel.borrow() { return Err(RunStop::Cancelled); }
    let dir = task_dir(project, &task.id);
    project::regular_path(dir.parent().unwrap(), true).map_err(task_error)?;
    fs::create_dir_all(dir.parent().unwrap())?;
    fs::create_dir(&dir)?;
    fs::write(dir.join("brief.md"), &task.brief)?;
    fs::write(dir.join("handoff.schema.json"), HANDOFF_SCHEMA)?;
    let source_checkout = git::root(Path::new(&project.path)).map_err(task_error)?;
    let master = git::create(Path::new(&project.path), worktrees.join(&task.id), task.branch.clone().unwrap()).map_err(task_error)?;
    let result = Engine::new(Inputs { app: app.clone(), task: task.clone(), team, master: master.clone(),
        source_checkout, dir: dir.clone(), worktrees, cancel }).run().await;
    let patch = git::git(&master.checkout, ["diff", "--no-ext-diff", &master.base, "HEAD"]).map_err(task_error)?;
    fs::write(dir.join("changes.diff"), cli::redact(&patch))?;
    result
}

pub(crate) async fn run_member(app: &AppHandle, task: &Task, member: &Member, role: &str, cwd: &Path, source_checkout: &Path, dir: &Path, run_id: &str,
                    brief: &str, session: Option<&str>, cancel: &mut watch::Receiver<bool>, deadline: Instant) -> Result<(Handoff, Option<String>), RunStop> {
    let registry = app.state::<Registry>();
    fs::write(dir.join(format!("{run_id}.brief.md")), brief)?;
    let log = dir.join(format!("{run_id}.log.jsonl"));
    let schema = dir.join("handoff.schema.json");
    let output = tempfile::NamedTempFile::new_in(dir)?.into_temp_path();
    let mut last_session = session.map(str::to_owned);
    let mut usage = (0u64, 0u64);
    let mut estimated = false;
    let mut input = brief.to_owned();
    let context = |kind: &str, mut payload: serde_json::Value| {
        payload["member"] = json!(member.id);
        payload["vendor"] = json!(member.vendor);
        let _ = store::event(app, &task.id, Some(run_id), kind, payload);
    };
    context("think", json!({"text":"正在启动本机 CLI…","started":true,"model":member.model}));
    let mut result = Err(RunStop::Failed("CLI 未输出合法交接 JSON".into()));
    for _attempt in 0..2 {
        fs::write(&output, [])?;
        let job = Job { cwd, source_checkout, schema: &schema, output: &output, role, model: &member.model, session: last_session.as_deref() };
        let budget = u64::from(member.limits.budget_k) * 1000;
        match cli::run(member, job, &input, &log, cancel, deadline, budget.saturating_sub(usage.0 + usage.1), context).await {
            Ok(state) => {
                last_session = state.session_id.or(last_session);
                usage.0 += state.tokens.0;
                usage.1 += state.tokens.1;
                estimated |= state.estimated;
                if let Some(handoff) = state.final_output.as_deref().and_then(cli::parse_handoff) {
                    fs::write(dir.join(format!("{run_id}.result.json")), json!(&handoff).to_string())?;
                    result = Ok(handoff);
                    break;
                }
                if last_session.is_none() { break; }
                input = "请只输出交接 JSON，符合给定的 handoff.schema.json。".into();
            }
            Err(error) => { result = Err(error); break; }
        }
    }
    let status = match &result {
        Ok(handoff) => handoff.status.as_str(),
        Err(RunStop::Cancelled | RunStop::Timeout | RunStop::Budget) => "stopped",
        Err(RunStop::Failed(_)) => "failed",
    };
    store::finish_run(&registry, run_id, status, last_session.as_deref(), usage).map_err(task_error)?;
    context("usage", json!({"input":usage.0,"output":usage.1,"estimate":estimated,"runStatus":status}));
    result.map(|handoff| (handoff, last_session))
}

