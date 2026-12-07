#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod cli;
mod git;
mod orchestrator;
mod project;
mod scheduler;
mod scope;
mod store;

use tauri::Manager;

fn main() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let data = match std::env::var_os("BATON_DATA_DIR") {
                Some(path) => std::path::PathBuf::from(path),
                None => app.path().app_data_dir()?,
            };
            let registry = project::Registry::open(&data)
                .map_err(|error| std::io::Error::other(format!("{error:?}")))?;
            let concurrency = store::concurrency(&registry)
                .map_err(|error| std::io::Error::other(format!("{error:?}")))?;
            app.manage(registry);
            app.manage(orchestrator::Runtime::new(data, concurrency));
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            project::list_projects,
            project::open_project,
            project::get_project,
            project::rename_project,
            project::save_team,
            cli::detect_clis,
            store::list_tasks,
            store::get_events,
            orchestrator::start_task,
            orchestrator::stop_task,
            orchestrator::get_diff,
            orchestrator::merge_task,
            orchestrator::answer_limit,
            orchestrator::get_concurrency,
            orchestrator::set_concurrency,
        ])
        .run(tauri::generate_context!())
        .expect("failed to run Baton");
}
