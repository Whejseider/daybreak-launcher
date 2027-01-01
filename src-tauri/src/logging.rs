use chrono::Local;
use std::fs::OpenOptions;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static LOG_FILE: OnceLock<PathBuf> = OnceLock::new();

pub fn init(log_dir: &Path) -> PathBuf {
    let _ = std::fs::create_dir_all(log_dir);
    let path = log_dir.join("launcher.log");
    let _ = LOG_FILE.set(path.clone());
    path
}

pub fn log_path() -> Option<PathBuf> {
    LOG_FILE.get().cloned()
}

pub fn log(level: &str, message: &str) {
    let line = format!(
        "[{}] [{}] {}",
        Local::now().format("%Y-%m-%d %H:%M:%S"),
        level,
        message
    );
    eprintln!("{line}");
    if let Some(path) = LOG_FILE.get() {
        if let Ok(mut file) = OpenOptions::new().create(true).append(true).open(path) {
            let _ = writeln!(file, "{line}");
        }
    }
}

pub fn info(message: &str) {
    log("INFO", message);
}

pub fn warn(message: &str) {
    log("WARN", message);
}

pub fn error(message: &str) {
    log("ERROR", message);
}
