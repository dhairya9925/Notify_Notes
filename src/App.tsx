import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow, LogicalSize } from "@tauri-apps/api/window";
import { BackupModal } from "./components/BackupModal";
import { CommandPalette, type PaletteAction } from "./components/CommandPalette";
import { CompactGlanceView } from "./components/CompactGlanceView";
import { DetailPopup } from "./components/DetailPopup";
import { KeybindingsImporterModal } from "./components/KeybindingsImporterModal";
import { NotePreviewPane } from "./components/NotePreviewPane";
import { QuickCaptureModal } from "./components/QuickCaptureModal";
import { SettingsModal } from "./components/SettingsModal";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { VirtualizedTaskList } from "./components/VirtualizedTaskList";
import { WindowControls } from "./components/WindowControls";
import { api } from "./lib/api";
import { applyGlassTheme } from "./lib/glassTheme";
import {
  formatLateness,
  formatShortDateTime,
  isTodayUtc,
  toLocalDayKey,
} from "./lib/dates";
import {
  buildWeekStrip,
  getCompactTimelineList,
  getNextUpItem,
} from "./lib/timeline";
import type {
  AppSettings,
  Item,
  MappedKeybinding,
  MissedReminder,
  NoteTemplate,
} from "./lib/types";

type SectionKey =
  | "all"
  | "today"
  | "upcoming"
  | "someday"
  | "done"
  | "missed"
  | "trash";

const COMPACT_BREAKPOINT = 720;

function StatusGlyph({ kind }: { kind: "done" | "missed" | "trash" }) {
  if (kind === "done") {
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 16 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <circle cx="8" cy="8" r="6" />
        <path d="M5.4 8.2l1.8 1.8 3.4-3.7" />
      </svg>
    );
  }
  if (kind === "missed") {
    return (
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="butt"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M13.2 4.5A8.6 8.6 0 1 0 10.6 21.1" />
        <path d="M17.8 8.9A8.6 8.6 0 0 1 18.6 11.7" />
        <path d="M11.7 7.8A5 5 0 1 0 9.8 17.5" />
        <circle cx="10" cy="12.5" r="2" fill="currentColor" stroke="none" />
        <path d="M10 12.5L17.8 4.7" strokeLinecap="round" />
        <path
          d="M16.6 5.5V2.7L19.3 0.3L20.3 2.2L22.2 3.2L19.8 5.9H17Z"
          fill="currentColor"
          stroke="none"
        />
        <circle cx="17.6" cy="17.6" r="5.6" fill="currentColor" stroke="none" />
        <path
          d="M15.4 15.4l4.4 4.4M19.8 15.4l-4.4 4.4"
          stroke="var(--backdrop, #07090e)"
          strokeWidth="2.1"
          strokeLinecap="round"
        />
      </svg>
    );
  }
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M3 4.5h10" />
      <path d="M6.2 4.5V3.1a.6.6 0 0 1 .6-.6h2.4a.6.6 0 0 1 .6.6v1.4" />
      <path d="M4.8 4.5l.6 8a1 1 0 0 0 1 .9h3.2a1 1 0 0 0 1-.9l.6-8" />
    </svg>
  );
}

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
    glass_preset: "midnight",
    glass_tint: "#2a3d85",
    glass_intensity: 35,
  });

  const [now, setNow] = useState(() => new Date());
  const [section, setSection] = useState<SectionKey>("all");
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth < COMPACT_BREAKPOINT : false
  );
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [compactSearchOpen, setCompactSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<Item[] | null>(null);
  const [captureInput, setCaptureInput] = useState("");
  const [submittingCapture, setSubmittingCapture] = useState(false);

  const [selectedItem, setSelectedItem] = useState<Item | null>(null);
  const [editingItem, setEditingItem] = useState<Item | null>(null);
  const [showQuickCapture, setShowQuickCapture] = useState(false);
  const [paletteMode, setPaletteMode] = useState<"commands" | "quick-open" | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [showBackup, setShowBackup] = useState(false);
  const [showKeybindingsImporter, setShowKeybindingsImporter] = useState(false);
  const [importedKeybindings, setImportedKeybindings] = useState<MappedKeybinding[]>([]);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [showTemplatesMenu, setShowTemplatesMenu] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [toast, setToast] = useState<{
    message: string;
    undoItemId?: string;
  } | null>(null);

  const captureInputRef = useRef<HTMLInputElement | null>(null);
  const compactCaptureRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const compactSearchRef = useRef<HTMLInputElement | null>(null);
  const templatesWrapRef = useRef<HTMLDivElement | null>(null);
  const chordCtrlKRef = useRef<number>(0);

  useEffect(() => {
    if (!showTemplatesMenu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (
        templatesWrapRef.current &&
        !templatesWrapRef.current.contains(e.target as Node)
      ) {
        setShowTemplatesMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setShowTemplatesMenu(false);
      }
    };
    window.addEventListener("mousedown", onPointerDown);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("mousedown", onPointerDown);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [showTemplatesMenu]);

  // Refresh relative timestamps and the Now line every 30 seconds.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(new Date());
    }, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    const onResize = () => {
      setIsCompactViewport(window.innerWidth < COMPACT_BREAKPOINT);
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const resizeWindowPreset = useCallback(async (preset: "compact" | "full") => {
    const width = preset === "compact" ? 350 : 1080;
    const height = preset === "compact" ? 560 : 720;
    if (typeof window !== "undefined" && "__TAURI_INTERNALS__" in window) {
      try {
        await getCurrentWindow().setSize(new LogicalSize(width, height));
      } catch {
        // Compositor may override programmatic resize
      }
    }
    setIsCompactViewport(preset === "compact");
  }, []);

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
        glass_preset: loadedSettings.glass_preset || "midnight",
        glass_tint: loadedSettings.glass_tint || "#2a3d85",
        glass_intensity:
          typeof loadedSettings.glass_intensity === "number"
            ? loadedSettings.glass_intensity
            : 35,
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

  // Dark default; light theme follows system setting unless overridden.
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === "system") {
      root.removeAttribute("data-theme");
    } else {
      root.setAttribute("data-theme", settings.theme);
    }
    applyGlassTheme(settings);
  }, [settings]);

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
    const created = await api.createItem({ title: "Untitled", status: "note" });
    await refreshAll();
    setSelectedItem(created);
    if (!isCompactViewport) setEditingItem(created);
  }, [isCompactViewport, refreshAll]);

  const handleCreateFromTemplate = useCallback(
    async (tmpl: NoteTemplate) => {
      setShowTemplatesMenu(false);
      const created = await api.createItem({
        title: `${tmpl.name} ${new Date().toISOString().slice(0, 10)}`,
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
      if (!isCompactViewport) setEditingItem(created);
    },
    [isCompactViewport, refreshAll, settings.default_timezone]
  );

  const handleQuickCaptureSubmit = useCallback(
    async (raw: string) => {
      const created = await api.createFromQuickCapture(raw, settings.default_timezone);
      setNow(new Date());
      await refreshAll();
      setSelectedItem(created);
      if (!isCompactViewport) setEditingItem(created);
    },
    [isCompactViewport, refreshAll, settings.default_timezone]
  );

  const handleMainCaptureSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = captureInput.trim();
    if (!trimmed || submittingCapture) return;
    setSubmittingCapture(true);
    try {
      await handleQuickCaptureSubmit(trimmed);
      setCaptureInput("");
    } finally {
      setSubmittingCapture(false);
    }
  };

  // Global shortcuts: Ctrl+K focuses search, Ctrl+N focuses capture, Ctrl+P / Ctrl+Shift+P / Ctrl+/.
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
        if (isCompactViewport) {
          setSelectedItem(null);
          setCompactSearchOpen(true);
          window.requestAnimationFrame(() => {
            compactSearchRef.current?.focus();
            compactSearchRef.current?.select();
          });
        } else {
          searchInputRef.current?.focus();
          searchInputRef.current?.select();
        }
      } else if (key === "p" && e.shiftKey) {
        e.preventDefault();
        setPaletteMode("commands");
      } else if (key === "p" && !e.shiftKey) {
        e.preventDefault();
        setPaletteMode("quick-open");
      } else if (key === "n" && !e.shiftKey) {
        e.preventDefault();
        if (isCompactViewport && selectedItem) {
          setSelectedItem(null);
        }
        window.requestAnimationFrame(() => {
          const target = isCompactViewport ? compactCaptureRef.current : captureInputRef.current;
          target?.focus();
        });
      } else if (e.key === "/") {
        e.preventDefault();
        setShowShortcuts(true);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [isCompactViewport, selectedItem]);

  const allTags = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of items) {
      for (const t of item.tags) {
        map.set(t, (map.get(t) ?? 0) + 1);
      }
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [items]);

  const weekStrip = useMemo(() => buildWeekStrip(items, now), [items, now]);
  const scheduledDayKeys = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.status !== "done" && it.due_at_utc) {
        set.add(toLocalDayKey(it.due_at_utc));
      }
    }
    return set;
  }, [items]);

  const sectionCounts = useMemo(() => {
    let all = 0;
    let today = 0;
    let upcoming = 0;
    let someday = 0;
    let done = 0;

    for (const item of items) {
      if (item.status === "done") {
        done += 1;
      } else {
        all += 1;
        if (!item.due_at_utc) {
          someday += 1;
        } else if (isTodayUtc(item.due_at_utc, now) || new Date(item.due_at_utc) < now) {
          today += 1;
        } else {
          upcoming += 1;
        }
      }
    }
    return { all, today, upcoming, someday, done };
  }, [items, now]);

  const visibleItems = useMemo(() => {
    if (searchResults !== null) {
      return searchResults;
    }
    if (selectedDayKey) {
      return items.filter(
        (i) => i.status !== "done" && i.due_at_utc && toLocalDayKey(i.due_at_utc) === selectedDayKey
      );
    }
    if (section === "trash") {
      return trashItems;
    }

    let base = items;
    if (activeTag) {
      base = base.filter((i) => i.tags.includes(activeTag));
    }

    switch (section) {
      case "all":
        return base.filter((i) => i.status !== "done");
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
  }, [activeTag, items, now, searchResults, section, selectedDayKey, trashItems]);

  const nextUpItem = useMemo(() => getNextUpItem(items, now), [items, now]);
  const compactListItems = useMemo(() => {
    if (searchResults !== null) return searchResults;
    return getCompactTimelineList(items, now);
  }, [items, now, searchResults]);

  const paletteActions: PaletteAction[] = useMemo(
    () => [
      {
        id: "quick-capture",
        label: "Open quick capture",
        run: () => setShowQuickCapture(true),
      },
      {
        id: "new-note",
        label: "New blank note",
        run: () => void handleCreateBlankNote(),
      },
      {
        id: "go-all",
        label: "Go to All",
        run: () => {
          setSelectedDayKey(null);
          setActiveTag(null);
          setSection("all");
        },
      },
      {
        id: "go-today",
        label: "Go to Today",
        run: () => {
          setSelectedDayKey(null);
          setActiveTag(null);
          setSection("today");
        },
      },
      {
        id: "go-missed",
        label: "Go to Missed",
        run: () => {
          setSelectedDayKey(null);
          setActiveTag(null);
          setSection("missed");
        },
      },
      {
        id: "toggle-compact-window",
        label: isCompactViewport ? "Open main window" : "Switch to compact window",
        run: () => void resizeWindowPreset(isCompactViewport ? "full" : "compact"),
      },
      {
        id: "backup",
        label: "Backup & restore",
        run: () => setShowBackup(true),
      },
      {
        id: "import-keybindings",
        label: "Import VS Code keybindings",
        run: () => setShowKeybindingsImporter(true),
      },
      {
        id: "settings",
        label: "Settings",
        run: () => setShowSettings(true),
      },
      {
        id: "shortcuts",
        label: "Keyboard shortcuts",
        run: () => setShowShortcuts(true),
      },
    ],
    [handleCreateBlankNote, isCompactViewport, resizeWindowPreset]
  );

  const handleToggleDone = async (item: Item) => {
    const nextStatus = item.status === "done" ? "todo" : "done";
    const updated = await api.updateItem(item.id, { status: nextStatus });
    if (selectedItem?.id === updated.id) setSelectedItem(updated);
    if (editingItem?.id === updated.id) setEditingItem(updated);
    await refreshAll();
  };

  const handleDeleteOrRestore = async (item: Item) => {
    if (section === "trash") {
      await api.restoreItem(item.id);
      showToast(`Restored "${item.title}"`);
    } else {
      await api.softDeleteItem(item.id);
      if (selectedItem?.id === item.id) {
        setSelectedItem(null);
      }
      if (editingItem?.id === item.id) {
        setEditingItem(null);
      }
      showToast(`Moved "${item.title}" to trash`, item.id);
    }
    await refreshAll();
  };

  const headingText = useMemo(() => {
    if (searchResults !== null) return "Search";
    if (selectedDayKey) return selectedDayKey;
    if (activeTag) return `#${activeTag}`;
    const labels: Record<SectionKey, string> = {
      all: "All",
      today: "Today",
      upcoming: "Upcoming",
      someday: "Someday",
      done: "Done",
      missed: "Missed",
      trash: "Trash",
    };
    return labels[section];
  }, [activeTag, searchResults, section, selectedDayKey]);

  const countText =
    section === "missed" && searchResults === null && !selectedDayKey
      ? `${missed.length} ${missed.length === 1 ? "reminder" : "reminders"}`
      : `${visibleItems.length} ${visibleItems.length === 1 ? "note" : "notes"}`;

  const useGroupedTimeline =
    section === "all" &&
    searchResults === null &&
    !selectedDayKey &&
    !activeTag;

  return (
    <div className="liquid-stage">
      <div className="liquid-backdrop" aria-hidden="true">
        <div className="liquid-orb liquid-orb-indigo" />
        <div className="liquid-orb liquid-orb-teal" />
        <div className="liquid-orb liquid-orb-plum" />
      </div>

      {isCompactViewport ? (
        selectedItem ? (
          <div className="glance-shell">
            <DetailPopup
              item={selectedItem}
              now={now}
              defaultTimezone={settings.default_timezone}
              importedKeybindings={importedKeybindings}
              scheduledDayKeys={scheduledDayKeys}
              isCompactViewport
              isTrashView={section === "trash" && searchResults === null}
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
              onToggleDone={(it) => void handleToggleDone(it)}
              onSoftDelete={(it) => void handleDeleteOrRestore(it)}
            />
          </div>
        ) : (
          <CompactGlanceView
            items={compactListItems}
            nextUpItem={nextUpItem}
            selectedId={null}
            now={now}
            captureInputRef={compactCaptureRef}
            searchInputRef={compactSearchRef}
            showSearch={compactSearchOpen}
            searchQuery={searchQuery}
            onSearchChange={setSearchQuery}
            onCloseSearch={() => setCompactSearchOpen(false)}
            onQuickAdd={handleQuickCaptureSubmit}
            onSelectItem={(item) => setSelectedItem(item)}
            onOpenMain={() => void resizeWindowPreset("full")}
          />
        )
      ) : (
        <div className="timeline-shell">
          <a href="#main-list" className="skip-link">
            Skip to notes list
          </a>

          <aside className="timeline-sidebar" aria-label="Navigation and calendar">
            <h1 className="timeline-brand" data-tauri-drag-region>
              Notify Notes
            </h1>

            <div>
              <label htmlFor="global-search-input" className="sr-only">
                Search notes and tags
              </label>
              <input
                ref={searchInputRef}
                id="global-search-input"
                name="search"
                type="search"
                autoComplete="off"
                className="timeline-search-input"
                placeholder="Search (Ctrl+K)"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>

            <div className="week-strip" role="group" aria-label="Week filter">
              {weekStrip.map((day) => {
                const isSelected = selectedDayKey === day.dayKey;
                return (
                  <button
                    key={day.dayKey}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${day.dayLetter} ${day.dateNum}`}
                    className={[
                      "week-day-btn",
                      day.isToday ? "is-today" : "",
                      isSelected ? "is-selected" : "",
                    ]
                      .filter(Boolean)
                      .join(" ")}
                    onClick={() => {
                      setSearchQuery("");
                      setActiveTag(null);
                      setSelectedDayKey(isSelected ? null : day.dayKey);
                    }}
                  >
                    <span className="week-day-letter">{day.dayLetter}</span>
                    <span className="week-day-num">{day.dateNum}</span>
                    <span
                      className={`week-day-dot ${day.hasDue ? "has-due" : ""}`}
                      aria-hidden="true"
                    />
                  </button>
                );
              })}
            </div>

            <nav className="timeline-nav" aria-label="Views">
              {(
                [
                  ["all", "All", sectionCounts.all],
                  ["today", "Today", sectionCounts.today],
                  ["upcoming", "Upcoming", sectionCounts.upcoming],
                  ["someday", "Someday", sectionCounts.someday],
                ] as const
              ).map(([key, label, count]) => (
                <button
                  key={key}
                  type="button"
                  className="timeline-nav-btn"
                  aria-current={
                    section === key &&
                    !selectedDayKey &&
                    !activeTag &&
                    searchResults === null
                      ? "page"
                      : undefined
                  }
                  onClick={() => {
                    setSearchQuery("");
                    setSelectedDayKey(null);
                    setActiveTag(null);
                    setSection(key);
                  }}
                >
                  <span>{label}</span>
                  <span className="timeline-nav-count">{count}</span>
                </button>
              ))}

              <div className="sidebar-utility-row" role="group" aria-label="Status views">
                {(
                  [
                    ["done", "Done", sectionCounts.done],
                    ["missed", "Missed", missed.length],
                    ["trash", "Trash", trashItems.length],
                  ] as const
                ).map(([key, label, count]) => {
                  const isActive =
                    section === key &&
                    !selectedDayKey &&
                    !activeTag &&
                    searchResults === null;
                  return (
                    <button
                      key={key}
                      type="button"
                      className={`sidebar-utility-btn is-${key} ${
                        key === "missed" && count > 0 ? "has-overdue" : ""
                      }`}
                      aria-label={`${label} (${count})`}
                      data-tooltip={`${label} · ${count}`}
                      aria-current={isActive ? "page" : undefined}
                      onClick={() => {
                        setSearchQuery("");
                        setSelectedDayKey(null);
                        setActiveTag(null);
                        setSection(key);
                      }}
                    >
                      <StatusGlyph kind={key} />
                      <span
                        className={`sidebar-utility-count ${
                          key === "missed" && count > 0 ? "is-overdue" : ""
                        }`}
                      >
                        {count}
                      </span>
                    </button>
                  );
                })}
              </div>
            </nav>

            {allTags.length > 0 && (
              <div className="timeline-sidebar-tags" aria-label="Tags">
                <button
                  type="button"
                  className="timeline-nav-btn sidebar-tags-toggle"
                  aria-expanded={tagsOpen}
                  onClick={() => setTagsOpen((v) => !v)}
                >
                  <span>
                    {!tagsOpen && activeTag ? `Tags · #${activeTag}` : "Tags"}
                  </span>
                  <span className="sidebar-tags-meta">
                    <span className="timeline-nav-count">{allTags.length}</span>
                    <span
                      className={`tags-chevron ${tagsOpen ? "is-open" : ""}`}
                      aria-hidden="true"
                    />
                  </span>
                </button>

                {tagsOpen && (
                  <div className="timeline-tags-list">
                    {allTags.map(([tag, count]) => (
                      <button
                        key={tag}
                        type="button"
                        className="timeline-nav-btn"
                        aria-current={activeTag === tag ? "page" : undefined}
                        onClick={() => {
                          setSearchQuery("");
                          setSelectedDayKey(null);
                          setSection("all");
                          setActiveTag(activeTag === tag ? null : tag);
                        }}
                      >
                        <span>#{tag}</span>
                        <span className="timeline-nav-count">{count}</span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}

            <div className="timeline-sidebar-footer">
              {templates.length > 0 && (
                <div ref={templatesWrapRef} style={{ position: "relative" }}>
                  <button
                    type="button"
                    className="timeline-nav-btn"
                    aria-expanded={showTemplatesMenu}
                    onClick={() => setShowTemplatesMenu((v) => !v)}
                  >
                    <span>Templates</span>
                  </button>
                  {showTemplatesMenu && (
                    <div
                      role="menu"
                      aria-label="Note templates"
                      className="sidebar-popover-menu"
                    >
                      {templates.map((tmpl) => (
                        <button
                          key={tmpl.id}
                          type="button"
                          role="menuitem"
                          className="sidebar-popover-item"
                          onClick={() => void handleCreateFromTemplate(tmpl)}
                        >
                          <span>{tmpl.name}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                className="timeline-nav-btn"
                onClick={() => setShowBackup(true)}
              >
                <span>Backup &amp; restore</span>
              </button>
              <button
                type="button"
                className="timeline-nav-btn"
                onClick={() => setShowSettings(true)}
              >
                <span>Settings</span>
              </button>
              <button
                type="button"
                className="timeline-nav-btn"
                onClick={() => void resizeWindowPreset("compact")}
              >
                <span>Compact view</span>
              </button>
            </div>
          </aside>

          <section id="main-list" className="timeline-list-pane" aria-label="Notes list">
            <form
              className="timeline-capture-wrap"
              data-tauri-drag-region
              onSubmit={(e) => void handleMainCaptureSubmit(e)}
            >
              <label htmlFor="main-capture-input" className="sr-only">
                Capture a note or reminder
              </label>
              <input
                ref={captureInputRef}
                id="main-capture-input"
                type="text"
                className="timeline-capture-input"
                placeholder='Capture note or "call mom in 2h"'
                autoComplete="off"
                disabled={submittingCapture}
                value={captureInput}
                onChange={(e) => setCaptureInput(e.target.value)}
              />
            </form>

            <div className="timeline-list-header" data-tauri-drag-region>
              <h2 className="timeline-view-title" data-tauri-drag-region>
                {headingText}
              </h2>
              <span className="timeline-view-count" data-tauri-drag-region>
                {countText}
              </span>
            </div>

            {section === "missed" && searchResults === null && !selectedDayKey ? (
              <div className="timeline-list-scroll" role="region" aria-label="Missed reminders">
                {missed.length === 0 ? (
                  <div className="timeline-empty">
                    Nothing here yet. Type above and press Enter.
                  </div>
                ) : (
                  <div className="missed-list">
                    {missed.map((m) => {
                      const isSelected = selectedItem?.id === m.reminder.item_id;
                      return (
                        <div
                          key={m.reminder.id}
                          className="missed-row"
                          data-selected={isSelected ? "true" : undefined}
                        >
                          <div className="missed-row-info">
                            <div className="missed-row-header">
                              <span className="missed-row-title">
                                {m.item_title?.trim() || "Untitled"}
                              </span>
                              <span className="missed-row-late">
                                {formatLateness(m.late_seconds)}
                              </span>
                            </div>
                            <div className="missed-row-due">
                              Due {formatShortDateTime(m.reminder.trigger_at_utc)}
                            </div>
                          </div>

                          <div className="missed-row-actions-wrap">
                            <div className="missed-row-actions">
                              <button
                                type="button"
                                className="btn btn-primary missed-action-btn"
                                onClick={async () => {
                                  await api.acknowledgeReminder(m.reminder.id);
                                  await refreshAll();
                                }}
                              >
                                Mark done
                              </button>
                              <button
                                type="button"
                                className="btn missed-action-btn"
                                onClick={async () => {
                                  await api.snoozeReminder(m.reminder.id, 10);
                                  await refreshAll();
                                }}
                              >
                                Snooze 10m
                              </button>
                              <button
                                type="button"
                                className="btn missed-action-btn"
                                onClick={async () => {
                                  await api.snoozeReminder(m.reminder.id, 60);
                                  await refreshAll();
                                }}
                              >
                                Snooze 1h
                              </button>
                              <button
                                type="button"
                                className="btn-quiet missed-action-btn"
                                onClick={async () => {
                                  const it = await api.getItem(m.reminder.item_id);
                                  setSelectedItem(it);
                                }}
                              >
                                Open
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <VirtualizedTaskList
                items={visibleItems}
                selectedId={selectedItem?.id ?? null}
                now={now}
                groupedTimeline={useGroupedTimeline}
                isTrashView={section === "trash" && searchResults === null}
                onSelect={(item) => setSelectedItem(item)}
                onToggleDone={(item) => void handleToggleDone(item)}
              />
            )}
          </section>

          <main className="timeline-editor-pane" aria-label="Note workspace">
            <div className="timeline-editor-topbar" data-tauri-drag-region>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => void resizeWindowPreset("compact")}
              >
                Compact
              </button>
              <WindowControls />
            </div>

            {selectedItem ? (
              <NotePreviewPane
                item={selectedItem}
                now={now}
                defaultTimezone={settings.default_timezone}
                scheduledDayKeys={scheduledDayKeys}
                isTrashView={section === "trash" && searchResults === null}
                onItemSaved={(updated) => {
                  setSelectedItem(updated);
                  void refreshAll();
                }}
                onOpenEditor={() => setEditingItem(selectedItem)}
                onToggleDone={(it) => void handleToggleDone(it)}
                onSoftDelete={(it) => void handleDeleteOrRestore(it)}
              />
            ) : (
              <div className="timeline-editor-empty">
                Select a note to preview it, then click to write or draw.
              </div>
            )}
          </main>
        </div>
      )}

      {!isCompactViewport && editingItem && (
        <DetailPopup
          isModal
          item={editingItem}
          now={now}
          defaultTimezone={settings.default_timezone}
          importedKeybindings={importedKeybindings}
          scheduledDayKeys={scheduledDayKeys}
          isTrashView={section === "trash" && searchResults === null}
          voiceConfig={{
            enabled: settings.voice_enabled,
            mode: settings.voice_mode,
            shortcut: settings.voice_shortcut,
          }}
          onItemSaved={(updated) => {
            setSelectedItem(updated);
            setEditingItem(updated);
            void refreshAll();
          }}
          onClose={() => {
            setEditingItem(null);
            void refreshAll();
          }}
          onToggleDone={(it) => void handleToggleDone(it)}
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
              className="btn"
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
