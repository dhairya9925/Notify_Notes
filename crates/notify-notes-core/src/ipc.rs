use std::path::PathBuf;

use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::models::{
    BackupStatusInfo, CreateItemInput, CreateReminderInput, DaemonStatus, DrawingBlob, Item,
    ItemDrawing, MissedReminder, Reminder, ReminderEvent, RemoteBackupEntry, RestoreResult,
    SnapshotInfo, UpdateItemInput,
};

/// IPC request envelope sent from UI/CLI to the single-writer core daemon.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpcRequest {
    pub id: Uuid,
    pub command: DaemonCommand,
}

/// Commands supported by the core daemon over the local Unix socket.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum DaemonCommand {
    Ping,
    GetStatus,
    ListItems {
        #[serde(default)]
        include_deleted: bool,
    },
    GetItem {
        id: Uuid,
    },
    CreateItem(CreateItemInput),
    UpdateItem {
        id: Uuid,
        patch: UpdateItemInput,
    },
    AutosaveContent {
        id: Uuid,
        title: Option<String>,
        content_md: String,
    },
    SoftDeleteItem {
        id: Uuid,
    },
    RestoreItem {
        id: Uuid,
    },
    PurgeExpiredTrash,
    SearchItems {
        query: String,
    },
    AddReminder(CreateReminderInput),
    ListItemReminders {
        item_id: Uuid,
    },
    ListItemEvents {
        item_id: Uuid,
    },
    DeleteReminder {
        reminder_id: Uuid,
    },
    AcknowledgeReminder {
        reminder_id: Uuid,
    },
    SnoozeReminder {
        reminder_id: Uuid,
        minutes: i64,
    },
    SkipRecurrence {
        reminder_id: Uuid,
    },
    ListMissedReminders,
    RunCatchUp,
    CreateSnapshot {
        #[serde(default)]
        label: Option<String>,
    },
    ListSnapshots,
    GetBackupStatus,
    SetBackupEncryption {
        enabled: bool,
        passphrase: Option<String>,
    },
    ImportGoogleOAuthClient {
        client_json_path: String,
    },
    StartGoogleDriveAuth,
    DisconnectGoogleDrive,
    BackupNow,
    ListRemoteBackups,
    RestoreRemoteBackup {
        file_id: String,
        passphrase: Option<String>,
    },
    ExportToFolder {
        dest_dir: String,
    },
    ImportFromFolder {
        src_dir: String,
    },
    ExportArchive {
        dest_path: String,
        passphrase: Option<String>,
        encrypted: bool,
    },
    ImportArchive {
        src_path: String,
        passphrase: Option<String>,
    },
    GetDrawing {
        item_id: Uuid,
    },
    SaveDrawing {
        item_id: Uuid,
        scene_json: String,
        svg_preview: String,
    },
    DeleteDrawing {
        item_id: Uuid,
    },
    SaveDrawingBlob {
        blob: DrawingBlob,
    },
    ListDrawingBlobs {
        item_id: Uuid,
    },
    TriggerToggleUi,
    Shutdown,
}

/// IPC response envelope returned by the core daemon.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IpcResponse {
    pub id: Uuid,
    pub ok: bool,
    pub data: Option<DaemonResponseData>,
    pub error: Option<String>,
}

impl IpcResponse {
    pub fn success(id: Uuid, data: DaemonResponseData) -> Self {
        Self {
            id,
            ok: true,
            data: Some(data),
            error: None,
        }
    }

    pub fn failure(id: Uuid, error: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            data: None,
            error: Some(error.into()),
        }
    }
}

/// Typed response payloads for `DaemonCommand`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", content = "payload", rename_all = "snake_case")]
pub enum DaemonResponseData {
    Pong {
        now_utc: DateTime<Utc>,
    },
    Status(DaemonStatus),
    Items(Vec<Item>),
    Item(Item),
    Reminders(Vec<Reminder>),
    ReminderEvents(Vec<ReminderEvent>),
    Reminder(Option<Reminder>),
    MissedReminders(Vec<MissedReminder>),
    CatchUpResult {
        fired_count: usize,
        missed_count: usize,
    },
    Snapshot(SnapshotInfo),
    Snapshots(Vec<SnapshotInfo>),
    BackupStatus(BackupStatusInfo),
    RemoteBackups(Vec<RemoteBackupEntry>),
    RemoteBackup(RemoteBackupEntry),
    RestoreResult(RestoreResult),
    ExportedCount(usize),
    Drawing(Option<ItemDrawing>),
    DrawingBlobs(Vec<DrawingBlob>),
    PurgedCount(usize),
    Unit,
}

/// Default runtime socket path (`$XDG_RUNTIME_DIR/notify-notes/daemon.sock`).
pub fn default_socket_path() -> PathBuf {
    if let Ok(runtime_dir) = std::env::var("XDG_RUNTIME_DIR") {
        PathBuf::from(runtime_dir)
            .join("notify-notes")
            .join("daemon.sock")
    } else {
        std::env::temp_dir()
            .join("notify-notes")
            .join("daemon.sock")
    }
}

/// Runtime control socket for toggling/focusing an already-running UI process.
pub fn default_ui_socket_path() -> PathBuf {
    if let Ok(runtime_dir) = std::env::var("XDG_RUNTIME_DIR") {
        PathBuf::from(runtime_dir)
            .join("notify-notes")
            .join("ui.sock")
    } else {
        std::env::temp_dir()
            .join("notify-notes")
            .join("ui.sock")
    }
}

/// Default config directory (`$XDG_CONFIG_HOME/notify-notes` or `~/.config/notify-notes`).
pub fn default_config_dir() -> PathBuf {
    if let Ok(cfg_home) = std::env::var("XDG_CONFIG_HOME") {
        PathBuf::from(cfg_home).join("notify-notes")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home).join(".config").join("notify-notes")
    } else {
        PathBuf::from(".notify-notes-config")
    }
}

/// Default persistent data directory (`$XDG_DATA_HOME/notify-notes` or `~/.local/share/notify-notes`).
pub fn default_data_dir() -> PathBuf {
    if let Ok(data_home) = std::env::var("XDG_DATA_HOME") {
        PathBuf::from(data_home).join("notify-notes")
    } else if let Ok(home) = std::env::var("HOME") {
        PathBuf::from(home)
            .join(".local")
            .join("share")
            .join("notify-notes")
    } else {
        PathBuf::from(".notify-notes-data")
    }
}

