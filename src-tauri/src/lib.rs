mod config;
mod detect;
mod error;
mod full_bundle;
mod launch;
mod logging;
mod manifest;
mod modengine;
mod presence;
mod profile;
mod saves;
mod steam;
mod tray;
mod update;
mod verify;

use config::{Config, ConfigState};
use detect::{Detection, InstallReport};
use error::{AppError, AppResult};
use full_bundle::{FullReport, FullRepairSummary, PackReport};
use launch::LaunchResult;
use manifest::fetch_manifest;
use profile::ProfileMods;
use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use std::time::SystemTime;
use tauri::{AppHandle, Emitter, Manager, State};
use update::UpdateSummary;
use verify::{verify_against_manifest, ModReport, VerifyProgress};

#[derive(Debug, Clone, Serialize)]
struct VerifyEvent {
    done: usize,
    total: usize,
    current: String,
}

#[derive(Debug, Clone, Serialize)]
struct RuntimeStatus {
    game_running: bool,
    game_pid: Option<u32>,
    steam_running: bool,
}

#[derive(Debug, Clone, Serialize)]
struct PingResult {
    version: String,
}

#[derive(Debug, Clone, Serialize)]
struct ModEngineInstallResult {
    config: Config,
    path: String,
    version: String,
}

#[derive(Debug, Clone, Serialize)]
struct RestoreProfileResult {
    config: Config,
    profile_path: String,
    backup_path: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
struct Diagnostics {
    launcher_version: String,
    launcher_log: Option<String>,
    me3_output_log: String,
    latest_me3_log: Option<String>,
    latest_crash_dump: Option<String>,
    crash_dumps_dir: Option<String>,
    daybreak_logs_dir: Option<String>,
    game_running: bool,
    steam_running: bool,
    profile_path: Option<String>,
    profile_name: Option<String>,
    me3_path: Option<String>,
    me3_version: Option<String>,
    daybreak_dir: Option<String>,
    game_dir: Option<String>,
    disabled_natives: Vec<String>,
    safe_mode: bool,
    full_snapshot_version: Option<String>,
    full_missing_count: Option<usize>,
    full_mismatched_count: Option<usize>,
    full_sample: Vec<String>,
}

fn path_of(v: &Option<String>) -> Option<PathBuf> {
    v.as_ref()
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// Obtiene la versión de me3 ejecutando `me3 --version` (por ejemplo "0.13.0").
fn me3_version(me3_path: &Option<String>) -> Option<String> {
    let path = path_of(me3_path)?;
    if !path.is_file() {
        return None;
    }
    let mut cmd = Command::new(&path);
    cmd.arg("--version");
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let out = cmd.output().ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().map(str::trim).find(|l| !l.is_empty())?;
    let version = line.split_whitespace().last().unwrap_or(line);
    if version.is_empty() {
        None
    } else {
        Some(version.to_string())
    }
}

#[tauri::command]
fn get_config(state: State<'_, ConfigState>) -> Config {
    state.get()
}

#[tauri::command]
fn save_config(state: State<'_, ConfigState>, config: Config) -> AppResult<Config> {
    let saved = state.set(config)?;
    logging::info(&format!(
        "Configuración guardada: game={:?} daybreak={:?} me3={:?} manifest={} minimize={} disabled={:?}",
        saved.game_dir,
        saved.daybreak_dir,
        saved.me3_path,
        saved.manifest_url,
        saved.minimize_on_launch,
        saved.disabled_natives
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
    detect::analyze_install(
        path_of(&cfg.game_dir).as_deref(),
        path_of(&cfg.daybreak_dir).as_deref(),
        path_of(&cfg.me3_path).as_deref(),
    )
}

#[tauri::command]
async fn check_mod(
    app: AppHandle,
    state: State<'_, ConfigState>,
    force: Option<bool>,
) -> AppResult<ModReport> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let cache_path = state.path.with_file_name("mod-verify-cache.json");
    logging::info(&format!(
        "Verificando mod en {} contra {}",
        root.display(),
        cfg.manifest_url
    ));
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
        if force.unwrap_or(false) {
            " completa (forzada)"
        } else {
            " completa"
        },
        report.files_ok,
        report.files_total,
        report.missing_count,
        report.mismatched_count,
        report.base_ok
    ));
    if report.up_to_date && report.base_ok {
        match verify::build_cache(&root, &manifest) {
            Ok(cache) => {
                if let Err(e) = verify::save_cache(&cache_path, &cache) {
                    logging::warn(&format!(
                        "No se pudo guardar la caché de verificación: {e}"
                    ));
                }
            }
            Err(e) => logging::warn(&format!(
                "No se pudo construir la caché de verificación: {e}"
            )),
        }
    }
    Ok(report)
}

#[tauri::command]
async fn apply_updates(
    app: AppHandle,
    state: State<'_, ConfigState>,
) -> AppResult<UpdateSummary> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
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
async fn check_full_install(
    app: AppHandle,
    state: State<'_, ConfigState>,
    force_hash: Option<bool>,
) -> AppResult<FullReport> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let manifest = full_bundle::fetch_full_manifest(&cfg.full_manifest_url).await?;
    logging::info(&format!(
        "Revisando instalación completa en {} contra {} (snapshot {})",
        root.display(),
        cfg.full_manifest_url,
        manifest.version
    ));
    let check_hashes = force_hash.unwrap_or(false);
    let app_clone = app.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let app_inner = app_clone;
        let plan = full_bundle::build_plan(&root, &manifest, check_hashes, move |done, total, current| {
            if done == 0 || done % 250 == 0 || done == total {
                let _ = app_inner.emit(
                    "verify-progress",
                    VerifyEvent {
                        done,
                        total,
                        current,
                    },
                );
            }
        })?;
        Ok::<FullReport, AppError>(plan.report)
    })
    .await
    .map_err(|e| {
        AppError::new("internal_error", "Se interrumpió la revisión de la instalación completa")
            .with_detail(e.to_string())
    })??;
    if let Some(parent) = state.path.parent() {
        let cache_path = parent.join("full-report-cache.json");
        if let Err(e) = full_bundle::save_last_report(&cache_path, &report) {
            logging::warn(&format!("No se pudo guardar el último reporte completo: {e}"));
        }
    }
    logging::info(&format!(
        "Instalación completa{}: {}/{} ok, {} faltantes, {} distintos, {} partes a descargar",
        if report.checked_hashes {
            " (SHA-256)"
        } else {
            " (rápida)"
        },
        report.files_ok,
        report.files_total,
        report.missing_count,
        report.mismatched_count,
        report.parts_needed.len()
    ));
    Ok(report)
}

#[tauri::command]
async fn repair_full_install(
    app: AppHandle,
    state: State<'_, ConfigState>,
    force_hash: Option<bool>,
) -> AppResult<FullRepairSummary> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let manifest = full_bundle::fetch_full_manifest(&cfg.full_manifest_url).await?;
    let check_hashes = force_hash.unwrap_or(false);
    let app_clone = app.clone();
    let root_clone = root.clone();
    let manifest_clone = manifest.clone();
    let plan = tauri::async_runtime::spawn_blocking(move || {
        let app_inner = app_clone;
        full_bundle::build_plan(
            &root_clone,
            &manifest_clone,
            check_hashes,
            move |done, total, current| {
                if done == 0 || done % 250 == 0 || done == total {
                    let _ = app_inner.emit(
                        "verify-progress",
                        VerifyEvent {
                            done,
                            total,
                            current,
                        },
                    );
                }
            },
        )
    })
    .await
    .map_err(|e| {
        AppError::new(
            "internal_error",
            "Se interrumpió la revisión previa a la reparación completa",
        )
        .with_detail(e.to_string())
    })??;
    logging::info(&format!(
        "Reparación completa: {} archivos a restaurar en {} partes (snapshot {})",
        plan.files.len(),
        plan.report.parts_needed.len(),
        manifest.version
    ));
    let summary = full_bundle::repair_with_plan(app, root, manifest, plan).await?;
    logging::info(&format!(
        "Reparación completa lista: {} archivos, {} partes, {} bytes{}",
        summary.repaired_files,
        summary.parts_downloaded,
        summary.downloaded_bytes,
        summary
            .backup_path
            .as_ref()
            .map(|b| format!(" (respaldo en {b})"))
            .unwrap_or_default()
    ));
    Ok(summary)
}

#[tauri::command]
async fn verify_pack(
    app: AppHandle,
    state: State<'_, ConfigState>,
    force_hash: Option<bool>,
) -> AppResult<PackReport> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let patch = manifest::fetch_manifest(&cfg.manifest_url).await?;
    let full = full_bundle::fetch_full_manifest(&cfg.full_manifest_url).await?;
    let check_hashes = force_hash.unwrap_or(false);
    logging::info(&format!(
        "Verificación unificada DAYBREAK en {} (parche {} + snapshot {})",
        root.display(),
        patch.version,
        full.version
    ));
    let app_clone = app.clone();
    let report = tauri::async_runtime::spawn_blocking(move || {
        let app_inner = app_clone;
        full_bundle::build_pack_plan(
            &root,
            &patch,
            &full,
            check_hashes,
            move |done, total, current| {
                if done == 0 || done % 500 == 0 || done == total {
                    let _ = app_inner.emit(
                        "verify-progress",
                        VerifyEvent {
                            done,
                            total,
                            current,
                        },
                    );
                }
            },
        )
    })
    .await
    .map_err(|e| {
        AppError::new("internal_error", "Se interrumpió la verificación unificada")
            .with_detail(e.to_string())
    })??;
    logging::info(&format!(
        "DAYBREAK verificado{}: {}/{} ok, {} faltantes, {} distintos (parche={}, snapshot={})",
        if report.checked_hashes { " (SHA-256)" } else { " (rápida)" },
        report.files_ok,
        report.files_total,
        report.missing_count,
        report.mismatched_count,
        report.needs_patch,
        report.needs_full
    ));
    Ok(report)
}

/// Ping liviano de versión antes de jugar: solo baja el manifiesto del parche y compara versiones.
#[tauri::command]
async fn ping_pack_version(state: State<'_, ConfigState>) -> AppResult<PingResult> {
    let cfg = state.get();
    let manifest = manifest::fetch_manifest(&cfg.manifest_url).await?;
    Ok(PingResult {
        version: manifest.version,
    })
}

#[tauri::command]
async fn install_modengine(
    app: AppHandle,
    state: State<'_, ConfigState>,
) -> AppResult<ModEngineInstallResult> {
    let cfg = state.get();
    let install_dir = app
        .path()
        .app_config_dir()
        .map_err(AppError::from)?
        .join("modengine");
    logging::info(&format!(
        "Instalando ModEngine3 v{} en {}",
        modengine::MODENGINE_VERSION,
        install_dir.display()
    ));
    let exe = modengine::install_modengine(&app, &install_dir).await?;
    let mut next = cfg.clone();
    next.me3_path = Some(exe.to_string_lossy().to_string());
    let saved = state.set(next)?;
    logging::info(&format!("ModEngine3 listo en {}", exe.display()));
    Ok(ModEngineInstallResult {
        config: saved,
        path: exe.to_string_lossy().to_string(),
        version: modengine::MODENGINE_VERSION.to_string(),
    })
}

#[tauri::command]
async fn restore_latest_save(
    state: State<'_, ConfigState>,
) -> AppResult<saves::RestoreSaveSummary> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    tauri::async_runtime::spawn_blocking(move || saves::restore_latest_save(&root))
        .await
        .map_err(|e| {
            AppError::new("internal_error", "Se interrumpió la restauración del save")
                .with_detail(e.to_string())
        })?
}

#[tauri::command]
fn set_discord_presence(
    state: State<'_, ConfigState>,
    playing: bool,
    version: String,
) -> String {
    let enabled = state.get().discord_rpc;
    presence::set_presence(playing, &version, enabled)
}

#[tauri::command]
async fn launch_game(app: AppHandle, state: State<'_, ConfigState>) -> AppResult<LaunchResult> {
    let cfg = state.get();
    let res = launch::launch_game(&cfg, Some(&app)).await;
    if let Err(e) = &res {
        logging::error(&format!("Error al lanzar el juego: {e}"));
    }
    res
}

#[tauri::command]
fn get_runtime_status() -> RuntimeStatus {
    let pids = launch::game_pids();
    RuntimeStatus {
        game_running: !pids.is_empty(),
        game_pid: pids.first().copied(),
        steam_running: steam::is_running(),
    }
}

#[tauri::command]
fn close_game() -> AppResult<()> {
    logging::info("Cierre del juego solicitado desde el launcher");
    launch::close_game()
}

#[tauri::command]
fn start_steam() -> AppResult<()> {
    logging::info("Inicio de Steam solicitado desde el launcher");
    steam::start_steam()
}

#[tauri::command]
fn get_profile_mods(state: State<'_, ConfigState>) -> AppResult<ProfileMods> {
    let cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let profile_path = detect::find_profile(&root)
        .ok_or_else(|| AppError::new("profile_not_found", "No se encontró ningún perfil .me3 de Daybreak"))?;
    profile::list_profile_mods(&root, &profile_path, &cfg.disabled_natives)
}

#[tauri::command]
fn set_mod_enabled(state: State<'_, ConfigState>, path: String, enabled: bool) -> AppResult<Config> {
    let mut cfg = state.get();
    let path = path.trim().to_string();
    if path.is_empty() {
        return Err(AppError::new(
            "invalid_path",
            "El mod indicado no es válido",
        ));
    }
    cfg.disabled_natives.retain(|x| x != &path);
    if !enabled {
        cfg.disabled_natives.push(path.clone());
    }
    let saved = state.set(cfg)?;
    logging::info(&format!(
        "Mod del perfil {}: {}",
        if enabled { "activado" } else { "desactivado" },
        path
    ));
    Ok(saved)
}

#[tauri::command]
fn set_safe_mode(state: State<'_, ConfigState>, enabled: bool) -> AppResult<Config> {
    let mut cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Selecciona primero la carpeta de DAYBREAK"))?;
    let profile_path = detect::find_profile(&root)
        .ok_or_else(|| AppError::new("profile_not_found", "No se encontró ningún perfil .me3 de Daybreak"))?;
    let mods = profile::list_profile_mods(&root, &profile_path, &[])?;
    if enabled {
        cfg.disabled_natives = mods
            .mods
            .iter()
            .filter(|m| m.toggleable)
            .map(|m| m.path.clone())
            .collect();
    } else {
        cfg.disabled_natives.clear();
    }
    let saved = state.set(cfg)?;
    logging::info(&format!(
        "Modo seguro {}",
        if enabled { "activado" } else { "desactivado" }
    ));
    Ok(saved)
}

#[tauri::command]
async fn restore_official_profile(state: State<'_, ConfigState>) -> AppResult<RestoreProfileResult> {
    let mut cfg = state.get();
    let root = path_of(&cfg.daybreak_dir)
        .ok_or_else(|| AppError::new("not_configured", "Seleccioná primero la carpeta de DAYBREAK"))?;
    logging::info(&format!(
        "Descargando perfil oficial desde {}",
        profile::OFFICIAL_PROFILE_URL
    ));
    let text = profile::fetch_official_profile().await?;
    let target = detect::find_profile(&root).unwrap_or_else(|| {
        root.join("Daybreak Launcher - 2.1.9 Hotfix-1.me3")
    });
    let backup = profile::install_official_profile(&root, &target, &text)?;
    cfg.disabled_natives.clear();
    let saved = state.set(cfg)?;
    logging::info(&format!(
        "Perfil oficial restaurado en {}{}",
        target.display(),
        backup
            .as_ref()
            .map(|b| format!(" (copia de seguridad: {})", b.display()))
            .unwrap_or_default()
    ));
    Ok(RestoreProfileResult {
        config: saved,
        profile_path: target.to_string_lossy().to_string(),
        backup_path: backup.map(|p| p.to_string_lossy().to_string()),
    })
}

#[tauri::command]
fn get_diagnostics(state: State<'_, ConfigState>) -> Diagnostics {
    let cfg = state.get();
    let game_dir = path_of(&cfg.game_dir);
    let daybreak_dir = path_of(&cfg.daybreak_dir);
    let profile_path = daybreak_dir.as_deref().and_then(detect::find_profile);
    let mut profile_paths: Vec<PathBuf> = Vec::new();
    if let Some(p) = &profile_path {
        profile_paths.push(p.clone());
    }
    if let Some(root) = &daybreak_dir {
        // Incluimos siempre el perfil temporal: aunque ya se haya borrado, me3 deja sus logs
        // en la carpeta de logs con ese nombre cuando se lanzó con mods desactivados.
        profile_paths.push(profile::generated_profile_path(root));
    }
    let latest_me3_log = launch::latest_me3_log(&profile_paths, SystemTime::UNIX_EPOCH);
    let latest_crash_dump =
        game_dir.as_deref().and_then(|g| launch::newest_crash_dump(g, SystemTime::UNIX_EPOCH));
    let safe_mode = match (&daybreak_dir, &profile_path) {
        (Some(root), Some(prof)) => profile::list_profile_mods(root, prof, &cfg.disabled_natives)
            .map(|m| m.safe_mode)
            .unwrap_or(false),
        _ => false,
    };
    let profile_name = profile_path
        .as_ref()
        .and_then(|p| p.file_name().map(|n| n.to_string_lossy().to_string()));
    let full_report = state
        .path
        .parent()
        .and_then(|parent| full_bundle::load_last_report(&parent.join("full-report-cache.json")));
    Diagnostics {
        launcher_version: env!("CARGO_PKG_VERSION").to_string(),
        launcher_log: logging::log_path().map(|p| p.to_string_lossy().to_string()),
        me3_output_log: launch::launch_output_path().to_string_lossy().to_string(),
        latest_me3_log: latest_me3_log.map(|p| p.to_string_lossy().to_string()),
        latest_crash_dump: latest_crash_dump.map(|p| p.to_string_lossy().to_string()),
        crash_dumps_dir: game_dir
            .as_ref()
            .map(|g| g.join("SeamlessCoop").join("crashdumps").to_string_lossy().to_string()),
        daybreak_logs_dir: daybreak_dir
            .as_ref()
            .map(|d| d.join("logs").to_string_lossy().to_string()),
        game_running: !launch::game_pids().is_empty(),
        steam_running: steam::is_running(),
        profile_path: profile_path.map(|p| p.to_string_lossy().to_string()),
        profile_name,
        me3_version: me3_version(&cfg.me3_path),
        me3_path: cfg.me3_path.clone(),
        daybreak_dir: cfg.daybreak_dir.clone(),
        game_dir: cfg.game_dir.clone(),
        disabled_natives: cfg.disabled_natives.clone(),
        safe_mode,
        full_snapshot_version: full_report.as_ref().map(|r| r.version.clone()),
        full_missing_count: full_report.as_ref().map(|r| r.missing_count),
        full_mismatched_count: full_report.as_ref().map(|r| r.mismatched_count),
        full_sample: full_report
            .as_ref()
            .map(|r| {
                r.sample_files
                    .iter()
                    .take(10)
                    .map(|f| f.path.clone())
                    .collect()
            })
            .unwrap_or_default(),
    }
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
fn open_file(path: String) -> AppResult<()> {
    launch::open_file(&path)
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
        .plugin(tauri_plugin_notification::init())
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
            tray::install_close_handler(app);
            if let Err(e) = tray::setup_tray(app) {
                logging::warn(&format!("No se pudo crear el ícono de la bandeja: {e}"));
            }
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_config,
            save_config,
            detect_paths,
            check_install,
            check_mod,
            apply_updates,
            check_full_install,
            repair_full_install,
            verify_pack,
            ping_pack_version,
            install_modengine,
            restore_latest_save,
            set_discord_presence,
            launch_game,
            get_runtime_status,
            close_game,
            start_steam,
            get_profile_mods,
            set_mod_enabled,
            set_safe_mode,
            restore_official_profile,
            get_diagnostics,
            open_logs,
            open_path,
            open_file,
            get_log_path
        ])
        .run(tauri::generate_context!())
        .expect("error while running Daybreak Launcher");
}
