use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

/// Unified item status (every note can optionally behave as a task).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ItemStatus {
    Note,
    Todo,
    Done,
}

impl ItemStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Note => "note",
            Self::Todo => "todo",
            Self::Done => "done",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "note" => Some(Self::Note),
            "todo" => Some(Self::Todo),
            "done" => Some(Self::Done),
            _ => None,
        }
    }
}

/// Checklist progress parsed from Markdown `- [ ]` / `- [x]` items.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct ChecklistProgress {
    pub done: u32,
    pub total: u32,
}

/// Unified note/task domain model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Item {
    pub id: Uuid,
    pub title: String,
    pub content_md: String,
    pub status: ItemStatus,
    pub is_pinned: bool,
    pub tags: Vec<String>,
    pub due_at_utc: Option<DateTime<Utc>>,
    pub checklist: ChecklistProgress,
    pub created_at_utc: DateTime<Utc>,
    pub updated_at_utc: DateTime<Utc>,
    pub completed_at_utc: Option<DateTime<Utc>>,
    pub deleted_at_utc: Option<DateTime<Utc>>,
}

/// Payload for creating a new note/task item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateItemInput {
    pub title: String,
    #[serde(default)]
    pub content_md: String,
    #[serde(default = "default_item_status")]
    pub status: ItemStatus,
    #[serde(default)]
    pub is_pinned: bool,
    #[serde(default)]
    pub tags: Vec<String>,
    pub due_at_utc: Option<DateTime<Utc>>,
}

fn default_item_status() -> ItemStatus {
    ItemStatus::Note
}

/// Payload for updating an existing item's metadata or body.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct UpdateItemInput {
    pub title: Option<String>,
    pub content_md: Option<String>,
    pub status: Option<ItemStatus>,
    pub is_pinned: Option<bool>,
    pub tags: Option<Vec<String>>,
    /// `Some(Some(dt))` sets due date, `Some(None)` clears it, `None` leaves unchanged.
    pub due_at_utc: Option<Option<DateTime<Utc>>>,
}

/// Recurrence calculation strategy.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RecurrenceMode {
    /// Repeats on fixed calendar dates regardless of when the previous occurrence was finished.
    FixedSchedule,
    /// Repeats relative to the completion timestamp (e.g., 3 days after completion).
    AfterCompletion,
}

impl RecurrenceMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FixedSchedule => "fixed_schedule",
            Self::AfterCompletion => "after_completion",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "fixed_schedule" => Some(Self::FixedSchedule),
            "after_completion" => Some(Self::AfterCompletion),
            _ => None,
        }
    }
}

/// Lifecycle state of a scheduled reminder.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReminderState {
    Scheduled,
    Fired,
    Snoozed,
    Acknowledged,
    Skipped,
}

impl ReminderState {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Scheduled => "scheduled",
            Self::Fired => "fired",
            Self::Snoozed => "snoozed",
            Self::Acknowledged => "acknowledged",
            Self::Skipped => "skipped",
        }
    }

    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "scheduled" => Some(Self::Scheduled),
            "fired" => Some(Self::Fired),
            "snoozed" => Some(Self::Snoozed),
            "acknowledged" => Some(Self::Acknowledged),
            "skipped" => Some(Self::Skipped),
            _ => None,
        }
    }
}

/// Reminder attached to an item (an item may have multiple reminders).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Reminder {
    pub id: Uuid,
    pub item_id: Uuid,
    pub trigger_at_utc: DateTime<Utc>,
    pub timezone: String,
    pub rrule: Option<String>,
    pub recurrence_mode: RecurrenceMode,
    pub state: ReminderState,
    pub fired_at_utc: Option<DateTime<Utc>>,
    pub snoozed_until_utc: Option<DateTime<Utc>>,
    pub acknowledged_at_utc: Option<DateTime<Utc>>,
    pub is_critical: bool,
    pub created_at_utc: DateTime<Utc>,
    pub updated_at_utc: DateTime<Utc>,
}

impl Reminder {
    /// Returns the effective UTC timestamp when this reminder should next fire, if active.
    pub fn effective_trigger_utc(&self) -> Option<DateTime<Utc>> {
        match self.state {
            ReminderState::Scheduled => Some(self.trigger_at_utc),
            ReminderState::Snoozed => self.snoozed_until_utc.or(Some(self.trigger_at_utc)),
            ReminderState::Fired | ReminderState::Acknowledged | ReminderState::Skipped => None,
        }
    }
}

/// Payload for creating a new reminder on an item.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct CreateReminderInput {
    pub item_id: Uuid,
    pub trigger_at_utc: DateTime<Utc>,
    pub timezone: String,
    #[serde(default)]
    pub rrule: Option<String>,
    #[serde(default = "default_recurrence_mode")]
    pub recurrence_mode: RecurrenceMode,
    #[serde(default)]
    pub is_critical: bool,
}

fn default_recurrence_mode() -> RecurrenceMode {
    RecurrenceMode::FixedSchedule
}

/// An overdue or unacknowledged reminder shown in the Missed-reminders inbox.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct MissedReminder {
    pub reminder: Reminder,
    pub item_title: String,
    pub late_seconds: i64,
}

/// Audit event recorded for reminder state transitions.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReminderEvent {
    pub id: i64,
    pub reminder_id: Uuid,
    pub item_id: Uuid,
    pub event_type: String,
    pub detail: Option<String>,
    pub occurred_at_utc: DateTime<Utc>,
}

/// Metadata for a local rolling SQLite snapshot.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SnapshotInfo {
    pub filename: String,
    pub path: String,
    pub size_bytes: u64,
    pub created_at_utc: DateTime<Utc>,
}

/// Summary of daemon health and scheduler state.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DaemonStatus {
    pub version: String,
    pub pid: u32,
    pub now_utc: DateTime<Utc>,
    pub next_reminder_utc: Option<DateTime<Utc>>,
    pub missed_count: usize,
    pub active_items_count: usize,
    pub trash_count: usize,
    pub db_path: String,
}

/// Non-secret user preferences stored in `$XDG_CONFIG_HOME/notify-notes/settings.json`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct AppSettings {
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub compact_mode: bool,
    #[serde(default)]
    pub keep_warm_on_close: bool,
    #[serde(default)]
    pub autostart_daemon: bool,
    #[serde(default = "default_tz_string")]
    pub default_timezone: String,
    #[serde(default = "default_shortcut")]
    pub global_shortcut: String,
    #[serde(default)]
    pub voice_enabled: bool,
    #[serde(default = "default_voice_endpoint")]
    pub voice_endpoint_url: String,
    #[serde(default = "default_voice_model")]
    pub voice_model: String,
    #[serde(default)]
    pub voice_language: String,
    #[serde(default = "default_voice_mode")]
    pub voice_mode: String,
    #[serde(default = "default_voice_shortcut")]
    pub voice_shortcut: String,
    #[serde(default = "default_glass_preset")]
    pub glass_preset: String,
    #[serde(default = "default_glass_tint")]
    pub glass_tint: String,
    #[serde(default = "default_glass_intensity")]
    pub glass_intensity: u8,
}

impl Default for AppSettings {
    fn default() -> Self {
        Self {
            theme: default_theme(),
            compact_mode: false,
            keep_warm_on_close: false,
            autostart_daemon: false,
            default_timezone: default_tz_string(),
            global_shortcut: default_shortcut(),
            voice_enabled: false,
            voice_endpoint_url: default_voice_endpoint(),
            voice_model: default_voice_model(),
            voice_language: String::new(),
            voice_mode: default_voice_mode(),
            voice_shortcut: default_voice_shortcut(),
            glass_preset: default_glass_preset(),
            glass_tint: default_glass_tint(),
            glass_intensity: default_glass_intensity(),
        }
    }
}

fn default_theme() -> String {
    "system".to_string()
}

fn default_tz_string() -> String {
    "UTC".to_string()
}

fn default_shortcut() -> String {
    "<Super><Alt>n".to_string()
}

fn default_voice_endpoint() -> String {
    "https://api.openai.com/v1/audio/transcriptions".to_string()
}

fn default_voice_model() -> String {
    "whisper-1".to_string()
}

fn default_voice_mode() -> String {
    "toggle".to_string()
}

fn default_voice_shortcut() -> String {
    "Ctrl+Shift+V".to_string()
}

fn default_glass_preset() -> String {
    "midnight".to_string()
}

fn default_glass_tint() -> String {
    "#2a3d85".to_string()
}

fn default_glass_intensity() -> u8 {
    35
}

/// Complete serializable data bundle for open Markdown+JSON backups and restores.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupBundle {
    pub version: u32,
    pub exported_at_utc: DateTime<Utc>,
    pub items: Vec<Item>,
    pub reminders: Vec<Reminder>,
    pub events: Vec<ReminderEvent>,
    #[serde(default)]
    pub drawings: Vec<ItemDrawing>,
    #[serde(default)]
    pub drawing_blobs: Vec<DrawingBlob>,
}

/// Metadata for a versioned backup stored remotely (e.g., Google Drive).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RemoteBackupEntry {
    pub id: String,
    pub name: String,
    pub size_bytes: u64,
    pub created_at_utc: DateTime<Utc>,
    pub encrypted: bool,
}

/// Non-secret status summary of the backup system shown in the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BackupStatusInfo {
    pub drive_connected: bool,
    pub has_oauth_client: bool,
    pub encryption_enabled: bool,
    pub has_passphrase: bool,
    pub folder_name: String,
    pub last_backup_at_utc: Option<DateTime<Utc>>,
    pub last_backup_status: String,
    pub last_backup_error: Option<String>,
    pub consecutive_failures: u32,
    pub next_retry_at_utc: Option<DateTime<Utc>>,
}

/// Result returned after restoring a backup archive or folder.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RestoreResult {
    pub restored_items: usize,
    pub restored_reminders: usize,
    pub safety_snapshot: Option<SnapshotInfo>,
}

/// Embedded Excalidraw whiteboard canvas attached to a note (compact JSON + SVG preview).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ItemDrawing {
    pub item_id: Uuid,
    pub scene_json: String,
    pub svg_preview: String,
    pub updated_at_utc: DateTime<Utc>,
}

/// Image binary blob referenced by an item's Excalidraw scene, stored separately in SQLite.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DrawingBlob {
    pub blob_id: String,
    pub item_id: Uuid,
    pub mime_type: String,
    pub data_b64: String,
    pub byte_size: usize,
}

