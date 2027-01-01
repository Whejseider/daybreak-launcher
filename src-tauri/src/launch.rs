use crate::config::Config;
use crate::detect::{analyze_install, InstallReport};
use crate::error::{AppError, AppResult};
use crate::logging;
use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use std::time::Duration;

#[derive(Debug, Clone, Serialize)]
pub struct LaunchResult {
    pub started: bool,
    pub message: String,
    pub warning: Option<String>,
}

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

fn is_game_running() -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq nightreign.exe", "/NH"])
            .creation_flags(0x08000000)
            .output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout).to_lowercase();
            return text.contains("nightreign.exe");
        }
        false
    }
    #[cfg(not(windows))]
    {
        Command::new("pgrep")
            .args(["-x", "nightreign.exe"])
            .output()
            .map(|o| o.status.success())
            .unwrap_or(false)
    }
}

pub async fn launch_game(config: &Config) -> AppResult<LaunchResult> {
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

    logging::info(&format!(
        "Iniciando juego: me3={} profile={} game={} cwd={}",
        me3.display(),
        profile_path.display(),
        game_exe.display(),
        daybreak_dir.display()
    ));

    let mut cmd = Command::new(&me3);
    cmd.arg("launch")
        .arg("-p")
        .arg(&profile_path)
        .arg("-g")
        .arg("nightreign")
        .arg("-e")
        .arg(&game_exe)
        .arg("--skip-steam-init")
        .arg("true")
        .current_dir(&daybreak_dir);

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

    let child = cmd.spawn().map_err(|e| {
        AppError::new(
            "launch_failed",
            format!("No se pudo ejecutar me3: {}", me3.display()),
        )
        .with_detail(e.to_string())
    })?;
    logging::info(&format!("me3 lanzado con PID {}", child.id()));

    // Esperamos a que aparezca el proceso del juego para detectar fallos tempranos.
    let mut detected = false;
    for _ in 0..25 {
        tokio::time::sleep(Duration::from_millis(800)).await;
        if is_game_running() {
            detected = true;
            break;
        }
    }
    if detected {
        Ok(LaunchResult {
            started: true,
            message: "Juego iniciado".to_string(),
            warning: None,
        })
    } else {
        logging::error("nightreign.exe no apareció después de lanzar me3");
        Err(AppError::new(
            "launch_failed",
            "El juego no llegó a iniciarse (nightreign.exe no aparece en ejecución)",
        )
        .with_detail(
            "Revisa los logs en la carpeta de DAYBREAK (logs/ y dll/ServerRedirector/) o abre la carpeta de logs del launcher.",
        ))
    }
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
