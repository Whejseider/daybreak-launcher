use crate::config::safe_relative_path;
use crate::error::{AppError, AppResult};
use crate::logging;
use futures_util::StreamExt;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

pub const MODENGINE_VERSION: &str = "0.14.0";
pub const MODENGINE_ASSET: &str = "me3-windows-amd64.zip";
pub const MODENGINE_ASSET_SIZE: u64 = 7_598_225;
pub const MODENGINE_SHA256: &str =
    "9b8f07c83a6afb97c1e5d6c31cd61090eec284b35c37ec98f3d61a7bcc632b52";
pub const MODENGINE_URL: &str =
    "https://github.com/garyttierney/me3/releases/download/v0.14.0/me3-windows-amd64.zip";

#[derive(Debug, Clone, Serialize)]
pub struct ModEngineInstallProgress {
    pub phase: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub current_file: String,
}

fn defender_hint() -> String {
    "Revisá Windows Defender / Smart App Control: puede haber bloqueado la descarga o el ejecutable. Agregá la carpeta del launcher a las exclusiones del antivirus e intentá de nuevo.".to_string()
}

/// Descarga la versión fijada de ModEngine3, verifica su SHA-256 y la instala en
/// `install_dir` (queda `<install_dir>/bin/me3.exe`). Devuelve la ruta al ejecutable.
pub async fn install_modengine(app: &AppHandle, install_dir: &Path) -> AppResult<PathBuf> {
    #[cfg(not(windows))]
    {
        let _ = install_dir;
        return Err(AppError::new(
            "unsupported_platform",
            "La instalación automática de ModEngine3 está disponible en Windows",
        ));
    }
    #[cfg(windows)]
    {
        install_modengine_inner(app, install_dir).await
    }
}

#[cfg(windows)]
async fn install_modengine_inner(app: &AppHandle, install_dir: &Path) -> AppResult<PathBuf> {
    let client = reqwest::Client::builder()
        .user_agent(format!("DaybreakLauncher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::http("No se pudo inicializar el cliente de descargas", e))?;

    if let Some(parent) = install_dir.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| AppError::io("No se pudo crear la carpeta de instalación de ModEngine3", e))?;
    }
    let stamp = chrono::Local::now().format("%Y%m%d%H%M%S").to_string();
    let zip_path = std::env::temp_dir().join(format!(
        "daybreak-me3-{}-{}.zip",
        std::process::id(),
        stamp
    ));
    let staging = install_dir.with_file_name(format!(
        "modengine-staging-{}-{}",
        std::process::id(),
        stamp
    ));
    let backup_old = install_dir.with_file_name(format!(
        "modengine-old-{}-{}",
        std::process::id(),
        stamp
    ));

    let emit = |phase: &str, done: u64, current: &str| {
        let _ = app.emit(
            "modengine-install-progress",
            ModEngineInstallProgress {
                phase: phase.to_string(),
                bytes_done: done,
                bytes_total: MODENGINE_ASSET_SIZE,
                current_file: current.to_string(),
            },
        );
    };
    emit("downloading", 0, MODENGINE_ASSET);

    // Descarga con verificación de tamaño y SHA-256.
    let download_result: AppResult<()> = async {
        let resp = client
            .get(MODENGINE_URL)
            .send()
            .await
            .map_err(|e| {
                AppError::http(
                    "No se pudo conectar con GitHub para descargar ModEngine3",
                    format!("{e}. {}", defender_hint()),
                )
            })?;
        let status = resp.status();
        if !status.is_success() {
            return Err(AppError::new(
                "download_error",
                format!("GitHub respondió {status} al descargar ModEngine3"),
            ));
        }
        let mut out = tokio::fs::File::create(&zip_path).await.map_err(|e| {
            AppError::io("No se pudo crear el archivo temporal de ModEngine3", e)
        })?;
        let mut hasher = Sha256::new();
        let mut size = 0u64;
        let mut last_emit = 0u64;
        let mut body = resp.bytes_stream();
        while let Some(chunk) = body.next().await {
            let chunk = chunk.map_err(|e| {
                AppError::http("Se cortó la descarga de ModEngine3", e)
            })?;
            out.write_all(&chunk).await.map_err(|e| {
                AppError::io("No se pudo escribir la descarga de ModEngine3", e)
            })?;
            hasher.update(&chunk);
            size += chunk.len() as u64;
            if size - last_emit >= 256 * 1024 {
                emit("downloading", size, MODENGINE_ASSET);
                last_emit = size;
            }
        }
        out.flush()
            .await
            .map_err(|e| AppError::io("No se pudo guardar la descarga de ModEngine3", e))?;
        out.sync_all()
            .await
            .map_err(|e| AppError::io("No se pudo sincronizar la descarga de ModEngine3", e))?;
        drop(out);
        emit("downloading", size, MODENGINE_ASSET);

        if size != MODENGINE_ASSET_SIZE {
            return Err(AppError::new(
                "download_error",
                format!(
                    "Tamaño incorrecto en la descarga de ModEngine3: se esperaban {MODENGINE_ASSET_SIZE} bytes y llegaron {size}"
                ),
            ));
        }
        let digest = hex::encode(hasher.finalize());
        if digest != MODENGINE_SHA256 {
            return Err(AppError::new(
                "checksum_error",
                "El SHA-256 de ModEngine3 no coincide con la versión fijada".to_string(),
            )
            .with_detail(format!(
                "esperado {MODENGINE_SHA256}, recibido {digest}. {}",
                defender_hint()
            )));
        }
        Ok(())
    }
    .await;

    if let Err(e) = download_result {
        let _ = std::fs::remove_file(&zip_path);
        return Err(e);
    }

    // Extracción a staging (protegida contra Zip Slip).
    let _ = std::fs::remove_dir_all(&staging);
    std::fs::create_dir_all(&staging)
        .map_err(|e| AppError::io("No se pudo crear la carpeta temporal de instalación", e))?;
    let extract_result = extract_zip(&zip_path, &staging);
    let _ = std::fs::remove_file(&zip_path);
    extract_result?;
    emit("extracting", MODENGINE_ASSET_SIZE, MODENGINE_ASSET);

    let exe = staging.join("bin").join("me3.exe");
    if !exe.is_file() {
        let _ = std::fs::remove_dir_all(&staging);
        return Err(AppError::new(
            "install_error",
            "El paquete de ModEngine3 no contiene bin/me3.exe",
        ));
    }

    // Intercambio staging -> destino, con respaldo del anterior.
    let mut had_old = false;
    if install_dir.is_dir() {
        std::fs::rename(install_dir, &backup_old).map_err(|e| {
            let _ = std::fs::remove_dir_all(&staging);
            AppError::io(
                "No se pudo reemplazar la instalación anterior de ModEngine3. Cerrá el juego y el launcher si están abiertos e intentá de nuevo",
                format!("{e}. {}", defender_hint()),
            )
        })?;
        had_old = true;
    }
    if let Err(e) = std::fs::rename(&staging, install_dir) {
        if had_old {
            let _ = std::fs::rename(&backup_old, install_dir);
        }
        let _ = std::fs::remove_dir_all(&staging);
        return Err(AppError::io(
            "No se pudo instalar ModEngine3 en la carpeta del launcher",
            format!("{e}. {}", defender_hint()),
        ));
    }
    if had_old {
        let _ = std::fs::remove_dir_all(&backup_old);
    }

    let final_exe = install_dir.join("bin").join("me3.exe");
    logging::info(&format!(
        "ModEngine3 v{MODENGINE_VERSION} instalado en {}",
        final_exe.display()
    ));
    emit("done", MODENGINE_ASSET_SIZE, MODENGINE_ASSET);
    Ok(final_exe)
}

#[cfg(windows)]
fn extract_zip(zip_path: &Path, dest: &Path) -> AppResult<()> {
    let file = std::fs::File::open(zip_path)
        .map_err(|e| AppError::io("No se pudo abrir la descarga de ModEngine3", e))?;
    let mut archive = zip::ZipArchive::new(file).map_err(|e| {
        AppError::new("zip_error", "La descarga de ModEngine3 no es un ZIP válido")
            .with_detail(e.to_string())
    })?;
    for i in 0..archive.len() {
        let mut entry = archive.by_index(i).map_err(|e| {
            AppError::new("zip_error", "No se pudo leer una entrada del ZIP de ModEngine3")
                .with_detail(e.to_string())
        })?;
        let name = entry.name().to_string();
        if entry.is_dir() {
            continue;
        }
        let rel = safe_relative_path(&name)?;
        let out_path = dest.join(rel);
        if let Some(parent) = out_path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::io("No se pudo crear una carpeta de instalación", e))?;
        }
        let mut out = std::fs::File::create(&out_path)
            .map_err(|e| AppError::io(format!("No se pudo escribir {}", out_path.display()), e))?;
        let mut buf = vec![0u8; 64 * 1024];
        loop {
            let n = entry.read(&mut buf).map_err(|e| {
                AppError::io("No se pudo leer el paquete de ModEngine3", e)
            })?;
            if n == 0 {
                break;
            }
            out.write_all(&buf[..n])
                .map_err(|e| AppError::io("No se pudo escribir el paquete de ModEngine3", e))?;
        }
        let _ = out.sync_all();
    }
    Ok(())
}
