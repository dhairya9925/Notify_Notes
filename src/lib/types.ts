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

