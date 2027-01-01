use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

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
    if disabled_set.is_empty() {
        return Ok(None);
    }
    let mut value = read_profile_value(profile_path)?;
    let Some(table) = value.as_table_mut() else {
        return Err(AppError::new(
            "profile_error",
            "El perfil .me3 de Daybreak no tiene un formato válido",
        ));
    };
    let mut removed_any = false;
    if let Some(natives) = table.get_mut("natives").and_then(|v| v.as_array_mut()) {
        let before = natives.len();
        natives.retain(|n| {
            let Some(path) = n.get("path").and_then(|v| v.as_str()) else {
                return true;
            };
            !disabled_set.contains(&norm_path(path))
        });
        removed_any = natives.len() != before;
    }
    if !removed_any {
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
}
