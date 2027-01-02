use crate::config::safe_relative_path;
use crate::error::{AppError, AppResult};
use crate::logging;
use chrono::Local;
use serde::Serialize;
use std::path::{Path, PathBuf};

pub const MAX_SAVE_BACKUPS: usize = 5;

#[derive(Debug, Clone, Serialize)]
pub struct SaveBackupSummary {
    pub backup_path: Option<String>,
    pub files_copied: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct RestoreSaveSummary {
    pub restored_files: usize,
    pub backup_dir: String,
    pub pre_restore_dir: Option<String>,
}

fn save_roots() -> Vec<PathBuf> {
    save_roots_with_override(std::env::var("DAYBREAK_SAVE_DIR").ok())
}

fn save_roots_with_override(override_dir: Option<String>) -> Vec<PathBuf> {
    let mut roots: Vec<PathBuf> = Vec::new();
    let mut add = |p: PathBuf| {
        if p.is_dir() && !roots.iter().any(|x| x == &p) {
            roots.push(p);
        }
    };
    if let Some(dir) = override_dir {
        if !dir.trim().is_empty() {
            add(PathBuf::from(dir.trim()));
        }
    }
    #[cfg(windows)]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            add(PathBuf::from(appdata).join("Nightreign"));
        }
    }
    #[cfg(not(windows))]
    {
        if let Ok(appdata) = std::env::var("APPDATA") {
            add(PathBuf::from(appdata).join("Nightreign"));
        }
        if let Ok(home) = std::env::var("HOME") {
            let home = PathBuf::from(home);
            add(
                home.join(".local/share/Steam/steamapps/compatdata/2622380/pfx/drive_c/users/steamuser/AppData/Roaming/Nightreign"),
            );
        }
    }
    roots
}

fn primary_save_root() -> Option<PathBuf> {
    save_roots().into_iter().next()
}

fn primary_save_root_with(root: &Path) -> Option<PathBuf> {
    Some(root.to_path_buf())
}

fn is_save_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .map(|e| {
            let e = e.to_lowercase();
            e == "sl2" || e == "co2" || e == "db2"
        })
        .unwrap_or(false)
}

fn collect_save_files(root: &Path) -> Vec<(PathBuf, PathBuf)> {
    // (ruta relativa, ruta absoluta)
    let mut out = Vec::new();
    fn walk(dir: &Path, base: &Path, out: &mut Vec<(PathBuf, PathBuf)>) {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                walk(&path, base, out);
            } else if is_save_file(&path) {
                if let Ok(rel) = path.strip_prefix(base) {
                    out.push((rel.to_path_buf(), path));
                }
            }
        }
    }
    walk(root, root, &mut out);
    out.sort_by_key(|(rel, _)| rel.to_path_buf());
    out
}

fn backups_dir(daybreak_root: &Path) -> PathBuf {
    daybreak_root.join(".daybreak-saves")
}

fn timestamp_dirs(dir: &Path) -> Vec<PathBuf> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut dirs: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.is_dir()
                && p.file_name()
                    .and_then(|n| n.to_str())
                    .map(|n| {
                        n.len() == 15
                            && n.chars().take(8).all(|c| c.is_ascii_digit())
                            && n.chars().nth(8) == Some('-')
                            && n.chars().skip(9).all(|c| c.is_ascii_digit())
                    })
                    .unwrap_or(false)
        })
        .collect();
    dirs.sort();
    dirs
}

fn rotate_backups(dir: &Path) {
    let mut dirs = timestamp_dirs(dir);
    while dirs.len() > MAX_SAVE_BACKUPS {
        let oldest = dirs.remove(0);
        let _ = std::fs::remove_dir_all(&oldest);
    }
}

/// Copia los saves actuales a `<daybreak>/.daybreak-saves/<timestamp>/` y rota a las últimas 5.
/// Nunca debe hacer fallar el lanzamiento: el caller trata el error como advertencia.
pub fn backup_saves(daybreak_root: &Path) -> AppResult<SaveBackupSummary> {
    let root_opt = primary_save_root();
    backup_saves_inner(daybreak_root, root_opt)
}

fn backup_saves_inner(daybreak_root: &Path, root: Option<PathBuf>) -> AppResult<SaveBackupSummary> {
    let Some(root) = root else {
        logging::warn("Respaldo de saves: no se encontró la carpeta de guardados de Nightreign");
        return Ok(SaveBackupSummary {
            backup_path: None,
            files_copied: 0,
        });
    };
    let files = collect_save_files(&root);
    if files.is_empty() {
        logging::warn("Respaldo de saves: no hay archivos .sl2/.co2 para respaldar");
        return Ok(SaveBackupSummary {
            backup_path: None,
            files_copied: 0,
        });
    }
    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let dest_base = backups_dir(daybreak_root).join(&stamp);
    let mut copied = 0usize;
    for (rel, src) in &files {
        let rel_normalized = rel.to_string_lossy().replace('\\', "/");
        let safe = safe_relative_path(&rel_normalized)?;
        let dest = dest_base.join(safe);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::io("No se pudo crear la carpeta de respaldo de saves", e))?;
        }
        std::fs::copy(src, &dest)
            .map_err(|e| AppError::io(format!("No se pudo copiar el save {}", rel.display()), e))?;
        copied += 1;
    }
    rotate_backups(&backups_dir(daybreak_root));
    logging::info(&format!(
        "Respaldo de saves creado en {} ({} archivos)",
        dest_base.display(),
        copied
    ));
    Ok(SaveBackupSummary {
        backup_path: Some(dest_base.to_string_lossy().to_string()),
        files_copied: copied,
    })
}

/// Restaura la copia más reciente. Respalda el estado actual en `pre-restore-<ts>` antes de pisar.
pub fn restore_latest_save(daybreak_root: &Path) -> AppResult<RestoreSaveSummary> {
    if !crate::launch::game_pids().is_empty() {
        return Err(AppError::new(
            "game_running",
            "Cerrá el juego antes de restaurar un save",
        ));
    }
    let root_opt = primary_save_root();
    restore_latest_save_inner(daybreak_root, root_opt)
}

fn restore_latest_save_inner(daybreak_root: &Path, root_opt: Option<PathBuf>) -> AppResult<RestoreSaveSummary> {
    let base = backups_dir(daybreak_root);
    let Some(latest) = timestamp_dirs(&base).pop() else {
        return Err(AppError::new(
            "not_found",
            "Todavía no hay respaldos de saves (.daybreak-saves está vacío)",
        ));
    };
    let Some(root) = root_opt else {
        return Err(AppError::new(
            "not_found",
            "No se encontró la carpeta de guardados de Nightreign",
        ));
    };
    let files = collect_save_files(&latest);
    if files.is_empty() {
        return Err(AppError::new(
            "not_found",
            "El respaldo más reciente no contiene archivos de save",
        ));
    }

    let stamp = Local::now().format("%Y%m%d-%H%M%S").to_string();
    let pre_dir = base.join(format!("pre-restore-{stamp}"));
    let mut pre_created = false;
    for (rel, _) in &files {
        let current = root.join(rel);
        if current.is_file() {
            let dest = pre_dir.join(rel);
            if let Some(parent) = dest.parent() {
                let _ = std::fs::create_dir_all(parent);
            }
            if std::fs::copy(&current, &dest).is_ok() {
                pre_created = true;
            }
        }
        let _ = rel;
    }

    let mut restored = 0usize;
    for (rel, src) in &files {
        let dest = root.join(rel);
        if let Some(parent) = dest.parent() {
            std::fs::create_dir_all(parent)
                .map_err(|e| AppError::io("No se pudo crear la carpeta de guardados", e))?;
        }
        std::fs::copy(src, &dest)
            .map_err(|e| AppError::io(format!("No se pudo restaurar {}", rel.display()), e))?;
        restored += 1;
    }

    rotate_backups(&base);
    logging::info(&format!(
        "Save restaurado desde {} ({} archivos)",
        latest.display(),
        restored
    ));
    Ok(RestoreSaveSummary {
        restored_files: restored,
        backup_dir: latest.to_string_lossy().to_string(),
        pre_restore_dir: if pre_created {
            Some(pre_dir.to_string_lossy().to_string())
        } else {
            None
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn tmp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!(
            "daybreak-saves-test-{}-{}",
            std::process::id(),
            tag
        ));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }

    #[test]
    fn backup_copies_saves_preserves_tree_and_rotates() {
        let root = tmp("backup");
        let save_dir = root.join("save");
        let db = root.join("daybreak");
        fs::create_dir_all(save_dir.join("76561198214319671")).unwrap();
        fs::write(save_dir.join("76561198214319671/NR0000.sl2"), b"slot").unwrap();
        fs::write(save_dir.join("76561198214319671/NR0000.co2"), b"coop").unwrap();
        fs::write(save_dir.join("GraphicsConfig.xml"), b"<xml/>").unwrap();
        fs::create_dir_all(&db).unwrap();

        let summary = backup_saves_inner(&db, Some(save_dir.clone())).unwrap();
        assert_eq!(summary.files_copied, 2);
        let backup = PathBuf::from(summary.backup_path.unwrap());
        assert_eq!(fs::read(backup.join("76561198214319671/NR0000.sl2")).unwrap(), b"slot");
        assert_eq!(fs::read(backup.join("76561198214319671/NR0000.co2")).unwrap(), b"coop");
        assert!(!backup.join("GraphicsConfig.xml").exists());

        // Crear 7 respaldos falsos más viejos y comprobar que solo quedan 5.
        let base = backups_dir(&db);
        for i in 0..7 {
            let d = base.join(format!("2020010{}-120000", i + 1));
            fs::create_dir_all(&d).unwrap();
        }
        rotate_backups(&base);
        assert_eq!(timestamp_dirs(&base).len(), MAX_SAVE_BACKUPS);
        assert!(!base.join("20200101-120000").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn restore_brings_back_latest_and_backs_up_current() {
        let root = tmp("restore");
        let save_dir = root.join("save");
        let db = root.join("daybreak");
        fs::create_dir_all(save_dir.join("id")).unwrap();
        fs::write(save_dir.join("id/NR0000.sl2"), b"bueno").unwrap();
        fs::create_dir_all(&db).unwrap();
        let _ = backup_saves_inner(&db, Some(save_dir.clone())).unwrap();

        // El save actual se corrompe.
        fs::write(save_dir.join("id/NR0000.sl2"), b"roto").unwrap();
        let res = restore_latest_save_inner(&db, Some(save_dir.clone())).unwrap();
        assert_eq!(res.restored_files, 1);
        assert_eq!(fs::read(save_dir.join("id/NR0000.sl2")).unwrap(), b"bueno");
        let pre = res.pre_restore_dir.unwrap();
        assert_eq!(fs::read(PathBuf::from(pre).join("id/NR0000.sl2")).unwrap(), b"roto");
        let _ = fs::remove_dir_all(&root);
    }
}
