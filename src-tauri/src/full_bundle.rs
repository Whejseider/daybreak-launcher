use crate::config::{join_under, safe_relative_path};
use crate::error::{AppError, AppResult};
use crate::logging;
use crate::verify::{hash_file, FileNeed};
use chrono::Local;
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashSet};
use std::fs::File;
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

pub const FULL_MANIFEST_SCHEMA: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FullPart {
    pub name: String,
    pub size: u64,
    pub sha256: String,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FullFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    /// Índice 1-based dentro de `parts`.
    pub part: usize,
    #[serde(default)]
    pub preserve_if_exists: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FullManifest {
    pub schema: u32,
    pub version: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub notes: Option<String>,
    #[serde(default)]
    pub published_at: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    pub parts: Vec<FullPart>,
    pub files: Vec<FullFile>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FullReport {
    pub version: String,
    pub name: String,
    pub published_at: Option<String>,
    pub files_total: usize,
    pub files_ok: usize,
    pub missing_count: usize,
    pub mismatched_count: usize,
    pub bytes_total: u64,
    pub bytes_to_repair: u64,
    pub parts_total: usize,
    pub parts_needed: Vec<usize>,
    pub part_bytes_to_download: u64,
    pub sample_files: Vec<FileNeed>,
    pub checked_hashes: bool,
    pub up_to_date: bool,
}

#[derive(Debug, Clone, Serialize)]
pub struct FullRepairProgress {
    pub phase: String,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub files_done: u32,
    pub files_total: u32,
    pub parts_done: u32,
    pub parts_total: u32,
    pub current_file: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct FullRepairSummary {
    pub version: String,
    pub repaired_files: usize,
    pub downloaded_bytes: u64,
    pub parts_downloaded: usize,
    pub backup_path: Option<String>,
}

pub struct FullPlan {
    pub report: FullReport,
    pub files: Vec<FullFile>,
}

fn valid_sha(value: &str) -> bool {
    let sha = value.trim();
    sha.len() == 64 && sha.chars().all(|c| c.is_ascii_hexdigit())
}

impl FullManifest {
    pub fn display_name(&self) -> String {
        self.name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| "DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul (completo)".to_string())
    }

    pub fn validate(&self) -> AppResult<()> {
        if self.schema != FULL_MANIFEST_SCHEMA {
            return Err(AppError::new(
                "manifest_error",
                format!(
                    "El manifiesto completo usa el esquema {}, pero este launcher solo soporta el {}",
                    self.schema, FULL_MANIFEST_SCHEMA
                ),
            ));
        }
        if self.version.trim().is_empty() {
            return Err(AppError::new(
                "manifest_error",
                "El manifiesto completo no tiene versión",
            ));
        }
        if self.parts.is_empty() {
            return Err(AppError::new(
                "manifest_error",
                "El manifiesto completo no tiene partes ZIP",
            ));
        }
        if self.parts.len() > 1000 {
            return Err(AppError::new(
                "manifest_error",
                "El manifiesto completo supera el máximo de 1000 partes por release",
            ));
        }
        if self.files.is_empty() {
            return Err(AppError::new(
                "manifest_error",
                "El manifiesto completo no contiene archivos",
            ));
        }

        let mut seen_parts = HashSet::new();
        for part in &self.parts {
            let name = part.name.trim();
            if name.is_empty()
                || name.contains('/')
                || name.contains('\\')
                || name.contains(':')
                || !name
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
            {
                return Err(AppError::new(
                    "manifest_error",
                    format!("Nombre de parte inválido: {}", part.name),
                ));
            }
            if !seen_parts.insert(name.to_lowercase()) {
                return Err(AppError::new(
                    "manifest_error",
                    format!("Parte duplicada en el manifiesto completo: {name}"),
                ));
            }
            if !valid_sha(&part.sha256) {
                return Err(AppError::new(
                    "manifest_error",
                    format!("SHA-256 inválido para la parte {name}"),
                ));
            }
        }

        let mut seen_files = HashSet::new();
        for file in &self.files {
            safe_relative_path(&file.path).map_err(|e| {
                AppError::new(
                    "manifest_error",
                    format!("Ruta inválida en el manifiesto completo: {}", file.path),
                )
                .with_detail(e.to_string())
            })?;
            if !seen_files.insert(file.path.to_lowercase()) {
                return Err(AppError::new(
                    "manifest_error",
                    format!("Archivo duplicado en el manifiesto completo: {}", file.path),
                ));
            }
            if file.part == 0 || file.part > self.parts.len() {
                return Err(AppError::new(
                    "manifest_error",
                    format!("Parte fuera de rango para {}", file.path),
                ));
            }
            if !valid_sha(&file.sha256) {
                return Err(AppError::new(
                    "manifest_error",
                    format!("SHA-256 inválido para {}", file.path),
                ));
            }
        }
        Ok(())
    }

    pub fn resolved_part_url(&self, part: &FullPart) -> AppResult<String> {
        if let Some(u) = &part.url {
            let u = u.trim();
            if u.starts_with("https://") || u.starts_with("http://") {
                return Ok(u.to_string());
            }
            if !u.is_empty() {
                if let Some(base) = &self.base_url {
                    let base = if base.ends_with('/') {
                        base.clone()
                    } else {
                        format!("{base}/")
                    };
                    let joined = format!("{base}{}", u.trim_start_matches('/'));
                    let url = url::Url::parse(&joined).map_err(|e| {
                        AppError::new(
                            "manifest_error",
                            format!("URL inválida para la parte {}", part.name),
                        )
                        .with_detail(e.to_string())
                    })?;
                    return Ok(url.to_string());
                }
            }
        }
        if let Some(base) = &self.base_url {
            let base = if base.ends_with('/') {
                base.clone()
            } else {
                format!("{base}/")
            };
            let joined = format!("{base}{}", part.name);
            let url = url::Url::parse(&joined).map_err(|e| {
                AppError::new(
                    "manifest_error",
                    format!("URL inválida para la parte {}", part.name),
                )
                .with_detail(e.to_string())
            })?;
            return Ok(url.to_string());
        }
        Err(AppError::new(
            "manifest_error",
            format!("La parte {} no tiene URL de descarga", part.name),
        ))
    }
}

pub async fn fetch_full_manifest(url: &str) -> AppResult<FullManifest> {
    let url = url.trim();
    if url.is_empty() {
        return Err(AppError::new(
            "not_configured",
            "Configurá la URL del snapshot completo en Configuración",
        ));
    }
    let client = reqwest::Client::builder()
        .user_agent(format!("DaybreakLauncher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| AppError::http("No se pudo inicializar el cliente HTTP", e))?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| {
            AppError::http(
                "No se pudo conectar con el servidor del snapshot completo",
                e,
            )
        })?;
    let status = resp.status();
    if status.as_u16() == 404 {
        return Err(AppError::new(
            "full_manifest_not_published",
            "El snapshot completo todavía no está publicado",
        )
        .with_detail(url.to_string()));
    }
    if !status.is_success() {
        return Err(AppError::new(
            "manifest_error",
            format!("El servidor del snapshot completo respondió {status}"),
        )
        .with_detail(url.to_string()));
    }
    let manifest: FullManifest = resp.json().await.map_err(|e| {
        AppError::new(
            "manifest_error",
            "El manifiesto completo no es JSON válido",
        )
        .with_detail(e.to_string())
    })?;
    manifest.validate()?;
    Ok(manifest)
}

/// Construye el plan de reparación. Si `check_hashes` es false, los archivos con el tamaño
/// correcto se dan por buenos sin leer su contenido (rápido, ideal para el inicio).
pub fn build_plan<F>(
    root: &Path,
    manifest: &FullManifest,
    check_hashes: bool,
    mut on_progress: F,
) -> AppResult<FullPlan>
where
    F: FnMut(usize, usize, String),
{
    if !root.is_dir() {
        return Err(AppError::new(
            "invalid_path",
            "La carpeta de DAYBREAK no existe o no es válida",
        ));
    }
    let files_total = manifest.files.len();
    let bytes_total: u64 = manifest.files.iter().map(|f| f.size).sum();
    let mut needed: Vec<FullFile> = Vec::new();
    let mut sample_files: Vec<FileNeed> = Vec::new();
    let mut missing_count = 0usize;
    let mut mismatched_count = 0usize;

    for (idx, file) in manifest.files.iter().enumerate() {
        on_progress(idx, files_total, file.path.clone());
        let target = join_under(root, &file.path)?;
        if file.preserve_if_exists && target.is_file() {
            continue;
        }
        let reason: Option<String> = match std::fs::metadata(&target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some("missing".to_string()),
            Err(e) => {
                return Err(AppError::io(
                    format!("No se pudo leer la información de {}", file.path),
                    e,
                ));
            }
            Ok(meta) => {
                if !meta.is_file() {
                    Some("missing".to_string())
                } else if meta.len() != file.size {
                    Some("size".to_string())
                } else if check_hashes {
                    let (_, digest) = hash_file(&target)?;
                    if digest != file.sha256.trim().to_lowercase() {
                        Some("hash".to_string())
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
        };
        if let Some(reason) = reason {
            if reason == "missing" {
                missing_count += 1;
            } else {
                mismatched_count += 1;
            }
            if sample_files.len() < 100 {
                sample_files.push(FileNeed {
                    path: file.path.clone(),
                    size: file.size,
                    reason,
                });
            }
            needed.push(file.clone());
        }
    }
    on_progress(files_total, files_total, String::new());

    let mut parts_needed: Vec<usize> = Vec::new();
    let mut seen_parts = HashSet::new();
    let mut bytes_to_repair = 0u64;
    for f in &needed {
        bytes_to_repair += f.size;
        if seen_parts.insert(f.part) {
            parts_needed.push(f.part);
        }
    }
    parts_needed.sort_unstable();
    let part_bytes_to_download: u64 = parts_needed
        .iter()
        .filter_map(|idx| manifest.parts.get(idx.saturating_sub(1)))
        .map(|p| p.size)
        .sum();
    let files_ok = files_total.saturating_sub(needed.len());

    Ok(FullPlan {
        report: FullReport {
            version: manifest.version.clone(),
            name: manifest.display_name(),
            published_at: manifest.published_at.clone(),
            files_total,
            files_ok,
            missing_count,
            mismatched_count,
            bytes_total,
            bytes_to_repair,
            parts_total: manifest.parts.len(),
            parts_needed: parts_needed.clone(),
            part_bytes_to_download,
            sample_files,
            checked_hashes: check_hashes,
            up_to_date: needed.is_empty(),
        },
        files: needed,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct PackReport {
    pub version: String,
    pub full_version: String,
    pub name: String,
    pub files_total: usize,
    pub files_ok: usize,
    pub missing_count: usize,
    pub mismatched_count: usize,
    pub checked_hashes: bool,
    pub up_to_date: bool,
    pub needs_patch: bool,
    pub needs_full: bool,
    pub patch_bytes_to_update: u64,
    pub full_part_bytes_to_download: u64,
    pub parts_needed: Vec<usize>,
    pub sample_files: Vec<FileNeed>,
}

struct UnifiedEntry {
    path: String,
    size: u64,
    sha256: String,
    patch: bool,
    full_part: Option<usize>,
    preserve: bool,
}

/// Verificación unificada del pack (DAYBREAK + parche): une el snapshot completo con el
/// manifiesto incremental, donde el parche pisa al snapshot en archivos compartidos.
/// Cada archivo se revisa una sola vez.
pub fn build_pack_plan<F>(
    root: &Path,
    patch: &crate::manifest::Manifest,
    full: &FullManifest,
    check_hashes: bool,
    mut on_progress: F,
) -> AppResult<PackReport>
where
    F: FnMut(usize, usize, String),
{
    if !root.is_dir() {
        return Err(AppError::new(
            "invalid_path",
            "La carpeta de DAYBREAK no existe o no es válida",
        ));
    }
    let mut union: std::collections::BTreeMap<String, UnifiedEntry> = std::collections::BTreeMap::new();
    for f in &full.files {
        union.insert(
            f.path.to_lowercase(),
            UnifiedEntry {
                path: f.path.clone(),
                size: f.size,
                sha256: f.sha256.trim().to_lowercase(),
                patch: false,
                full_part: Some(f.part),
                preserve: f.preserve_if_exists,
            },
        );
    }
    for f in &patch.files {
        let key = f.path.to_lowercase();
        let prev = union.remove(&key);
        union.insert(
            key,
            UnifiedEntry {
                path: f.path.clone(),
                size: f.size,
                sha256: f.sha256.trim().to_lowercase(),
                patch: true,
                full_part: prev.as_ref().and_then(|p| p.full_part),
                preserve: prev.map(|p| p.preserve).unwrap_or(false),
            },
        );
    }

    let total = union.len();
    let mut files_ok = 0usize;
    let mut missing_count = 0usize;
    let mut mismatched_count = 0usize;
    let mut needs_patch = false;
    let mut needs_full = false;
    let mut patch_bytes_to_update = 0u64;
    let mut parts_needed: Vec<usize> = Vec::new();
    let mut seen_parts = HashSet::new();
    let mut sample_files: Vec<FileNeed> = Vec::new();

    for (idx, entry) in union.values().enumerate() {
        on_progress(idx, total, entry.path.clone());
        let target = join_under(root, &entry.path)?;
        if entry.preserve && target.is_file() {
            files_ok += 1;
            continue;
        }
        let reason: Option<String> = match std::fs::metadata(&target) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Some("missing".to_string()),
            Err(e) => {
                return Err(AppError::io(
                    format!("No se pudo leer la información de {}", entry.path),
                    e,
                ));
            }
            Ok(meta) => {
                if !meta.is_file() {
                    Some("missing".to_string())
                } else if meta.len() != entry.size {
                    Some("size".to_string())
                } else if check_hashes {
                    let (_, digest) = hash_file(&target)?;
                    if digest != entry.sha256 {
                        Some("hash".to_string())
                    } else {
                        None
                    }
                } else {
                    None
                }
            }
        };
        match reason {
            None => files_ok += 1,
            Some(reason) => {
                if reason == "missing" {
                    missing_count += 1;
                } else {
                    mismatched_count += 1;
                }
                if sample_files.len() < 100 {
                    sample_files.push(FileNeed {
                        path: entry.path.clone(),
                        size: entry.size,
                        reason,
                    });
                }
                if entry.patch {
                    needs_patch = true;
                    patch_bytes_to_update += entry.size;
                } else {
                    needs_full = true;
                    if let Some(part) = entry.full_part {
                        if seen_parts.insert(part) {
                            parts_needed.push(part);
                        }
                    }
                }
            }
        }
    }
    on_progress(total, total, String::new());
    parts_needed.sort_unstable();
    let full_part_bytes_to_download: u64 = parts_needed
        .iter()
        .filter_map(|idx| full.parts.get(idx.saturating_sub(1)))
        .map(|p| p.size)
        .sum();

    Ok(PackReport {
        version: patch.version.clone(),
        full_version: full.version.clone(),
        name: patch.display_name(),
        files_total: total,
        files_ok,
        missing_count,
        mismatched_count,
        checked_hashes: check_hashes,
        up_to_date: !needs_patch && !needs_full,
        needs_patch,
        needs_full,
        patch_bytes_to_update,
        full_part_bytes_to_download,
        parts_needed,
        sample_files,
    })
}

pub fn save_last_report(path: &Path, report: &FullReport) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let json = serde_json::to_string(report).map_err(|e| {
        AppError::new(
            "cache_error",
            "No se pudo serializar el último reporte completo",
        )
        .with_detail(e.to_string())
    })?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json)
        .map_err(|e| AppError::io("No se pudo escribir el último reporte completo", e))?;
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|e2| {
            AppError::io(
                "No se pudo guardar el último reporte completo",
                format!("{e}; {e2}"),
            )
        })?;
    }
    Ok(())
}

pub fn load_last_report(path: &Path) -> Option<FullReport> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<FullReport>(&text).ok())
}

struct FullProgress {
    bytes_done: AtomicU64,
    bytes_total: u64,
    files_done: AtomicU32,
    files_total: u32,
    parts_done: AtomicU32,
    parts_total: u32,
    current_file: Mutex<String>,
}

impl FullProgress {
    fn snapshot(&self, phase: &str) -> FullRepairProgress {
        FullRepairProgress {
            phase: phase.to_string(),
            bytes_done: self.bytes_done.load(Ordering::Relaxed),
            bytes_total: self.bytes_total,
            files_done: self.files_done.load(Ordering::Relaxed),
            files_total: self.files_total,
            parts_done: self.parts_done.load(Ordering::Relaxed),
            parts_total: self.parts_total,
            current_file: self
                .current_file
                .lock()
                .map(|s| s.clone())
                .unwrap_or_default(),
        }
    }

    fn emit(&self, app: &AppHandle, phase: &str) {
        let _ = app.emit("full-repair-progress", self.snapshot(phase));
    }

    fn set_current(&self, path: &str) {
        if let Ok(mut cur) = self.current_file.lock() {
            *cur = path.to_string();
        }
    }
}

fn temp_path_for(target: &Path) -> PathBuf {
    let name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "file".to_string());
    target.with_file_name(format!(".{name}.daybreak-full-part"))
}

fn download_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(format!("DaybreakLauncher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::http("No se pudo inicializar el cliente de descargas", e))
}

async fn download_part(
    app: &AppHandle,
    client: &reqwest::Client,
    url: &str,
    dest: &Path,
    part: &FullPart,
    progress: Arc<FullProgress>,
) -> AppResult<u64> {
    progress.set_current(&part.name);
    let expected_sha = part.sha256.trim().to_lowercase();
    let mut last_error: Option<AppError> = None;

    for attempt in 1..=3u32 {
        let start_bytes = progress.bytes_done.load(Ordering::Relaxed);
        let result: AppResult<u64> = async {
            let resp = client.get(url).send().await.map_err(|e| {
                AppError::http(
                    format!("Error de red al descargar la parte {}", part.name),
                    e,
                )
            })?;
            let status = resp.status();
            if !status.is_success() {
                return Err(AppError::new(
                    "download_error",
                    format!(
                        "El servidor respondió {status} al descargar la parte {}",
                        part.name
                    ),
                ));
            }
            let mut out = tokio::fs::File::create(dest).await.map_err(|e| {
                AppError::io(
                    format!("No se pudo crear el archivo temporal de la parte {}", part.name),
                    e,
                )
            })?;
            let mut hasher = Sha256::new();
            let mut size = 0u64;
            let mut body = resp.bytes_stream();
            while let Some(chunk) = body.next().await {
                let chunk = chunk.map_err(|e| {
                    AppError::http(
                        format!("Se cortó la descarga de la parte {}", part.name),
                        e,
                    )
                })?;
                out.write_all(&chunk).await.map_err(|e| {
                    AppError::io(
                        format!("No se pudo escribir la parte {}", part.name),
                        e,
                    )
                })?;
                hasher.update(&chunk);
                size += chunk.len() as u64;
                progress.bytes_done.fetch_add(chunk.len() as u64, Ordering::Relaxed);
            }
            out.flush().await.map_err(|e| {
                AppError::io(
                    format!("No se pudo guardar la parte {}", part.name),
                    e,
                )
            })?;
            out.sync_all().await.map_err(|e| {
                AppError::io(
                    format!("No se pudo sincronizar la parte {}", part.name),
                    e,
                )
            })?;
            drop(out);

            if size != part.size {
                return Err(AppError::new(
                    "download_error",
                    format!(
                        "Tamaño incorrecto para la parte {}: se esperaban {} bytes y llegaron {}",
                        part.name, part.size, size
                    ),
                ));
            }
            let digest = hex::encode(hasher.finalize());
            if digest != expected_sha {
                return Err(AppError::new(
                    "checksum_error",
                    format!(
                        "El SHA-256 de la parte {} no coincide con el manifiesto completo",
                        part.name
                    ),
                )
                .with_detail(format!("esperado {expected_sha}, recibido {digest}")));
            }
            Ok(size)
        }
        .await;

        match result {
            Ok(size) => return Ok(size),
            Err(e) => {
                let now = progress.bytes_done.load(Ordering::Relaxed);
                let delta = now.saturating_sub(start_bytes);
                progress.bytes_done.fetch_sub(delta, Ordering::Relaxed);
                let _ = tokio::fs::remove_file(dest).await;
                progress.emit(app, "downloading");
                logging::warn(&format!(
                    "Descarga fallida de {} (intento {}/3): {}",
                    part.name, attempt, e
                ));
                last_error = Some(e);
                if attempt < 3 {
                    tokio::time::sleep(Duration::from_millis(800 * attempt as u64)).await;
                }
            }
        }
    }
    Err(last_error.unwrap_or_else(|| {
        AppError::new(
            "download_error",
            format!("No se pudo descargar la parte {}", part.name),
        )
    }))
}

fn extract_part(
    app: &AppHandle,
    part_path: &Path,
    root: &Path,
    files: &[FullFile],
    backup_root: &Path,
    progress: Arc<FullProgress>,
) -> AppResult<usize> {
    let file = File::open(part_path).map_err(|e| {
        AppError::io(
            format!("No se pudo abrir la parte {}", part_path.display()),
            e,
        )
    })?;
    let mut archive = zip::ZipArchive::new(file)
        .map_err(|e| AppError::new("zip_error", "La parte descargada no es un ZIP válido").with_detail(e.to_string()))?;
    let mut repaired = 0usize;
    let mut backup_used = false;

    for entry_file in files {
        let target = join_under(root, &entry_file.path)?;
        if entry_file.preserve_if_exists && target.is_file() {
            progress.files_done.fetch_add(1, Ordering::Relaxed);
            continue;
        }
        if let Some(parent) = target.parent() {
            std::fs::create_dir_all(parent).map_err(|e| {
                AppError::io(
                    format!("No se pudo crear la carpeta para {}", entry_file.path),
                    e,
                )
            })?;
        }
        let tmp = temp_path_for(&target);
        {
            let mut entry = archive.by_name(&entry_file.path).map_err(|e| {
                AppError::new(
                    "zip_error",
                    format!("La parte no contiene {}", entry_file.path),
                )
                .with_detail(e.to_string())
            })?;
            let mut out = File::create(&tmp).map_err(|e| {
                AppError::io(
                    format!("No se pudo crear el temporal para {}", entry_file.path),
                    e,
                )
            })?;
            let mut hasher = Sha256::new();
            let mut size = 0u64;
            let mut buf = vec![0u8; 64 * 1024];
            loop {
                let n = entry.read(&mut buf).map_err(|e| {
                    AppError::io(
                        format!("No se pudo leer {} dentro de la parte", entry_file.path),
                        e,
                    )
                })?;
                if n == 0 {
                    break;
                }
                out.write_all(&buf[..n]).map_err(|e| {
                    AppError::io(
                        format!("No se pudo escribir {}", entry_file.path),
                        e,
                    )
                })?;
                hasher.update(&buf[..n]);
                size += n as u64;
            }
            out.flush().map_err(|e| {
                AppError::io(
                    format!("No se pudo guardar {}", entry_file.path),
                    e,
                )
            })?;
            let _ = out.sync_all();
            drop(out);
            if size != entry_file.size {
                let _ = std::fs::remove_file(&tmp);
                return Err(AppError::new(
                    "checksum_error",
                    format!(
                        "Tamaño incorrecto al extraer {}: se esperaban {} bytes y hay {}",
                        entry_file.path, entry_file.size, size
                    ),
                ));
            }
            let digest = hex::encode(hasher.finalize());
            if digest != entry_file.sha256.trim().to_lowercase() {
                let _ = std::fs::remove_file(&tmp);
                return Err(AppError::new(
                    "checksum_error",
                    format!(
                        "El SHA-256 de {} no coincide después de extraerlo",
                        entry_file.path
                    ),
                ));
            }
        }

        if target.is_file() {
            let rel = safe_relative_path(&entry_file.path)?;
            let backup_target = backup_root.join(rel);
            if let Some(parent) = backup_target.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            std::fs::copy(&target, &backup_target).map_err(|e| {
                AppError::io(
                    format!(
                        "No se pudo respaldar {} antes de reemplazarlo",
                        entry_file.path
                    ),
                    e,
                )
            })?;
            backup_used = true;
        }

        if let Err(first) = std::fs::rename(&tmp, &target) {
            let _ = std::fs::remove_file(&target);
            std::fs::rename(&tmp, &target).map_err(|e| {
                AppError::io(
                    format!("No se pudo reemplazar {}", entry_file.path),
                    format!("{first}; {e}"),
                )
            })?;
        }

        repaired += 1;
        let done = progress.files_done.fetch_add(1, Ordering::Relaxed) + 1;
        progress.set_current(&entry_file.path);
        if done % 10 == 0 || done as usize == progress.files_total as usize {
            progress.emit(app, "extracting");
        }
    }

    if backup_used {
        // La ruta real del respaldo se devuelve vía el summary usando backup_root.
    }
    Ok(repaired)
}

pub async fn repair_with_plan(
    app: AppHandle,
    root: PathBuf,
    manifest: FullManifest,
    plan: FullPlan,
) -> AppResult<FullRepairSummary> {
    if plan.files.is_empty() {
        return Ok(FullRepairSummary {
            version: manifest.version.clone(),
            repaired_files: 0,
            downloaded_bytes: 0,
            parts_downloaded: 0,
            backup_path: None,
        });
    }

    let mut groups: BTreeMap<usize, Vec<FullFile>> = BTreeMap::new();
    for f in &plan.files {
        groups.entry(f.part).or_default().push(f.clone());
    }
    let total_download_bytes: u64 = groups
        .keys()
        .filter_map(|idx| manifest.parts.get(idx.saturating_sub(1)))
        .map(|p| p.size)
        .sum();
    let progress = Arc::new(FullProgress {
        bytes_done: AtomicU64::new(0),
        bytes_total: total_download_bytes,
        files_done: AtomicU32::new(0),
        files_total: plan.files.len() as u32,
        parts_done: AtomicU32::new(0),
        parts_total: groups.len() as u32,
        current_file: Mutex::new(String::new()),
    });

    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let temp_dir = std::env::temp_dir().join(format!(
        "daybreak-full-{}-{}",
        std::process::id(),
        stamp
    ));
    std::fs::create_dir_all(&temp_dir).map_err(|e| {
        AppError::io("No se pudo crear la carpeta temporal de reparación", e)
    })?;
    let backup_root = root.join(".daybreak-backup").join(format!("full-{stamp}"));
    let client = download_client()?;

    logging::info(&format!(
        "Reparación completa: {} archivos en {} partes (versión {})",
        plan.files.len(),
        groups.len(),
        manifest.version
    ));
    progress.emit(&app, "downloading");

    let mut repaired_files = 0usize;
    let mut downloaded_bytes = 0u64;
    let mut parts_downloaded = 0usize;
    let mut backup_created = false;

    let result: AppResult<()> = async {
        for (part_index, group_files) in &groups {
            let part = manifest
                .parts
                .get(part_index.saturating_sub(1))
                .ok_or_else(|| {
                    AppError::new(
                        "manifest_error",
                        format!("Parte {part_index} fuera de rango"),
                    )
                })?;
            let url = manifest.resolved_part_url(part)?;
            let part_path = temp_dir.join(&part.name);
            progress.set_current(&group_files[0].path);
            progress.emit(&app, "downloading");
            let size = download_part(&app, &client, &url, &part_path, part, progress.clone()).await?;
            downloaded_bytes += size;
            parts_downloaded += 1;

            progress.emit(&app, "extracting");
            let group_clone = group_files.clone();
            let root_clone = root.clone();
            let part_path_clone = part_path.clone();
            let backup_clone = backup_root.clone();
            let app_clone = app.clone();
            let progress_clone = progress.clone();
            let repaired = tauri::async_runtime::spawn_blocking(move || {
                extract_part(
                    &app_clone,
                    &part_path_clone,
                    &root_clone,
                    &group_clone,
                    &backup_clone,
                    progress_clone,
                )
            })
            .await
            .map_err(|e| {
                AppError::new(
                    "internal_error",
                    "Se interrumpió la extracción de la parte",
                )
                .with_detail(e.to_string())
            })??;
            repaired_files += repaired;
            if backup_root.is_dir() {
                backup_created = true;
            }
            let _ = tokio::fs::remove_file(&part_path).await;
            progress.parts_done.fetch_add(1, Ordering::Relaxed);
            progress.emit(&app, "downloading");
        }
        Ok(())
    }
    .await;

    let _ = std::fs::remove_dir_all(&temp_dir);
    progress.emit(&app, "done");

    result?;
    Ok(FullRepairSummary {
        version: manifest.version.clone(),
        repaired_files,
        downloaded_bytes,
        parts_downloaded,
        backup_path: if backup_created {
            Some(backup_root.to_string_lossy().to_string())
        } else {
            None
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn test_root(tag: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "daybreak-full-test-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        root
    }

    fn write_file(root: &Path, rel: &str, content: &[u8]) -> (u64, String) {
        let path = root.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&path, content).unwrap();
        hash_file(&path).unwrap()
    }

    fn manifest_for(files: Vec<FullFile>) -> FullManifest {
        FullManifest {
            schema: FULL_MANIFEST_SCHEMA,
            version: "test-full-1".to_string(),
            name: None,
            notes: None,
            published_at: None,
            base_url: None,
            parts: vec![FullPart {
                name: "part-0001.zip".to_string(),
                size: 1,
                sha256: "0".repeat(64),
                url: Some("https://example.invalid/part-0001.zip".to_string()),
            }],
            files,
        }
    }

    #[test]
    fn plan_detects_missing_size_hash_and_preserve() {
        let root = test_root("plan");
        let (ok_size, ok_sha) = write_file(&root, "ok.txt", b"hola");
        let (bad_size, _) = write_file(&root, "badsize.txt", b"xx");
        let (mutated_size, mutated_sha) = write_file(&root, "mutated.txt", b"abcd");
        let _ = mutated_size;
        let (cfg_size, _cfg_sha) = write_file(&root, "config.ini", b"user");
        let _ = cfg_size;
        // mutated.txt tiene el mismo tamaño esperado pero contenido distinto al manifiesto.
        let manifest = manifest_for(vec![
            FullFile {
                path: "ok.txt".to_string(),
                size: ok_size,
                sha256: ok_sha.clone(),
                part: 1,
                preserve_if_exists: false,
            },
            FullFile {
                path: "missing.txt".to_string(),
                size: 3,
                sha256: "a".repeat(64),
                part: 1,
                preserve_if_exists: false,
            },
            FullFile {
                path: "badsize.txt".to_string(),
                size: bad_size + 5,
                sha256: "b".repeat(64),
                part: 1,
                preserve_if_exists: false,
            },
            FullFile {
                path: "mutated.txt".to_string(),
                size: mutated_size,
                sha256: "c".repeat(64),
                part: 1,
                preserve_if_exists: false,
            },
            FullFile {
                path: "config.ini".to_string(),
                size: 999,
                sha256: "d".repeat(64),
                part: 1,
                preserve_if_exists: true,
            },
        ]);
        let _ = mutated_sha;

        // Sin hash: mutated.txt pasa (mismo tamaño) y config.ini se preserva.
        let quick = build_plan(&root, &manifest, false, |_, _, _| {}).unwrap();
        assert_eq!(quick.report.missing_count, 1);
        assert_eq!(quick.report.mismatched_count, 1);
        assert_eq!(quick.files.len(), 2);
        assert!(quick.report.parts_needed.contains(&1));

        // Con hash: mutated.txt también entra.
        let full = build_plan(&root, &manifest, true, |_, _, _| {}).unwrap();
        assert_eq!(full.files.len(), 3);
        assert!(full.report.sample_files.iter().any(|f| f.path == "mutated.txt" && f.reason == "hash"));

        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_rejects_unsafe_paths_and_bad_parts() {
        let mut manifest = manifest_for(vec![FullFile {
            path: "../escape.txt".to_string(),
            size: 1,
            sha256: "e".repeat(64),
            part: 1,
            preserve_if_exists: false,
        }]);
        assert!(manifest.validate().is_err());

        manifest.files[0].path = "fine.txt".to_string();
        manifest.files[0].part = 2;
        assert!(manifest.validate().is_err());
    }
}
