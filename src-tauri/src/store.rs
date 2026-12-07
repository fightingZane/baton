use crate::project::{ProjectError, Registry};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::Value;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Emitter, Manager, State};

pub fn now() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as i64
}

pub fn initialize(db: &Connection) -> rusqlite::Result<()> {
    db.execute_batch(
        "PRAGMA foreign_keys = ON;
        CREATE TABLE IF NOT EXISTS task (
            id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES project(id), title TEXT NOT NULL,
            brief TEXT NOT NULL, status TEXT NOT NULL, branch TEXT, started_at INTEGER, ended_at INTEGER
        );
        CREATE TABLE IF NOT EXISTS run (
            id TEXT PRIMARY KEY, task_id TEXT NOT NULL REFERENCES task(id), member_id TEXT NOT NULL,
            parent_run TEXT, edge_kind TEXT, sub_title TEXT, session_id TEXT, status TEXT NOT NULL,
            started_at INTEGER, ended_at INTEGER, tokens_in INTEGER, tokens_out INTEGER
        );
        CREATE TABLE IF NOT EXISTS event (
            id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES task(id), run_id TEXT, at INTEGER NOT NULL,
            kind TEXT NOT NULL, payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS event_task ON event(task_id, id);
        CREATE INDEX IF NOT EXISTS task_project ON task(project_id, started_at);
        CREATE TABLE IF NOT EXISTS merged_task (task_id TEXT PRIMARY KEY REFERENCES task(id), at INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS task_base (task_id TEXT PRIMARY KEY REFERENCES task(id), branch TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS app_setting (key TEXT PRIMARY KEY, value INTEGER NOT NULL);
        UPDATE run SET status='stopped', ended_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE status='running';
        UPDATE task SET status='stopped', ended_at=CAST(unixepoch('subsec')*1000 AS INTEGER) WHERE status IN ('queued','running');",
    )
}

pub fn save_base(registry: &Registry, task: &str, branch: &str) -> Result<(), ProjectError> {
    registry.connection()?.execute("INSERT INTO task_base(task_id,branch) VALUES(?1,?2)", params![task, branch])?;
    Ok(())
}

pub fn base(registry: &Registry, task: &str) -> Result<String, ProjectError> {
    Ok(registry.connection()?.query_row("SELECT branch FROM task_base WHERE task_id=?1", [task], |row| row.get(0))?)
}

pub fn merged(registry: &Registry, task: &str) -> Result<bool, ProjectError> {
    Ok(registry.connection()?.query_row("SELECT EXISTS(SELECT 1 FROM merged_task WHERE task_id=?1)", [task], |row| row.get(0))?)
}

pub fn record_merge(registry: &Registry, task: &str) -> Result<(), ProjectError> {
    registry.connection()?.execute("INSERT OR IGNORE INTO merged_task(task_id,at) VALUES(?1,?2)", params![task, now()])?;
    Ok(())
}

pub fn concurrency(registry: &Registry) -> Result<usize, ProjectError> {
    let value: i64 = registry.connection()?.query_row("SELECT value FROM app_setting WHERE key='concurrency'", [], |r| r.get(0))
        .optional()?.unwrap_or(3);
    Ok(value.clamp(1, 16) as usize)
}

pub fn set_concurrency(registry: &Registry, value: usize) -> Result<(), ProjectError> {
    registry.connection()?.execute("INSERT INTO app_setting(key,value) VALUES('concurrency',?1) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
        [value as i64])?;
    Ok(())
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub project_id: String,
    pub title: String,
    pub brief: String,
    pub status: String,
    pub branch: Option<String>,
    pub started_at: i64,
    pub ended_at: Option<i64>,
}

impl Task {
    fn from_row(row: &rusqlite::Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?, project_id: row.get(1)?, title: row.get(2)?, brief: row.get(3)?,
            status: row.get(4)?, branch: row.get(5)?, started_at: row.get(6)?, ended_at: row.get(7)?,
        })
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct TaskEvent {
    pub id: i64,
    pub task_id: String,
    pub run_id: Option<String>,
    pub at: i64,
    pub kind: String,
    pub payload: Value,
}

pub fn insert_task(registry: &Registry, task: &Task) -> Result<(), ProjectError> {
    let db = registry.connection()?;
    db.execute("INSERT INTO task(id, project_id, title, brief, status, branch, started_at) VALUES(?1,?2,?3,?4,?5,?6,?7)",
        params![task.id, task.project_id, task.title, task.brief, task.status, task.branch, task.started_at])?;
    Ok(())
}

pub fn get_task(registry: &Registry, id: &str) -> Result<Task, ProjectError> {
    let db = registry.connection()?;
    db.query_row("SELECT id, project_id, title, brief, status, branch, started_at, ended_at FROM task WHERE id=?1",
        [id], Task::from_row).optional()?.ok_or_else(|| ProjectError::message("任务不存在"))
}

pub fn set_status(registry: &Registry, id: &str, status: &str) -> Result<(), ProjectError> {
    let db = registry.connection()?;
    let end = match status { "running" | "queued" => None, _ => Some(now()) };
    db.execute("UPDATE task SET status=?1, ended_at=?2 WHERE id=?3", params![status, end, id])?;
    Ok(())
}

pub fn start_run(registry: &Registry, id: &str, task: &str, member: &str, parent: Option<&str>, kind: Option<&str>, title: &str)
    -> Result<(), ProjectError>
{
    let db = registry.connection()?;
    db.execute("INSERT INTO run(id,task_id,member_id,parent_run,edge_kind,sub_title,status,started_at) VALUES(?1,?2,?3,?4,?5,?6,'running',?7)",
        params![id, task, member, parent, kind, title, now()])?;
    Ok(())
}

pub fn finish_run(registry: &Registry, id: &str, status: &str, session: Option<&str>, tokens: (u64, u64)) -> Result<(), ProjectError> {
    let db = registry.connection()?;
    let count = |value| i64::try_from(value).unwrap_or(i64::MAX);
    db.execute("UPDATE run SET status=?1, session_id=?2, tokens_in=?3, tokens_out=?4, ended_at=?5 WHERE id=?6",
        params![status, session, count(tokens.0), count(tokens.1), now(), id])?;
    Ok(())
}

pub fn event(app: &AppHandle, task: &str, run: Option<&str>, kind: &str, payload: Value) -> Result<(), ProjectError> {
    let registry = app.state::<Registry>();
    let mut entry = TaskEvent { id: 0, task_id: task.into(), run_id: run.map(str::to_owned), at: now(), kind: kind.into(), payload };
    {
        let db = registry.connection()?;
        db.execute("INSERT INTO event(task_id,run_id,at,kind,payload) VALUES(?1,?2,?3,?4,?5)",
            params![task, run, entry.at, kind, entry.payload.to_string()])?;
        entry.id = db.last_insert_rowid();
    }
    let _ = app.emit("task:event", serde_json::json!({ "taskId": task, "event": entry }));
    Ok(())
}

#[tauri::command]
pub fn list_tasks(project_id: String, registry: State<'_, Registry>) -> Result<Vec<Task>, ProjectError> {
    let db = registry.connection()?;
    let mut stmt = db.prepare("SELECT id, project_id, title, brief, status, branch, started_at, ended_at FROM task WHERE project_id=?1 ORDER BY started_at DESC")?;
    let rows = stmt.query_map([project_id], Task::from_row)?.collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}

#[tauri::command]
pub fn get_events(task_id: String, registry: State<'_, Registry>) -> Result<Vec<TaskEvent>, ProjectError> {
    let db = registry.connection()?;
    let mut stmt = db.prepare("SELECT id,task_id,run_id,at,kind,payload FROM event WHERE task_id=?1 ORDER BY id")?;
    let rows = stmt.query_map([task_id], |row| {
        let payload: String = row.get(5)?;
        Ok(TaskEvent { id: row.get(0)?, task_id: row.get(1)?, run_id: row.get(2)?, at: row.get(3)?,
            kind: row.get(4)?, payload: serde_json::from_str(&payload)
                .map_err(|error| rusqlite::Error::FromSqlConversionFailure(5, rusqlite::types::Type::Text, Box::new(error)))? })
    })?.collect::<rusqlite::Result<_>>()?;
    Ok(rows)
}
