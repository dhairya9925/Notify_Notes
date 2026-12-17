use std::collections::HashMap;
use std::process::Command;

use serde::{Deserialize, Serialize};
use zbus::zvariant::{OwnedObjectPath, OwnedValue, Value};
use zbus::{Connection, Proxy};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShortcutRegistrationReport {
    pub method: String,
    pub binding: String,
    pub detail: String,
}

/// Attempts GNOME/Freedesktop `xdg-desktop-portal` GlobalShortcuts first,
/// falling back to registering a GNOME custom keybinding (`notesapp --toggle`).
pub async fn register_shortcut(binding: &str) -> Result<ShortcutRegistrationReport, String> {
    if portal_global_shortcuts_available().await {
        match try_portal_bind(binding).await {
            Ok(detail) => {
                return Ok(ShortcutRegistrationReport {
                    method: "xdg-desktop-portal".to_string(),
                    binding: binding.to_string(),
                    detail,
                });
            }
            Err(_) => {
                // Fall back to GNOME custom keybinding if portal prompt was skipped/unavailable.
            }
        }
    }

    register_gnome_custom_keybinding(binding)?;
    Ok(ShortcutRegistrationReport {
        method: "gnome-custom-keybinding".to_string(),
        binding: binding.to_string(),
        detail: "Registered GNOME custom shortcut running `notesapp --toggle`".to_string(),
    })
}

async fn portal_global_shortcuts_available() -> bool {
    let Ok(conn) = Connection::session().await else {
        return false;
    };
    let Ok(proxy) = Proxy::new(
        &conn,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.DBus.Properties",
    )
    .await
    else {
        return false;
    };
    proxy
        .call::<_, _, OwnedValue>(
            "Get",
            &("org.freedesktop.portal.GlobalShortcuts", "version"),
        )
        .await
        .is_ok()
}

async fn try_portal_bind(binding: &str) -> Result<String, String> {
    let conn = Connection::session().await.map_err(|e| e.to_string())?;
    let proxy = Proxy::new(
        &conn,
        "org.freedesktop.portal.Desktop",
        "/org/freedesktop/portal/desktop",
        "org.freedesktop.portal.GlobalShortcuts",
    )
    .await
    .map_err(|e| e.to_string())?;

    let mut options: HashMap<&str, Value<'_>> = HashMap::new();
    options.insert("handle_token", Value::from("notify_notes_gs"));
    options.insert("session_handle_token", Value::from("notify_notes_sess"));

    let _req_path: OwnedObjectPath = proxy
        .call("CreateSession", &(options,))
        .await
        .map_err(|e| e.to_string())?;

    Ok(format!(
        "GlobalShortcuts portal session initialized for trigger {binding}"
    ))
}

fn register_gnome_custom_keybinding(binding: &str) -> Result<(), String> {
    let slot_path = "/org/gnome/settings-daemon/plugins/media-keys/custom-keybindings/notify-notes/";
    let list_out = Command::new("gsettings")
        .args([
            "get",
            "org.gnome.settings-daemon.plugins.media-keys",
            "custom-keybindings",
        ])
        .output()
        .map_err(|e| format!("gsettings unavailable: {e}"))?;

    if !list_out.status.success() {
        return Err("could not read GNOME custom-keybindings via gsettings".to_string());
    }

    let current = String::from_utf8_lossy(&list_out.stdout).trim().to_string();
    if !current.contains(slot_path) {
        let updated = if current == "@as []" || current == "[]" || current.is_empty() {
            format!("['{slot_path}']")
        } else if let Some(inner) = current.strip_suffix(']') {
            format!("{inner}, '{slot_path}']")
        } else {
            format!("['{slot_path}']")
        };

        let status = Command::new("gsettings")
            .args([
                "set",
                "org.gnome.settings-daemon.plugins.media-keys",
                "custom-keybindings",
                &updated,
            ])
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err("failed updating GNOME custom-keybindings list".to_string());
        }
    }

    let schema_path = format!(
        "org.gnome.settings-daemon.plugins.media-keys.custom-keybinding:{slot_path}"
    );
    let command_bin = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.join("notesapp")))
        .filter(|p| p.exists())
        .map(|p| format!("{} --toggle", p.display()))
        .unwrap_or_else(|| "notesapp --toggle".to_string());

    for (key, val) in [
        ("name", "Toggle Notify Notes"),
        ("command", command_bin.as_str()),
        ("binding", binding),
    ] {
        let status = Command::new("gsettings")
            .args(["set", &schema_path, key, val])
            .status()
            .map_err(|e| e.to_string())?;
        if !status.success() {
            return Err(format!("failed setting GNOME custom shortcut key '{key}'"));
        }
    }

    Ok(())
}

