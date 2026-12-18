import { invoke } from "@tauri-apps/api/core";
import type {
  AppSettings,
  BackupStatusInfo,
  DaemonStatus,
  DrawingBlob,
  Item,
  ItemDrawing,
  ItemStatus,
  KeybindingsImportReport,
  MappedKeybinding,
  MissedReminder,
  NoteTemplate,
  QuickCaptureResult,
  RecurrenceMode,
  Reminder,
  ReminderEvent,
  RemoteBackupEntry,
  RestoreResult,
  ShortcutRegistrationReport,
} from "./types";

function isTauriEnv(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const DEMO_STORAGE_KEY = "notify_notes_browser_preview_v1";

interface DemoState {
  items: Item[];
  reminders: Reminder[];
  events: ReminderEvent[];
  settings: AppSettings;
}

function loadDemoState(): DemoState {
  try {
    const raw = localStorage.getItem(DEMO_STORAGE_KEY);
    if (raw) return JSON.parse(raw) as DemoState;
  } catch {
    // ignore storage errors in test environments
  }
  const now = new Date().toISOString();
  const sampleId = crypto.randomUUID();
  return {
    items: [
      {
        id: sampleId,
        title: "Welcome to Notify Notes",
        content_md:
          "# Notify Notes\n\nTry **VS Code** shortcuts right inside this editor:\n- [x] `Shift+Alt+Down` copies a line\n- [ ] `Alt+Up` / `Alt+Down` moves lines\n- [ ] Select text and type `*`, `'`, `\"`, `(`, or `` ` `` to surround it\n",
        status: "todo",
        is_pinned: true,
        tags: ["welcome"],
        due_at_utc: new Date(Date.now() + 3600_000).toISOString(),
        checklist: { done: 1, total: 3 },
        created_at_utc: now,
        updated_at_utc: now,
        completed_at_utc: null,
        deleted_at_utc: null,
      },
    ],
    reminders: [],
    events: [],
    settings: {
      theme: "system",
      compact_mode: false,
      keep_warm_on_close: false,
      autostart_daemon: false,
      default_timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      global_shortcut: "<Super><Alt>n",
      voice_enabled: false,
      voice_endpoint_url: "https://api.openai.com/v1/audio/transcriptions",
      voice_model: "whisper-1",
      voice_language: "",
      voice_mode: "toggle",
      voice_shortcut: "Ctrl+Shift+V",
      glass_preset: "midnight",
      glass_tint: "#2a3d85",
      glass_intensity: 35,
    },
  };
}

function saveDemoState(state: DemoState): void {
  try {
    localStorage.setItem(DEMO_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

function countChecklistClient(md: string): { done: number; total: number } {
  let done = 0;
  let total = 0;
  for (const line of md.split("\n")) {
    const t = line.trimStart();
    if (/^[-*+]\s+\[ \](\s|$)/.test(t)) total += 1;
    else if (/^[-*+]\s+\[[xX]\](\s|$)/.test(t)) {
      total += 1;
      done += 1;
    }
  }
  return { done, total };
}

export const api = {
  async getInitialIntent(): Promise<
    | { kind: "open_item"; item_id: string }
    | { kind: "open_missed" }
    | { kind: "quick_capture" }
    | null
  > {
    if (!isTauriEnv()) return null;
    return invoke("get_initial_intent");
  },

  async daemonStatus(): Promise<DaemonStatus> {
    if (isTauriEnv()) return invoke("daemon_status");
    const st = loadDemoState();
    return {
      version: "0.1.0-preview",
      pid: 0,
      now_utc: new Date().toISOString(),
      next_reminder_utc: null,
      missed_count: 0,
      active_items_count: st.items.filter((i) => !i.deleted_at_utc).length,
      trash_count: st.items.filter((i) => Boolean(i.deleted_at_utc)).length,
      db_path: "browser-preview",
    };
  },

  async listItems(includeDeleted = false): Promise<Item[]> {
    if (isTauriEnv()) return invoke("list_items", { includeDeleted });
    const st = loadDemoState();
    return st.items.filter((i) => includeDeleted || !i.deleted_at_utc);
  },

  async getItem(id: string): Promise<Item> {
    if (isTauriEnv()) return invoke("get_item", { id });
    const st = loadDemoState();
    const found = st.items.find((i) => i.id === id);
    if (!found) throw new Error(`Item ${id} not found`);
    return found;
  },

  async createItem(input: {
    title: string;
    content_md?: string;
    status?: ItemStatus;
    is_pinned?: boolean;
    tags?: string[];
    due_at_utc?: string | null;
  }): Promise<Item> {
    if (isTauriEnv()) return invoke("create_item", { input });
    const st = loadDemoState();
    const now = new Date().toISOString();
    const md = input.content_md ?? "";
    const item: Item = {
      id: crypto.randomUUID(),
      title: input.title,
      content_md: md,
      status: input.status ?? "note",
      is_pinned: input.is_pinned ?? false,
      tags: input.tags ?? [],
      due_at_utc: input.due_at_utc ?? null,
      checklist: countChecklistClient(md),
      created_at_utc: now,
      updated_at_utc: now,
      completed_at_utc: input.status === "done" ? now : null,
      deleted_at_utc: null,
    };
    st.items.unshift(item);
    saveDemoState(st);
    return item;
  },

  async updateItem(
    id: string,
    patch: {
      title?: string;
      content_md?: string;
      status?: ItemStatus;
      is_pinned?: boolean;
      tags?: string[];
      due_at_utc?: string | null;
    }
  ): Promise<Item> {
    if (isTauriEnv()) return invoke("update_item", { id, patch });
    const st = loadDemoState();
    const idx = st.items.findIndex((i) => i.id === id);
    if (idx < 0) throw new Error("Item not found");
    const cur = st.items[idx];
    const nextMd = patch.content_md ?? cur.content_md;
    const nextStatus = patch.status ?? cur.status;
    const next: Item = {
      ...cur,
      ...patch,
      content_md: nextMd,
      checklist: countChecklistClient(nextMd),
      updated_at_utc: new Date().toISOString(),
      completed_at_utc:
        nextStatus === "done" ? cur.completed_at_utc ?? new Date().toISOString() : null,
    };
    st.items[idx] = next;
    saveDemoState(st);
    return next;
  },

  async autosaveContent(id: string, title: string | null, contentMd: string): Promise<Item> {
    if (isTauriEnv()) return invoke("autosave_content", { id, title, contentMd });
    return api.updateItem(id, { title: title ?? undefined, content_md: contentMd });
  },

  async softDeleteItem(id: string): Promise<Item> {
    if (isTauriEnv()) return invoke("soft_delete_item", { id });
    const st = loadDemoState();
    const idx = st.items.findIndex((i) => i.id === id);
    if (idx < 0) throw new Error("Item not found");
    st.items[idx].deleted_at_utc = new Date().toISOString();
    saveDemoState(st);
    return st.items[idx];
  },

  async restoreItem(id: string): Promise<Item> {
    if (isTauriEnv()) return invoke("restore_item", { id });
    const st = loadDemoState();
    const idx = st.items.findIndex((i) => i.id === id);
    if (idx < 0) throw new Error("Item not found");
    st.items[idx].deleted_at_utc = null;
    saveDemoState(st);
    return st.items[idx];
  },

  async searchItems(query: string): Promise<Item[]> {
    if (isTauriEnv()) return invoke("search_items", { query });
    const q = query.trim().toLowerCase();
    const items = await api.listItems(false);
    if (!q) return items;
    return items.filter(
      (i) =>
        i.title.toLowerCase().includes(q) ||
        i.content_md.toLowerCase().includes(q) ||
        i.tags.some((t) => t.toLowerCase().includes(q))
    );
  },

  async addReminder(input: {
    item_id: string;
    trigger_at_utc: string;
    timezone: string;
    rrule?: string | null;
    recurrence_mode?: RecurrenceMode;
    is_critical?: boolean;
  }): Promise<Reminder | null> {
    if (isTauriEnv()) return invoke("add_reminder", { input });
    const st = loadDemoState();
    const rem: Reminder = {
      id: crypto.randomUUID(),
      item_id: input.item_id,
      trigger_at_utc: input.trigger_at_utc,
      timezone: input.timezone,
      rrule: input.rrule ?? null,
      recurrence_mode: input.recurrence_mode ?? "fixed_schedule",
      state: "scheduled",
      fired_at_utc: null,
      snoozed_until_utc: null,
      acknowledged_at_utc: null,
      is_critical: input.is_critical ?? false,
      created_at_utc: new Date().toISOString(),
      updated_at_utc: new Date().toISOString(),
    };
    st.reminders.push(rem);
    saveDemoState(st);
    return rem;
  },

  async listItemReminders(itemId: string): Promise<Reminder[]> {
    if (isTauriEnv()) return invoke("list_item_reminders", { itemId });
    return loadDemoState().reminders.filter((r) => r.item_id === itemId);
  },

  async listItemEvents(itemId: string): Promise<ReminderEvent[]> {
    if (isTauriEnv()) return invoke("list_item_events", { itemId });
    return loadDemoState().events.filter((e) => e.item_id === itemId);
  },

  async deleteReminder(reminderId: string): Promise<void> {
    if (isTauriEnv()) return invoke("delete_reminder", { reminderId });
    const st = loadDemoState();
    st.reminders = st.reminders.filter((r) => r.id !== reminderId);
    saveDemoState(st);
  },

  async acknowledgeReminder(reminderId: string): Promise<Reminder | null> {
    if (isTauriEnv()) return invoke("acknowledge_reminder", { reminderId });
    const st = loadDemoState();
    const rem = st.reminders.find((r) => r.id === reminderId);
    if (rem) {
      rem.state = "acknowledged";
      rem.acknowledged_at_utc = new Date().toISOString();
      saveDemoState(st);
    }
    return null;
  },

  async snoozeReminder(reminderId: string, minutes: number): Promise<Reminder | null> {
    if (isTauriEnv()) return invoke("snooze_reminder", { reminderId, minutes });
    const st = loadDemoState();
    const rem = st.reminders.find((r) => r.id === reminderId);
    if (rem) {
      rem.state = "snoozed";
      rem.snoozed_until_utc = new Date(Date.now() + minutes * 60_000).toISOString();
      saveDemoState(st);
      return rem;
    }
    return null;
  },

  async skipRecurrence(reminderId: string): Promise<Reminder | null> {
    if (isTauriEnv()) return invoke("skip_recurrence", { reminderId });
    return null;
  },

  async listMissedReminders(): Promise<MissedReminder[]> {
    if (isTauriEnv()) return invoke("list_missed_reminders");
    return [];
  },

  async previewQuickCapture(input: string, timezone: string): Promise<QuickCaptureResult> {
    if (isTauriEnv()) return invoke("preview_quick_capture", { input, timezone });
    return {
      raw_input: input,
      title: input.trim(),
      tags: [],
      due_at_utc: null,
      remind_at_utc: null,
      rrule: null,
      recurrence_mode: "fixed_schedule",
      preview_summary: input.trim() ? "Preview ready in desktop app" : "Type a task or note…",
      is_ambiguous: false,
    };
  },

  async createFromQuickCapture(input: string, timezone: string): Promise<Item> {
    if (isTauriEnv()) return invoke("create_from_quick_capture", { input, timezone });
    return api.createItem({ title: input.trim() || "Untitled" });
  },

  async listNoteTemplates(timezone: string): Promise<NoteTemplate[]> {
    if (isTauriEnv()) return invoke("list_note_templates", { timezone });
    const today = new Date().toISOString().slice(0, 10);
    return [
      {
        id: "meeting",
        name: "Meeting",
        default_tags: ["meeting"],
        default_reminder_time: null,
        body_md: `# Meeting — ${today}\n\n## Agenda\n- \n\n## Action Items\n- [ ] \n`,
      },
      {
        id: "daily",
        name: "Daily",
        default_tags: ["daily"],
        default_reminder_time: "09:00",
        body_md: `# Daily Plan — ${today}\n\n## Top 3 Priorities\n- [ ] \n- [ ] \n- [ ] \n`,
      },
      {
        id: "bug",
        name: "Bug",
        default_tags: ["bug"],
        default_reminder_time: null,
        body_md: `# Bug Report — ${today}\n\n## Steps to Reproduce\n1. \n`,
      },
    ];
  },

  async getSettings(): Promise<AppSettings> {
    if (isTauriEnv()) return invoke("get_settings");
    return loadDemoState().settings;
  },

  async saveSettings(newSettings: AppSettings): Promise<string> {
    if (isTauriEnv()) return invoke("save_settings", { newSettings });
    const st = loadDemoState();
    st.settings = newSettings;
    saveDemoState(st);
    return "Settings saved";
  },

  async registerGlobalShortcut(binding: string): Promise<ShortcutRegistrationReport> {
    if (isTauriEnv()) return invoke("register_global_shortcut", { binding });
    return {
      method: "preview",
      binding,
      detail: "Global shortcut registration requires desktop session",
    };
  },

  async getLocalTimezoneGuess(): Promise<string> {
    if (isTauriEnv()) return invoke("get_local_timezone_guess");
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  },

  async getBackupStatus(): Promise<BackupStatusInfo> {
    if (isTauriEnv()) return invoke("get_backup_status");
    return {
      drive_connected: false,
      has_oauth_client: false,
      encryption_enabled: true,
      has_passphrase: false,
      folder_name: "Notes App Backups",
      last_backup_at_utc: null,
      last_backup_status: "Preview mode (requires desktop daemon)",
      last_backup_error: null,
      consecutive_failures: 0,
      next_retry_at_utc: null,
    };
  },

  async setBackupEncryption(
    enabled: boolean,
    passphrase: string | null
  ): Promise<BackupStatusInfo> {
    if (isTauriEnv()) return invoke("set_backup_encryption", { enabled, passphrase });
    return {
      ...(await api.getBackupStatus()),
      encryption_enabled: enabled,
      has_passphrase: Boolean(passphrase),
    };
  },

  async importGoogleOAuthClient(clientJsonPath: string): Promise<BackupStatusInfo> {
    if (isTauriEnv()) return invoke("import_google_oauth_client", { clientJsonPath });
    throw new Error("Importing OAuth client JSON requires the desktop daemon");
  },

  async startGoogleDriveAuth(): Promise<BackupStatusInfo> {
    if (isTauriEnv()) return invoke("start_google_drive_auth");
    throw new Error("Google Drive OAuth requires the desktop daemon");
  },

  async disconnectGoogleDrive(): Promise<BackupStatusInfo> {
    if (isTauriEnv()) return invoke("disconnect_google_drive");
    return api.getBackupStatus();
  },

  async backupNow(): Promise<RemoteBackupEntry> {
    if (isTauriEnv()) return invoke("backup_now");
    throw new Error("Google Drive backup requires the desktop daemon");
  },

  async listRemoteBackups(): Promise<RemoteBackupEntry[]> {
    if (isTauriEnv()) return invoke("list_remote_backups");
    return [];
  },

  async restoreRemoteBackup(
    fileId: string,
    passphrase: string | null
  ): Promise<RestoreResult> {
    if (isTauriEnv()) return invoke("restore_remote_backup", { fileId, passphrase });
    throw new Error("Restore requires the desktop daemon");
  },

  async exportToFolder(destDir: string): Promise<number> {
    if (isTauriEnv()) return invoke("export_to_folder", { destDir });
    throw new Error("Folder export requires the desktop daemon");
  },

  async importFromFolder(srcDir: string): Promise<RestoreResult> {
    if (isTauriEnv()) return invoke("import_from_folder", { srcDir });
    throw new Error("Folder import requires the desktop daemon");
  },

  async exportArchive(
    destPath: string,
    passphrase: string | null,
    encrypted: boolean
  ): Promise<number> {
    if (isTauriEnv()) return invoke("export_archive", { destPath, passphrase, encrypted });
    throw new Error("Archive export requires the desktop daemon");
  },

  async importArchive(
    srcPath: string,
    passphrase: string | null
  ): Promise<RestoreResult> {
    if (isTauriEnv()) return invoke("import_archive", { srcPath, passphrase });
    throw new Error("Archive import requires the desktop daemon");
  },

  async getDrawing(itemId: string): Promise<ItemDrawing | null> {
    if (isTauriEnv()) return invoke("get_drawing", { itemId });
    try {
      const raw = localStorage.getItem(`nn_drawing_${itemId}`);
      return raw ? (JSON.parse(raw) as ItemDrawing) : null;
    } catch {
      return null;
    }
  },

  async saveDrawing(
    itemId: string,
    sceneJson: string,
    svgPreview: string
  ): Promise<ItemDrawing | null> {
    if (isTauriEnv()) return invoke("save_drawing", { itemId, sceneJson, svgPreview });
    const rec: ItemDrawing = {
      item_id: itemId,
      scene_json: sceneJson,
      svg_preview: svgPreview,
      updated_at_utc: new Date().toISOString(),
    };
    try {
      localStorage.setItem(`nn_drawing_${itemId}`, JSON.stringify(rec));
    } catch {
      // ignore
    }
    return rec;
  },

  async deleteDrawing(itemId: string): Promise<void> {
    if (isTauriEnv()) return invoke("delete_drawing", { itemId });
    try {
      localStorage.removeItem(`nn_drawing_${itemId}`);
    } catch {
      // ignore
    }
  },

  async saveDrawingBlob(blob: DrawingBlob): Promise<void> {
    if (isTauriEnv()) return invoke("save_drawing_blob", { blob });
    try {
      localStorage.setItem(`nn_blob_${blob.item_id}_${blob.blob_id}`, JSON.stringify(blob));
    } catch {
      // ignore
    }
  },

  async listDrawingBlobs(itemId: string): Promise<DrawingBlob[]> {
    if (isTauriEnv()) return invoke("list_drawing_blobs", { itemId });
    const blobs: DrawingBlob[] = [];
    try {
      const prefix = `nn_blob_${itemId}_`;
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith(prefix)) {
          const val = localStorage.getItem(k);
          if (val) blobs.push(JSON.parse(val) as DrawingBlob);
        }
      }
    } catch {
      // ignore
    }
    return blobs;
  },

  async importVscodeKeybindingsFile(filePath: string): Promise<KeybindingsImportReport> {
    if (isTauriEnv()) return invoke("import_vscode_keybindings_file", { filePath });
    throw new Error("Reading local files by path requires the desktop app; paste JSONC below instead");
  },

  async importVscodeKeybindingsRaw(rawJsonc: string): Promise<KeybindingsImportReport> {
    if (isTauriEnv()) return invoke("import_vscode_keybindings_raw", { rawJsonc });
    const { parseVscodeKeybindingsBrowser } = await import("../editor/vscodeKeymap");
    return parseVscodeKeybindingsBrowser(rawJsonc);
  },

  async getImportedKeybindings(): Promise<MappedKeybinding[]> {
    if (isTauriEnv()) return invoke("get_imported_keybindings");
    try {
      const raw = localStorage.getItem("nn_imported_keybindings");
      return raw ? (JSON.parse(raw) as MappedKeybinding[]) : [];
    } catch {
      return [];
    }
  },

  async saveImportedKeybindings(bindings: MappedKeybinding[]): Promise<void> {
    if (isTauriEnv()) return invoke("save_imported_keybindings", { bindings });
    try {
      localStorage.setItem("nn_imported_keybindings", JSON.stringify(bindings));
    } catch {
      // ignore
    }
  },

  async setSttApiKey(apiKey: string): Promise<void> {
    if (isTauriEnv()) return invoke("set_stt_api_key", { apiKey });
  },

  async hasSttApiKey(): Promise<boolean> {
    if (isTauriEnv()) return invoke("has_stt_api_key");
    return false;
  },

  async transcribeVoicePcm(samples: number[], sampleRate: number): Promise<string> {
    if (isTauriEnv()) return invoke("transcribe_voice_pcm", { samples, sampleRate });
    throw new Error("Voice transcription requires the desktop app");
  },
};

