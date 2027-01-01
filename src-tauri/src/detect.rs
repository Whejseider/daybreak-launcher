use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Serialize)]
pub struct GameCheck {
    pub path: String,
    pub exists: bool,
    pub valid: bool,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DaybreakCheck {
    pub path: String,
    pub exists: bool,
    pub valid: bool,
    pub profile_name: Option<String>,
    pub profile_path: Option<String>,
    pub required_natives: Vec<String>,
    pub missing_natives: Vec<String>,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Me3Check {
    pub path: Option<String>,
    pub valid: bool,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct InstallReport {
    pub game: GameCheck,
    pub daybreak: DaybreakCheck,
    pub me3: Me3Check,
}

#[derive(Debug, Clone, Serialize)]
pub struct Detection {
    pub game_dir: Option<String>,
    pub daybreak_dir: Option<String>,
    pub me3_path: Option<String>,
    pub report: InstallReport,
}

fn home_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(PathBuf::from)
}

fn is_game_dir(path: &Path) -> bool {
    path.join("nightreign.exe").is_file()
}

fn is_daybreak_like(path: &Path) -> bool {
    if !path.is_dir() {
        return false;
    }
    let has_profile = std::fs::read_dir(path)
        .map(|rd| {
            rd.flatten().any(|e| {
                e.path()
                    .extension()
                    .map(|x| x.eq_ignore_ascii_case("me3"))
                    .unwrap_or(false)
            })
        })
        .unwrap_or(false);
    has_profile || path.join("mod").is_dir()
}

fn parse_quoted_after_key(text: &str, key: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = text;
    while let Some(pos) = rest.find(&format!("\"{key}\"")) {
        rest = &rest[pos + key.len() + 2..];
        let trimmed = rest.trim_start();
        if let Some(after_quote) = trimmed.strip_prefix('"') {
            if let Some(end) = after_quote.find('"') {
                out.push(after_quote[..end].replace("\\\\", "\\"));
                rest = &after_quote[end + 1..];
                continue;
            }
        }
        // Si no hay comilla, cortamos para no quedar en loop
        if rest.len() == trimmed.len() {
            break;
        }
        rest = trimmed;
    }
    out
}

fn discover_steam_libraries() -> Vec<PathBuf> {
    let mut libs: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if !libs.iter().any(|x| x == &p) {
            libs.push(p);
        }
    };

    let mut roots: Vec<PathBuf> = Vec::new();

    #[cfg(windows)]
    {
        use winreg::enums::HKEY_CURRENT_USER;
        use winreg::RegKey;
        if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam") {
            if let Ok(steam_path) = key.get_value::<String, _>("SteamPath") {
                roots.push(PathBuf::from(steam_path.replace('/', "\\")));
            }
            if let Ok(install_path) = key.get_value::<String, _>("InstallPath") {
                roots.push(PathBuf::from(install_path.replace('/', "\\")));
            }
        }
        for p in [
            r"C:\Program Files (x86)\Steam",
            r"C:\Program Files\Steam",
            r"C:\Steam",
            r"C:\SteamLibrary",
            r"D:\SteamLibrary",
            r"E:\SteamLibrary",
        ] {
            roots.push(PathBuf::from(p));
        }
    }

    if let Ok(p) = std::env::var("STEAM_DIR") {
        roots.push(PathBuf::from(p));
    }
    if let Some(home) = home_dir() {
        roots.push(home.join(".local/share/Steam"));
        roots.push(home.join(".steam/steam"));
        roots.push(home.join(".steam/root"));
    }
    roots.push(PathBuf::from("/mnt/games/SteamLibrary"));

    for root in roots {
        add(root.clone());
        let vdf = root.join("steamapps/libraryfolders.vdf");
        if let Ok(text) = std::fs::read_to_string(vdf) {
            for p in parse_quoted_after_key(&text, "path") {
                add(PathBuf::from(p));
            }
        }
    }

    // En Linux tambien buscamos bibliotecas Steam en discos montados.
    #[cfg(not(windows))]
    {
        if let Ok(media) = std::fs::read_dir("/run/media") {
            for user in media.flatten() {
                if let Ok(disks) = std::fs::read_dir(user.path()) {
                    for disk in disks.flatten() {
                        let candidate = disk.path().join("SteamLibrary");
                        if candidate.is_dir() {
                            add(candidate);
                        }
                    }
                }
            }
        }
    }

    libs
}

fn candidate_game_dirs(configured: Option<&str>, daybreak: Option<&str>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if !out.iter().any(|x| x == &p) {
            out.push(p);
        }
    };

    if let Some(c) = configured {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim()));
        }
    }
    if let Ok(c) = std::env::var("DAYBREAK_GAME_DIR") {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim()));
        }
    }

    for lib in discover_steam_libraries() {
        let steamapps = lib.join("steamapps");
        // appmanifest_2622380.acf puede indicar otro nombre de carpeta
        let manifest = steamapps.join("appmanifest_2622380.acf");
        if let Ok(text) = std::fs::read_to_string(&manifest) {
            for name in parse_quoted_after_key(&text, "installdir") {
                if !name.trim().is_empty() {
                    add(steamapps.join("common").join(name.trim()));
                }
            }
        }
        add(steamapps.join("common").join("ELDEN RING NIGHTREIGN"));
    }

    if let Some(db) = daybreak {
        let db = PathBuf::from(db.trim());
        if let Some(parent) = db.parent() {
            add(parent.join("ELDEN RING NIGHTREIGN"));
            add(parent.join("Elden Ring Nightreign"));
            add(parent.join("Nightreign"));
        }
    }
    if let Some(home) = home_dir() {
        add(home.join("ELDEN RING NIGHTREIGN"));
    }

    // Linux: discos montados con el juego (por ejemplo /run/media/<user>/<disk>/ELDEN RING NIGHTREIGN)
    #[cfg(not(windows))]
    {
        if let Ok(media) = std::fs::read_dir("/run/media") {
            for user in media.flatten() {
                if let Ok(disks) = std::fs::read_dir(user.path()) {
                    for disk in disks.flatten() {
                        add(disk.path().join("ELDEN RING NIGHTREIGN"));
                    }
                }
            }
        }
    }

    out
}

fn candidate_daybreak_dirs(configured: Option<&str>, game_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if !out.iter().any(|x| x == &p) {
            out.push(p);
        }
    };

    if let Some(c) = configured {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim()));
        }
    }
    if let Ok(c) = std::env::var("DAYBREAK_DIR") {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim()));
        }
    }

    if let Some(game) = game_dir {
        if let Some(parent) = game.parent() {
            for name in ["daybreak", "DAYBREAK", "Daybreak", "Daybreak-2.1.9", "daybreak-2.1.9"] {
                add(parent.join(name));
            }
        }
    }
    if let Some(home) = home_dir() {
        for name in ["daybreak", "DAYBREAK", "Daybreak"] {
            add(home.join(name));
        }
    }
    #[cfg(windows)]
    {
        add(PathBuf::from(r"C:\daybreak"));
        add(PathBuf::from(r"D:\daybreak"));
        add(PathBuf::from(r"E:\daybreak"));
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            add(PathBuf::from(local).join("daybreak"));
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(media) = std::fs::read_dir("/run/media") {
            for user in media.flatten() {
                if let Ok(disks) = std::fs::read_dir(user.path()) {
                    for disk in disks.flatten() {
                        add(disk.path().join("daybreak"));
                        add(disk.path().join("DAYBREAK"));
                    }
                }
            }
        }
    }
    out
}

pub fn find_game_dir(configured: Option<&str>, daybreak: Option<&str>) -> Option<PathBuf> {
    let candidates = candidate_game_dirs(configured, daybreak);
    candidates
        .iter()
        .find(|p| is_game_dir(p))
        .cloned()
        .or_else(|| candidates.into_iter().find(|p| p.is_dir()))
}

pub fn find_daybreak_dir(configured: Option<&str>, game_dir: Option<&Path>) -> Option<PathBuf> {
    let candidates = candidate_daybreak_dirs(configured, game_dir);
    candidates
        .iter()
        .find(|p| is_daybreak_like(p))
        .cloned()
        .or_else(|| candidates.into_iter().find(|p| p.is_dir()))
}

pub fn find_me3(configured: Option<&str>, daybreak_dir: Option<&Path>) -> Option<PathBuf> {
    let mut candidates: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if !candidates.iter().any(|x| x == &p) {
            candidates.push(p);
        }
    };
    if let Some(c) = configured {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim()));
        }
    }
    if let Ok(c) = std::env::var("ME3_PATH") {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim()));
        }
    }
    if let Some(db) = daybreak_dir {
        add(db.join("me3.exe"));
        add(db.join("me3"));
    }
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            add(PathBuf::from(&local).join(r"Programs\garyttierney\me3\bin\me3.exe"));
        }
        if let Ok(home) = std::env::var("USERPROFILE") {
            add(PathBuf::from(home).join(r".local\bin\me3.exe"));
        }
        add(PathBuf::from(r"C:\Program Files\me3\me3.exe"));
    }
    #[cfg(not(windows))]
    {
        if let Some(home) = home_dir() {
            add(home.join(".local/bin/me3"));
            add(home.join(".cargo/bin/me3"));
        }
        add(PathBuf::from("/usr/local/bin/me3"));
        add(PathBuf::from("/usr/bin/me3"));
    }
    if let Ok(path_var) = std::env::var("PATH") {
        for dir in std::env::split_paths(&path_var) {
            add(dir.join(if cfg!(windows) { "me3.exe" } else { "me3" }));
        }
    }
    candidates.into_iter().find(|p| p.is_file())
}

pub fn analyze_game(path: Option<&Path>, daybreak_dir: Option<&Path>) -> GameCheck {
    let Some(path) = path else {
        return GameCheck {
            path: String::new(),
            exists: false,
            valid: false,
            issues: vec![
                "No se encontró ELDEN RING NIGHTREIGN. Instálalo desde Steam o selecciona la carpeta manualmente.".to_string(),
            ],
        };
    };
    let exists = path.is_dir();
    let mut issues = Vec::new();
    if !exists {
        issues.push("La carpeta del juego no existe.".to_string());
    } else {
        for required in ["nightreign.exe", "regulation.bin", "data0.bhd"] {
            if !path.join(required).is_file() {
                issues.push(format!("Falta el archivo del juego: {required}"));
            }
        }
        // Si Steam esta instalado en otra biblioteca, igual avisamos si falta nightreign.exe.
        if let Some(db) = daybreak_dir {
            let bat = db.join("JUGA-CON-ESTA.bat");
            if let Ok(text) = std::fs::read_to_string(bat) {
                if let Some(pos) = text.to_lowercase().find("nightreign.exe") {
                    let _ = pos;
                }
            }
        }
    }
    GameCheck {
        path: path.to_string_lossy().to_string(),
        exists,
        valid: exists && issues.is_empty(),
        issues,
    }
}

#[derive(Debug, Clone)]
struct NativeEntry {
    path: String,
    optional: bool,
}

fn parse_profile(text: &str) -> (Vec<NativeEntry>, Vec<String>) {
    let mut natives = Vec::new();
    let mut packages = Vec::new();
    let mut section = String::new();
    let mut current_path: Option<String> = None;
    let mut current_optional = false;

    let flush = |section: &str,
                 path: &mut Option<String>,
                 optional: &mut bool,
                 natives: &mut Vec<NativeEntry>,
                 packages: &mut Vec<String>| {
        if let Some(p) = path.take() {
            if section == "natives" {
                natives.push(NativeEntry {
                    path: p,
                    optional: *optional,
                });
            } else if section == "packages" {
                packages.push(p);
            }
        }
        *optional = false;
    };

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if line.starts_with("[[") && line.ends_with("]]") {
            flush(
                &section,
                &mut current_path,
                &mut current_optional,
                &mut natives,
                &mut packages,
            );
            section = line
                .trim_start_matches("[[")
                .trim_end_matches("]]")
                .trim()
                .to_string();
            continue;
        }
        if let Some(eq) = line.find('=') {
            let key = line[..eq].trim();
            let mut val = line[eq + 1..].trim().to_string();
            if (val.starts_with('\'') && val.ends_with('\''))
                || (val.starts_with('"') && val.ends_with('"'))
            {
                val = val[1..val.len().saturating_sub(1)].to_string();
            }
            if key == "path" {
                flush(
                    &section,
                    &mut current_path,
                    &mut current_optional,
                    &mut natives,
                    &mut packages,
                );
                current_path = Some(val);
            } else if key == "optional" {
                current_optional = val.eq_ignore_ascii_case("true") || val == "1";
            }
        }
    }
    flush(
        &section,
        &mut current_path,
        &mut current_optional,
        &mut natives,
        &mut packages,
    );
    (natives, packages)
}

pub fn find_profile(root: &Path) -> Option<PathBuf> {
    let preferred = root.join("Daybreak Launcher - 2.1.9 Hotfix-1.me3");
    if preferred.is_file() {
        return Some(preferred);
    }
    let mut profiles: Vec<PathBuf> = std::fs::read_dir(root)
        .ok()?
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_file()
                && !p
                    .file_name()
                    .map(|n| n.to_string_lossy().starts_with('.'))
                    .unwrap_or(false)
                && p.extension()
                    .map(|x| x.eq_ignore_ascii_case("me3"))
                    .unwrap_or(false)
        })
        .collect();
    profiles.sort();
    profiles.into_iter().next()
}

pub fn analyze_daybreak(path: Option<&Path>) -> DaybreakCheck {
    let Some(path) = path else {
        return DaybreakCheck {
            path: String::new(),
            exists: false,
            valid: false,
            profile_name: None,
            profile_path: None,
            required_natives: Vec::new(),
            missing_natives: Vec::new(),
            issues: vec![
                "No se encontró la carpeta de DAYBREAK. Selecciónala manualmente.".to_string(),
            ],
        };
    };
    let exists = path.is_dir();
    let mut issues = Vec::new();
    let mut profile_name = None;
    let mut profile_path = None;
    let mut required_natives = Vec::new();
    let mut missing_natives = Vec::new();

    if !exists {
        issues.push("La carpeta de DAYBREAK no existe.".to_string());
    } else {
        if !path.join("mod").is_dir() {
            issues.push("Falta la carpeta 'mod' de DAYBREAK.".to_string());
        }
        match find_profile(path) {
            Some(profile) => {
                profile_name = profile
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string());
                profile_path = Some(profile.to_string_lossy().to_string());
                match std::fs::read_to_string(&profile) {
                    Ok(text) => {
                        let (natives, packages) = parse_profile(&text);
                        let mut seen = HashSet::new();
                        for n in natives {
                            if n.optional {
                                continue;
                            }
                            if !seen.insert(n.path.clone()) {
                                continue;
                            }
                            required_natives.push(n.path.clone());
                            let native_path = path.join(n.path.replace('\\', "/"));
                            if !native_path.is_file() {
                                missing_natives.push(n.path.clone());
                            }
                        }
                        if !missing_natives.is_empty() {
                            issues.push(format!(
                                "Faltan archivos requeridos por el perfil .me3: {}",
                                missing_natives.join(", ")
                            ));
                        }
                        for pkg in &packages {
                            let pkg_dir = path.join(pkg.replace('\\', "/"));
                            if !pkg_dir.is_dir() {
                                issues.push(format!("Falta la carpeta de paquete: {pkg}"));
                            }
                        }
                    }
                    Err(e) => {
                        issues.push(format!("No se pudo leer el perfil .me3: {e}"));
                    }
                }
            }
            None => {
                issues.push("No se encontró ningún perfil .me3 de Daybreak.".to_string());
            }
        }
    }

    DaybreakCheck {
        path: path.to_string_lossy().to_string(),
        exists,
        valid: exists && issues.is_empty(),
        profile_name,
        profile_path,
        required_natives,
        missing_natives,
        issues,
    }
}

pub fn analyze_me3(path: Option<&Path>) -> Me3Check {
    match path {
        Some(p) if p.is_file() => Me3Check {
            path: Some(p.to_string_lossy().to_string()),
            valid: true,
            issues: Vec::new(),
        },
        Some(p) => Me3Check {
            path: Some(p.to_string_lossy().to_string()),
            valid: false,
            issues: vec![format!(
                "No se encontró me3.exe en la ruta indicada: {}",
                p.to_string_lossy()
            )],
        },
        None => Me3Check {
            path: None,
            valid: false,
            issues: vec![
                "No se encontró me3.exe. Instala Mod Engine 3 (me3) o indica su ruta en Configuración."
                    .to_string(),
            ],
        },
    }
}

pub fn analyze_install(
    game_dir: Option<&Path>,
    daybreak_dir: Option<&Path>,
    me3: Option<&Path>,
) -> InstallReport {
    InstallReport {
        game: analyze_game(game_dir, daybreak_dir),
        daybreak: analyze_daybreak(daybreak_dir),
        me3: analyze_me3(me3),
    }
}

pub fn detect(configured_game: Option<&str>, configured_daybreak: Option<&str>, configured_me3: Option<&str>) -> Detection {
    let daybreak_hint = configured_daybreak.map(str::trim).filter(|s| !s.is_empty());
    let mut game = find_game_dir(configured_game, daybreak_hint);
    // Si la carpeta configurada para el juego no existe, probamos detectar por Steam.
    let mut daybreak = find_daybreak_dir(configured_daybreak, game.as_deref());
    if game.is_none() {
        game = find_game_dir(None, daybreak.as_deref().and_then(|p| p.to_str()));
    }
    if daybreak.is_none() {
        daybreak = find_daybreak_dir(None, game.as_deref());
    }
    let me3 = find_me3(configured_me3, daybreak.as_deref());
    let report = analyze_install(game.as_deref(), daybreak.as_deref(), me3.as_deref());
    Detection {
        game_dir: game.map(|p| p.to_string_lossy().to_string()),
        daybreak_dir: daybreak.map(|p| p.to_string_lossy().to_string()),
        me3_path: me3.map(|p| p.to_string_lossy().to_string()),
        report,
    }
}
