use crate::config::Config;
use crate::detect::{analyze_install, InstallReport};
use crate::error::{AppError, AppResult};
use crate::logging;
use crate::profile;
use crate::steam;
use serde::Serialize;
use std::fs::OpenOptions;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

#[derive(Debug, Clone, Serialize)]
pub struct LaunchResult {
    pub started: bool,
    pub message: String,
    pub warning: Option<String>,
}

const POLL_INTERVAL: Duration = Duration::from_millis(500);
const APPEAR_TIMEOUT: Duration = Duration::from_secs(30);
/// Tras aparecer nightreign.exe lo vigilamos un rato para detectar cierres tempranos
/// (por ejemplo, un error fatal de Seamless Coop / nrsc.dll que aborta el proceso).
const STABLE_FOR: Duration = Duration::from_secs(5);

fn report_for(config: &Config) -> InstallReport {
    let path_of = |v: &Option<String>| -> Option<PathBuf> {
        v.as_ref()
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(PathBuf::from)
    };
    let game = path_of(&config.game_dir);
    let daybreak = path_of(&config.daybreak_dir);
    let me3 = path_of(&config.me3_path);
    analyze_install(game.as_deref(), daybreak.as_deref(), me3.as_deref())
}

#[cfg(windows)]
fn parse_tasklist_csv(text: &str) -> Vec<u32> {
    let mut pids = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with('"') {
            continue;
        }
        let fields: Vec<&str> = line.split("\",\"").collect();
        if fields.len() < 2 {
            continue;
        }
        let name = fields[0].trim_matches('"');
        if !name.eq_ignore_ascii_case("nightreign.exe") {
            continue;
        }
        let pid = fields[1].trim_matches('"').parse::<u32>().unwrap_or(0);
        pids.push(pid);
    }
    pids
}

/// Devuelve los PIDs de nightreign.exe en ejecución (vacío si no hay ninguno).
pub(crate) fn game_pids() -> Vec<u32> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq nightreign.exe", "/FO", "CSV", "/NH"])
            .creation_flags(0x08000000)
            .output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            return parse_tasklist_csv(&text);
        }
        Vec::new()
    }
    #[cfg(not(windows))]
    {
        let out = Command::new("pgrep").args(["-x", "nightreign.exe"]).output();
        if let Ok(out) = out {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter_map(|l| l.trim().parse::<u32>().ok())
                    .collect();
            }
        }
        Vec::new()
    }
}

fn system_time_ms(t: SystemTime) -> u128 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn mtime_ms(meta: &std::fs::Metadata) -> u128 {
    meta.modified().map(system_time_ms).unwrap_or(0)
}

fn cutoff_ms(since: SystemTime) -> u128 {
    system_time_ms(since.checked_sub(Duration::from_secs(3)).unwrap_or(since))
}

pub(crate) fn launch_output_path() -> PathBuf {
    logging::log_path()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()))
        .unwrap_or_else(std::env::temp_dir)
        .join("me3-launch.log")
}

/// Busca el crash dump más reciente de Seamless Coop creado a partir de `since`.
pub(crate) fn newest_crash_dump(game_dir: &Path, since: SystemTime) -> Option<PathBuf> {
    let dir = game_dir
        .join("SeamlessCoop")
        .join("crashdumps")
        .join("reports");
    let cutoff = cutoff_ms(since);
    let mut best: Option<(u128, PathBuf)> = None;
    let rd = std::fs::read_dir(&dir).ok()?;
    for entry in rd.flatten() {
        let path = entry.path();
        let is_dmp = path
            .extension()
            .map(|x| x.eq_ignore_ascii_case("dmp"))
            .unwrap_or(false);
        if !is_dmp {
            continue;
        }
        let meta = match entry.metadata() {
            Ok(m) if m.is_file() => m,
            _ => continue,
        };
        let mtime = mtime_ms(&meta);
        if mtime >= cutoff && best.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
            best = Some((mtime, path));
        }
    }
    best.map(|(_, p)| p)
}

/// Busca el log más reciente de me3 para cualquiera de los perfiles dados,
/// creado a partir de `since`.
pub(crate) fn latest_me3_log(profile_paths: &[PathBuf], since: SystemTime) -> Option<PathBuf> {
    let mut stems: Vec<String> = Vec::new();
    for p in profile_paths {
        if let Some(stem) = p.file_stem().map(|s| s.to_string_lossy().to_string()) {
            if !stem.is_empty() && !stems.contains(&stem) {
                stems.push(stem);
            }
        }
    }
    if stems.is_empty() {
        return None;
    }
    let mut bases: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if !bases.iter().any(|x| x == &p) {
            bases.push(p);
        }
    };
    if let Some(local) = std::env::var_os("LOCALAPPDATA") {
        add(PathBuf::from(local).join("garyttierney").join("me3"));
    }
    if let Some(xdg) = std::env::var_os("XDG_DATA_HOME") {
        add(PathBuf::from(xdg).join("garyttierney").join("me3"));
    }
    if let Some(home) = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE")) {
        add(PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("garyttierney")
            .join("me3"));
    }

    let cutoff = cutoff_ms(since);
    let mut best: Option<(u128, PathBuf)> = None;
    for base in bases {
        for stem in &stems {
            let dir = base.join("data").join("logs").join(stem);
            let rd = match std::fs::read_dir(&dir) {
                Ok(rd) => rd,
                Err(_) => continue,
            };
            for entry in rd.flatten() {
                let path = entry.path();
                let is_log = path
                    .extension()
                    .map(|x| x.eq_ignore_ascii_case("log"))
                    .unwrap_or(false);
                if !is_log {
                    continue;
                }
                let meta = match entry.metadata() {
                    Ok(m) if m.is_file() => m,
                    _ => continue,
                };
                let mtime = mtime_ms(&meta);
                if mtime >= cutoff && best.as_ref().map(|(t, _)| mtime > *t).unwrap_or(true) {
                    best = Some((mtime, path));
                }
            }
        }
    }
    best.map(|(_, p)| p)
}

struct GeneratedProfileGuard(PathBuf);

impl Drop for GeneratedProfileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn build_failure_detail(
    game_dir: &Path,
    profile_paths: &[PathBuf],
    output_path: &Path,
    since: SystemTime,
    lead: &str,
) -> String {
    let mut lines: Vec<String> = vec![lead.to_string()];
    lines.push(
        "Si el juego se cerró a los pocos segundos suele ser un error fatal de un mod (por ejemplo, el cartel «Seamless Coop - Fatal Error» de nrsc.dll). Podés probar el Modo seguro para apagar los mods opcionales.".to_string(),
    );
    if let Some(dump) = newest_crash_dump(game_dir, since) {
        lines.push(format!(
            "Crash dump de Seamless Coop detectado: {}",
            dump.display()
        ));
    }
    if let Some(log) = latest_me3_log(profile_paths, since) {
        lines.push(format!("Último log de me3: {}", log.display()));
    }
    lines.push(format!("Salida de me3: {}", output_path.display()));
    lines.join("\n")
}

async fn ensure_steam_running() -> AppResult<()> {
    if steam::is_running() {
        return Ok(());
    }
    logging::info("Steam no está abierto; intentando iniciarlo antes de lanzar el juego");
    if let Err(e) = steam::start_steam() {
        logging::warn(&format!("No se pudo iniciar Steam: {e}"));
        return Err(AppError::new("steam_not_running", "Steam no está abierto").with_detail(
            "No se pudo iniciar Steam automáticamente. Abrilo manualmente y volvé a intentar.",
        ));
    }
    let started_at = Instant::now();
    while started_at.elapsed() < Duration::from_secs(25) {
        tokio::time::sleep(Duration::from_millis(500)).await;
        if steam::is_running() {
            logging::info("Steam iniciado; esperando a que termine de abrir...");
            tokio::time::sleep(Duration::from_secs(3)).await;
            return Ok(());
        }
    }
    Err(AppError::new("steam_not_running", "Steam no está abierto").with_detail(
        "El launcher intentó iniciar Steam pero no apareció. Abrilo manualmente y volvé a intentar.",
    ))
}

fn emit_stage(app: Option<&tauri::AppHandle>, stage: &str) {
    if let Some(app) = app {
        use tauri::Emitter;
        let _ = app.emit("launch-stage", stage.to_string());
    }
}

pub async fn launch_game(
    config: &Config,
    app: Option<&tauri::AppHandle>,
) -> AppResult<LaunchResult> {
    let report = report_for(config);
    let mut problems: Vec<String> = Vec::new();
    if !report.game.valid {
        problems.extend(report.game.issues.iter().cloned());
    }
    if !report.daybreak.valid {
        problems.extend(report.daybreak.issues.iter().cloned());
    }
    if !report.me3.valid {
        problems.extend(report.me3.issues.iter().cloned());
    }
    if !problems.is_empty() {
        return Err(AppError::new(
            "launch_not_ready",
            "No se puede iniciar el juego: revisa el estado de instalación",
        )
        .with_detail(problems.join("\n")));
    }

    let game_dir = PathBuf::from(&report.game.path);
    let daybreak_dir = PathBuf::from(&report.daybreak.path);
    let me3 = PathBuf::from(
        report
            .me3
            .path
            .clone()
            .ok_or_else(|| AppError::new("launch_not_ready", "No se encontró me3"))?,
    );
    let profile_path = report
        .daybreak
        .profile_path
        .clone()
        .map(PathBuf::from)
        .ok_or_else(|| AppError::new("launch_not_ready", "No se encontró el perfil .me3 de Daybreak"))?;
    let game_exe = game_dir.join("nightreign.exe");

    if !game_pids().is_empty() {
        return Err(AppError::new(
            "game_already_running",
            "ELDEN RING NIGHTREIGN ya está en ejecución",
        )
        .with_detail("Cierra el juego antes de volver a iniciarlo desde el launcher."));
    }

    emit_stage(
        app,
        if steam::is_running() {
            "launching"
        } else {
            "steam"
        },
    );
    ensure_steam_running().await?;
    emit_stage(app, "launching");

    // Respaldo silencioso de saves antes de lanzar (nunca bloquea el inicio).
    {
        let backup_root = daybreak_dir.clone();
        match tokio::task::spawn_blocking(move || crate::saves::backup_saves(&backup_root)).await {
            Ok(Ok(summary)) => {
                if summary.files_copied > 0 {
                    logging::info(&format!(
                        "Respaldo de saves: {} archivos en {}",
                        summary.files_copied,
                        summary.backup_path.as_deref().unwrap_or("—")
                    ));
                }
            }
            Ok(Err(e)) => logging::warn(&format!("Respaldo de saves omitido: {e}")),
            Err(e) => logging::warn(&format!("Respaldo de saves interrumpido: {e}")),
        }
    }

    // Si el usuario apagó mods opcionales, generamos un perfil temporal sin esas nativas.
    let generated = profile::write_filtered_profile(
        &daybreak_dir,
        &profile_path,
        &config.disabled_natives,
    )?;
    let _generated_guard = generated.clone().map(GeneratedProfileGuard);
    let effective_profile = generated.unwrap_or_else(|| profile_path.clone());
    let mut profile_paths = vec![profile_path.clone()];
    if !profile_paths.contains(&effective_profile) {
        profile_paths.push(effective_profile.clone());
    }
    if !config.disabled_natives.is_empty() {
        logging::info(&format!(
            "Mods desactivados: {} (perfil usado: {})",
            config.disabled_natives.join(", "),
            effective_profile.display()
        ));
    }

    logging::info(&format!(
        "Iniciando juego: me3={} profile={} game={} cwd={}",
        me3.display(),
        effective_profile.display(),
        game_exe.display(),
        daybreak_dir.display()
    ));

    let output_path = launch_output_path();
    let header = format!(
        "[launcher] {} launch -p \"{}\" -g nightreign -e \"{}\" --skip-steam-init true\n",
        me3.display(),
        effective_profile.display(),
        game_exe.display()
    );
    let _ = std::fs::write(&output_path, header);
    logging::info(&format!("Salida de me3 redirigida a {}", output_path.display()));

    let launch_marker = SystemTime::now();
    let mut cmd = Command::new(&me3);
    cmd.arg("launch")
        .arg("-p")
        .arg(&effective_profile)
        .arg("-g")
        .arg("nightreign")
        .arg("-e")
        .arg(&game_exe)
        .arg("--skip-steam-init")
        .arg("true")
        .current_dir(&daybreak_dir)
        .stdin(Stdio::null());

    if let Ok(stdout_file) = OpenOptions::new().append(true).open(&output_path) {
        cmd.stdout(Stdio::from(stdout_file));
        if let Ok(stderr_file) = OpenOptions::new().append(true).open(&output_path) {
            cmd.stderr(Stdio::from(stderr_file));
        }
    }

    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    #[cfg(not(windows))]
    {
        // En Linux Proton/OnlineFix necesita cargar el proxy winmm y OnlineFix64.
        if std::env::var_os("WINEDLLOVERRIDES").is_none() {
            cmd.env("WINEDLLOVERRIDES", "winmm=n,b;OnlineFix64=n,b");
        }
    }

    let mut child = cmd.spawn().map_err(|e| {
        AppError::new(
            "launch_failed",
            format!("No se pudo ejecutar me3: {}", me3.display()),
        )
        .with_detail(e.to_string())
    })?;
    logging::info(&format!("me3 lanzado con PID {}", child.id()));

    // Esperamos a que aparezca el proceso del juego.
    let started_at = Instant::now();
    let mut game_pid: Option<u32> = None;
    while started_at.elapsed() < APPEAR_TIMEOUT {
        tokio::time::sleep(POLL_INTERVAL).await;
        let pids = game_pids();
        if let Some(pid) = pids.first().copied() {
            game_pid = Some(pid);
            break;
        }
        if let Ok(Some(status)) = child.try_wait() {
            logging::error(&format!(
                "me3 terminó antes de que apareciera nightreign.exe: {}",
                status
            ));
            let detail = build_failure_detail(
                &game_dir,
                &profile_paths,
                &output_path,
                launch_marker,
                &format!(
                    "me3 terminó antes de que apareciera nightreign.exe (código de salida: {}).",
                    status
                        .code()
                        .map(|c| c.to_string())
                        .unwrap_or_else(|| "desconocido".to_string())
                ),
            );
            return Err(AppError::new(
                "launch_failed",
                "El juego no llegó a iniciarse (me3 terminó antes de tiempo)",
            )
            .with_detail(detail));
        }
    }

    let Some(game_pid) = game_pid else {
        logging::error("nightreign.exe no apareció después de lanzar me3");
        let detail = build_failure_detail(
            &game_dir,
            &profile_paths,
            &output_path,
            launch_marker,
            "nightreign.exe no apareció en ejecución después de 30 segundos.",
        );
        return Err(AppError::new(
            "launch_failed",
            "El juego no llegó a iniciarse (nightreign.exe no aparece en ejecución)",
        )
        .with_detail(detail));
    };

    logging::info(&format!(
        "nightreign.exe detectado (PID {}), comprobando que se mantenga abierto...",
        game_pid
    ));

    // Confirmamos que el proceso siga vivo un rato: si el juego aborta al iniciar
    // (por ejemplo por un error fatal de Seamless Coop) lo detectamos acá.
    let appeared_at = Instant::now();
    while appeared_at.elapsed() < STABLE_FOR {
        tokio::time::sleep(POLL_INTERVAL).await;
        let pids = game_pids();
        let still_running = pids.iter().any(|p| *p == game_pid) || (game_pid == 0 && !pids.is_empty());
        if !still_running {
            let secs = appeared_at.elapsed().as_secs_f32().max(0.1);
            logging::error(&format!(
                "nightreign.exe (PID {}) se cerró inesperadamente {:.1}s después de aparecer",
                game_pid, secs
            ));
            let detail = build_failure_detail(
                &game_dir,
                &profile_paths,
                &output_path,
                launch_marker,
                &format!(
                    "nightreign.exe apareció pero se cerró inesperadamente {:.1} s después de iniciar.",
                    secs
                ),
            );
            return Err(AppError::new(
                "game_exited_early",
                "El juego se cerró inesperadamente al iniciar",
            )
            .with_detail(detail));
        }
    }

    logging::info(&format!("Juego iniciado y estable (PID {})", game_pid));
    emit_stage(app, "running");
    Ok(LaunchResult {
        started: true,
        message: "Juego iniciado".to_string(),
        warning: None,
    })
}

pub fn close_game() -> AppResult<()> {
    if game_pids().is_empty() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("taskkill")
            .args(["/IM", "nightreign.exe", "/F", "/T"])
            .creation_flags(0x08000000)
            .output()
            .map_err(|e| AppError::io("No se pudo cerrar el juego", e))?;
        if !out.status.success() {
            let detail = format!(
                "{}{}",
                String::from_utf8_lossy(&out.stdout),
                String::from_utf8_lossy(&out.stderr)
            );
            return Err(
                AppError::new("close_failed", "No se pudo cerrar el juego")
                    .with_detail(detail.trim().to_string()),
            );
        }
    }
    #[cfg(not(windows))]
    {
        let status = Command::new("pkill")
            .args(["-9", "-x", "nightreign.exe"])
            .status()
            .map_err(|e| AppError::io("No se pudo cerrar el juego", e))?;
        if !status.success() {
            return Err(AppError::new(
                "close_failed",
                "No se pudo cerrar el juego",
            ));
        }
    }
    Ok(())
}

pub fn open_in_file_manager(path: &str) -> AppResult<()> {
    let p = PathBuf::from(path);
    if !p.exists() {
        return Err(AppError::new(
            "not_found",
            format!("La ruta no existe: {path}"),
        ));
    }
    #[cfg(windows)]
    {
        Command::new("explorer")
            .arg(&p)
            .spawn()
            .map_err(|e| AppError::io("No se pudo abrir el explorador de archivos", e))?;
    }
    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(&p)
            .spawn()
            .map_err(|e| AppError::io("No se pudo abrir el gestor de archivos", e))?;
    }
    Ok(())
}

/// Abre un archivo con la aplicación predeterminada del sistema.
pub fn open_file(path: &str) -> AppResult<()> {
    let p = PathBuf::from(path);
    if !p.exists() {
        return Err(AppError::new(
            "not_found",
            format!("La ruta no existe: {path}"),
        ));
    }
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        Command::new("cmd")
            .args(["/C", "start", "", path])
            .creation_flags(0x08000000)
            .spawn()
            .map_err(|e| AppError::io("No se pudo abrir el archivo", e))?;
    }
    #[cfg(not(windows))]
    {
        Command::new("xdg-open")
            .arg(&p)
            .spawn()
            .map_err(|e| AppError::io("No se pudo abrir el archivo", e))?;
    }
    Ok(())
}
