use crate::error::{AppError, AppResult};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

pub const DEFAULT_MANIFEST_URL: &str =
    "https://raw.githubusercontent.com/Whejseider/daybreak-launcher/main/manifest.json";

pub const DEFAULT_FULL_MANIFEST_URL: &str =
    "https://raw.githubusercontent.com/Whejseider/daybreak-launcher/main/full-manifest.json";

fn default_auto_update() -> bool {
    true
}

fn default_full_manifest_url() -> String {
    DEFAULT_FULL_MANIFEST_URL.to_string()
}

fn default_minimize_on_launch() -> bool {
    true
}

fn default_close_to_tray() -> bool {
    true
}

fn default_discord_rpc() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct Config {
    pub game_dir: Option<String>,
    pub daybreak_dir: Option<String>,
    pub me3_path: Option<String>,
    pub manifest_url: String,
    #[serde(default = "default_full_manifest_url")]
    pub full_manifest_url: String,
    #[serde(default = "default_auto_update")]
    pub auto_update: bool,
    /// Nativas del perfil .me3 que el usuario desactivó desde el launcher.
    #[serde(default)]
    pub disabled_natives: Vec<String>,
    /// Minimizar la ventana del launcher al iniciar el juego.
    #[serde(default = "default_minimize_on_launch")]
    pub minimize_on_launch: bool,
    /// Al cerrar la ventana con la X, ocultarla en la bandeja del sistema.
    #[serde(default = "default_close_to_tray")]
    pub close_to_tray: bool,
    /// Mostrar actividad en Discord (Rich Presence).
    #[serde(default = "default_discord_rpc")]
    pub discord_rpc: bool,
}

impl Default for Config {
    fn default() -> Self {
        Self {
            game_dir: None,
            daybreak_dir: None,
            me3_path: None,
            manifest_url: DEFAULT_MANIFEST_URL.to_string(),
            full_manifest_url: DEFAULT_FULL_MANIFEST_URL.to_string(),
            auto_update: true,
            disabled_natives: Vec::new(),
            minimize_on_launch: true,
            close_to_tray: true,
            discord_rpc: true,
        }
    }
}

impl Config {
    pub fn sanitized(mut self) -> Self {
        self.game_dir = clean_opt(self.game_dir);
        self.daybreak_dir = clean_opt(self.daybreak_dir);
        self.me3_path = clean_opt(self.me3_path);
        self.manifest_url = self.manifest_url.trim().to_string();
        self.full_manifest_url = self.full_manifest_url.trim().to_string();
        if self.full_manifest_url.is_empty() {
            self.full_manifest_url = DEFAULT_FULL_MANIFEST_URL.to_string();
        }
        let mut seen = std::collections::HashSet::new();
        self.disabled_natives = self
            .disabled_natives
            .into_iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty() && seen.insert(s.clone()))
            .collect();
        self
    }

    pub fn validate(&self) -> AppResult<()> {
        for (label, value) in [
            ("La URL del manifiesto no es válida", &self.manifest_url),
            (
                "La URL del manifiesto de instalación completa no es válida",
                &self.full_manifest_url,
            ),
        ] {
            if !value.is_empty() {
                let url = url::Url::parse(value).map_err(|e| {
                    AppError::new("config_error", label).with_detail(e.to_string())
                })?;
                if url.scheme() != "https" && url.scheme() != "http" {
                    return Err(AppError::new(
                        "config_error",
                        "La URL del manifiesto debe empezar con https://",
                    ));
                }
            }
        }
        Ok(())
    }
}

fn clean_opt(value: Option<String>) -> Option<String> {
    value.and_then(|v| {
        let t = v.trim().trim_matches('"').to_string();
        if t.is_empty() {
            None
        } else {
            Some(t)
        }
    })
}

pub struct ConfigState {
    pub path: PathBuf,
    pub config: Mutex<Config>,
}

impl ConfigState {
    pub fn load(path: PathBuf) -> Self {
        let config = std::fs::read_to_string(&path)
            .ok()
            .and_then(|text| serde_json::from_str::<Config>(&text).ok())
            .unwrap_or_default()
            .sanitized();
        Self {
            path,
            config: Mutex::new(config),
        }
    }

    pub fn get(&self) -> Config {
        self.config
            .lock()
            .map(|c| c.clone())
            .unwrap_or_default()
    }

    pub fn set(&self, config: Config) -> AppResult<Config> {
        let config = config.sanitized();
        config.validate()?;
        self.save_to_disk(&config)?;
        let mut guard = self.config.lock().map_err(|_| {
            AppError::new("internal_error", "No se pudo actualizar la configuración")
        })?;
        *guard = config.clone();
        Ok(config)
    }

    pub fn save_to_disk(&self, config: &Config) -> AppResult<()> {
        if let Some(parent) = self.path.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::io("No se pudo crear la carpeta de configuración", e))?;
        }
        let json = serde_json::to_string_pretty(config)
            .map_err(|e| AppError::new("config_error", "No se pudo serializar la configuración").with_detail(e.to_string()))?;
        let tmp = self.path.with_extension("json.tmp");
        std::fs::write(&tmp, json)
            .map_err(|e| AppError::io("No se pudo escribir la configuración", e))?;
        if let Err(e) = std::fs::rename(&tmp, &self.path) {
            // En Windows rename puede fallar si el destino existe en algunos casos.
            let _ = std::fs::remove_file(&self.path);
            std::fs::rename(&tmp, &self.path)
                .map_err(|e2| AppError::io("No se pudo guardar la configuración", format!("{e}; {e2}")))?;
        }
        Ok(())
    }
}

/// Devuelve una ruta relativa segura (sin `..`, sin absolutas, sin unidad de disco).
pub fn safe_relative_path(rel: &str) -> AppResult<PathBuf> {
    let rel = rel.trim();
    if rel.is_empty() {
        return Err(AppError::new("invalid_path", "Ruta vacía en el manifiesto"));
    }
    if rel.starts_with('/') || rel.starts_with('\\') || rel.contains(':') {
        return Err(AppError::new(
            "invalid_path",
            format!("Ruta no permitida en el manifiesto: {rel}"),
        ));
    }
    let mut path = PathBuf::new();
    for part in rel.split(['/', '\\']) {
        if part.is_empty() || part == "." {
            continue;
        }
        if part == ".." {
            return Err(AppError::new(
                "invalid_path",
                format!("Ruta con '..' no permitida: {rel}"),
            ));
        }
        path.push(part);
    }
    if path.as_os_str().is_empty() {
        return Err(AppError::new("invalid_path", "Ruta vacía en el manifiesto"));
    }
    Ok(path)
}

pub fn join_under(root: &Path, rel: &str) -> AppResult<PathBuf> {
    Ok(root.join(safe_relative_path(rel)?))
}
