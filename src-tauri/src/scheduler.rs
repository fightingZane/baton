use crate::{
    cli::{self, Handoff, Referral, RunStop}, git::{self, Worktree},
    orchestrator::{run_member, task_error, Runtime}, project::{Member, Registry, Team},
    scope, store::{self, Task},
};
use serde_json::json;
use std::{collections::{HashMap, HashSet}, future::Future, path::PathBuf, pin::Pin, sync::{Arc, Mutex, atomic::{AtomicUsize, Ordering}}, time::Duration};
use tauri::{AppHandle, Manager};
use tokio::{sync::{Mutex as AsyncMutex, oneshot, watch}, time::{self, Instant}};

pub struct Slots {
    max: AtomicUsize,
    live: Mutex<HashMap<String, Slot>>,
    changes: watch::Sender<u64>,
}

struct Slot { member: Option<String>, paths: Vec<String> }

struct Lease { owner: Arc<Slots>, key: String }

impl Slots {
    pub fn new(max: usize) -> Arc<Self> {
        Arc::new(Self { max: AtomicUsize::new(max), live: Mutex::new(HashMap::new()), changes: watch::channel(0).0 })
    }
    pub fn resize(&self, max: usize) {
        self.max.store(max, Ordering::Release);
        self.changes.send_modify(|value| *value = value.wrapping_add(1));
    }
    pub fn max(&self) -> usize { self.max.load(Ordering::Acquire) }

    async fn take(self: &Arc<Self>, slot: Slot, mut cancel: watch::Receiver<bool>, deadline: Instant) -> Result<Lease, RunStop> {
        let mut changes = self.changes.subscribe();
        loop {
            if *cancel.borrow() { return Err(RunStop::Cancelled); }
            if Instant::now() >= deadline { return Err(RunStop::Timeout); }
            {
                let mut live = self.live.lock().unwrap();
                let blocked = live.len() >= self.max() || live.values().any(|active| {
                    slot.member.is_some() && slot.member == active.member ||
                    slot.paths.iter().any(|path| active.paths.iter().any(|other| intersects(path, other)))
                });
                if !blocked {
                    let key = uuid::Uuid::new_v4().to_string();
                    live.insert(key.clone(), slot);
                    return Ok(Lease { owner: self.clone(), key });
                }
            }
            tokio::select! {
                _ = cancel.changed() => return Err(RunStop::Cancelled),
                _ = time::sleep_until(deadline) => return Err(RunStop::Timeout),
                _ = changes.changed() => {}
            }
        }
    }
}

impl Drop for Lease {
    fn drop(&mut self) {
        self.owner.live.lock().unwrap().remove(&self.key);
        self.owner.changes.send_modify(|value| *value = value.wrapping_add(1));
    }
}

fn intersects(left: &str, right: &str) -> bool {
    fn contains(prefix: &str, path: &str) -> bool {
        prefix.is_empty() || path == prefix || path.strip_prefix(prefix).is_some_and(|suffix| suffix.starts_with('/'))
    }
    contains(left, right) || contains(right, left)
}

fn writable_ranges(member: &Member, worktree: bool) -> Vec<String> {
    match member.perm.as_str() {
        "ro" => Vec::new(),
        "full" => vec![String::new()],
        _ if !worktree => vec![String::new()],
        _ => member.scope.iter().map(|glob| {
            let glob = glob.replace('\\', "/").to_ascii_lowercase();
            match glob.find(['*', '?', '{', '[']) {
                Some(wildcard) => glob[..wildcard].rsplit_once('/').map_or("", |(parent, _)| parent).into(),
                None => glob,
            }
        }).collect(),
    }
}

#[derive(Default)]
struct Routes {
    total: u32,
    pairs: HashMap<(String, String), (String, u32)>,
}

enum Route { Accept, Reject, ReturnEntry, Stop }

impl Routes {
    fn decide(&mut self, team: &Team, from: &str, next: &Referral) -> Route {
        if !team.edges.iter().any(|edge| edge.from == from && edge.to == next.to && edge.kind == next.kind) {
            return Route::Reject;
        }
        let key = if from < next.to.as_str() { (from.into(), next.to.clone()) } else { (next.to.clone(), from.into()) };
        let (last, count) = self.pairs.entry(key).or_insert_with(|| (from.into(), 0));
        if from != last.as_str() {
            *count += 1;
            *last = from.into();
        }
        if *count > team.guard.ping_pong { return Route::ReturnEntry; }
        if self.total >= team.guard.max_handoffs { return Route::Stop; }
        self.total += 1;
        Route::Accept
    }
}

#[derive(Clone)]
struct Resume { id: String, tree: Worktree }

struct Reply {
    output: Handoff,
    patch: String,
    guard: String,
    log: Option<PathBuf>,
    resume: Option<Resume>,
    last_run: String,
    return_entry: bool,
}

struct Request {
    member: String,
    title: String,
    brief: String,
    parent: Option<String>,
    relation: Option<String>,
    resume: Option<Resume>,
}

pub struct Inputs {
    pub app: AppHandle,
    pub task: Task,
    pub team: Team,
    pub master: Worktree,
    pub source_checkout: PathBuf,
    pub dir: PathBuf,
    pub worktrees: PathBuf,
    pub cancel: watch::Sender<bool>,
}

pub struct Engine {
    input: Inputs,
    routes: Mutex<Routes>,
    integrate: AsyncMutex<()>,
    authorized: AsyncMutex<HashSet<String>>,
    sessions: Mutex<HashMap<String, Resume>>,
    team_slots: Arc<Slots>,
    deadline: Instant,
}

impl Engine {
    pub fn new(input: Inputs) -> Self {
        let deadline = Instant::now() + Duration::from_secs(u64::from(input.team.guard.max_minutes) * 60);
        Self { input, routes: Mutex::new(Routes::default()), integrate: AsyncMutex::new(()), authorized: AsyncMutex::new(HashSet::new()),
            sessions: Mutex::new(HashMap::new()), team_slots: Slots::new(usize::MAX), deadline }
    }

    pub async fn run(&self) -> Result<Handoff, RunStop> {
        let task = &self.input.task;
        let request = Request { member: self.input.team.entry.clone(), title: task.title.clone(), brief: task.brief.clone(),
            parent: None, relation: None, resume: None };
        self.route(request).await.map(|reply| reply.output)
    }

    fn emit(&self, run: Option<&str>, kind: &str, payload: serde_json::Value) {
        let _ = store::event(&self.input.app, &self.input.task.id, run, kind, payload);
    }

    fn route(&self, mut request: Request) -> Pin<Box<dyn Future<Output = Result<Reply, RunStop>> + Send + '_>> {
        Box::pin(async move {
            let member = self.input.team.members.iter().find(|member| member.id == request.member).unwrap();
            let mut auto_reviewed = false;
            loop {
                let mut reply = self.attempts(member, &request).await?;
                let mut referrals = std::mem::take(&mut reply.output.handoffs);
                if member.review_first && !auto_reviewed && reply.output.status == "done"
                    && !referrals.iter().any(|item| item.kind == "review")
                {
                    if let Some(edge) = self.input.team.edges.iter().find(|edge| edge.from == member.id && edge.kind == "review") {
                        referrals.insert(0, Referral { to: edge.to.clone(), kind: "review".into(),
                            task: "审查上一轮的改动并反馈。".into(), files: reply.output.files.clone() });
                    }
                }
                let mut children = Vec::new();
                for referral in referrals {
                    let route = self.routes.lock().unwrap().decide(&self.input.team, &member.id, &referral);
                    match route {
                        Route::Reject => self.emit(Some(&reply.last_run), "guard", json!({
                            "member":member.id,"text":format!("已忽略图中不存在的关系 {} → {} ({})", member.id, referral.to, referral.kind)
                        })),
                        Route::ReturnEntry => {
                            self.emit(Some(&reply.last_run), "guard", json!({"member":member.id,"text":"两人来回达到上限，结果交回入口成员"}));
                            reply.return_entry = true;
                        }
                        Route::Stop => {
                            self.emit(Some(&reply.last_run), "guard", json!({"member":member.id,"text":"达到总交接次数上限"}));
                            let _ = self.input.cancel.send(true);
                            return Err(RunStop::Cancelled);
                        }
                        Route::Accept => {
                            if referral.kind == "review" { auto_reviewed = true; }
                            let target = self.input.team.members.iter().find(|item| item.id == referral.to).unwrap();
                            let resume = if referral.kind == "rework" && target.resume {
                                self.sessions.lock().unwrap().get(&referral.to).cloned()
                            } else { None };
                            let mut files = reply.output.files.clone();
                            for file in referral.files { if !files.contains(&file) { files.push(file); } }
                            let mut brief = format!("原始任务：{}\n子任务：{}\n上游摘要：{}\n文件：{}",
                                bounded(self.input.task.brief.lines().next().unwrap_or_default(), 360), referral.task,
                                reply.output.summary, files.join("、"));
                            if member.pass == "diff" && !reply.patch.is_empty() {
                                brief.push_str("\n相关 diff：\n");
                                brief.push_str(&bounded(&reply.patch, 16000));
                            }
                            if member.pass == "full" {
                                if let Some(log) = &reply.log {
                                    if let Ok(text) = std::fs::read_to_string(log) {
                                        brief.push_str("\n上游记录：\n");
                                        brief.push_str(&text);
                                    }
                                }
                            }
                            if !reply.guard.is_empty() {
                                brief.push_str("\n上一位成员的越界建议，供参考：\n");
                                brief.push_str(&reply.guard);
                            }
                            self.emit(Some(&reply.last_run), "hand", json!({
                                "from":member.id,"to":referral.to,"relation":referral.kind,"title":referral.task,"text":referral.task
                            }));
                            children.push(Request { member: referral.to, title: referral.task, brief, parent: Some(reply.last_run.clone()),
                                relation: Some(referral.kind), resume });
                        }
                    }
                }
                if reply.return_entry || children.is_empty() { return Ok(reply); }
                // Poll boxed child futures together. A scope lease decides which writers can actually run.
                let results = futures_util::future::join_all(children.into_iter().map(|child| {
                    let id = child.member.clone();
                    async move { (id, self.route(child).await) }
                })).await;
                let mut summary = String::from("子任务已交回。根据这些结果决定下一步，完成后返回交接 JSON。\n");
                for (source, child) in results {
                    let child = match child {
                        Ok(child) => child,
                        Err(RunStop::Cancelled) => return Err(RunStop::Cancelled),
                        Err(RunStop::Timeout) => return Err(RunStop::Timeout),
                        Err(RunStop::Budget) => return Err(RunStop::Budget),
                        Err(RunStop::Failed(text)) => {
                            summary.push_str(&format!("- {source} 失败：{}\n", bounded(&text, 600)));
                            self.emit(Some(&reply.last_run), "rep", json!({"from":source,"to":member.id,"text":text}));
                            continue;
                        }
                    };
                    self.emit(Some(&child.last_run), "rep", json!({"from":source,
                        "to":if child.return_entry { &self.input.team.entry } else { &member.id },"text":child.output.summary}));
                    if child.return_entry && member.id != self.input.team.entry { return Ok(child); }
                    summary.push_str(&format!("- {source}（{}）：{}\n  文件：{}\n",
                        child.output.status, bounded(&child.output.summary, 500), child.output.files.join("、")));
                    if !child.guard.is_empty() {
                        summary.push_str("  上一位成员的越界建议，供参考：\n");
                        summary.push_str(&child.guard);
                        summary.push('\n');
                    }
                }
                request.brief = summary;
                request.resume = reply.resume;
            }
        })
    }

    async fn attempts(&self, member: &Member, request: &Request) -> Result<Reply, RunStop> {
        let mut actor = member.clone();
        let mut resume = request.resume.clone();
        for retry in 0..2 {
            match self.turn(&actor, request, resume.as_ref()).await {
                Err(reason @ (RunStop::Timeout | RunStop::Budget)) if Instant::now() < self.deadline => {
                    let why = if matches!(reason, RunStop::Budget) { "达到成员预算" } else { "达到成员时长" };
                    self.emit(request.parent.as_deref(), "guard", json!({"member":member.id,"text":why}));
                    if retry > 0 || member.limits.on_limit == "back" {
                        return self.blocked(member, request, why);
                    }
                    if member.limits.on_limit == "ask" {
                        if !self.ask(member, why).await? { return self.blocked(member, request, why); }
                        resume = None;
                    } else {
                        actor.model = match member.vendor.as_str() { "claude" => "haiku", "codex" => "gpt-5.4-mini", _ => "gemini-3-flash" }.into();
                        if actor.model == member.model { return self.blocked(member, request, why); }
                        resume = None;
                        self.emit(request.parent.as_deref(), "think", json!({"member":member.id,"text":format!("改用 {} 重试一次",actor.model)}));
                    }
                }
                other => return other,
            }
        }
        unreachable!()
    }

    fn blocked(&self, member: &Member, request: &Request, why: &str) -> Result<Reply, RunStop> {
        Ok(Reply { output: Handoff { status: "blocked".into(), summary: format!("{} {why}，已交回上级", member.name),
            files: Vec::new(), handoffs: Vec::new() }, patch: String::new(), guard: String::new(), log: None,
            resume: None, last_run: request.parent.clone().unwrap_or_default(), return_entry: false })
    }

    async fn ask(&self, member: &Member, why: &str) -> Result<bool, RunStop> {
        let key = uuid::Uuid::new_v4().to_string();
        let runtime = self.input.app.state::<Runtime>();
        let (send, received) = oneshot::channel();
        runtime.waiting.lock().unwrap().insert(key.clone(), (self.input.task.id.clone(), send));
        self.emit(None, "limit_request", json!({"member":member.id,"text":why,"requestId":key}));
        let mut cancel = self.input.cancel.subscribe();
        let answer = if *cancel.borrow() { Err(RunStop::Cancelled) } else {
            tokio::select! {
                decision = received => Ok(decision.unwrap_or(false)),
                _ = cancel.changed() => Err(RunStop::Cancelled),
                _ = time::sleep_until(self.deadline) => Err(RunStop::Timeout),
            }
        };
        runtime.waiting.lock().unwrap().remove(&key);
        self.emit(None, "limit_answer", json!({"requestId":key,"text":"已结束等待"}));
        answer
    }

    async fn turn(&self, member: &Member, request: &Request, resume: Option<&Resume>) -> Result<Reply, RunStop> {
        let runtime = self.input.app.state::<Runtime>();
        let registry = self.input.app.state::<Registry>();
        let mut cancel = self.input.cancel.subscribe();
        if *cancel.borrow() { return Err(RunStop::Cancelled); }
        tokio::select! {
            result = async {
                let mut authorized = self.authorized.lock().await;
                if !authorized.contains(&member.vendor) {
                    let vendor = cli::Provider::parse(&member.vendor).map_err(task_error)?;
                    let status = cli::detect(vendor).await;
                    if !status.installed { return Err(RunStop::Failed(format!("未安装 {} CLI", vendor.name()))); }
                    if !status.logged_in.unwrap_or(false) {
                        return Err(RunStop::Failed(format!("请先登录 {} CLI 的订阅帐号", vendor.name())));
                    }
                    authorized.insert(member.vendor.clone());
                }
                Ok(())
            } => result?,
            _ = cancel.changed() => return Err(RunStop::Cancelled),
            _ = time::sleep_until(self.deadline) => return Err(RunStop::Timeout),
        }
        let write = Slot { member: Some(member.id.clone()), paths: writable_ranges(member, self.input.team.guard.worktree) };
        let _scope = self.team_slots.take(write, cancel.clone(), self.deadline).await?;
        let _permit = runtime.slots.take(Slot { member: None, paths: vec![] }, cancel.clone(), self.deadline).await?;
        let direct = !self.input.team.guard.worktree && member.perm != "ro";
        let run_id = uuid::Uuid::new_v4().to_string();
        let preparation = self.integrate.lock().await;
        let tree = if direct {
            git::refresh(&self.input.master, &self.input.master)
        } else if let Some(resume) = resume.filter(|state| state.tree.checkout != self.input.master.checkout) {
            git::refresh(&resume.tree, &self.input.master)
        } else {
            git::create(&self.input.master.cwd, self.input.worktrees.join(format!("run-{run_id}")), format!("baton-run/{}", &run_id[..12]))
        }.map_err(task_error)?;
        let held = if direct { Some(preparation) } else { drop(preparation); None };
        let task = &self.input.task;
        store::start_run(&registry, &run_id, &task.id, &member.id, request.parent.as_deref(), request.relation.as_deref(), &request.title).map_err(task_error)?;
        let role = format!("{}\n本回合工作树：{}。文件操作使用此目录下的相对路径。交接结构随调用提供。Baton 负责 Git，请勿提交或切换分支。",
            self.input.team.card(member), tree.cwd.display());
        let deadline = self.deadline.min(Instant::now() + Duration::from_secs(u64::from(member.limits.minutes) * 60));
        let outcome = run_member(&self.input.app, task, member, &role, &tree.cwd, &self.input.source_checkout, &self.input.dir, &run_id,
            &request.brief, resume.map(|state| state.id.as_str()), &mut cancel, deadline).await;
        let (violations, patch) = scope::enforce(&tree, member).map_err(task_error)?;
        let guard = if violations.is_empty() { String::new() } else {
            self.emit(Some(&run_id), "guard", json!({"member":member.id,"text":"已回滚范围外改动","files":violations}));
            bounded(&violations.into_iter().map(|violation| format!("{}:\n{}", violation.path, violation.diff)).collect::<Vec<_>>().join("\n"), 16000)
        };
        git::commit(&tree, &format!("Baton: {}", request.title)).map_err(task_error)?;
        let conflict = if direct {
            drop(held);
            None
        } else {
            let _integrate = self.integrate.lock().await;
            git::integrate(&self.input.master, &tree).err()
        };
        let (mut output, session) = outcome?;
        let resume = session.map(|id| Resume { id, tree: tree.clone() });
        if let Some(state) = &resume {
            self.sessions.lock().unwrap().insert(member.id.clone(), state.clone());
        }
        let mut guard = guard;
        if let Some(conflict) = conflict {
            self.emit(Some(&run_id), "guard", json!({"member":member.id,"text":"并行改动合并冲突，已保留在成员分支","branch":tree.branch}));
            output.status = "blocked".into();
            output.summary = format!("成员分支 {} 的改动与任务分支冲突，请入口处理。", tree.branch);
            guard.push_str(&format!("\n冲突：{}\n{}", serde_json::to_value(conflict).unwrap_or_default(), bounded(&patch, 12000)));
        }
        Ok(Reply { output, patch, guard, log: Some(self.input.dir.join(format!("{run_id}.log.jsonl"))),
            resume, last_run: run_id, return_entry: false })
    }
}

fn bounded(text: &str, limit: usize) -> String { text.chars().take(limit).collect() }

#[cfg(test)]
mod tests {
    use super::*;
    use crate::project::{Edge, Guard};

    #[test]
    fn considers_identical_ancestor_and_disjoint_paths() {
        assert!(intersects("src", "src/web") && intersects("", "test"));
        assert!(!intersects("src/web", "src/api") && !intersects("src/web", "src/webapp"));
    }

    #[test]
    fn validates_edge_kind_and_bounds_only_valid_routes() {
        let mut team = Team { entry: "a".into(), members: vec![],
            edges: vec![Edge { from: "a".into(), to: "b".into(), kind: "handoff".into() },
                Edge { from: "b".into(), to: "a".into(), kind: "rework".into() }],
            guard: Guard { max_handoffs: 2, max_minutes: 3, ping_pong: 1, confirm_merge: true, worktree: true } };
        let to = |member: &str, kind: &str| Referral { to: member.into(), kind: kind.into(), task: "demo".into(), files: vec![] };
        let mut routes = Routes::default();
        assert!(matches!(routes.decide(&team, "a", &to("b", "review")), Route::Reject));
        assert!(matches!(routes.decide(&team, "a", &to("b", "handoff")), Route::Accept));
        assert!(matches!(routes.decide(&team, "b", &to("a", "rework")), Route::Accept));
        assert!(matches!(routes.decide(&team, "a", &to("b", "handoff")), Route::ReturnEntry));
        team.guard.ping_pong = 10;
        assert!(matches!(routes.decide(&team, "a", &to("b", "handoff")), Route::Stop));
    }
}
