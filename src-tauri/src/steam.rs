use crate::error::{AppError, AppResult};
#[cfg(windows)]
use std::path::PathBuf;
use std::process::Command;

#[cfg(windows)]
fn parse_tasklist_csv(text: &str, image: &str) -> Vec<u32> {
    let mut pids = Vec::new();
    for line in text.lines() {
        let line = line.trim();
        if !line.starts_with('"') {
            continue;
        }
        let fields: Vec<&str> = line.split("\",\"").collect();
        if fields.len() < 2 {
            continue;
        }
        let name = fields[0].trim_matches('"');
        if !name.eq_ignore_ascii_case(image) {
            continue;
        }
        pids.push(fields[1].trim_matches('"').parse::<u32>().unwrap_or(0));
    }
    pids
}

pub fn steam_pids() -> Vec<u32> {
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        let out = Command::new("tasklist")
            .args(["/FI", "IMAGENAME eq steam.exe", "/FO", "CSV", "/NH"])
            .creation_flags(0x08000000)
            .output();
        if let Ok(out) = out {
            let text = String::from_utf8_lossy(&out.stdout);
            return parse_tasklist_csv(&text, "steam.exe");
        }
        Vec::new()
    }
    #[cfg(not(windows))]
    {
        let out = Command::new("pgrep").args(["-x", "steam"]).output();
        if let Ok(out) = out {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout)
                    .lines()
                    .filter_map(|l| l.trim().parse::<u32>().ok())
                    .collect();
            }
        }
        Vec::new()
    }
}

pub fn is_running() -> bool {
    !steam_pids().is_empty()
}

#[cfg(windows)]
fn find_steam_exe() -> Option<PathBuf> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;
    if let Ok(key) = RegKey::predef(HKEY_CURRENT_USER).open_subkey("Software\\Valve\\Steam") {
        for value_name in ["SteamPath", "InstallPath"] {
            if let Ok(p) = key.get_value::<String, _>(value_name) {
                let candidate = PathBuf::from(p.replace('/', "\\")).join("steam.exe");
                if candidate.is_file() {
                    return Some(candidate);
                }
            }
        }
    }
    for p in [
        r"C:\Program Files (x86)\Steam\steam.exe",
        r"C:\Program Files\Steam\steam.exe",
    ] {
        let candidate = PathBuf::from(p);
        if candidate.is_file() {
            return Some(candidate);
        }
    }
    None
}

pub fn start_steam() -> AppResult<()> {
    #[cfg(windows)]
    {
        if let Some(exe) = find_steam_exe() {
            Command::new(&exe)
                .spawn()
                .map_err(|e| AppError::io("No se pudo iniciar Steam", e))?;
            return Ok(());
        }
        Command::new("explorer")
            .arg("steam://open/main")
            .spawn()
            .map_err(|e| AppError::io("No se pudo iniciar Steam", e))?;
        Ok(())
    }
    #[cfg(not(windows))]
    {
        if Command::new("steam")
            .arg("steam://open/main")
            .spawn()
            .is_ok()
        {
            return Ok(());
        }
        Command::new("xdg-open")
            .arg("steam://open/main")
            .spawn()
            .map_err(|e| AppError::io("No se pudo iniciar Steam", e))?;
        Ok(())
    }
}
