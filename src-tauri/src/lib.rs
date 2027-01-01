mod config;
mod detect;
mod error;
mod launch;
mod logging;
mod manifest;
mod update;
mod verify;

use config::{Config, ConfigState};
use detect::{Detection, InstallReport};
use error::{AppError, AppResult};
use launch::LaunchResult;
use manifest::fetch_manifest;
use serde::Serialize;
use std::path::PathBuf;
use tauri::{AppHandle, Emitter, Manager, State};
use update::UpdateSummary;
use verify::{verify_against_manifest, ModReport, VerifyProgress};

#[derive(Debug, Clone, Serialize)]
struct VerifyEvent {
    done: usize,
    total: usize,
    current: String,
}

#[tauri::command]
fn get_config(state: State<'_, ConfigState>) -> Config {
    state.get()
}

#[tauri::command]
fn save_config(state: State<'_, ConfigState>, config: Config) -> AppResult<Config> {
    let saved = state.set(config)?;
    logging::info(&format!(
        "Configuración guardada: game={:?} daybreak={:?} me3={:?} manifest={}",
        saved.game_dir, saved.daybreak_dir, saved.me3_path, saved.manifest_url
    ));
    Ok(saved)
}

#[tauri::command]
fn detect_paths(state: State<'_, ConfigState>, ignore_saved: Option<bool>) -> Detection {
    let cfg = state.get();
    let ignore = ignore_saved.unwrap_or(false);
    let (game, daybreak, me3) = if ignore {
        (None, None, None)
    } else {
        (
            cfg.game_dir.as_deref(),
            cfg.daybreak_dir.as_deref(),
            cfg.me3_path.as_deref(),
        )
    };
    let detection = detect::detect(game, daybreak, me3);
    logging::info(&format!(
        "Detección: game={:?} daybreak={:?} me3={:?}",
        detection.game_dir, detection.daybreak_dir, detection.me3_path
    ));
    detection
}

#[tauri::command]
fn check_install(state: State<'_, ConfigState>) -> InstallReport {
    let cfg = state.get();
    let path_of = |v: &Option<String>| -> Option<PathBuf> {
        v.as_ref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    };
    let game = path_of(&cfg.game_dir);
    let daybreak = path_of(&cfg.daybreak_dir);
    let me3 = path_of(&cfg.me3_path);
    detect::analyze_install(game.as_deref(), daybreak.as_deref(), me3.as_deref())
}

#[tauri::command]
async fn check_mod(
    app: AppHandle,
    state: State<'_, ConfigState>,
    force: Option<bool>,
) -> AppResult<ModReport> {
    let cfg = state.get();
    let root = cfg
        .daybreak_dir
        .as_ref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let cache_path = state.path.with_file_name("mod-verify-cache.json");
    logging::info(&format!("Verificando mod en {} contra {}", root.display(), cfg.manifest_url));
    let manifest = fetch_manifest(&cfg.manifest_url).await?;
    logging::info(&format!("Manifiesto remoto: versión {}", manifest.version));

    if !force.unwrap_or(false) {
        if let Some(cache) = verify::load_cache(&cache_path) {
            if let Some(report) = verify::quick_verify(&root, &manifest, &cache) {
                logging::info(&format!(
                    "Verificación rápida (caché): {} archivos sin cambios, base_ok={}",
                    report.files_total, report.base_ok
                ));
                let _ = app.emit(
                    "verify-progress",
                    VerifyEvent {
                        done: report.files_total,
                        total: report.files_total,
                        current: String::new(),
                    },
                );
                return Ok(report);
            }
        }
    }

    let app_handle = app.clone();
    let report = verify_against_manifest(&root, &manifest, move |p: VerifyProgress| {
        if p.done == 0 || p.done % 4 == 0 || p.done == p.total {
            let _ = app_handle.emit(
                "verify-progress",
                VerifyEvent {
                    done: p.done,
                    total: p.total,
                    current: p.current,
                },
            );
        }
    })?;
    logging::info(&format!(
        "Verificación{}: {}/{} ok, {} faltantes, {} distintos, base_ok={}",
        if force.unwrap_or(false) { " completa (forzada)" } else { " completa" },
        report.files_ok, report.files_total, report.missing_count, report.mismatched_count, report.base_ok
    ));
    if report.up_to_date && report.base_ok {
        match verify::build_cache(&root, &manifest) {
            Ok(cache) => {
                if let Err(e) = verify::save_cache(&cache_path, &cache) {
                    logging::warn(&format!("No se pudo guardar la caché de verificación: {e}"));
                }
            }
            Err(e) => logging::warn(&format!("No se pudo construir la caché de verificación: {e}")),
        }
    }
    Ok(report)
}

#[tauri::command]
async fn apply_updates(app: AppHandle, state: State<'_, ConfigState>) -> AppResult<UpdateSummary> {
    let cfg = state.get();
    let root = cfg
        .daybreak_dir
        .as_ref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let manifest = fetch_manifest(&cfg.manifest_url).await?;
    let cache_path = state.path.with_file_name("mod-verify-cache.json");
    let summary = update::apply_update(app, root, manifest, cache_path).await?;
    logging::info(&format!(
        "Actualización completa: {} archivos, {} bytes, versión {}",
        summary.updated_files, summary.downloaded_bytes, summary.version
    ));
    Ok(summary)
}

#[tauri::command]
async fn launch_game(state: State<'_, ConfigState>) -> AppResult<LaunchResult> {
    let cfg = state.get();
    let res = launch::launch_game(&cfg).await;
    if let Err(e) = &res {
        logging::error(&format!("Error al lanzar el juego: {e}"));
    }
    res
}

#[tauri::command]
fn open_logs() -> AppResult<()> {
    if let Some(log_file) = logging::log_path() {
        if let Some(dir) = log_file.parent() {
            return launch::open_in_file_manager(&dir.to_string_lossy());
        }
    }
    Err(AppError::new("not_found", "Todavía no hay logs"))
}

#[tauri::command]
fn open_path(path: String) -> AppResult<()> {
    launch::open_in_file_manager(&path)
}

#[tauri::command]
fn get_log_path() -> Option<String> {
    logging::log_path().map(|p| p.to_string_lossy().to_string())
}

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let log_dir = app.path().app_log_dir()?;
            logging::init(&log_dir);
            logging::info(&format!(
                "Daybreak Launcher {} iniciado",
                env!("CARGO_PKG_VERSION")
            ));
            let state = ConfigState::load(config_dir.join("config.json"));
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            detect_paths,
            check_install,
            check_mod,
            apply_updates,
            launch_game,
            open_logs,
            open_path,
            get_log_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Daybreak Launcher");
}
