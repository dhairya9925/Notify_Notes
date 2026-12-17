import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import {
  AlertTriangle,
  Calendar,
  Check,
  CheckSquare,
  Cloud,
  FilePlus,
  Inbox,
  Keyboard,
  Search,
  Settings as SettingsIcon,
  Sparkles,
  Sun,
  Tag,
  Trash2,
} from "lucide-react";
import { BackupModal } from "./components/BackupModal";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { DetailPopup } from "./components/DetailPopup";
import { KeybindingsImporterModal } from "./components/KeybindingsImporterModal";
import { QuickCaptureModal } from "./components/QuickCaptureModal";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { VirtualizedTaskList } from "./components/VirtualizedTaskList";
import { api } from "./lib/api";
import { formatLateness, formatShortDateTime, isTodayUtc } from "./lib/dates";
import type {
  AppSettings,
  Item,
  MappedKeybinding,
  MissedReminder,
  NoteTemplate,
} from "./lib/types";

type SectionKey = "today" | "upcoming" | "someday" | "done" | "missed" | "trash";

export function App() {
  const [items, setItems] = useState<Item[]>([]);
  const [trashItems, setTrashItems] = useState<Item[]>([]);
  const [missed, setMissed] = useState<MissedReminder[]>([]);
  const [templates, setTemplates] = useState<NoteTemplate[]>([]);
  const [settings, setSettings] = useState<AppSettings>({
    theme: "system",
    compact_mode: false,
    keep_warm_on_close: false,
    autostart_daemon: false,
    default_timezone: "UTC",
    global_shortcut: "<Super><Alt>n",
    voice_enabled: false,
    voice_endpoint_url: "https://api.openai.com/v1/audio/transcriptions",
    voice_model: "whisper-1",
    voice_language: "",
    voice_mode: "toggle",
    voice_shortcut: "Ctrl+Shift+V",
  });

  const [section, setSection] = useState<SectionKey>("today");
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Item[] | null>(null);

  const [selectedItem, setSelectedItem] = useState<Item | null>(null);
  const [showQuickCapture, setShowQuickCapture] = useState(false);
  const [paletteMode, setPaletteMode] = useState<"commands" | "quick-open" | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showBackup, setShowBackup] = useState(false);
  const [showKeybindingsImporter, setShowKeybindingsImporter] = useState(false);
  const [importedKeybindings, setImportedKeybindings] = useState<MappedKeybinding[]>([]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showTemplatesMenu, setShowTemplatesMenu] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    undoItemId?: string;
  } | null>(null);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const chordCtrlKRef = useRef<number>(0);

  const refreshAll = useCallback(async (tz?: string) => {
    const [allWithTrash, missedList] = await Promise.all([
      api.listItems(true),
      api.listMissedReminders(),
    ]);
    setItems(allWithTrash.filter((i) => !i.deleted_at_utc));
    setTrashItems(allWithTrash.filter((i) => Boolean(i.deleted_at_utc)));
    setMissed(missedList);
    if (tz) {
      const tmpls = await api.listNoteTemplates(tz);
      setTemplates(tmpls);
    }
  }, []);

  useEffect(() => {
    void (async () => {
      const [loadedSettings, guessedTz, intent, customKb] = await Promise.all([
        api.getSettings(),
        api.getLocalTimezoneGuess(),
        api.getInitialIntent(),
        api.getImportedKeybindings(),
      ]);
      setImportedKeybindings(customKb);
      const effectiveSettings: AppSettings = {
        ...loadedSettings,
        default_timezone:
          loadedSettings.default_timezone === "UTC" && guessedTz !== "UTC"
            ? guessedTz
            : loadedSettings.default_timezone,
      };
      setSettings(effectiveSettings);
      await refreshAll(effectiveSettings.default_timezone);

      if (intent?.kind === "open_missed") {
        setSection("missed");
      } else if (intent?.kind === "quick_capture") {
        setShowQuickCapture(true);
      } else if (intent?.kind === "open_item") {
        const target = await api.getItem(intent.item_id).catch(() => null);
        if (target) setSelectedItem(target);
      }
    })();
  }, [refreshAll]);

  // Apply explicit theme override or follow GNOME system theme.
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", settings.theme);
    }
  }, [settings.theme]);

  // Listen to daemon notification clicks forwarded over ui.sock when window is warm.
  useEffect(() => {
    if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) {
      return;
    }
    const unsubs: Array<() => void> = [];
    void listen<string>("ui:open-item", async (event) => {
      const it = await api.getItem(event.payload).catch(() => null);
      if (it) setSelectedItem(it);
    }).then((u) => unsubs.push(u));
    void listen("ui:open-missed", () => {
      setSection("missed");
    }).then((u) => unsubs.push(u));

    return () => {
      for (const u of unsubs) u();
    };
  }, []);

  // Debounced FTS5 search.
  useEffect(() => {
    if (!searchQuery.trim()) {
      setSearchResults(null);
      return;
    }
    const timer = window.setTimeout(async () => {
      const hits = await api.searchItems(searchQuery);
      setSearchResults(hits);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [searchQuery]);

  const showToast = useCallback((message: string, undoItemId?: string) => {
    setToast({ message, undoItemId });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = window.setTimeout(() => setToast(null), 5000);
    return () => window.clearTimeout(t);
  }, [toast]);

  const handleCreateBlankNote = useCallback(async () => {
    const created = await api.createItem({ title: "Untitled note", status: "note" });
    await refreshAll();
    setSelectedItem(created);
  }, [refreshAll]);

  const handleCreateFromTemplate = useCallback(
    async (tmpl: NoteTemplate) => {
      setShowTemplatesMenu(false);
      const created = await api.createItem({
        title: `${tmpl.name} — ${new Date().toISOString().slice(0, 10)}`,
        content_md: tmpl.body_md,
        status: tmpl.default_reminder_time ? "todo" : "note",
        tags: tmpl.default_tags,
      });
      if (tmpl.default_reminder_time) {
        const [hh, mm] = tmpl.default_reminder_time.split(":").map(Number);
        if (!Number.isNaN(hh) && !Number.isNaN(mm)) {
          const dt = new Date();
          dt.setHours(hh, mm, 0, 0);
          if (dt.getTime() <= Date.now()) {
            dt.setDate(dt.getDate() + 1);
          }
          await api.addReminder({
            item_id: created.id,
            trigger_at_utc: dt.toISOString(),
            timezone: settings.default_timezone,
          });
        }
      }
      await refreshAll();
      setSelectedItem(created);
    },
    [refreshAll, settings.default_timezone]
  );

  // Global in-app keyboard navigation (Ctrl+N, Ctrl+K, Ctrl+P, Ctrl+Shift+P, Ctrl+K Ctrl+S, Ctrl+/).
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;

      const key = e.key.toLowerCase();
      if (key === "s" && Date.now() - chordCtrlKRef.current < 1200) {
        e.preventDefault();
        chordCtrlKRef.current = 0;
        setShowShortcuts(true);
        return;
      }

      if (key === "k" && !e.shiftKey) {
        e.preventDefault();
        chordCtrlKRef.current = Date.now();
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      } else if (key === "p" && e.shiftKey) {
        e.preventDefault();
        setPaletteMode("commands");
      } else if (key === "p" && !e.shiftKey) {
        e.preventDefault();
        setPaletteMode("quick-open");
      } else if (key === "n" && !e.shiftKey) {
        e.preventDefault();
        setShowQuickCapture(true);
      } else if (e.key === "/") {
        e.preventDefault();
        setShowShortcuts(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const allTags = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      for (const t of item.tags) {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const sectionCounts = useMemo(() => {
    const now = new Date();
    let today = 0;
    let upcoming = 0;
    let someday = 0;
    let done = 0;

    for (const item of items) {
      if (item.status === "done") {
        done += 1;
      } else if (!item.due_at_utc) {
        someday += 1;
      } else if (isTodayUtc(item.due_at_utc, now) || new Date(item.due_at_utc) < now) {
        today += 1;
      } else {
        upcoming += 1;
      }
    }
    return { today, upcoming, someday, done };
  }, [items]);

  const visibleItems = useMemo(() => {
    if (searchResults !== null) {
      return searchResults;
    }
    if (section === "trash") {
      return trashItems;
    }
    const now = new Date();
    let base = items;
    if (activeTag) {
      base = base.filter((i) => i.tags.includes(activeTag));
    }

    switch (section) {
      case "today":
        return base.filter(
          (i) =>
            i.status !== "done" &&
            i.due_at_utc !== null &&
            (isTodayUtc(i.due_at_utc, now) || new Date(i.due_at_utc) < now)
        );
      case "upcoming":
        return base.filter(
          (i) =>
            i.status !== "done" &&
            i.due_at_utc !== null &&
            !isTodayUtc(i.due_at_utc, now) &&
            new Date(i.due_at_utc) > now
        );
      case "someday":
        return base.filter((i) => i.status !== "done" && i.due_at_utc === null);
      case "done":
        return base.filter((i) => i.status === "done");
      case "missed":
        return [];
    }
  }, [activeTag, items, searchResults, section, trashItems]);

  const paletteActions: PaletteAction[] = useMemo(
    () => [
      {
        id: "quick-capture",
        label: "Quick Capture Task or Note",
        shortcut: "Ctrl+N",
        run: () => setShowQuickCapture(true),
      },
      {
        id: "new-note",
        label: "New Blank Note",
        run: () => void handleCreateBlankNote(),
      },
      {
        id: "go-today",
        label: "Go to Today",
        run: () => {
          setActiveTag(null);
          setSection("today");
        },
      },
      {
        id: "go-someday",
        label: "Go to Someday / Notes",
        run: () => {
          setActiveTag(null);
          setSection("someday");
        },
      },
      {
        id: "go-missed",
        label: "Open Missed Reminders Inbox",
        run: () => {
          setActiveTag(null);
          setSection("missed");
        },
      },
      {
        id: "backup",
        label: "Backup, Restore & Export",
        run: () => setShowBackup(true),
      },
      {
        id: "import-keybindings",
        label: "Import VS Code keybindings.json",
        run: () => setShowKeybindingsImporter(true),
      },
      {
        id: "settings",
        label: "Open Settings",
        run: () => setShowSettings(true),
      },
      {
        id: "shortcuts",
        label: "View Keyboard Shortcuts",
        shortcut: "Ctrl+/",
        run: () => setShowShortcuts(true),
      },
    ],
    [handleCreateBlankNote]
  );

  const handleToggleDone = async (item: Item) => {
    const nextStatus = item.status === "done" ? "todo" : "done";
    const updated = await api.updateItem(item.id, { status: nextStatus });
    if (selectedItem?.id === updated.id) setSelectedItem(updated);
    await refreshAll();
  };

  const handleDeleteOrRestore = async (item: Item) => {
    if (section === "trash") {
      await api.restoreItem(item.id);
      showToast(`Restored "${item.title}"`);
    } else {
      await api.softDeleteItem(item.id);
      showToast(`Moved "${item.title}" to Trash`, item.id);
    }
    await refreshAll();
  };

  const headingText = useMemo(() => {
    if (searchResults !== null) return `Search results (${searchResults.length})`;
    if (activeTag) return `#${activeTag}`;
    const labels: Record<SectionKey, string> = {
      today: "Today",
      upcoming: "Upcoming",
      someday: "Someday",
      done: "Done",
      missed: "Missed Reminders",
      trash: "Trash (30-day restore)",
    };
    return labels[section];
  }, [activeTag, searchResults, section]);

  return (
    <div className="app-shell">
      <a href="#main-content" className="skip-link">
        Skip to notes list
      </a>

      <aside className="sidebar" aria-label="Sections and tags">
        <div className="sidebar-brand">
          <h1>Notify Notes</h1>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Keyboard shortcuts"
            onClick={() => setShowShortcuts(true)}
          >
            <Keyboard size={15} aria-hidden="true" />
          </button>
        </div>

        <nav className="nav-group" aria-label="Primary sections">
          {(
            [
              ["today", "Today", Sun, sectionCounts.today],
              ["upcoming", "Upcoming", Calendar, sectionCounts.upcoming],
              ["someday", "Someday", Inbox, sectionCounts.someday],
              ["done", "Done", CheckSquare, sectionCounts.done],
              ["missed", "Missed", AlertTriangle, missed.length],
              ["trash", "Trash", Trash2, trashItems.length],
            ] as const
          ).map(([key, label, Icon, count]) => (
            <button
              key={key}
              type="button"
              className="nav-btn"
              aria-current={section === key && !activeTag && searchResults === null ? "page" : undefined}
              onClick={() => {
                setSearchQuery("");
                setActiveTag(null);
                setSection(key);
              }}
            >
              <span className="nav-btn-left">
                <Icon size={15} aria-hidden="true" />
                <span className="nav-btn-label">{label}</span>
              </span>
              <span
                className={`count-pill ${
                  key === "missed" && count > 0 ? "count-pill-danger" : ""
                }`}
              >
                {count}
              </span>
            </button>
          ))}
        </nav>

        {allTags.length > 0 && (
          <div className="nav-group">
            <p className="nav-group-label">Tags</p>
            {allTags.map(([tag, count]) => (
              <button
                key={tag}
                type="button"
                className="nav-btn"
                aria-current={activeTag === tag ? "page" : undefined}
                onClick={() => {
                  setSearchQuery("");
                  setSection("someday");
                  setActiveTag(activeTag === tag ? null : tag);
                }}
              >
                <span className="nav-btn-left">
                  <Tag size={14} aria-hidden="true" />
                  <span className="nav-btn-label">#{tag}</span>
                </span>
                <span className="count-pill">{count}</span>
              </button>
            ))}
          </div>
        )}

        <div style={{ marginTop: "auto", display: "flex", flexDirection: "column", gap: "2px" }}>
          <button
            type="button"
            className="nav-btn"
            onClick={() => setShowBackup(true)}
          >
            <span className="nav-btn-left">
              <Cloud size={15} aria-hidden="true" />
              <span className="nav-btn-label">Backup &amp; Restore</span>
            </span>
          </button>
          <button
            type="button"
            className="nav-btn"
            onClick={() => setShowSettings(true)}
          >
            <span className="nav-btn-left">
              <SettingsIcon size={15} aria-hidden="true" />
              <span className="nav-btn-label">Settings</span>
            </span>
          </button>
        </div>
      </aside>

      <main id="main-content" className="workspace">
        <header className="topbar">
          <div className="search-box">
            <Search size={15} aria-hidden="true" style={{ color: "var(--color-fg-muted)" }} />
            <label htmlFor="global-search-input" className="sr-only">
              Search notes and tasks
            </label>
            <input
              ref={searchInputRef}
              id="global-search-input"
              name="search"
              type="search"
              autoComplete="off"
              placeholder="Search notes & tags (Ctrl+K)…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
          </div>

          <div className="topbar-actions" style={{ position: "relative" }}>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setShowQuickCapture(true)}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>Quick Capture</span>
            </button>

            <button
              type="button"
              className="btn"
              onClick={() => void handleCreateBlankNote()}
            >
              <FilePlus size={14} aria-hidden="true" />
              <span>New Note</span>
            </button>

            <button
              type="button"
              className="btn"
              aria-expanded={showTemplatesMenu}
              onClick={() => setShowTemplatesMenu((v) => !v)}
            >
              <span>Templates</span>
            </button>

            {showTemplatesMenu && (
              <div
                role="menu"
                aria-label="Note templates"
                style={{
                  position: "absolute",
                  top: "42px",
                  right: 0,
                  zIndex: 30,
                  minWidth: "180px",
                  backgroundColor: "var(--color-surface)",
                  border: "1px solid var(--color-border)",
                  borderRadius: "var(--radius-md)",
                  boxShadow: "var(--shadow-md)",
                  padding: "4px",
                }}
              >
                {templates.map((tmpl) => (
                  <button
                    key={tmpl.id}
                    type="button"
                    role="menuitem"
                    className="nav-btn"
                    onClick={() => void handleCreateFromTemplate(tmpl)}
                  >
                    <span>{tmpl.name}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </header>

        <div className="list-header">
          <h2>{headingText}</h2>
          <span style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
            <span className="kbd">Ctrl+P</span> Quick Open ·{" "}
            <span className="kbd">Ctrl+Shift+P</span> Commands
          </span>
        </div>

        {section === "missed" && searchResults === null ? (
          <div className="virtual-scroll" role="region" aria-label="Missed reminders">
            {missed.length === 0 ? (
              <div
                style={{
                  padding: "40px 24px",
                  textAlign: "center",
                  color: "var(--color-fg-muted)",
                  border: "1px dashed var(--color-border)",
                  borderRadius: "var(--radius-md)",
                }}
              >
                All caught up — no missed reminders.
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
                {missed.map((m) => (
                  <div
                    key={m.reminder.id}
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      gap: "12px",
                      padding: "10px 14px",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--color-border)",
                      backgroundColor: "var(--color-surface)",
                    }}
                  >
                    <div style={{ minWidth: 0 }}>
                      <div style={{ fontWeight: 600 }}>{m.item_title}</div>
                      <div style={{ fontSize: "12px", color: "var(--color-danger)" }}>
                        Due {formatShortDateTime(m.reminder.trigger_at_utc)} ·{" "}
                        {formatLateness(m.late_seconds)}
                      </div>
                    </div>

                    <div style={{ display: "flex", gap: "6px", flexShrink: 0 }}>
                      <button
                        type="button"
                        className="btn btn-primary"
                        onClick={async () => {
                          await api.acknowledgeReminder(m.reminder.id);
                          await refreshAll();
                        }}
                      >
                        <Check size={14} aria-hidden="true" />
                        <span>Done</span>
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          await api.snoozeReminder(m.reminder.id, 10);
                          await refreshAll();
                        }}
                      >
                        Snooze 10m
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          await api.snoozeReminder(m.reminder.id, 60);
                          await refreshAll();
                        }}
                      >
                        Snooze 1h
                      </button>
                      <button
                        type="button"
                        className="btn"
                        onClick={async () => {
                          const it = await api.getItem(m.reminder.item_id);
                          setSelectedItem(it);
                        }}
                      >
                        Open
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <VirtualizedTaskList
            items={visibleItems}
            selectedId={selectedItem?.id ?? null}
            compact={settings.compact_mode}
            isTrashView={section === "trash" && searchResults === null}
            onSelect={(item) => setSelectedItem(item)}
            onToggleDone={(item) => void handleToggleDone(item)}
            onDeleteOrRestore={(item) => void handleDeleteOrRestore(item)}
          />
        )}
      </main>

      {selectedItem && (
        <DetailPopup
          item={selectedItem}
          defaultTimezone={settings.default_timezone}
          importedKeybindings={importedKeybindings}
          voiceConfig={{
            enabled: settings.voice_enabled,
            mode: settings.voice_mode,
            shortcut: settings.voice_shortcut,
          }}
          onItemSaved={(updated) => {
            setSelectedItem(updated);
            void refreshAll();
          }}
          onClose={() => setSelectedItem(null)}
          onSoftDelete={(it) => void handleDeleteOrRestore(it)}
        />
      )}

      {showQuickCapture && (
        <QuickCaptureModal
          timezone={settings.default_timezone}
          onCreated={() => void refreshAll()}
          onClose={() => setShowQuickCapture(false)}
        />
      )}

      {paletteMode && (
        <CommandPalette
          mode={paletteMode}
          items={items}
          actions={paletteActions}
          onSelectItem={(item) => setSelectedItem(item)}
          onClose={() => setPaletteMode(null)}
        />
      )}

      {showBackup && (
        <BackupModal
          onRestored={(message) => {
            showToast(message);
            void refreshAll(settings.default_timezone);
          }}
          onClose={() => setShowBackup(false)}
        />
      )}

      {showKeybindingsImporter && (
        <KeybindingsImporterModal
          existingBindings={importedKeybindings}
          onSaved={(bindings) => {
            setImportedKeybindings(bindings);
            showToast(
              `Saved ${bindings.filter((b) => b.enabled).length} custom editor shortcuts`
            );
          }}
          onClose={() => setShowKeybindingsImporter(false)}
        />
      )}

      {showSettings && (
        <SettingsModal
          settings={settings}
          onSaved={(next, message) => {
            setSettings(next);
            showToast(message);
            void refreshAll(next.default_timezone);
          }}
          onOpenKeybindingsImporter={() => setShowKeybindingsImporter(true)}
          onClose={() => setShowSettings(false)}
        />
      )}

      {showShortcuts && <ShortcutsModal onClose={() => setShowShortcuts(false)} />}

      {toast && (
        <div className="toast" role="status" aria-live="polite">
          <span>{toast.message}</span>
          {toast.undoItemId && (
            <button
              type="button"
              className="btn btn-primary"
              style={{ minHeight: "28px", padding: "3px 10px" }}
              onClick={async () => {
                if (toast.undoItemId) {
                  await api.restoreItem(toast.undoItemId);
                  setToast(null);
                  await refreshAll();
                }
              }}
            >
              Undo
            </button>
          )}
        </div>
      )}
    </div>
  );
}

