use discord_rich_presence::{activity, DiscordIpc, DiscordIpcClient};
use std::sync::Mutex;

static CLIENT: Mutex<Option<DiscordIpcClient>> = Mutex::new(None);

/// Application ID de Discord para Rich Presence de DAYBREAK Launcher.
/// Se puede pisar en build/runtime con la variable de entorno DAYBREAK_DISCORD_CLIENT_ID.
pub const DEFAULT_DISCORD_CLIENT_ID: &str = "1588819899826831382";

fn client_id() -> Option<String> {
    let compiled = option_env!("DAYBREAK_DISCORD_CLIENT_ID").unwrap_or(DEFAULT_DISCORD_CLIENT_ID);
    let value = std::env::var("DAYBREAK_DISCORD_CLIENT_ID").unwrap_or_else(|_| compiled.to_string());
    let trimmed = value.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Actualiza la actividad de Discord y devuelve un estado legible para la UI:
/// "active" | "discord_not_detected" | "requires_id" | "disabled".
pub fn set_presence(playing: bool, version: &str, enabled: bool) -> String {
    if !enabled {
        clear_presence();
        return "disabled".to_string();
    }
    let Some(id) = client_id() else {
        return "requires_id".to_string();
    };
    let Ok(mut guard) = CLIENT.lock() else {
        return "discord_not_detected".to_string();
    };
    let detail = if playing {
        format!("Jugando NIGHTREIGN · DAYBREAK v{version}")
    } else {
        format!("En Daybreak Launcher · DAYBREAK v{version}")
    };
    let payload = activity::Activity::new()
        .details(&detail)
        .state("ELDEN RING NIGHTREIGN");

    if guard.is_none() {
        let mut client = DiscordIpcClient::new(&id);
        if client.connect().is_ok() {
            if client.set_activity(payload).is_ok() {
                *guard = Some(client);
                return "active".to_string();
            }
            let _ = client.close();
        }
        return "discord_not_detected".to_string();
    }

    let client = guard.as_mut().expect("cliente presente");
    if client.set_activity(payload.clone()).is_ok() {
        return "active".to_string();
    }
    // Conexión caída (Discord se cerró o reinició): reintentamos reconectar una vez.
    *guard = None;
    let mut fresh = DiscordIpcClient::new(&id);
    if fresh.connect().is_ok() && fresh.set_activity(payload).is_ok() {
        *guard = Some(fresh);
        return "active".to_string();
    }
    "discord_not_detected".to_string()
}

pub fn clear_presence() {
    if let Ok(mut guard) = CLIENT.lock() {
        if let Some(mut client) = guard.take() {
            let _ = client.clear_activity();
            let _ = client.close();
        }
    }
}
