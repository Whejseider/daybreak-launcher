use crate::config::join_under;
use crate::error::{AppError, AppResult};
use crate::manifest::{Manifest, ManifestFile};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashMap;
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::UNIX_EPOCH;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FileNeed {
    pub path: String,
    pub size: u64,
    /// "missing" | "size" | "hash"
    pub reason: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ModReport {
    pub version: String,
    pub name: String,
    pub notes: Option<String>,
    pub published_at: Option<String>,
    pub files_total: usize,
    pub files_ok: usize,
    pub missing_count: usize,
    pub mismatched_count: usize,
    pub bytes_total: u64,
    pub bytes_to_update: u64,
    pub files_to_update: Vec<FileNeed>,
    pub base_missing: Vec<String>,
    pub base_ok: bool,
    pub up_to_date: bool,
    /// True si el resultado vino de la verificación rápida con caché (sin recalcular SHA-256).
    pub from_cache: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CachedFile {
    pub path: String,
    pub size: u64,
    pub mtime_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VerifyCache {
    pub manifest_version: String,
    pub root: String,
    pub verified_at: u64,
    pub files: Vec<CachedFile>,
}

fn mtime_ms(meta: &std::fs::Metadata) -> u64 {
    meta.modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn load_cache(path: &Path) -> Option<VerifyCache> {
    std::fs::read_to_string(path)
        .ok()
        .and_then(|text| serde_json::from_str::<VerifyCache>(&text).ok())
}

pub fn save_cache(path: &Path, cache: &VerifyCache) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let json = serde_json::to_string(cache)
        .map_err(|e| AppError::new("cache_error", "No se pudo serializar la caché de verificación").with_detail(e.to_string()))?;
    let tmp = path.with_extension("json.tmp");
    std::fs::write(&tmp, json)
        .map_err(|e| AppError::io("No se pudo escribir la caché de verificación", e))?;
    if let Err(e) = std::fs::rename(&tmp, path) {
        let _ = std::fs::remove_file(path);
        std::fs::rename(&tmp, path).map_err(|e2| {
            AppError::io("No se pudo guardar la caché de verificación", format!("{e}; {e2}"))
        })?;
    }
    Ok(())
}

pub fn build_cache(root: &Path, manifest: &Manifest) -> AppResult<VerifyCache> {
    let mut files = Vec::with_capacity(manifest.files.len());
    for f in &manifest.files {
        let target = join_under(root, &f.path)?;
        let meta = std::fs::metadata(&target)
            .map_err(|e| AppError::io(format!("No se pudo leer {}", f.path), e))?;
        files.push(CachedFile {
            path: f.path.clone(),
            size: meta.len(),
            mtime_ms: mtime_ms(&meta),
        });
    }
    let verified_at = std::time::SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    Ok(VerifyCache {
        manifest_version: manifest.version.clone(),
        root: root.to_string_lossy().to_string(),
        verified_at,
        files,
    })
}

/// Verificación rápida: si el manifiesto y los metadatos (tamaño + mtime) de todos los
/// archivos coinciden con la última verificación completa, devuelve el reporte sin
/// recalcular SHA-256. Ante cualquier diferencia devuelve None para forzar verificación completa.
pub fn quick_verify(root: &Path, manifest: &Manifest, cache: &VerifyCache) -> Option<ModReport> {
    if cache.manifest_version != manifest.version
        || cache.root != root.to_string_lossy().to_string()
        || cache.files.len() != manifest.files.len()
    {
        return None;
    }
    let by_path: HashMap<&str, &CachedFile> = cache
        .files
        .iter()
        .map(|f| (f.path.as_str(), f))
        .collect();
    for f in &manifest.files {
        let cached = by_path.get(f.path.as_str())?;
        if cached.size != f.size {
            return None;
        }
        let target = join_under(root, &f.path).ok()?;
        let meta = std::fs::metadata(&target).ok()?;
        if !meta.is_file() || meta.len() != f.size || mtime_ms(&meta) != cached.mtime_ms {
            return None;
        }
    }
    let base_missing = check_base(root, manifest);
    let bytes_total: u64 = manifest.files.iter().map(|f| f.size).sum();
    let files_total = manifest.files.len();
    Some(ModReport {
        version: manifest.version.clone(),
        name: manifest.display_name(),
        notes: manifest.notes.clone(),
        published_at: manifest.published_at.clone(),
        files_total,
        files_ok: files_total,
        missing_count: 0,
        mismatched_count: 0,
        bytes_total,
        bytes_to_update: 0,
        files_to_update: Vec::new(),
        base_ok: base_missing.is_empty(),
        base_missing,
        up_to_date: true,
        from_cache: true,
    })
}

#[derive(Debug, Clone, Serialize)]
pub struct VerifyProgress {
    pub done: usize,
    pub total: usize,
    pub current: String,
}

pub fn hash_file(path: &Path) -> AppResult<(u64, String)> {
    let mut file =
        File::open(path).map_err(|e| AppError::io(format!("No se pudo abrir {}", path.display()), e))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1024 * 1024];
    let mut size: u64 = 0;
    loop {
        let n = file
            .read(&mut buf)
            .map_err(|e| AppError::io(format!("No se pudo leer {}", path.display()), e))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
        size += n as u64;
    }
    let digest = hex::encode(hasher.finalize());
    Ok((size, digest))
}

pub fn check_base(root: &Path, manifest: &Manifest) -> Vec<String> {
    let mut missing = Vec::new();
    for rel in &manifest.base_required {
        let ok = join_under(root, rel)
            .map(|p| p.is_file())
            .unwrap_or(false);
        if !ok {
            missing.push(format!("Archivo base faltante: {rel}"));
        }
    }
    for rel in &manifest.base_dirs {
        let ok = join_under(root, rel)
            .map(|p| {
                p.is_dir()
                    && std::fs::read_dir(&p)
                        .map(|mut rd| rd.next().is_some())
                        .unwrap_or(false)
            })
            .unwrap_or(false);
        if !ok {
            missing.push(format!("Carpeta base faltante o vacía: {rel}"));
        }
    }
    missing
}

pub fn file_needs_update(root: &Path, file: &ManifestFile, check_hash: bool) -> AppResult<Option<FileNeed>> {
    let target = join_under(root, &file.path)?;
    let meta = match std::fs::metadata(&target) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
            return Ok(Some(FileNeed {
                path: file.path.clone(),
                size: file.size,
                reason: "missing".to_string(),
            }));
        }
        Err(e) => {
            return Err(AppError::io(
                format!("No se pudo leer la información de {}", file.path),
                e,
            ));
        }
    };
    if !meta.is_file() {
        return Ok(Some(FileNeed {
            path: file.path.clone(),
            size: file.size,
            reason: "missing".to_string(),
        }));
    }
    if meta.len() != file.size {
        return Ok(Some(FileNeed {
            path: file.path.clone(),
            size: file.size,
            reason: "size".to_string(),
        }));
    }
    if !check_hash {
        return Ok(None);
    }
    let (_, digest) = hash_file(&target)?;
    if digest != file.sha256.trim().to_lowercase() {
        return Ok(Some(FileNeed {
            path: file.path.clone(),
            size: file.size,
            reason: "hash".to_string(),
        }));
    }
    Ok(None)
}

pub fn verify_against_manifest<F>(root: &Path, manifest: &Manifest, mut on_progress: F) -> AppResult<ModReport>
where
    F: FnMut(VerifyProgress),
{
    if !root.is_dir() {
        return Err(AppError::new(
            "invalid_path",
            "La carpeta de DAYBREAK no existe o no es válida",
        ));
    }
    let base_missing = check_base(root, manifest);
    let files_total = manifest.files.len();
    let bytes_total: u64 = manifest.files.iter().map(|f| f.size).sum();
    let mut files_ok = 0usize;
    let mut missing_count = 0usize;
    let mut mismatched_count = 0usize;
    let mut bytes_to_update = 0u64;
    let mut files_to_update = Vec::new();

    for (idx, file) in manifest.files.iter().enumerate() {
        on_progress(VerifyProgress {
            done: idx,
            total: files_total,
            current: file.path.clone(),
        });
        match file_needs_update(root, file, true)? {
            None => files_ok += 1,
            Some(need) => {
                if need.reason == "missing" {
                    missing_count += 1;
                } else {
                    mismatched_count += 1;
                }
                bytes_to_update += file.size;
                files_to_update.push(need);
            }
        }
    }
    on_progress(VerifyProgress {
        done: files_total,
        total: files_total,
        current: String::new(),
    });

    Ok(ModReport {
        version: manifest.version.clone(),
        name: manifest.display_name(),
        notes: manifest.notes.clone(),
        published_at: manifest.published_at.clone(),
        files_total,
        files_ok,
        missing_count,
        mismatched_count,
        bytes_total,
        bytes_to_update,
        files_to_update,
        base_ok: base_missing.is_empty(),
        base_missing,
        up_to_date: missing_count == 0 && mismatched_count == 0,
        from_cache: false,
    })
}
