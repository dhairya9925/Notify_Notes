pub mod checklist;
pub mod clock;
pub mod error;
pub mod ipc;
pub mod keybindings;
pub mod models;
pub mod nl_parser;
pub mod recurrence;
pub mod templates;

pub use checklist::count_checklist;
pub use clock::{Clock, SimulatedClock, SystemClock};
pub use error::CoreError;
pub use ipc::{
    default_config_dir, default_data_dir, default_socket_path, default_ui_socket_path,
    DaemonCommand, DaemonResponseData, IpcRequest, IpcResponse,
};
pub use keybindings::{
    parse_vscode_keybindings, strip_jsonc_comments_and_trailing_commas, to_codemirror_key,
    KeybindingsImportReport, MappedKeybinding, UnmappedKeybinding,
};
pub use models::{
    AppSettings, BackupBundle, BackupStatusInfo, ChecklistProgress, CreateItemInput,
    CreateReminderInput, DaemonStatus, DrawingBlob, Item, ItemDrawing, ItemStatus, MissedReminder,
    RecurrenceMode, Reminder, ReminderEvent, ReminderState, RemoteBackupEntry, RestoreResult,
    SnapshotInfo, UpdateItemInput,
};
pub use nl_parser::{parse_quick_capture, QuickCaptureResult};
pub use recurrence::{next_occurrence_utc, parse_timezone, validate_rrule};
pub use templates::{ensure_default_templates, load_templates, NoteTemplate};

