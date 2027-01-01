use serde::Serialize;
use std::fmt;

/// Error estructurado que se envia al frontend y se registra en el log.
#[derive(Debug, Clone, Serialize)]
pub struct AppError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
}

impl AppError {
    pub fn new(code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code: code.into(),
            message: message.into(),
            detail: None,
        }
    }

    pub fn with_detail(mut self, detail: impl Into<String>) -> Self {
        let d = detail.into();
        if !d.is_empty() {
            self.detail = Some(d);
        }
        self
    }

    pub fn io(context: impl Into<String>, err: impl fmt::Display) -> Self {
        let context = context.into();
        Self::new("io_error", context.clone()).with_detail(err.to_string())
    }

    pub fn http(context: impl Into<String>, err: impl fmt::Display) -> Self {
        let context = context.into();
        Self::new("network_error", context).with_detail(err.to_string())
    }
}

impl fmt::Display for AppError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.detail {
            Some(d) => write!(f, "{} ({})", self.message, d),
            None => write!(f, "{}", self.message),
        }
    }
}

impl std::error::Error for AppError {}

impl From<tauri::Error> for AppError {
    fn from(e: tauri::Error) -> Self {
        AppError::new("app_error", "Error interno de la aplicación").with_detail(e.to_string())
    }
}

pub type AppResult<T> = Result<T, AppError>;
