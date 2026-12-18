export type ItemStatus = "note" | "todo" | "done";
export type RecurrenceMode = "fixed_schedule" | "after_completion";
export type ReminderState =
  | "scheduled"
  | "fired"
  | "snoozed"
  | "acknowledged"
  | "skipped";

export interface ChecklistProgress {
  done: number;
  total: number;
}

export interface Item {
  id: string;
  title: string;
  content_md: string;
  status: ItemStatus;
  is_pinned: boolean;
  tags: string[];
  due_at_utc: string | null;
  checklist: ChecklistProgress;
  created_at_utc: string;
  updated_at_utc: string;
  completed_at_utc: string | null;
  deleted_at_utc: string | null;
}

export interface Reminder {
  id: string;
  item_id: string;
  trigger_at_utc: string;
  timezone: string;
  rrule: string | null;
  recurrence_mode: RecurrenceMode;
  state: ReminderState;
  fired_at_utc: string | null;
  snoozed_until_utc: string | null;
  acknowledged_at_utc: string | null;
  is_critical: boolean;
  created_at_utc: string;
  updated_at_utc: string;
}

export interface MissedReminder {
  reminder: Reminder;
  item_title: string;
  late_seconds: number;
}

export interface ReminderEvent {
  id: number;
  reminder_id: string;
  item_id: string;
  event_type: string;
  detail: string | null;
  occurred_at_utc: string;
}

export interface QuickCaptureResult {
  raw_input: string;
  title: string;
  tags: string[];
  due_at_utc: string | null;
  remind_at_utc: string | null;
  rrule: string | null;
  recurrence_mode: RecurrenceMode;
  preview_summary: string;
  is_ambiguous: boolean;
}

export interface NoteTemplate {
  id: string;
  name: string;
  default_tags: string[];
  default_reminder_time: string | null;
  body_md: string;
}

export interface AppSettings {
  theme: "system" | "light" | "dark";
  compact_mode: boolean;
  keep_warm_on_close: boolean;
  autostart_daemon: boolean;
  default_timezone: string;
  global_shortcut: string;
  voice_enabled: boolean;
  voice_endpoint_url: string;
  voice_model: string;
  voice_language: string;
  voice_mode: "toggle" | "push_to_talk";
  voice_shortcut: string;
  glass_preset: string;
  glass_tint: string;
  glass_intensity: number;
}

export interface DaemonStatus {
  version: string;
  pid: number;
  now_utc: string;
  next_reminder_utc: string | null;
  missed_count: number;
  active_items_count: number;
  trash_count: number;
  db_path: string;
}

export interface ShortcutRegistrationReport {
  method: string;
  binding: string;
  detail: string;
}

export interface BackupStatusInfo {
  drive_connected: boolean;
  has_oauth_client: boolean;
  encryption_enabled: boolean;
  has_passphrase: boolean;
  folder_name: string;
  last_backup_at_utc: string | null;
  last_backup_status: string;
  last_backup_error: string | null;
  consecutive_failures: number;
  next_retry_at_utc: string | null;
}

export interface RemoteBackupEntry {
  id: string;
  name: string;
  size_bytes: number;
  created_at_utc: string;
  encrypted: boolean;
}

export interface SnapshotInfo {
  filename: string;
  path: string;
  size_bytes: number;
  created_at_utc: string;
}

export interface RestoreResult {
  restored_items: number;
  restored_reminders: number;
  safety_snapshot: SnapshotInfo | null;
}

export interface ItemDrawing {
  item_id: string;
  scene_json: string;
  svg_preview: string;
  updated_at_utc: string;
}

export interface DrawingBlob {
  blob_id: string;
  item_id: string;
  mime_type: string;
  data_b64: string;
  byte_size: number;
}

export interface MappedKeybinding {
  vscode_command: string;
  editor_action: string;
  raw_key: string;
  codemirror_key: string;
  has_desktop_conflict: boolean;
  conflict_reason: string | null;
  enabled: boolean;
}

export interface UnmappedKeybinding {
  raw_key: string;
  vscode_command: string;
  reason: string;
}

export interface KeybindingsImportReport {
  mapped: MappedKeybinding[];
  unmapped: UnmappedKeybinding[];
  conflicts_count: number;
}

