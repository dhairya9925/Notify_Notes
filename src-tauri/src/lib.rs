mod daemon_client;
mod settings;
mod shortcut;

use std::os::unix::fs::PermissionsExt;
use std::sync::{Arc, RwLock};

use chrono::Utc;
use notify_notes_backup::{KeyringSecretStore, SecretStore};
use notify_notes_core::{
    default_config_dir, default_data_dir, default_ui_socket_path, load_templates,
    parse_quick_capture, parse_timezone, parse_vscode_keybindings, AppSettings, BackupStatusInfo,
    CreateItemInput, CreateReminderInput, DaemonCommand, DaemonResponseData, DaemonStatus,
    DrawingBlob, Item, ItemDrawing, KeybindingsImportReport, MappedKeybinding, MissedReminder,
    NoteTemplate, QuickCaptureResult, Reminder, ReminderEvent, RemoteBackupEntry, RestoreResult,
    SnapshotInfo, UpdateItemInput,
};
use notify_notes_stt::{
    encode_wav_pcm16, transcribe_wav, trim_silence_pcm16, KEYRING_STT_API_KEY,
};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, WindowEvent};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::net::UnixListener;
use uuid::Uuid;

use crate::daemon_client::send_daemon_command;
use crate::settings::{apply_daemon_autostart, load_settings, save_settings_to_disk};
use crate::shortcut::{register_shortcut, ShortcutRegistrationReport};

struct UiRuntimeState {
    settings: Arc<RwLock<AppSettings>>,
    initial_intent: Option<InitialIntent>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum InitialIntent {
    OpenItem { item_id: Uuid },
    OpenMissed,
    QuickCapture,
}

#[tauri::command]
async fn get_initial_intent(state: tauri::State<'_, UiRuntimeState>) -> Result<Option<InitialIntent>, String> {
    Ok(state.initial_intent.clone())
}

#[tauri::command]
async fn daemon_status() -> Result<DaemonStatus, String> {
    match send_daemon_command(DaemonCommand::GetStatus).await? {
        DaemonResponseData::Status(status) => Ok(status),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn list_items(include_deleted: bool) -> Result<Vec<Item>, String> {
    match send_daemon_command(DaemonCommand::ListItems { include_deleted }).await? {
        DaemonResponseData::Items(items) => Ok(items),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn get_item(id: Uuid) -> Result<Item, String> {
    match send_daemon_command(DaemonCommand::GetItem { id }).await? {
        DaemonResponseData::Item(item) => Ok(item),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn create_item(input: CreateItemInput) -> Result<Item, String> {
    match send_daemon_command(DaemonCommand::CreateItem(input)).await? {
        DaemonResponseData::Item(item) => Ok(item),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn update_item(id: Uuid, patch: UpdateItemInput) -> Result<Item, String> {
    match send_daemon_command(DaemonCommand::UpdateItem { id, patch }).await? {
        DaemonResponseData::Item(item) => Ok(item),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn autosave_content(
    id: Uuid,
    title: Option<String>,
    content_md: String,
) -> Result<Item, String> {
    match send_daemon_command(DaemonCommand::AutosaveContent {
        id,
        title,
        content_md,
    })
    .await?
    {
        DaemonResponseData::Item(item) => Ok(item),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn soft_delete_item(id: Uuid) -> Result<Item, String> {
    match send_daemon_command(DaemonCommand::SoftDeleteItem { id }).await? {
        DaemonResponseData::Item(item) => Ok(item),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn restore_item(id: Uuid) -> Result<Item, String> {
    match send_daemon_command(DaemonCommand::RestoreItem { id }).await? {
        DaemonResponseData::Item(item) => Ok(item),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn search_items(query: String) -> Result<Vec<Item>, String> {
    match send_daemon_command(DaemonCommand::SearchItems { query }).await? {
        DaemonResponseData::Items(items) => Ok(items),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn add_reminder(input: CreateReminderInput) -> Result<Option<Reminder>, String> {
    match send_daemon_command(DaemonCommand::AddReminder(input)).await? {
        DaemonResponseData::Reminder(r) => Ok(r),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn list_item_reminders(item_id: Uuid) -> Result<Vec<Reminder>, String> {
    match send_daemon_command(DaemonCommand::ListItemReminders { item_id }).await? {
        DaemonResponseData::Reminders(list) => Ok(list),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn list_item_events(item_id: Uuid) -> Result<Vec<ReminderEvent>, String> {
    match send_daemon_command(DaemonCommand::ListItemEvents { item_id }).await? {
        DaemonResponseData::ReminderEvents(list) => Ok(list),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn delete_reminder(reminder_id: Uuid) -> Result<(), String> {
    let _ = send_daemon_command(DaemonCommand::DeleteReminder { reminder_id }).await?;
    Ok(())
}

#[tauri::command]
async fn acknowledge_reminder(reminder_id: Uuid) -> Result<Option<Reminder>, String> {
    match send_daemon_command(DaemonCommand::AcknowledgeReminder { reminder_id }).await? {
        DaemonResponseData::Reminder(next) => Ok(next),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn snooze_reminder(reminder_id: Uuid, minutes: i64) -> Result<Option<Reminder>, String> {
    match send_daemon_command(DaemonCommand::SnoozeReminder {
        reminder_id,
        minutes,
    })
    .await?
    {
        DaemonResponseData::Reminder(r) => Ok(r),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn skip_recurrence(reminder_id: Uuid) -> Result<Option<Reminder>, String> {
    match send_daemon_command(DaemonCommand::SkipRecurrence { reminder_id }).await? {
        DaemonResponseData::Reminder(next) => Ok(next),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn list_missed_reminders() -> Result<Vec<MissedReminder>, String> {
    match send_daemon_command(DaemonCommand::ListMissedReminders).await? {
        DaemonResponseData::MissedReminders(list) => Ok(list),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn create_snapshot(label: Option<String>) -> Result<SnapshotInfo, String> {
    match send_daemon_command(DaemonCommand::CreateSnapshot { label }).await? {
        DaemonResponseData::Snapshot(snap) => Ok(snap),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn list_snapshots() -> Result<Vec<SnapshotInfo>, String> {
    match send_daemon_command(DaemonCommand::ListSnapshots).await? {
        DaemonResponseData::Snapshots(snaps) => Ok(snaps),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn get_backup_status() -> Result<BackupStatusInfo, String> {
    match send_daemon_command(DaemonCommand::GetBackupStatus).await? {
        DaemonResponseData::BackupStatus(st) => Ok(st),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn set_backup_encryption(
    enabled: bool,
    passphrase: Option<String>,
) -> Result<BackupStatusInfo, String> {
    match send_daemon_command(DaemonCommand::SetBackupEncryption {
        enabled,
        passphrase,
    })
    .await?
    {
        DaemonResponseData::BackupStatus(st) => Ok(st),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn import_google_oauth_client(client_json_path: String) -> Result<BackupStatusInfo, String> {
    match send_daemon_command(DaemonCommand::ImportGoogleOAuthClient { client_json_path }).await? {
        DaemonResponseData::BackupStatus(st) => Ok(st),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn start_google_drive_auth() -> Result<BackupStatusInfo, String> {
    match send_daemon_command(DaemonCommand::StartGoogleDriveAuth).await? {
        DaemonResponseData::BackupStatus(st) => Ok(st),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn disconnect_google_drive() -> Result<BackupStatusInfo, String> {
    match send_daemon_command(DaemonCommand::DisconnectGoogleDrive).await? {
        DaemonResponseData::BackupStatus(st) => Ok(st),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn backup_now() -> Result<RemoteBackupEntry, String> {
    match send_daemon_command(DaemonCommand::BackupNow).await? {
        DaemonResponseData::RemoteBackup(entry) => Ok(entry),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn list_remote_backups() -> Result<Vec<RemoteBackupEntry>, String> {
    match send_daemon_command(DaemonCommand::ListRemoteBackups).await? {
        DaemonResponseData::RemoteBackups(list) => Ok(list),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn restore_remote_backup(
    file_id: String,
    passphrase: Option<String>,
) -> Result<RestoreResult, String> {
    match send_daemon_command(DaemonCommand::RestoreRemoteBackup {
        file_id,
        passphrase,
    })
    .await?
    {
        DaemonResponseData::RestoreResult(res) => Ok(res),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn export_to_folder(dest_dir: String) -> Result<usize, String> {
    match send_daemon_command(DaemonCommand::ExportToFolder { dest_dir }).await? {
        DaemonResponseData::ExportedCount(n) => Ok(n),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn import_from_folder(src_dir: String) -> Result<RestoreResult, String> {
    match send_daemon_command(DaemonCommand::ImportFromFolder { src_dir }).await? {
        DaemonResponseData::RestoreResult(res) => Ok(res),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn export_archive(
    dest_path: String,
    passphrase: Option<String>,
    encrypted: bool,
) -> Result<usize, String> {
    match send_daemon_command(DaemonCommand::ExportArchive {
        dest_path,
        passphrase,
        encrypted,
    })
    .await?
    {
        DaemonResponseData::ExportedCount(n) => Ok(n),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn import_archive(
    src_path: String,
    passphrase: Option<String>,
) -> Result<RestoreResult, String> {
    match send_daemon_command(DaemonCommand::ImportArchive {
        src_path,
        passphrase,
    })
    .await?
    {
        DaemonResponseData::RestoreResult(res) => Ok(res),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn get_drawing(item_id: Uuid) -> Result<Option<ItemDrawing>, String> {
    match send_daemon_command(DaemonCommand::GetDrawing { item_id }).await? {
        DaemonResponseData::Drawing(d) => Ok(d),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn save_drawing(
    item_id: Uuid,
    scene_json: String,
    svg_preview: String,
) -> Result<Option<ItemDrawing>, String> {
    match send_daemon_command(DaemonCommand::SaveDrawing {
        item_id,
        scene_json,
        svg_preview,
    })
    .await?
    {
        DaemonResponseData::Drawing(d) => Ok(d),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
async fn delete_drawing(item_id: Uuid) -> Result<(), String> {
    let _ = send_daemon_command(DaemonCommand::DeleteDrawing { item_id }).await?;
    Ok(())
}

#[tauri::command]
async fn save_drawing_blob(blob: DrawingBlob) -> Result<(), String> {
    let _ = send_daemon_command(DaemonCommand::SaveDrawingBlob { blob }).await?;
    Ok(())
}

#[tauri::command]
async fn list_drawing_blobs(item_id: Uuid) -> Result<Vec<DrawingBlob>, String> {
    match send_daemon_command(DaemonCommand::ListDrawingBlobs { item_id }).await? {
        DaemonResponseData::DrawingBlobs(blobs) => Ok(blobs),
        other => Err(format!("unexpected response: {other:?}")),
    }
}

#[tauri::command]
fn import_vscode_keybindings_file(file_path: String) -> Result<KeybindingsImportReport, String> {
    let raw = std::fs::read_to_string(&file_path)
        .map_err(|e| format!("could not read {file_path}: {e}"))?;
    parse_vscode_keybindings(&raw).map_err(|e| e.to_string())
}

#[tauri::command]
fn import_vscode_keybindings_raw(raw_jsonc: String) -> Result<KeybindingsImportReport, String> {
    parse_vscode_keybindings(&raw_jsonc).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_imported_keybindings() -> Vec<MappedKeybinding> {
    let path = default_config_dir().join("imported_keybindings.json");
    let Ok(raw) = std::fs::read_to_string(path) else {
        return Vec::new();
    };
    serde_json::from_str(&raw).unwrap_or_default()
}

#[tauri::command]
fn save_imported_keybindings(bindings: Vec<MappedKeybinding>) -> Result<(), String> {
    let dir = default_config_dir();
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let path = dir.join("imported_keybindings.json");
    let tmp = path.with_extension("json.tmp");
    let json = serde_json::to_string_pretty(&bindings).map_err(|e| e.to_string())?;
    std::fs::write(&tmp, json).map_err(|e| e.to_string())?;
    std::fs::rename(&tmp, &path).map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
fn set_stt_api_key(api_key: String) -> Result<(), String> {
    let secrets = KeyringSecretStore;
    if api_key.trim().is_empty() {
        secrets
            .delete_secret(KEYRING_STT_API_KEY)
            .map_err(|e| e.to_string())
    } else {
        secrets
            .set_secret(KEYRING_STT_API_KEY, api_key.trim())
            .map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn has_stt_api_key() -> Result<bool, String> {
    let secrets = KeyringSecretStore;
    secrets
        .get_secret(KEYRING_STT_API_KEY)
        .map(|opt| opt.is_some())
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn transcribe_voice_pcm(
    samples: Vec<i16>,
    sample_rate: u32,
    state: tauri::State<'_, UiRuntimeState>,
) -> Result<String, String> {
    let cfg = state
        .settings
        .read()
        .map(|s| s.clone())
        .map_err(|_| "settings lock poisoned".to_string())?;

    if !cfg.voice_enabled {
        return Err("Voice typing is disabled in Settings".to_string());
    }

    let trimmed = trim_silence_pcm16(&samples, sample_rate, 0.015, 160);
    if trimmed.is_empty() {
        return Err("No speech detected after silence trimming".to_string());
    }

    let wav_bytes = encode_wav_pcm16(&trimmed, sample_rate);
    let api_key = KeyringSecretStore
        .get_secret(KEYRING_STT_API_KEY)
        .map_err(|e| e.to_string())?;

    let lang = if cfg.voice_language.trim().is_empty() {
        None
    } else {
        Some(cfg.voice_language.as_str())
    };

    transcribe_wav(
        &cfg.voice_endpoint_url,
        api_key.as_deref(),
        &cfg.voice_model,
        lang,
        &wav_bytes,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
fn preview_quick_capture(input: String, timezone: String) -> Result<QuickCaptureResult, String> {
    let tz = parse_timezone(&timezone).map_err(|e| e.to_string())?;
    Ok(parse_quick_capture(&input, Utc::now(), tz))
}

#[tauri::command]
async fn create_from_quick_capture(input: String, timezone: String) -> Result<Item, String> {
    let tz = parse_timezone(&timezone).map_err(|e| e.to_string())?;
    let parsed = parse_quick_capture(&input, Utc::now(), tz);
    let status = if parsed.due_at_utc.is_some() || parsed.remind_at_utc.is_some() {
        notify_notes_core::ItemStatus::Todo
    } else {
        notify_notes_core::ItemStatus::Note
    };
    let item = create_item(CreateItemInput {
        title: parsed.title,
        content_md: String::new(),
        status,
        is_pinned: false,
        tags: parsed.tags,
        due_at_utc: parsed.due_at_utc,
    })
    .await?;

    if let Some(trigger_at_utc) = parsed.remind_at_utc {
        let _ = add_reminder(CreateReminderInput {
            item_id: item.id,
            trigger_at_utc,
            timezone,
            rrule: parsed.rrule,
            recurrence_mode: parsed.recurrence_mode,
            is_critical: false,
        })
        .await?;
    }

    Ok(item)
}

#[tauri::command]
fn list_note_templates(timezone: String) -> Result<Vec<NoteTemplate>, String> {
    let tz = parse_timezone(&timezone).map_err(|e| e.to_string())?;
    let today = Utc::now().with_timezone(&tz).date_naive();
    let templates_dir = default_data_dir().join("templates");
    load_templates(&templates_dir, today).map_err(|e| e.to_string())
}

#[tauri::command]
fn get_settings(state: tauri::State<'_, UiRuntimeState>) -> Result<AppSettings, String> {
    state
        .settings
        .read()
        .map(|s| s.clone())
        .map_err(|_| "settings lock poisoned".to_string())
}

#[tauri::command]
fn save_settings(
    new_settings: AppSettings,
    state: tauri::State<'_, UiRuntimeState>,
) -> Result<String, String> {
    let prev_autostart = state
        .settings
        .read()
        .map(|s| s.autostart_daemon)
        .unwrap_or(false);

    save_settings_to_disk(&new_settings)?;
    if let Ok(mut guard) = state.settings.write() {
        *guard = new_settings.clone();
    }

    if new_settings.autostart_daemon != prev_autostart {
        return apply_daemon_autostart(new_settings.autostart_daemon);
    }

    Ok("Settings saved".to_string())
}

#[tauri::command]
async fn register_global_shortcut(binding: String) -> Result<ShortcutRegistrationReport, String> {
    register_shortcut(&binding).await
}

#[tauri::command]
fn get_local_timezone_guess() -> String {
    std::fs::read_link("/etc/localtime")
        .ok()
        .and_then(|p| {
            let s = p.to_string_lossy();
            s.split("zoneinfo/").nth(1).map(str::to_string)
        })
        .filter(|tz| parse_timezone(tz).is_ok())
        .unwrap_or_else(|| "UTC".to_string())
}

pub fn run() {
    let initial_intent = parse_cli_intent();
    let loaded_settings = Arc::new(RwLock::new(load_settings()));
    let keep_warm_flag = Arc::clone(&loaded_settings);

    tauri::Builder::default()
        .manage(UiRuntimeState {
            settings: loaded_settings,
            initial_intent,
        })
        .setup(|app| {
            spawn_ui_socket_listener(app.handle().clone());
            Ok(())
        })
        .on_window_event(move |window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let keep_warm = keep_warm_flag
                    .read()
                    .map(|s| s.keep_warm_on_close)
                    .unwrap_or(false);
                if keep_warm {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_initial_intent,
            daemon_status,
            list_items,
            get_item,
            create_item,
            update_item,
            autosave_content,
            soft_delete_item,
            restore_item,
            search_items,
            add_reminder,
            list_item_reminders,
            list_item_events,
            delete_reminder,
            acknowledge_reminder,
            snooze_reminder,
            skip_recurrence,
            list_missed_reminders,
            create_snapshot,
            list_snapshots,
            get_backup_status,
            set_backup_encryption,
            import_google_oauth_client,
            start_google_drive_auth,
            disconnect_google_drive,
            backup_now,
            list_remote_backups,
            restore_remote_backup,
            export_to_folder,
            import_from_folder,
            export_archive,
            import_archive,
            get_drawing,
            save_drawing,
            delete_drawing,
            save_drawing_blob,
            list_drawing_blobs,
            import_vscode_keybindings_file,
            import_vscode_keybindings_raw,
            get_imported_keybindings,
            save_imported_keybindings,
            set_stt_api_key,
            has_stt_api_key,
            transcribe_voice_pcm,
            preview_quick_capture,
            create_from_quick_capture,
            list_note_templates,
            get_settings,
            save_settings,
            register_global_shortcut,
            get_local_timezone_guess,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Notify Notes UI");
}

fn parse_cli_intent() -> Option<InitialIntent> {
    let args: Vec<String> = std::env::args().collect();
    if let Some(pos) = args.iter().position(|a| a == "--open") {
        if let Some(id_str) = args.get(pos + 1) {
            if let Ok(item_id) = Uuid::parse_str(id_str) {
                return Some(InitialIntent::OpenItem { item_id });
            }
        }
    }
    if args.iter().any(|a| a == "--missed") {
        return Some(InitialIntent::OpenMissed);
    }
    if args.iter().any(|a| a == "--quick-capture") {
        return Some(InitialIntent::QuickCapture);
    }
    None
}

fn spawn_ui_socket_listener(app: AppHandle) {
    tauri::async_runtime::spawn(async move {
        let sock_path = default_ui_socket_path();
        if let Some(parent) = sock_path.parent() {
            let _ = std::fs::create_dir_all(parent);
        }
        if sock_path.exists() {
            let _ = std::fs::remove_file(&sock_path);
        }
        let Ok(listener) = UnixListener::bind(&sock_path) else {
            return;
        };
        let _ = std::fs::set_permissions(&sock_path, std::fs::Permissions::from_mode(0o600));

        while let Ok((stream, _)) = listener.accept().await {
            let app_c = app.clone();
            tauri::async_runtime::spawn(async move {
                let mut reader = BufReader::new(stream);
                let mut line = String::new();
                if reader.read_line(&mut line).await.is_ok() {
                    handle_ui_socket_command(&app_c, line.trim());
                }
            });
        }
    });
}

fn handle_ui_socket_command(app: &AppHandle, cmd: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    if cmd == "toggle" {
        let visible = window.is_visible().unwrap_or(false);
        let focused = window.is_focused().unwrap_or(false);
        if visible && focused {
            let _ = window.hide();
        } else {
            let _ = window.show();
            let _ = window.set_focus();
        }
    } else if let Some(id_str) = cmd.strip_prefix("open:") {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("ui:open-item", id_str.to_string());
    } else if cmd == "open_missed" {
        let _ = window.show();
        let _ = window.set_focus();
        let _ = app.emit("ui:open-missed", ());
    }
}

