use crate::config::safe_relative_path;
use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::time::Duration;

pub const MANIFEST_SCHEMA: u32 = 1;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ManifestFile {
    pub path: String,
    pub size: u64,
    pub sha256: String,
    #[serde(default)]
    pub url: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Manifest {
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
    #[serde(default)]
    pub base_required: Vec<String>,
    #[serde(default)]
    pub base_dirs: Vec<String>,
    #[serde(default)]
    pub files: Vec<ManifestFile>,
}

impl Manifest {
    pub fn display_name(&self) -> String {
        self.name
            .clone()
            .filter(|n| !n.trim().is_empty())
            .unwrap_or_else(|| "DAYBREAK + Skin Overhaul".to_string())
    }

    pub fn validate(&self) -> AppResult<()> {
        if self.schema != MANIFEST_SCHEMA {
            return Err(AppError::new(
                "manifest_error",
                format!(
                    "El manifiesto usa el esquema {}, pero este launcher solo soporta el {}",
                    self.schema, MANIFEST_SCHEMA
                ),
            ));
        }
        if self.version.trim().is_empty() {
            return Err(AppError::new(
                "manifest_error",
                "El manifiesto no tiene versión",
            ));
        }
        if self.files.is_empty() {
            return Err(AppError::new(
                "manifest_error",
                "El manifiesto no contiene archivos",
            ));
        }
        let mut seen = HashSet::new();
        for f in &self.files {
            safe_relative_path(&f.path).map_err(|e| {
                AppError::new(
                    "manifest_error",
                    format!("Ruta inválida en el manifiesto: {}", f.path),
                )
                .with_detail(e.to_string())
            })?;
            if !seen.insert(f.path.to_lowercase()) {
                return Err(AppError::new(
                    "manifest_error",
                    format!("Archivo duplicado en el manifiesto: {}", f.path),
                ));
            }
            let sha = f.sha256.trim().to_lowercase();
            if sha.len() != 64 || !sha.chars().all(|c| c.is_ascii_hexdigit()) {
                return Err(AppError::new(
                    "manifest_error",
                    format!("SHA-256 inválido para {}", f.path),
                ));
            }
        }
        for p in self
            .base_required
            .iter()
            .chain(self.base_dirs.iter())
        {
            safe_relative_path(p)?;
        }
        Ok(())
    }

    pub fn resolved_url(&self, file: &ManifestFile) -> AppResult<String> {
        if let Some(u) = &file.url {
            let u = u.trim();
            if u.starts_with("https://") || u.starts_with("http://") {
                return Ok(u.to_string());
            }
            if u.is_empty() {
                // sigue abajo con base_url + path
            } else if let Some(base) = &self.base_url {
                let base = if base.ends_with('/') {
                    base.clone()
                } else {
                    format!("{base}/")
                };
                let joined = format!("{base}{}", u.trim_start_matches('/'));
                let url = url::Url::parse(&joined).map_err(|e| {
                    AppError::new("manifest_error", format!("URL inválida para {}", file.path))
                        .with_detail(e.to_string())
                })?;
                return Ok(url.to_string());
            }
        }
        if let Some(base) = &self.base_url {
            let base = if base.ends_with('/') {
                base.clone()
            } else {
                format!("{base}/")
            };
            let joined = format!("{base}{}", file.path.replace(' ', "%20"));
            let url = url::Url::parse(&joined).map_err(|e| {
                AppError::new("manifest_error", format!("URL inválida para {}", file.path))
                    .with_detail(e.to_string())
            })?;
            return Ok(url.to_string());
        }
        Err(AppError::new(
            "manifest_error",
            format!("El archivo {} no tiene URL de descarga", file.path),
        ))
    }
}

pub fn build_http_client() -> AppResult<reqwest::Client> {
    reqwest::Client::builder()
        .user_agent(format!("DaybreakLauncher/{}", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(20))
        .timeout(Duration::from_secs(30))
        .build()
        .map_err(|e| AppError::http("No se pudo inicializar el cliente HTTP", e))
}

pub async fn fetch_manifest(url: &str) -> AppResult<Manifest> {
    let url = url.trim();
    if url.is_empty() {
        return Err(AppError::new(
            "not_configured",
            "Configura la URL del manifiesto en Configuración",
        ));
    }
    let client = build_http_client()?;
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| AppError::http("No se pudo conectar con el servidor de manifiestos", e))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(AppError::new(
            "manifest_error",
            format!("El servidor de manifiestos respondió {status}"),
        )
        .with_detail(url.to_string()));
    }
    let manifest: Manifest = resp
        .json()
        .await
        .map_err(|e| AppError::new("manifest_error", "El manifiesto no es JSON válido").with_detail(e.to_string()))?;
    manifest.validate()?;
    Ok(manifest)
}
