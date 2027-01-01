use crate::config::join_under;
use crate::error::{AppError, AppResult};
use crate::logging;
use crate::manifest::Manifest;
use crate::verify::{build_cache, save_cache, verify_against_manifest};
use futures_util::stream::{self, StreamExt};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

#[derive(Debug, Clone, Serialize)]
pub struct UpdateProgress {
    pub phase: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub files_done: u32,
    pub files_total: u32,
    pub current_file: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct UpdateSummary {
    pub updated_files: usize,
    pub downloaded_bytes: u64,
    pub version: String,
}

struct SharedProgress {
    bytes_done: AtomicU64,
    bytes_total: u64,
    files_done: AtomicU32,
    files_total: u32,
    current_file: Mutex<String>,
}

impl SharedProgress {
    fn snapshot(&self, phase: &str) -> UpdateProgress {
        UpdateProgress {
            phase: phase.to_string(),
            bytes_done: self.bytes_done.load(Ordering::Relaxed),
            bytes_total: self.bytes_total,
            files_done: self.files_done.load(Ordering::Relaxed),
            files_total: self.files_total,
            current_file: self
                .current_file
                .lock()
                .map(|s| s.clone())
                .unwrap_or_default(),
        }
    }
}

fn temp_path_for(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    target.with_file_name(format!(".{name}.daybreak-part"))
}

fn download_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(format!("DaybreakLauncher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::http("No se pudo inicializar el cliente de descargas", e))
}

async fn download_one(
    client: &reqwest::Client,
    root: &Path,
    file: &crate::manifest::ManifestFile,
    url: &str,
    progress: Arc<SharedProgress>,
) -> AppResult<u64> {
    let target = join_under(root, &file.path)?;
    if let Some(parent) = target.parent() {
        tokio::fs::create_dir_all(parent)
            .await
            .map_err(|e| AppError::io(format!("No se pudo crear la carpeta para {}", file.path), e))?;
    }
    let tmp = temp_path_for(&target);
    let expected_sha = file.sha256.trim().to_lowercase();
    let mut last_error: Option<AppError> = None;

    for attempt in 1..=3u32 {
        if let Ok(mut cur) = progress.current_file.lock() {
            *cur = file.path.clone();
        }
        let start_bytes = progress.bytes_done.load(Ordering::Relaxed);
        let result: AppResult<u64> = async {
            let resp = client
                .get(url)
                .send()
                .await
                .map_err(|e| AppError::http(format!("Error de red al descargar {}", file.path), e))?;
            let status = resp.status();
            if !status.is_success() {
                return Err(AppError::new(
                    "download_error",
                    format!("El servidor respondió {status} al descargar {}", file.path),
                ));
            }
            let mut out = tokio::fs::File::create(&tmp)
                .await
                .map_err(|e| AppError::io(format!("No se pudo crear el archivo temporal para {}", file.path), e))?;
            let mut hasher = Sha256::new();
            let mut size = 0u64;
            let mut body = resp.bytes_stream();
            while let Some(chunk) = body.next().await {
                let chunk = chunk.map_err(|e| {
                    AppError::http(format!("Se cortó la descarga de {}", file.path), e)
                })?;
                out.write_all(&chunk)
                    .await
                    .map_err(|e| AppError::io(format!("No se pudo escribir {}", file.path), e))?;
                hasher.update(&chunk);
                size += chunk.len() as u64;
                progress.bytes_done.fetch_add(chunk.len() as u64, Ordering::Relaxed);
            }
            out.flush()
                .await
                .map_err(|e| AppError::io(format!("No se pudo guardar {}", file.path), e))?;
            out.sync_all()
                .await
                .map_err(|e| AppError::io(format!("No se pudo sincronizar {}", file.path), e))?;
            drop(out);

            if size != file.size {
                return Err(AppError::new(
                    "download_error",
                    format!(
                        "Tamaño incorrecto para {}: se esperaban {} bytes y llegaron {}",
                        file.path, file.size, size
                    ),
                ));
            }
            let digest = hex::encode(hasher.finalize());
            if digest != expected_sha {
                return Err(AppError::new(
                    "checksum_error",
                    format!("El SHA-256 de {} no coincide con el manifiesto", file.path),
                )
                .with_detail(format!("esperado {expected_sha}, recibido {digest}")));
            }

            // Reemplazo atómico: renombrar el temporal encima del destino.
            if let Err(first) = tokio::fs::rename(&tmp, &target).await {
                let _ = tokio::fs::remove_file(&target).await;
                tokio::fs::rename(&tmp, &target).await.map_err(|e| {
                    AppError::io(
                        format!("No se pudo reemplazar {}", file.path),
                        format!("{first}; {e}"),
                    )
                })?;
            }
            Ok(size)
        }
        .await;

        match result {
            Ok(size) => {
                progress.files_done.fetch_add(1, Ordering::Relaxed);
                return Ok(size);
            }
            Err(e) => {
                // Descontamos los bytes parciales del intento fallido.
                let now = progress.bytes_done.load(Ordering::Relaxed);
                let delta = now.saturating_sub(start_bytes);
                progress.bytes_done.fetch_sub(delta, Ordering::Relaxed);
                let _ = tokio::fs::remove_file(&tmp).await;
                logging::warn(&format!(
                    "Descarga fallida de {} (intento {}/3): {}",
                    file.path, attempt, e
                ));
                last_error = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(800 * attempt as u64)).await;
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| {
        AppError::new("download_error", format!("No se pudo descargar {}", file.path))
    }))
}

pub async fn apply_update(
    app: AppHandle,
    root: PathBuf,
    manifest: Manifest,
    cache_path: PathBuf,
) -> AppResult<UpdateSummary> {
    if !root.is_dir() {
        return Err(AppError::new(
            "invalid_path",
            "La carpeta de DAYBREAK no existe o no es válida",
        ));
    }
    let plan = verify_against_manifest(&root, &manifest, |_| {})?;
    if plan.files_to_update.is_empty() {
        return Ok(UpdateSummary {
            updated_files: 0,
            downloaded_bytes: 0,
            version: manifest.version.clone(),
        });
    }

    let by_path: HashMap<String, &crate::manifest::ManifestFile> = manifest
        .files
        .iter()
        .map(|f| (f.path.clone(), f))
        .collect();
    let mut items: Vec<(crate::manifest::ManifestFile, String)> = Vec::new();
    let mut total_bytes = 0u64;
    for need in &plan.files_to_update {
        let file = by_path.get(&need.path).ok_or_else(|| {
            AppError::new("manifest_error", format!("Archivo no encontrado en el manifiesto: {}", need.path))
        })?;
        let url = manifest.resolved_url(file)?;
        total_bytes += file.size;
        items.push(((*file).clone(), url));
    }

    logging::info(&format!(
        "Actualizando {} archivos ({} bytes) a la versión {}",
        items.len(),
        total_bytes,
        manifest.version
    ));
    let progress = Arc::new(SharedProgress {
        bytes_done: AtomicU64::new(0),
        bytes_total: total_bytes,
        files_done: AtomicU32::new(0),
        files_total: items.len() as u32,
        current_file: Mutex::new(String::new()),
    });
    let stop = Arc::new(AtomicBool::new(false));

    // Emisor periodico de progreso hacia el frontend.
    let reporter = {
        let app = app.clone();
        let progress = progress.clone();
        let stop = stop.clone();
        tauri::async_runtime::spawn(async move {
            let mut interval = tokio::time::interval(Duration::from_millis(120));
            loop {
                interval.tick().await;
                if stop.load(Ordering::Relaxed) {
                    break;
                }
                let _ = app.emit("update-progress", progress.snapshot("downloading"));
            }
        })
    };

    let client = download_client()?;
    let root_for_tasks = root.clone();
    let results: Vec<AppResult<(crate::manifest::ManifestFile, u64)>> = stream::iter(items.into_iter().map(
        |(file, url)| {
            let client = client.clone();
            let root = root_for_tasks.clone();
            let progress = progress.clone();
            async move {
                let size = download_one(&client, &root, &file, &url, progress).await?;
                Ok((file, size))
            }
        },
    ))
    .buffer_unordered(4)
    .collect()
    .await;

    stop.store(true, Ordering::Relaxed);
    let _ = reporter.await;

    let mut updated_files = 0usize;
    let mut downloaded_bytes = 0u64;
    let mut errors: Vec<AppError> = Vec::new();
    for res in results {
        match res {
            Ok((file, size)) => {
                updated_files += 1;
                downloaded_bytes += size;
                logging::info(&format!("Actualizado: {} ({} bytes)", file.path, size));
            }
            Err(e) => {
                logging::error(&format!("Error actualizando: {e}"));
                errors.push(e);
            }
        }
    }

    let _ = app.emit("update-progress", progress.snapshot("done"));

    if let Some(first) = errors.into_iter().next() {
        let detail = if updated_files > 0 {
            format!(
                "Se actualizaron {updated_files} archivos antes de que ocurriera el error. Vuelve a intentar para completar el resto. Detalle: {}",
                first.detail.clone().unwrap_or_default()
            )
        } else {
            first.detail.clone().unwrap_or_default()
        };
        return Err(AppError::new(first.code, first.message).with_detail(detail));
    }

    // Todos los archivos quedaron verificados (los existentes en el plan y los descargados
    // con SHA-256). Guardamos la caché para que la comprobación posterior sea rápida.
    match build_cache(&root, &manifest) {
        Ok(cache) => {
            if let Err(e) = save_cache(&cache_path, &cache) {
                logging::warn(&format!("No se pudo guardar la caché tras actualizar: {e}"));
            }
        }
        Err(e) => logging::warn(&format!("No se pudo construir la caché tras actualizar: {e}")),
    }

    Ok(UpdateSummary {
        updated_files,
        downloaded_bytes,
        version: manifest.version.clone(),
    })
}
