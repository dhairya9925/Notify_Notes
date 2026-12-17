use std::path::PathBuf;
use std::process::Command;

use notify_notes_core::{default_config_dir, AppSettings};

pub fn settings_file_path() -> PathBuf {
    default_config_dir().join("settings.json")
}

pub fn load_settings() -> AppSettings {
    let path = settings_file_path();
    let Ok(raw) = std::fs::read_to_string(path) else {
        return AppSettings::default();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

pub fn save_settings_to_disk(settings: &AppSettings) -> Result<(), String> {
    let path = settings_file_path();
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(settings).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Enables or disables the `systemd --user` daemon autostart unit.
pub fn apply_daemon_autostart(enable: bool) -> Result<String, String> {
    if enable {
        let user_unit_dir = dirs_systemd_user();
        std::fs::create_dir_all(&user_unit_dir).map_err(|e| e.to_string())?;
        let unit_dest = user_unit_dir.join("notify-notes-daemon.service");
        if !unit_dest.exists() {
            let exec_path = std::env::current_exe()
                .ok()
                .and_then(|p| p.parent().map(|d| d.join("notify-notes-daemon")))
                .filter(|p| p.exists())
                .map(|p| p.display().to_string())
                .unwrap_or_else(|| "%h/.local/bin/notify-notes-daemon".to_string());

            let unit_content = format!(
                "[Unit]\nDescription=Notify Notes Reminder & Storage Daemon\nAfter=graphical-session.target dbus.service\n\n[Service]\nType=notify\nExecStart={exec_path}\nRestart=on-failure\nRestartSec=2s\nWatchdogSec=30s\nEnvironment=RUST_LOG=info\n\n[Install]\nWantedBy=graphical-session.target\n"
            );
            std::fs::write(&unit_dest, unit_content).map_err(|e| e.to_string())?;
        }
        let _ = Command::new("systemctl")
            .args(["--user", "daemon-reload"])
            .status();
        let status = Command::new("systemctl")
            .args(["--user", "enable", "--now", "notify-notes-daemon.service"])
            .status()
            .map_err(|e| e.to_string())?;
        if status.success() {
            Ok("Background login autostart enabled via systemd --user".to_string())
        } else {
            Err("systemctl --user enable failed (verify systemd user session is active)".to_string())
        }
    } else {
        let _ = Command::new("systemctl")
            .args(["--user", "disable", "--now", "notify-notes-daemon.service"])
            .status();
        Ok("Background login autostart disabled".to_string())
    }
}

fn dirs_systemd_user() -> PathBuf {
    if let Ok(cfg) = std::env::var("XDG_CONFIG_HOME") {
        PathBuf::from(cfg).join("systemd").join("user")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home)
            .join(".config")
            .join("systemd")
            .join("user")
    } else {
        PathBuf::from(".config/systemd/user")
    }
}

