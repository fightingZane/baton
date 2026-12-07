use rusqlite::{params, Connection, OptionalExtension, TransactionBehavior};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, MutexGuard},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::State;

pub(crate) const HANDOFF_SCHEMA: &str = include_str!("../../schemas/handoff.schema.json");
const ROLE_MARKER: &str = "<!-- 由 Baton 从 team.json 生成 -->\n";
static TEAM_VALIDATOR: LazyLock<jsonschema::Validator> = LazyLock::new(|| {
    let schema = serde_json::from_str(include_str!("../../schemas/team.schema.json"))
        .expect("team schema must be JSON");
    jsonschema::validator_for(&schema).expect("team schema must compile")
});

#[derive(Debug, Serialize)]
pub struct ProjectError {
    message: String,
    issues: Vec<FieldIssue>,
}

#[derive(Debug, Serialize)]
struct FieldIssue {
    path: String,
    message: String,
}

impl ProjectError {
    pub(crate) fn message(message: impl Into<String>) -> Self {
        Self { message: message.into(), issues: Vec::new() }
    }
}

impl From<io::Error> for ProjectError {
    fn from(error: io::Error) -> Self {
        Self::message(format!("项目文件访问失败：{error}"))
    }
}

impl From<rusqlite::Error> for ProjectError {
    fn from(error: rusqlite::Error) -> Self {
        Self::message(format!("项目登记访问失败：{error}"))
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct Project {
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) path: String,
}

#[derive(Serialize)]
pub struct LoadedProject {
    project: Project,
    team: Value,
    revision: String,
}

#[derive(Deserialize)]
pub(crate) struct Team {
    pub entry: String,
    pub members: Vec<Member>,
    pub edges: Vec<Edge>,
    pub guard: Guard,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Member {
    pub id: String,
    pub name: String,
    pub role: String,
    pub prompt: String,
    pub perm: String,
    pub scope: Vec<String>,
    pub deny: Vec<String>,
    pub vendor: String,
    pub model: String,
    pub effort: String,
    pub tools: Vec<String>,
    pub cmds: Vec<String>,
    pub pass: String,
    pub resume: bool,
    pub review_first: bool,
    pub limits: Limits,
}

#[derive(Deserialize)]
pub(crate) struct Edge {
    pub from: String,
    pub to: String,
    pub kind: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Guard {
    pub max_handoffs: u32,
    pub max_minutes: u32,
    pub ping_pong: u32,
    pub confirm_merge: bool,
    pub worktree: bool,
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Limits {
    pub minutes: u32,
    pub budget_k: u32,
    pub on_limit: String,
}

struct TeamFile {
    value: Value,
    team: Team,
    revision: String,
}

fn field_path(pointer: &str) -> String {
    let mut path = "$".to_string();
    for segment in pointer.split('/').skip(1) {
        let segment = segment.replace("~1", "/").replace("~0", "~");
        if segment.bytes().all(|byte| byte.is_ascii_digit()) && !segment.is_empty() {
            path.push_str(&format!("[{segment}]"));
        } else {
            path.push_str(&format!(".{segment}"));
        }
    }
    path
}

fn issue(path: impl Into<String>, message: impl Into<String>) -> FieldIssue {
    FieldIssue { path: path.into(), message: message.into() }
}

fn invalid_team(issues: Vec<FieldIssue>) -> ProjectError {
    ProjectError { message: "team.json 校验失败".into(), issues }
}

fn reserved_id(id: &str) -> bool {
    matches!(id, "con" | "prn" | "aux" | "nul")
        || (id.len() == 4
            && (id.starts_with("com") || id.starts_with("lpt"))
            && id.as_bytes()[3].is_ascii_digit())
}

fn validate_team(value: &Value) -> Result<Team, ProjectError> {
    let errors: Vec<_> = TEAM_VALIDATOR
        .iter_errors(value)
        .map(|error| {
            let mut path = field_path(&error.instance_path().to_string());
            if let jsonschema::error::ValidationErrorKind::Required { property } = error.kind() {
                if let Some(property) = property.as_str() {
                    path.push('.');
                    path.push_str(property);
                }
            }
            issue(path, error.to_string())
        })
        .collect();
    if !errors.is_empty() {
        return Err(invalid_team(errors));
    }

    let team: Team = serde_json::from_value(value.clone())
        .map_err(|error| invalid_team(vec![issue("$", error.to_string())]))?;
    let mut errors = Vec::new();
    let mut ids = HashSet::new();
    let mut file_names = HashSet::new();
    for (index, member) in team.members.iter().enumerate() {
        ids.insert(member.id.as_str());
        let normalized = member.id.to_ascii_lowercase();
        if reserved_id(&normalized) || !file_names.insert(normalized) {
            errors.push(issue(format!("$.members[{index}].id"), "成员 ID 重复，或是 Windows 保留文件名"));
        }
    }
    if !ids.contains(team.entry.as_str()) {
        errors.push(issue("$.entry", "入口成员不存在"));
    }
    let mut edges = HashSet::new();
    for (index, edge) in team.edges.iter().enumerate() {
        let path = format!("$.edges[{index}]");
        if !ids.contains(edge.from.as_str()) {
            errors.push(issue(format!("{path}.from"), "来源成员不存在"));
        }
        if !ids.contains(edge.to.as_str()) || edge.to == edge.from {
            errors.push(issue(format!("{path}.to"), "目标成员不存在或与来源相同"));
        }
        if !edges.insert((&edge.from, &edge.to)) {
            errors.push(issue(path, "同一方向已存在关系"));
        }
    }
    if errors.is_empty() { Ok(team) } else { Err(invalid_team(errors)) }
}

fn revision(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}

fn read_team(path: &Path) -> Result<Option<TeamFile>, ProjectError> {
    if !regular_path(path, false)? {
        return Ok(None);
    }
    let bytes = fs::read(path)?;
    let value = serde_json::from_slice(bytes.strip_prefix(&[0xef, 0xbb, 0xbf]).unwrap_or(&bytes))
        .map_err(|error| invalid_team(vec![issue("$", format!("JSON 语法错误：{error}"))]))?;
    let team = validate_team(&value)?;
    Ok(Some(TeamFile { value, team, revision: revision(&bytes) }))
}

pub(crate) fn regular_path(path: &Path, directory: bool) -> Result<bool, ProjectError> {
    let metadata = match fs::symlink_metadata(path) {
        Ok(metadata) => metadata,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Ok(false),
        Err(error) => return Err(error.into()),
    };
    #[cfg(windows)]
    let reparse = {
        use std::os::windows::fs::MetadataExt;
        metadata.file_attributes() & 0x400 != 0
    };
    #[cfg(not(windows))]
    let reparse = metadata.file_type().is_symlink();
    if reparse || directory && !metadata.is_dir() || !directory && !metadata.is_file() {
        return Err(ProjectError::message(format!("Baton 配置路径类型不符：{}", path.display())));
    }
    Ok(true)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), ProjectError> {
    let mut temporary = tempfile::NamedTempFile::new_in(path.parent().expect("file has a parent"))?;
    temporary.write_all(bytes)?;
    temporary.as_file().sync_all()?;
    temporary.persist(path).map_err(|error| error.error)?;
    Ok(())
}

fn role_card(team: &Team, member: &Member, members: &HashMap<&str, &Member>) -> String {
    let scope = match member.perm.as_str() {
        "ro" => "无（只读）".to_string(),
        "full" => "不限，仍须遵守禁止访问范围".to_string(),
        _ if member.scope.is_empty() => "无".to_string(),
        _ => member.scope.join("、"),
    };
    let deny = if member.deny.is_empty() { "无".to_string() } else { member.deny.join("、") };
    let mut card = format!("{ROLE_MARKER}你是团队成员「{}」，职责：{}\n你只能修改这些路径：{scope}。不要读写：{deny}\n团队里你可以交接的对象：\n", member.name, member.role);
    for edge in team.edges.iter().filter(|edge| edge.from == member.id) {
        let to = members[edge.to.as_str()];
        card.push_str(&format!("- {}（{}，ID: {}）：{}\n", to.name, edge.kind, to.id, to.role));
    }
    if !member.prompt.is_empty() {
        card.push_str(&member.prompt);
        card.push('\n');
    }
    card.push_str("完成后只输出一个 JSON，格式见 .baton/handoff.schema.json。\nsummary 写给下一位成员看，要具体，包含关键文件路径。\n");
    card
}

impl Team {
    pub fn card(&self, member: &Member) -> String {
        let members = self.members.iter().map(|member| (member.id.as_str(), member)).collect();
        role_card(self, member, &members)
    }
}

fn save_files(baton: &Path, value: &Value, team: &Team, old: Option<&Team>) -> Result<String, ProjectError> {
    let roles = baton.join("roles");
    let schema = baton.join("handoff.schema.json");
    regular_path(&roles, true)?;
    regular_path(&schema, false)?;
    let members: HashMap<_, _> = team.members.iter().map(|member| (member.id.as_str(), member)).collect();
    let mut cards = Vec::new();
    for member in &team.members {
        let path = roles.join(format!("{}.md", member.id));
        regular_path(&path, false)?;
        cards.push((path, role_card(team, member, &members)));
    }
    let mut obsolete = Vec::new();
    if let Some(old) = old {
        for member in &old.members {
            if members.keys().any(|id| id.eq_ignore_ascii_case(&member.id)) {
                continue;
            }
            let path = roles.join(format!("{}.md", member.id));
            if regular_path(&path, false)? && fs::read(&path)?.starts_with(ROLE_MARKER.as_bytes()) {
                obsolete.push(path);
            }
        }
    }
    let mut bytes = serde_json::to_vec_pretty(value)
        .map_err(|error| ProjectError::message(error.to_string()))?;
    bytes.push(b'\n');
    fs::create_dir_all(&roles)?;
    for (path, card) in cards {
        atomic_write(&path, card.as_bytes())?;
    }
    if !schema.exists() {
        atomic_write(&schema, HANDOFF_SCHEMA.as_bytes())?;
    }
    for path in obsolete {
        fs::remove_file(path)?;
    }
    atomic_write(&baton.join("team.json"), &bytes)?;
    Ok(revision(&bytes))
}

pub struct Registry {
    db: Mutex<Connection>,
    _instance_lock: fs::File,
}

impl Registry {
    pub fn open(data: &Path) -> Result<Self, ProjectError> {
        fs::create_dir_all(data)?;
        let lock = fs::OpenOptions::new().create(true).truncate(false).read(true).write(true)
            .open(data.join("baton.lock"))?;
        lock.try_lock().map_err(|_| ProjectError::message("Baton 已在使用这个项目登记数据库"))?;
        let db = Connection::open(data.join("baton.sqlite3"))?;
        db.execute_batch("CREATE TABLE IF NOT EXISTS project (id TEXT PRIMARY KEY, name TEXT, path TEXT UNIQUE, created_at INTEGER);")?;
        crate::store::initialize(&db)?;
        Ok(Self { db: Mutex::new(db), _instance_lock: lock })
    }

    pub(crate) fn connection(&self) -> Result<MutexGuard<'_, Connection>, ProjectError> {
        self.db.lock().map_err(|_| ProjectError::message("项目登记暂不可用"))
    }
}

fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Project> {
    Ok(Project { id: row.get(0)?, name: row.get(1)?, path: row.get(2)? })
}

pub(crate) fn project_by_id(db: &Connection, id: &str) -> Result<Project, ProjectError> {
    db.query_row("SELECT id, name, path FROM project WHERE id = ?1", [id], from_row)
        .optional()?
        .ok_or_else(|| ProjectError::message("项目登记不存在"))
}

pub(crate) fn runtime_team(project: &Project) -> Result<Team, ProjectError> {
    let baton = project_root(Path::new(&project.path))?.join(".baton");
    regular_path(&baton, true)?;
    read_team(&baton.join("team.json"))?.map(|file| file.team)
        .ok_or_else(|| ProjectError::message("项目目录缺少 .baton/team.json"))
}

fn project_name(name: &str) -> Result<&str, ProjectError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ProjectError::message("请填写项目名称"));
    }
    Ok(name)
}

fn project_root(path: &Path) -> Result<PathBuf, ProjectError> {
    let root = fs::canonicalize(path).map_err(|error| ProjectError::message(format!("无法打开目录 {}：{error}", path.display())))?;
    if !root.is_dir() {
        return Err(ProjectError::message("请选择项目目录"));
    }
    Ok(root)
}

fn display_path(path: &Path) -> Result<String, ProjectError> {
    let path = path.to_str().ok_or_else(|| ProjectError::message("项目目录含无法表示的字符"))?;
    #[cfg(windows)]
    {
        if let Some(unc) = path.strip_prefix(r"\\?\UNC\") {
            return Ok(format!(r"\\{unc}"));
        }
        return Ok(path.strip_prefix(r"\\?\").unwrap_or(path).into());
    }
    #[cfg(not(windows))]
    Ok(path.into())
}

fn load(project: Project) -> Result<LoadedProject, ProjectError> {
    let baton = project_root(Path::new(&project.path))?.join(".baton");
    regular_path(&baton, true)?;
    let file = read_team(&baton.join("team.json"))?
        .ok_or_else(|| ProjectError::message("项目目录缺少 .baton/team.json"))?;
    Ok(LoadedProject { project, team: file.value, revision: file.revision })
}

#[tauri::command]
pub fn list_projects(registry: State<'_, Registry>) -> Result<Vec<Project>, ProjectError> {
    let db = registry.connection()?;
    let mut list = db.prepare("SELECT id, name, path FROM project ORDER BY created_at DESC, rowid DESC")?;
    let projects = list.query_map([], from_row)?.collect::<rusqlite::Result<_>>()?;
    Ok(projects)
}

#[tauri::command]
pub fn open_project(path: String, name: Option<String>, initial_team: Option<Value>, registry: State<'_, Registry>)
    -> Result<LoadedProject, ProjectError>
{
    let mut db = registry.connection()?;
    let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let root = project_root(Path::new(&path))?;
    let path = display_path(&root)?;
    let baton = root.join(".baton");
    regular_path(&baton, true)?;
    let basename = root.file_name().and_then(|value| value.to_str()).unwrap_or("项目");
    let name = project_name(name.as_deref().unwrap_or(basename))?;
    let project = transaction.query_row("SELECT id, name, path FROM project WHERE path = ?1", [&path], from_row)
        .optional()?;
    let already_registered = project.is_some();
    let Project { id, name, path } = project.unwrap_or_else(|| Project {
        id: uuid::Uuid::new_v4().to_string(), name: name.into(), path,
    });
    let (team, revision) = match read_team(&baton.join("team.json"))? {
        Some(file) => (file.value, file.revision),
        None if !already_registered => {
            let value = initial_team.ok_or_else(|| ProjectError::message("此目录没有 .baton/team.json，可用「新建项目」初始化"))?;
            let team = validate_team(&value)?;
            let revision = save_files(&baton, &value, &team, None)?;
            (value, revision)
        }
        None => return Err(ProjectError::message("已登记的项目缺少 .baton/team.json")),
    };
    if !already_registered {
        let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs() as i64;
        transaction.execute("INSERT INTO project(id, name, path, created_at) VALUES (?1, ?2, ?3, ?4)", params![id, name, path, timestamp])?;
    }
    transaction.commit()?;
    Ok(LoadedProject { project: Project { id, name, path }, team, revision })
}

#[tauri::command]
pub fn get_project(id: String, registry: State<'_, Registry>) -> Result<LoadedProject, ProjectError> {
    let db = registry.connection()?;
    load(project_by_id(&db, &id)?)
}

#[tauri::command]
pub fn rename_project(id: String, name: String, registry: State<'_, Registry>) -> Result<Project, ProjectError> {
    let db = registry.connection()?;
    let name = project_name(&name)?;
    db.execute("UPDATE project SET name = ?1 WHERE id = ?2", params![name, id])?;
    project_by_id(&db, &id)
}

fn save_project_team(project: &Project, team: Value, expected_revision: &str) -> Result<String, ProjectError> {
    let baton = project_root(Path::new(&project.path))?.join(".baton");
    regular_path(&baton, true)?;
    let old = read_team(&baton.join("team.json"))?
        .ok_or_else(|| ProjectError::message(".baton/team.json 已被移除，请恢复文件后重新加载"))?;
    if old.revision != expected_revision {
        return Err(ProjectError::message(".baton/team.json 已被外部修改，请重新加载项目"));
    }
    let validated = validate_team(&team)?;
    save_files(&baton, &team, &validated, Some(&old.team))
}

#[tauri::command]
pub fn save_team(id: String, team: Value, revision: String, registry: State<'_, Registry>) -> Result<String, ProjectError> {
    let mut db = registry.connection()?;
    let transaction = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    let project = project_by_id(&transaction, &id)?;
    let updated = save_project_team(&project, team, &revision)?;
    transaction.commit()?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn fixture() -> Value {
        let member = |id: &str, name: &str, perm: &str| json!({
            "id": id, "name": name, "vendor": "codex", "model": "local-model", "effort": "high",
            "role": "测试角色", "prompt": "记录结果", "perm": perm, "scope": ["src/**"],
            "deny": [".env*"], "tools": ["Read"], "cmds": [], "pass": "sum", "resume": true,
            "reviewFirst": false, "limits": { "minutes": 10, "budgetK": 80, "onLimit": "back" },
            "pos": { "x": 10, "y": -3 },
        });
        json!({
            "version": 1, "entry": "lead",
            "members": [member("lead", "入口", "ro"), member("worker", "执行", "ws")],
            "edges": [{ "from": "lead", "to": "worker", "kind": "delegate" }],
            "guard": { "maxHandoffs": 20, "maxMinutes": 30, "pingPong": 3, "confirmMerge": true, "worktree": true }
        })
    }

    #[test]
    fn reads_saved_team_and_regenerates_only_managed_roles() {
        let root = tempfile::tempdir().unwrap();
        let baton = root.path().join(".baton");
        let project = Project { id: "test".into(), name: "测试".into(), path: display_path(root.path()).unwrap() };
        let value = fixture();
        let first = save_files(&baton, &value, &validate_team(&value).unwrap(), None).unwrap();
        let lead = fs::read_to_string(baton.join("roles/lead.md")).unwrap();
        assert!(lead.contains("无（只读）") && lead.contains("执行（delegate，ID: worker）"));
        assert!(baton.join("handoff.schema.json").is_file());
        fs::write(baton.join("roles/other.md"), "手工文档").unwrap();

        let mut edited = value.clone();
        edited["members"].as_array_mut().unwrap().pop();
        edited["edges"] = json!([]);
        edited["members"][0]["name"] = json!("新入口");
        let second = save_project_team(&project, edited.clone(), &first).unwrap();
        assert_ne!(first, second);
        assert_eq!(load(project).unwrap().team, edited);
        assert!(!baton.join("roles/worker.md").exists());
        assert_eq!(fs::read_to_string(baton.join("roles/other.md")).unwrap(), "手工文档");
    }

    #[test]
    fn rejects_corrupt_config_with_exact_field_and_never_overwrites_it() {
        let root = tempfile::tempdir().unwrap();
        let baton = root.path().join(".baton");
        let project = Project { id: "test".into(), name: "测试".into(), path: display_path(root.path()).unwrap() };
        let value = fixture();
        let first = save_files(&baton, &value, &validate_team(&value).unwrap(), None).unwrap();
        let mut corrupted = value.clone();
        corrupted["members"][0].as_object_mut().unwrap().remove("model");
        let bytes = serde_json::to_vec(&corrupted).unwrap();
        fs::write(baton.join("team.json"), &bytes).unwrap();
        let error = save_project_team(&project, value, &first).unwrap_err();
        assert!(error.issues.iter().any(|issue| issue.path == "$.members[0].model"));
        assert_eq!(fs::read(baton.join("team.json")).unwrap(), bytes);
    }

    #[test]
    fn detects_conflicting_edit_and_keeps_external_change() {
        let root = tempfile::tempdir().unwrap();
        let baton = root.path().join(".baton");
        let project = Project { id: "test".into(), name: "测试".into(), path: display_path(root.path()).unwrap() };
        let value = fixture();
        let first = save_files(&baton, &value, &validate_team(&value).unwrap(), None).unwrap();
        let mut external = value.clone();
        external["members"][0]["model"] = json!("external-model");
        fs::write(baton.join("team.json"), serde_json::to_vec(&external).unwrap()).unwrap();
        let error = save_project_team(&project, value, &first).unwrap_err();
        assert!(error.message.contains("外部修改"));
        assert_eq!(load(project).unwrap().team, external);
    }
}
