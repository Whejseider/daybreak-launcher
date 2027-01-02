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

/// Devuelve true si `dir` contiene al menos un perfil `.me3` visible.
fn has_me3_profile(dir: &Path) -> bool {
    std::fs::read_dir(dir)
        .map(|rd| {
            rd.flatten().any(|e| {
                let name = e.file_name().to_string_lossy().to_string();
                !name.starts_with('.')
                    && e.path().is_file()
                    && e.path()
                        .extension()
                        .map(|x| x.eq_ignore_ascii_case("me3"))
                        .unwrap_or(false)
            })
        })
        .unwrap_or(false)
}

fn is_daybreak_like(path: &Path) -> bool {
    if !path.is_dir() {
        return false;
    }
    has_me3_profile(path) || path.join("mod").is_dir()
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

fn quoted_tokens(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut current = String::new();
    let mut inside = false;
    let mut chars = line.chars();
    while let Some(c) = chars.next() {
        if c == '"' {
            if inside {
                out.push(current.replace("\\\\", "\\"));
                current.clear();
                inside = false;
            } else {
                inside = true;
            }
        } else if inside {
            if c == '\\' {
                current.push(c);
                if let Some(next) = chars.next() {
                    current.push(next);
                }
            } else {
                current.push(c);
            }
        }
    }
    out
}

/// Extrae las rutas de biblioteca de un `libraryfolders.vdf`, tanto en el
/// formato moderno (`"path" "E:\\SteamLibrary"`) como en el viejo
/// (`"1" "E:\\SteamLibrary"`).
fn parse_library_folders_vdf(text: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let mut add = |p: String| {
        let p = p.trim().to_string();
        if !p.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(&p)) {
            out.push(p);
        }
    };
    for p in parse_quoted_after_key(text, "path") {
        add(p);
    }
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with('"') {
            continue;
        }
        let tokens = quoted_tokens(line);
        if tokens.len() >= 2 {
            let key = &tokens[0];
            let val = &tokens[1];
            let old_style = !key.is_empty()
                && key.chars().all(|c| c.is_ascii_digit())
                && (val.contains(':') || val.starts_with('/'));
            if old_style {
                add(val.clone());
            }
        }
    }
    out
}

#[cfg(windows)]
fn list_drive_roots() -> Vec<PathBuf> {
    #[link(name = "kernel32")]
    extern "system" {
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(lpRootPathName: *const u16) -> u32;
    }
    use std::os::windows::ffi::OsStrExt;
    let mask = unsafe { GetLogicalDrives() };
    let mut roots = Vec::new();
    for i in 0..26u32 {
        if mask & (1 << i) == 0 {
            continue;
        }
        let letter = b'A' + i as u8;
        if letter <= b'B' {
            continue; // disqueteras
        }
        let s = format!("{}:\\", letter as char);
        let wide: Vec<u16> = std::ffi::OsStr::new(&s)
            .encode_wide()
            .chain(std::iter::once(0))
            .collect();
        let dtype = unsafe { GetDriveTypeW(wide.as_ptr()) };
        // 2 = extraíble, 3 = fijo, 4 = red. Ignoramos CD-ROM (5), RAM (6), etc.
        if matches!(dtype, 2 | 3 | 4) {
            let p = PathBuf::from(&s);
            if p.is_dir() {
                roots.push(p);
            }
        }
    }
    // Primero los discos que no son el del sistema (las instalaciones raras suelen estar en D:/E:).
    roots.sort_by_key(|p| {
        if p.to_string_lossy().to_ascii_uppercase().starts_with("C:") {
            1
        } else {
            0
        }
    });
    roots
}

#[cfg(windows)]
fn registry_steam_paths() -> Vec<String> {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    let mut out: Vec<String> = Vec::new();
    let mut add = |p: String| {
        let p = p.trim().to_string();
        if !p.is_empty() && !out.iter().any(|x| x.eq_ignore_ascii_case(&p)) {
            out.push(p);
        }
    };
    let entries = [
        (HKEY_CURRENT_USER, "Software\\Valve\\Steam"),
        (HKEY_CURRENT_USER, "Software\\Valve\\Steam\\ActiveProcess"),
        (HKEY_LOCAL_MACHINE, "SOFTWARE\\WOW6432Node\\Valve\\Steam"),
        (HKEY_LOCAL_MACHINE, "SOFTWARE\\Valve\\Steam"),
    ];
    for (hive, subkey) in entries {
        if let Ok(key) = RegKey::predef(hive).open_subkey(subkey) {
            for value_name in ["SteamPath", "InstallPath", "SteamClientDll"] {
                if let Ok(raw) = key.get_value::<String, _>(value_name) {
                    let cleaned = raw.replace('/', "\\");
                    if value_name == "SteamClientDll" {
                        if let Some(parent) = Path::new(&cleaned).parent() {
                            add(parent.to_string_lossy().to_string());
                        }
                    } else {
                        add(cleaned);
                    }
                }
            }
        }
    }
    out
}

fn discover_steam_libraries() -> Vec<PathBuf> {
    let mut libs: Vec<PathBuf> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut add = |p: PathBuf| {
        if !p.is_dir() {
            return;
        }
        let key = p.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        if seen.insert(key) {
            libs.push(p);
        }
    };

    let mut roots: Vec<PathBuf> = Vec::new();

    #[cfg(windows)]
    {
        for p in registry_steam_paths() {
            roots.push(PathBuf::from(p));
        }
        // Rutas típicas de Steam en todas las unidades (D:, E:, F:, etc.).
        for drive in list_drive_roots() {
            let base = drive.to_string_lossy().trim_end_matches('\\').to_string();
            for suffix in [
                "\\Steam",
                "\\SteamLibrary",
                "\\SteamGames",
                "\\Program Files (x86)\\Steam",
                "\\Program Files\\Steam",
                "\\Games\\Steam",
                "\\Games\\SteamLibrary",
                "\\Juegos\\Steam",
                "\\Juegos\\SteamLibrary",
            ] {
                let p = PathBuf::from(format!("{base}{suffix}"));
                if p.is_dir() {
                    roots.push(p);
                }
            }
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

    // En Linux también buscamos bibliotecas Steam en discos montados.
    #[cfg(not(windows))]
    {
        for media_root in ["/run/media", "/media"] {
            if let Ok(media) = std::fs::read_dir(media_root) {
                for user in media.flatten() {
                    if let Ok(disks) = std::fs::read_dir(user.path()) {
                        for disk in disks.flatten() {
                            let candidate = disk.path().join("SteamLibrary");
                            if candidate.is_dir() {
                                roots.push(candidate);
                            }
                        }
                    }
                }
            }
        }
    }

    let mut index = 0usize;
    let mut seen_roots: HashSet<String> = HashSet::new();
    while index < roots.len() {
        let root = roots[index].clone();
        index += 1;
        if !root.is_dir() {
            continue;
        }
        let root_key = root.to_string_lossy().replace('/', "\\").to_ascii_lowercase();
        if !seen_roots.insert(root_key) {
            continue;
        }
        add(root.clone());
        for vdf in [
            root.join("steamapps").join("libraryfolders.vdf"),
            root.join("config").join("libraryfolders.vdf"),
            root.join("libraryfolders.vdf"),
        ] {
            if let Ok(text) = std::fs::read_to_string(&vdf) {
                for p in parse_library_folders_vdf(&text) {
                    let path = PathBuf::from(p);
                    if path.is_dir() {
                        roots.push(path);
                    }
                }
            }
        }
    }

    libs
}

fn push_unique(out: &mut Vec<PathBuf>, p: PathBuf) {
    if !out.iter().any(|x| x == &p) {
        out.push(p);
    }
}

fn sibling_dirs_with(parent: &Path, predicate: impl Fn(&Path) -> bool) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(rd) = std::fs::read_dir(parent) {
        for entry in rd.flatten() {
            let path = entry.path();
            if path.is_dir() && predicate(&path) {
                out.push(path);
            }
        }
    }
    out
}

fn candidate_game_dirs(configured: Option<&str>, daybreak: Option<&str>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| push_unique(&mut out, p);

    if let Some(c) = configured {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim().trim_matches('"')));
        }
    }
    if let Ok(c) = std::env::var("DAYBREAK_GAME_DIR") {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim().trim_matches('"')));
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
        for name in ["ELDEN RING NIGHTREIGN", "Elden Ring Nightreign", "Nightreign"] {
            add(steamapps.join("common").join(name));
        }
        // Por si la biblioteca apunta directamente a la carpeta del juego.
        add(lib.clone());
    }

    if let Some(db) = daybreak {
        let db = PathBuf::from(db.trim().trim_matches('"'));
        if let Some(parent) = db.parent() {
            for name in ["ELDEN RING NIGHTREIGN", "Elden Ring Nightreign", "Nightreign"] {
                add(parent.join(name));
            }
            for sibling in sibling_dirs_with(parent, is_game_dir) {
                add(sibling);
            }
        }
        if let Some(parent) = db.parent() {
            // Algunas instalaciones tienen el juego y DAYBREAK dentro de una subcarpeta común.
            for d in sibling_dirs_with(parent, |p| p.is_dir()) {
                for name in ["ELDEN RING NIGHTREIGN", "Elden Ring Nightreign", "Nightreign"] {
                    let candidate = d.join(name);
                    if candidate.is_dir() {
                        add(candidate);
                    }
                }
            }
        }
    }

    if let Some(home) = home_dir() {
        for base in [home.clone(), home.join("Games"), home.join("Juegos"), home.join("Desktop"), home.join("Downloads")] {
            for name in ["ELDEN RING NIGHTREIGN", "Elden Ring Nightreign", "Nightreign"] {
                add(base.join(name));
            }
        }
    }

    #[cfg(windows)]
    {
        for drive in list_drive_roots() {
            let base = drive.to_string_lossy().trim_end_matches('\\').to_string();
            for suffix in [
                "\\ELDEN RING NIGHTREIGN",
                "\\Nightreign",
                "\\Games\\ELDEN RING NIGHTREIGN",
                "\\Games\\Nightreign",
                "\\Juegos\\ELDEN RING NIGHTREIGN",
                "\\Juegos\\Nightreign",
                "\\Program Files (x86)\\Steam\\steamapps\\common\\ELDEN RING NIGHTREIGN",
                "\\Program Files\\Steam\\steamapps\\common\\ELDEN RING NIGHTREIGN",
            ] {
                add(PathBuf::from(format!("{base}{suffix}")));
            }
        }
    }

    // Linux: discos montados con el juego (por ejemplo /run/media/<user>/<disk>/ELDEN RING NIGHTREIGN)
    #[cfg(not(windows))]
    {
        for media_root in ["/run/media", "/media", "/mnt"] {
            if let Ok(media) = std::fs::read_dir(media_root) {
                for user in media.flatten() {
                    if media_root == "/mnt" {
                        for name in ["ELDEN RING NIGHTREIGN", "Elden Ring Nightreign", "Nightreign"] {
                            add(user.path().join(name));
                            add(user.path().join("SteamLibrary/steamapps/common").join(name));
                        }
                        continue;
                    }
                    if let Ok(disks) = std::fs::read_dir(user.path()) {
                        for disk in disks.flatten() {
                            add(disk.path().join("ELDEN RING NIGHTREIGN"));
                            add(disk.path().join("Elden Ring Nightreign"));
                            add(disk.path().join("Nightreign"));
                            add(disk.path().join("SteamLibrary/steamapps/common/ELDEN RING NIGHTREIGN"));
                            for sub in ["Games", "Juegos"] {
                                add(disk.path().join(sub).join("ELDEN RING NIGHTREIGN"));
                            }
                        }
                    }
                }
            }
        }
    }

    out
}

fn daybreak_names() -> [&'static str; 8] {
    [
        "daybreak",
        "DAYBREAK",
        "Daybreak",
        "Daybreak-2.1.9",
        "daybreak-2.1.9",
        "Daybreak 2.1.9",
        "DAYBREAK 2.1.9",
        "Daybreak 2.1.9 Hotfix-1",
    ]
}

fn candidate_daybreak_dirs(configured: Option<&str>, game_dir: Option<&Path>) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| push_unique(&mut out, p);

    if let Some(c) = configured {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim().trim_matches('"')));
        }
    }
    if let Ok(c) = std::env::var("DAYBREAK_DIR") {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim().trim_matches('"')));
        }
    }

    if let Some(game) = game_dir {
        if let Some(parent) = game.parent() {
            for name in daybreak_names() {
                add(parent.join(name));
            }
            for sibling in sibling_dirs_with(parent, is_daybreak_like) {
                add(sibling.clone());
            }
            for sibling in sibling_dirs_with(parent, |p| {
                p.file_name()
                    .map(|n| n.to_string_lossy().to_ascii_lowercase().contains("daybreak"))
                    .unwrap_or(false)
            }) {
                add(sibling);
            }
        }
        // DAYBREAK puede estar dentro de la misma carpeta del juego.
        for name in daybreak_names() {
            add(game.join(name));
        }
        for child in sibling_dirs_with(game, is_daybreak_like) {
            add(child);
        }
        // O la carpeta del juego puede estar dentro de la carpeta de DAYBREAK.
        add(game.join("DAYBREAK"));
    }
    if let Some(home) = home_dir() {
        for name in daybreak_names() {
            add(home.join(name));
            add(home.join("Games").join(name));
            add(home.join("Juegos").join(name));
            add(home.join("Desktop").join(name));
            add(home.join("Downloads").join(name));
        }
    }
    #[cfg(windows)]
    {
        for drive in list_drive_roots() {
            let base = drive.to_string_lossy().trim_end_matches('\\').to_string();
            for name in daybreak_names() {
                add(PathBuf::from(format!("{base}\\{name}")));
                add(PathBuf::from(format!("{base}\\Games\\{name}")));
                add(PathBuf::from(format!("{base}\\Juegos\\{name}")));
            }
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            add(PathBuf::from(&local).join("daybreak"));
            add(PathBuf::from(local).join("Daybreak"));
        }
    }
    #[cfg(not(windows))]
    {
        add(PathBuf::from("/mnt/games/daybreak"));
        for media_root in ["/run/media", "/media"] {
            if let Ok(media) = std::fs::read_dir(media_root) {
                for user in media.flatten() {
                    if let Ok(disks) = std::fs::read_dir(user.path()) {
                        for disk in disks.flatten() {
                            for name in ["daybreak", "DAYBREAK", "Daybreak"] {
                                add(disk.path().join(name));
                            }
                        }
                    }
                }
            }
        }
    }
    out
}

// ---------- Escaneo acotado de respaldo ----------

fn is_skipped_scan_dir(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "$recycle.bin"
            | "system volume information"
            | "windows"
            | "windows.old"
            | "programdata"
            | "recovery"
            | "perflogs"
            | "msocache"
            | "config.msi"
            | "node_modules"
            | ".git"
            | "appdata"
            | "temp"
            | "tmp"
            | "windowsapps"
            | "$windows.~bt"
            | "$windows.~ws"
            | "cache"
            | ".cache"
            | "target"
            | "users"
    )
}

fn scan_priority(name: &str) -> u8 {
    let l = name.to_ascii_lowercase();
    if l.contains("nightreign") || l.contains("elden") {
        0
    } else if l.contains("daybreak")
        || l.contains("steam")
        || l.contains("game")
        || l.contains("juego")
        || l.contains("me3")
    {
        1
    } else {
        2
    }
}

/// Busca la primera carpeta que cumpla `want` recorriendo `roots` en profundidad
/// acotada (profundidad máxima y presupuesto de carpetas leídas).
fn scan_find_dir<F>(roots: &[PathBuf], max_depth: usize, budget: usize, mut want: F) -> Option<PathBuf>
where
    F: FnMut(&Path) -> bool,
{
    let mut remaining = budget;
    let mut visited: HashSet<PathBuf> = HashSet::new();
    let mut stack: Vec<(PathBuf, usize)> = Vec::new();
    for root in roots.iter().rev() {
        stack.push((root.clone(), 0));
    }
    while let Some((dir, depth)) = stack.pop() {
        if remaining == 0 {
            break;
        }
        if !dir.is_dir() || !visited.insert(dir.clone()) {
            continue;
        }
        remaining -= 1;
        if want(&dir) {
            return Some(dir);
        }
        if depth >= max_depth {
            continue;
        }
        let rd = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };
        let mut children: Vec<(u8, String, PathBuf)> = Vec::new();
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_skipped_scan_dir(&name) {
                continue;
            }
            let ft = match entry.file_type() {
                Ok(ft) => ft,
                Err(_) => continue,
            };
            if ft.is_dir() && !ft.is_symlink() {
                let path = entry.path();
                children.push((scan_priority(&name), name, path));
            }
        }
        children.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));
        // En pila LIFO: los de menor prioridad se apilan primero para que salgan después.
        for (_, _, path) in children.into_iter().rev() {
            stack.push((path, depth + 1));
        }
    }
    None
}

fn scan_roots(extra_first: &[PathBuf]) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if p.is_dir() {
            push_unique(&mut roots, p);
        }
    };
    for p in extra_first {
        add(p.clone());
    }
    if let Some(home) = home_dir() {
        for sub in [
            "Desktop",
            "Downloads",
            "Documents",
            "OneDrive\\Desktop",
            "OneDrive\\Downloads",
            "OneDrive\\Documents",
        ] {
            add(home.join(sub));
        }
        add(home);
    }
    #[cfg(windows)]
    {
        for drive in list_drive_roots() {
            add(drive);
        }
    }
    #[cfg(not(windows))]
    {
        for p in ["/mnt", "/media", "/run/media"] {
            add(PathBuf::from(p));
        }
    }
    roots
}

fn scan_for_game_dir(extra_first: &[PathBuf]) -> Option<PathBuf> {
    scan_find_dir(&scan_roots(extra_first), 5, 3500, is_game_dir)
}

fn scan_for_daybreak_dir(extra_first: &[PathBuf]) -> Option<PathBuf> {
    scan_find_dir(&scan_roots(extra_first), 5, 3500, |dir| {
        has_me3_profile(dir) && dir.join("mod").is_dir()
    })
}

fn scan_for_me3(extra_first: &[PathBuf]) -> Option<PathBuf> {
    scan_find_dir(&scan_roots(extra_first), 6, 3000, |dir| {
        dir.join("me3.exe").is_file()
    })
    .map(|dir| dir.join("me3.exe"))
}

pub fn find_game_dir(configured: Option<&str>, daybreak: Option<&str>) -> Option<PathBuf> {
    let candidates = candidate_game_dirs(configured, daybreak);
    if let Some(found) = candidates.iter().find(|p| is_game_dir(p)) {
        return Some(found.clone());
    }
    // Escaneo de respaldo por si el juego está en una carpeta con nombre raro o fuera de Steam.
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(db) = daybreak.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(db.trim_matches('"'));
        if let Some(parent) = p.parent() {
            extra.push(parent.to_path_buf());
        }
    }
    if let Some(c) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(c.trim_matches('"'));
        if let Some(parent) = p.parent() {
            extra.push(parent.to_path_buf());
        }
        if p.is_dir() {
            extra.push(p);
        }
    }
    if let Some(found) = scan_for_game_dir(&extra) {
        return Some(found);
    }
    // Si el usuario tenía una ruta configurada, devolvela para mostrar el error ahí.
    configured
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| PathBuf::from(s.trim_matches('"')))
}

pub fn find_daybreak_dir(configured: Option<&str>, game_dir: Option<&Path>) -> Option<PathBuf> {
    let candidates = candidate_daybreak_dirs(configured, game_dir);
    if let Some(found) = candidates.iter().find(|p| is_daybreak_like(p)) {
        return Some(found.clone());
    }
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(game) = game_dir {
        extra.push(game.to_path_buf());
        if let Some(parent) = game.parent() {
            extra.push(parent.to_path_buf());
        }
    }
    if let Some(c) = configured.map(str::trim).filter(|s| !s.is_empty()) {
        let p = PathBuf::from(c.trim_matches('"'));
        if let Some(parent) = p.parent() {
            extra.push(parent.to_path_buf());
        }
    }
    if let Some(found) = scan_for_daybreak_dir(&extra) {
        return Some(found);
    }
    configured
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| PathBuf::from(s.trim_matches('"')))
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
            add(PathBuf::from(c.trim().trim_matches('"')));
        }
    }
    if let Ok(c) = std::env::var("ME3_PATH") {
        if !c.trim().is_empty() {
            add(PathBuf::from(c.trim().trim_matches('"')));
        }
    }
    if let Some(db) = daybreak_dir {
        add(db.join("me3.exe"));
        add(db.join("me3"));
        add(db.join("bin").join("me3.exe"));
        add(db.join("tools").join("me3.exe"));
    }
    #[cfg(windows)]
    {
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            for rel in [
                r"Programs\garyttierney\me3\bin\me3.exe",
                r"garyttierney\me3\bin\me3.exe",
                r"Programs\me3\me3.exe",
                r"Programs\Mod Engine 3\me3.exe",
                r"Programs\garyttierney\me3\me3.exe",
            ] {
                add(PathBuf::from(&local).join(rel));
            }
        }
        if let Ok(home) = std::env::var("USERPROFILE") {
            for rel in [
                r".local\bin\me3.exe",
                r"me3\me3.exe",
                r"Downloads\me3\me3.exe",
                r"scoop\shims\me3.exe",
            ] {
                add(PathBuf::from(&home).join(rel));
            }
        }
        add(PathBuf::from(r"C:\Program Files\me3\me3.exe"));
        add(PathBuf::from(r"C:\Program Files\Mod Engine 3\me3.exe"));
        add(PathBuf::from(r"C:\Program Files\garyttierney\me3\bin\me3.exe"));
        add(PathBuf::from(r"C:\me3\me3.exe"));
        add(PathBuf::from(r"C:\tools\me3\me3.exe"));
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
    if let Some(found) = candidates.iter().find(|p| p.is_file()) {
        return Some(found.clone());
    }
    let mut extra: Vec<PathBuf> = Vec::new();
    if let Some(db) = daybreak_dir {
        extra.push(db.to_path_buf());
    }
    if let Some(found) = scan_for_me3(&extra) {
        return Some(found);
    }
    configured
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| PathBuf::from(s.trim_matches('"')))
}

pub fn analyze_game(path: Option<&Path>, daybreak_dir: Option<&Path>) -> GameCheck {
    let Some(path) = path else {
        return GameCheck {
            path: String::new(),
            exists: false,
            valid: false,
            issues: vec![
                "No se encontró ELDEN RING NIGHTREIGN automáticamente. Probá «Buscar instalación» o seleccioná la carpeta con «Cambiar».".to_string(),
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
                "No se encontró la carpeta de DAYBREAK automáticamente. Probá «Buscar instalación» o seleccionala con «Cambiar».".to_string(),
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
                "No se encontró ModEngine3. Podés instalarlo automáticamente con el botón principal o indicar su ruta en Avanzado.".to_string(),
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

pub fn detect(
    configured_game: Option<&str>,
    configured_daybreak: Option<&str>,
    configured_me3: Option<&str>,
) -> Detection {
    let env_daybreak = std::env::var("DAYBREAK_DIR").ok();
    let daybreak_hint_owned = configured_daybreak
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .or_else(|| {
            env_daybreak
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string)
        });
    let daybreak_hint = daybreak_hint_owned.as_deref();
    let mut game = find_game_dir(configured_game, daybreak_hint);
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_modern_libraryfolders_vdf() {
        let vdf = r#"
"libraryfolders"
{
    "0"
    {
        "path"        "C:\\Program Files (x86)\\Steam"
        "label"       ""
        "apps"
        {
            "228980"  "4604723840"
            "2622380" "4604723840"
        }
    }
    "1"
    {
        "path"        "E:\\SteamLibrary"
        "label"       ""
    }
    "2"
    {
        "path"        "F:\\Juegos\\Steam Library"
    }
}
"#;
        let paths = parse_library_folders_vdf(vdf);
        assert_eq!(
            paths,
            vec![
                r"C:\Program Files (x86)\Steam".to_string(),
                r"E:\SteamLibrary".to_string(),
                r"F:\Juegos\Steam Library".to_string(),
            ]
        );
    }

    #[test]
    fn parses_old_libraryfolders_vdf() {
        let vdf = r#"
"LibraryFolders"
{
    "TimeNextStatsReport" "123456"
    "ContentStatsID" "-123"
    "1" "D:\\SteamLibrary"
    "2" "E:/Juegos/Steam"
}
"#;
        let paths = parse_library_folders_vdf(vdf);
        assert!(paths.contains(&r"D:\SteamLibrary".to_string()));
        assert!(paths.contains(&"E:/Juegos/Steam".to_string()));
    }

    #[test]
    fn scan_finds_game_in_nested_weird_folder() {
        let root = std::env::temp_dir().join(format!(
            "daybreak-detect-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let game = root.join("Juegos").join("RPG").join("Mi Nightreign copia");
        std::fs::create_dir_all(&game).unwrap();
        std::fs::write(game.join("nightreign.exe"), b"x").unwrap();
        let found = scan_find_dir(&[root.clone()], 5, 200, is_game_dir);
        assert_eq!(found, Some(game));
        let _ = std::fs::remove_dir_all(&root);
    }
}
