use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

/// Perfil `.me3` oficial que funciona con DAYBREAK 2.1.9 Hotfix-1 + Skin Overhaul.
pub const OFFICIAL_PROFILE_URL: &str =
    "https://raw.githubusercontent.com/Whejseider/daybreak-launcher/main/profiles/daybreak-2.1.9-hotfix-1.me3";

#[derive(Debug, Clone, Serialize)]
pub struct ProfileMod {
    pub path: String,
    pub name: String,
    pub description: String,
    pub optional: bool,
    pub toggleable: bool,
    pub enabled: bool,
    pub available: bool,
    /// "seamless" | "optional" | "core"
    pub category: String,
}

#[derive(Debug, Clone, Serialize)]
pub struct ProfileMods {
    pub profile_path: String,
    pub profile_name: String,
    pub mods: Vec<ProfileMod>,
    pub toggleable_count: usize,
    pub enabled_count: usize,
    pub safe_mode: bool,
}

fn norm_path(p: &str) -> String {
    p.trim()
        .trim_matches('"')
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_string()
}

fn file_name_of(p: &str) -> String {
    norm_path(p)
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_string()
}

fn is_seamless(p: &str) -> bool {
    let n = norm_path(p).to_lowercase();
    n.contains("seamlesscoop") || file_name_of(&n) == "nrsc.dll"
}

fn pretty_stem(file_name: &str) -> String {
    let stem = file_name
        .rsplit_once('.')
        .map(|(s, _)| s)
        .unwrap_or(file_name);
    let cleaned = stem.replace(['_', '-'], " ");
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        file_name.to_string()
    } else {
        trimmed.to_string()
    }
}

fn meta_for(path: &str, optional: bool) -> (String, String, &'static str, bool) {
    let file = file_name_of(path).to_lowercase();
    if is_seamless(path) {
        return (
            "Seamless Coop".to_string(),
            "Cooperativo sin límites (nrsc.dll). Apagalo si el juego no arranca o aparece un error fatal de Seamless Coop.".to_string(),
            "seamless",
            true,
        );
    }
    if file == "unlockthefps.dll" {
        return (
            "Unlock The FPS".to_string(),
            "Quita el límite de FPS del juego.".to_string(),
            "optional",
            true,
        );
    }
    if file == "nightreignfpsfov.dll" {
        return (
            "FPS / FOV".to_string(),
            "Ajustes de FPS y campo de visión.".to_string(),
            "optional",
            true,
        );
    }
    if file == "ultrawidefix.dll" {
        return (
            "Ultrawide Fix".to_string(),
            "Corrige la interfaz en monitores ultrawide.".to_string(),
            "optional",
            true,
        );
    }
    if optional {
        return (
            pretty_stem(&file_name_of(path)),
            "Mod opcional del perfil .me3.".to_string(),
            "optional",
            true,
        );
    }
    (
        pretty_stem(&file_name_of(path)),
        "Componente base de DAYBREAK (siempre activo).".to_string(),
        "core",
        false,
    )
}

fn read_profile_value(profile_path: &Path) -> AppResult<toml::Value> {
    let text = std::fs::read_to_string(profile_path).map_err(|e| {
        AppError::new(
            "profile_error",
            "No se pudo leer el perfil .me3 de Daybreak",
        )
        .with_detail(e.to_string())
    })?;
    toml::from_str::<toml::Table>(&text)
        .map(toml::Value::Table)
        .map_err(|e| {
            AppError::new(
                "profile_error",
                "El perfil .me3 de Daybreak no tiene un formato válido",
            )
            .with_detail(e.to_string())
        })
}

fn native_entries(value: &toml::Value) -> Vec<(String, bool)> {
    let mut out = Vec::new();
    if let Some(arr) = value.get("natives").and_then(|v| v.as_array()) {
        for n in arr {
            let Some(path) = n.get("path").and_then(|v| v.as_str()) else {
                continue;
            };
            if path.trim().is_empty() {
                continue;
            }
            let optional = n
                .get("optional")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            out.push((path.trim().to_string(), optional));
        }
    }
    out
}

pub fn list_profile_mods(
    root: &Path,
    profile_path: &Path,
    disabled: &[String],
) -> AppResult<ProfileMods> {
    let value = read_profile_value(profile_path)?;
    let disabled_set: HashSet<String> = disabled.iter().map(|s| norm_path(s)).collect();
    let mut mods = Vec::new();
    for (path, optional) in native_entries(&value) {
        let (name, description, category, toggleable) = meta_for(&path, optional);
        let normalized = norm_path(&path);
        let available = root.join(&normalized).is_file();
        let enabled = !disabled_set.contains(&normalized);
        mods.push(ProfileMod {
            path,
            name,
            description,
            optional,
            toggleable,
            enabled,
            available,
            category: category.to_string(),
        });
    }
    // Para los contadores solo cuentan los mods opcionales que realmente están instalados.
    let available_toggleable: Vec<&ProfileMod> = mods
        .iter()
        .filter(|m| m.toggleable && m.available)
        .collect();
    let toggleable_count = available_toggleable.len();
    let enabled_count = available_toggleable.iter().filter(|m| m.enabled).count();
    let safe_mode =
        toggleable_count > 0 && available_toggleable.iter().all(|m| !m.enabled);
    Ok(ProfileMods {
        profile_path: profile_path.to_string_lossy().to_string(),
        profile_name: profile_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default(),
        mods,
        toggleable_count,
        enabled_count,
        safe_mode,
    })
}

/// Genera una copia temporal del perfil en la carpeta de DAYBREAK sin las nativas
/// desactivadas. Devuelve `None` si no hay nada que quitar (se usa el perfil original).
pub fn write_filtered_profile(
    root: &Path,
    profile_path: &Path,
    disabled: &[String],
) -> AppResult<Option<PathBuf>> {
    let disabled_set: HashSet<String> = disabled
        .iter()
        .map(|s| norm_path(s))
        .filter(|s| !s.is_empty())
        .collect();
    let mut value = read_profile_value(profile_path)?;
    let Some(table) = value.as_table_mut() else {
        return Err(AppError::new(
            "profile_error",
            "El perfil .me3 de Daybreak no tiene un formato válido",
        ));
    };
    let mut changed = false;
    if let Some(natives) = table.get_mut("natives").and_then(|v| v.as_array_mut()) {
        let mut seen_paths: HashSet<String> = HashSet::new();
        natives.retain(|n| {
            let Some(path) = n.get("path").and_then(|v| v.as_str()) else {
                return true;
            };
            let normalized = norm_path(path);
            if disabled_set.contains(&normalized) {
                changed = true;
                return false;
            }
            // Si el perfil repite una nativa (por ejemplo un opcional agregado dos veces,
            // una de ellas con load_early), nos quedamos solo con la primera aparición.
            if !seen_paths.insert(normalized) {
                changed = true;
                return false;
            }
            true
        });
        // Seamless Coop necesita cargarse temprano; si al perfil le falta load_early, lo agregamos.
        for native in natives.iter_mut() {
            let Some(tbl) = native.as_table_mut() else {
                continue;
            };
            let Some(path) = tbl.get("path").and_then(|v| v.as_str()) else {
                continue;
            };
            if is_seamless(path)
                && !tbl
                    .get("load_early")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
            {
                tbl.insert("load_early".to_string(), toml::Value::Boolean(true));
                changed = true;
            }
        }
    }
    if !changed {
        return Ok(None);
    }
    let text = toml::to_string(&value).map_err(|e| {
        AppError::new(
            "profile_error",
            "No se pudo generar el perfil temporal de Daybreak",
        )
        .with_detail(e.to_string())
    })?;
    let target = root.join(".daybreak-launcher.me3");
    std::fs::write(&target, text).map_err(|e| {
        AppError::io(
            "No se pudo escribir el perfil temporal de Daybreak",
            e,
        )
    })?;
    Ok(Some(target))
}

pub fn generated_profile_path(root: &Path) -> PathBuf {
    root.join(".daybreak-launcher.me3")
}

/// Descarga el perfil oficial del repositorio y valida que sea TOML válido.
pub async fn fetch_official_profile() -> AppResult<String> {
    let client = reqwest::Client::builder()
        .user_agent(format!("DaybreakLauncher/{}", env!("CARGO_PKG_VERSION")))
        .timeout(std::time::Duration::from_secs(20))
        .build()
        .map_err(|e| AppError::http("No se pudo inicializar la descarga del perfil oficial", e))?;
    let resp = client
        .get(OFFICIAL_PROFILE_URL)
        .send()
        .await
        .map_err(|e| AppError::http("No se pudo descargar el perfil oficial", e))?;
    let status = resp.status();
    if !status.is_success() {
        return Err(AppError::new(
            "download_error",
            format!("El servidor respondió {status} al descargar el perfil oficial"),
        ));
    }
    let text = resp
        .text()
        .await
        .map_err(|e| AppError::http("No se pudo leer el perfil oficial descargado", e))?;
    let table = toml::from_str::<toml::Table>(&text).map_err(|e| {
        AppError::new(
            "profile_error",
            "El perfil oficial descargado no tiene un formato válido",
        )
        .with_detail(e.to_string())
    })?;
    if native_entries(&toml::Value::Table(table)).is_empty() {
        return Err(AppError::new(
            "profile_error",
            "El perfil oficial descargado no contiene natives",
        ));
    }
    Ok(text)
}

/// Reemplaza el perfil local por el oficial guardando antes una copia `.me3.bak`.
pub fn install_official_profile(
    root: &Path,
    target: &Path,
    text: &str,
) -> AppResult<Option<PathBuf>> {
    let backup = if target.is_file() {
        let bak = target.with_extension("me3.bak");
        std::fs::copy(target, &bak).map_err(|e| {
            AppError::io("No se pudo guardar la copia de seguridad del perfil", e)
        })?;
        Some(bak)
    } else {
        None
    };
    std::fs::create_dir_all(root)
        .map_err(|e| AppError::io("No se pudo preparar la carpeta de DAYBREAK", e))?;
    let tmp = root.join(".daybreak-launcher-profile.new");
    std::fs::write(&tmp, text)
        .map_err(|e| AppError::io("No se pudo escribir el perfil oficial", e))?;
    if target.exists() {
        std::fs::remove_file(target)
            .map_err(|e| AppError::io("No se pudo reemplazar el perfil actual", e))?;
    }
    if let Err(e) = std::fs::rename(&tmp, target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(AppError::io("No se pudo instalar el perfil oficial", e));
    }
    Ok(backup)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PROFILE: &str = r#"profileVersion = "v1"
savefile = "NR0000.db2"
start_online = true
disable_arxan = true

[[supports]]
game = "nightreign"

[[natives]]
path = 'dll/ServerRedirector/cl_server_redirector.dll'
load_early = true

[[natives]]
path = 'dll/UnlockTheFps.dll'
optional = true

[[natives]]
path = 'SeamlessCoop/nrsc.dll'
load_early = true

[[packages]]
path = 'mod'
"#;

    fn temp_dir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "daybreak-launcher-test-{}-{}",
            name,
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn lists_toggleable_mods_and_safe_mode() {
        let dir = temp_dir("list");
        let profile = dir.join("profile.me3");
        std::fs::write(&profile, PROFILE).unwrap();
        std::fs::create_dir_all(dir.join("dll")).unwrap();
        std::fs::write(dir.join("dll/UnlockTheFps.dll"), b"x").unwrap();
        std::fs::create_dir_all(dir.join("SeamlessCoop")).unwrap();
        std::fs::write(dir.join("SeamlessCoop/nrsc.dll"), b"x").unwrap();

        let mods = list_profile_mods(&dir, &profile, &[]).unwrap();
        assert_eq!(mods.mods.len(), 3);
        assert_eq!(mods.toggleable_count, 2);
        assert_eq!(mods.enabled_count, 2);
        assert!(!mods.safe_mode);
        let seamless = mods
            .mods
            .iter()
            .find(|m| m.category == "seamless")
            .unwrap();
        assert!(seamless.toggleable);
        assert_eq!(seamless.name, "Seamless Coop");
        let core = mods.mods.iter().find(|m| m.category == "core").unwrap();
        assert!(!core.toggleable);

        let mods = list_profile_mods(
            &dir,
            &profile,
            &[
                "dll/UnlockTheFps.dll".to_string(),
                "SeamlessCoop\\nrsc.dll".to_string(),
            ],
        )
        .unwrap();
        assert_eq!(mods.enabled_count, 0);
        assert!(mods.safe_mode);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn filters_disabled_natives_from_generated_profile() {
        let dir = temp_dir("filter");
        let profile = dir.join("profile.me3");
        std::fs::write(&profile, PROFILE).unwrap();

        let generated = write_filtered_profile(
            &dir,
            &profile,
            &["SeamlessCoop/nrsc.dll".to_string()],
        )
        .unwrap()
        .expect("debería generar un perfil temporal");
        let text = std::fs::read_to_string(&generated).unwrap();
        let value = toml::Value::Table(toml::from_str::<toml::Table>(&text).unwrap());
        let paths: Vec<String> = native_entries(&value)
            .into_iter()
            .map(|(p, _)| norm_path(&p))
            .collect();
        assert_eq!(
            paths,
            vec![
                "dll/ServerRedirector/cl_server_redirector.dll".to_string(),
                "dll/UnlockTheFps.dll".to_string()
            ]
        );
        let packages = value.get("packages").and_then(|v| v.as_array()).unwrap();
        assert_eq!(packages.len(), 1);
        assert_eq!(value.get("savefile").and_then(|v| v.as_str()), Some("NR0000.db2"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn deduplicates_repeated_natives_keeping_first() {
        let dir = temp_dir("dedupe");
        let profile = dir.join("profile.me3");
        let text = format!(
            "{}\n[[natives]]\npath = \"dll/UnlockTheFps.dll\"\nload_early = true\n",
            PROFILE
        );
        std::fs::write(&profile, &text).unwrap();
        let generated = write_filtered_profile(&dir, &profile, &[])
            .unwrap()
            .expect("debería generar un perfil temporal por el duplicado");
        let out = std::fs::read_to_string(&generated).unwrap();
        let value = toml::Value::Table(toml::from_str::<toml::Table>(&out).unwrap());
        let natives = value.get("natives").and_then(|v| v.as_array()).unwrap();
        let fps_entries: Vec<&toml::Value> = natives
            .iter()
            .filter(|n| {
                n.get("path")
                    .and_then(|v| v.as_str())
                    .map(|p| norm_path(p) == "dll/UnlockTheFps.dll")
                    .unwrap_or(false)
            })
            .collect();
        assert_eq!(fps_entries.len(), 1);
        // Nos quedamos con la primera aparición: la opcional sin load_early.
        assert_eq!(
            fps_entries[0].get("optional").and_then(|v| v.as_bool()),
            Some(true)
        );
        assert!(fps_entries[0].get("load_early").is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn adds_load_early_to_seamless_when_missing() {
        let dir = temp_dir("seamless-early");
        let profile = dir.join("profile.me3");
        let text = PROFILE.replace(
            "path = 'SeamlessCoop/nrsc.dll'\nload_early = true",
            "path = 'SeamlessCoop/nrsc.dll'",
        );
        std::fs::write(&profile, &text).unwrap();
        let generated = write_filtered_profile(&dir, &profile, &[])
            .unwrap()
            .expect("debería generar un perfil temporal al faltar load_early");
        let out = std::fs::read_to_string(&generated).unwrap();
        let value = toml::Value::Table(toml::from_str::<toml::Table>(&out).unwrap());
        let natives = value.get("natives").and_then(|v| v.as_array()).unwrap();
        let seamless = natives
            .iter()
            .find(|n| {
                n.get("path")
                    .and_then(|v| v.as_str())
                    .map(is_seamless)
                    .unwrap_or(false)
            })
            .expect("debería estar la nativa de Seamless");
        assert_eq!(
            seamless.get("load_early").and_then(|v| v.as_bool()),
            Some(true)
        );
        let _ = std::fs::remove_dir_all(&dir);
    }
}
