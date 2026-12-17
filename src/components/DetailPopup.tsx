import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import {
  BellPlus,
  Check,
  Maximize2,
  Minimize2,
  PenTool,
  Pin,
  SkipForward,
  Trash2,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatShortDateTime, toLocalDatetimeInputValue } from "../lib/dates";
import type { CodeMirrorEditorHandle } from "../editor/CodeMirrorMarkdownEditor";
import type {
  Item,
  ItemStatus,
  MappedKeybinding,
  RecurrenceMode,
  Reminder,
  ReminderEvent,
} from "../lib/types";
import { MarkdownPreviewPane } from "./MarkdownPreviewPane";

const LazyCodeMirrorEditor = lazy(() =>
  import("../editor/CodeMirrorMarkdownEditor").then((m) => ({
    default: m.CodeMirrorMarkdownEditor,
  }))
);

const LazyExcalidrawWhiteboard = lazy(() =>
  import("./ExcalidrawWhiteboard").then((m) => ({
    default: m.ExcalidrawWhiteboard,
  }))
);

const LazyVoiceDictationButton = lazy(() =>
  import("./VoiceDictationButton").then((m) => ({
    default: m.VoiceDictationButton,
  }))
);

interface DetailPopupProps {
  item: Item;
  defaultTimezone: string;
  importedKeybindings: MappedKeybinding[];
  voiceConfig: {
    enabled: boolean;
    mode: "toggle" | "push_to_talk";
    shortcut: string;
  };
  onItemSaved: (updated: Item) => void;
  onClose: () => void;
  onSoftDelete: (item: Item) => void;
}

type EditorTab = "edit" | "split" | "preview" | "whiteboard";

export function DetailPopup({
  item,
  defaultTimezone,
  importedKeybindings,
  voiceConfig,
  onItemSaved,
  onClose,
  onSoftDelete,
}: DetailPopupProps) {
  const [title, setTitle] = useState(item.title);
  const [contentMd, setContentMd] = useState(item.content_md);
  const [tagsInput, setTagsInput] = useState(item.tags.join(", "));
  const [dueLocal, setDueLocal] = useState(toLocalDatetimeInputValue(item.due_at_utc));
  const [status, setStatus] = useState<ItemStatus>(item.status);
  const [isPinned, setIsPinned] = useState(item.is_pinned);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<EditorTab>("split");

  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [events, setEvents] = useState<ReminderEvent[]>([]);
  const [newRemTime, setNewRemTime] = useState("");
  const [newRemRule, setNewRemRule] = useState("");
  const [newRemMode, setNewRemMode] = useState<RecurrenceMode>("fixed_schedule");
  const [newRemCritical, setNewRemCritical] = useState(false);

  const dirtyRef = useRef(false);
  const editorRef = useRef<CodeMirrorEditorHandle | null>(null);
  const latestDraftRef = useRef({ title, contentMd });
  latestDraftRef.current = { title, contentMd };

  const loadSideData = useCallback(async (itemId: string) => {
    try {
      const [rems, evts] = await Promise.all([
        api.listItemReminders(itemId),
        api.listItemEvents(itemId),
      ]);
      setReminders(rems);
      setEvents(evts);
    } catch {
      // ignore transient load failures
    }
  }, []);

  // Reset local editor buffers when user clicks another item in the list.
  useEffect(() => {
    setTitle(item.title);
    setContentMd(item.content_md);
    setTagsInput(item.tags.join(", "));
    setDueLocal(toLocalDatetimeInputValue(item.due_at_utc));
    setStatus(item.status);
    setIsPinned(item.is_pinned);
    setSaveState("saved");
    setSaveError(null);
    dirtyRef.current = false;
    void loadSideData(item.id);
  }, [item, loadSideData]);

  const flushContentAutosave = useCallback(async () => {
    if (!dirtyRef.current) return;
    const draft = latestDraftRef.current;
    const cleanTitle = draft.title.trim() || "Untitled";
    setSaveState("saving");
    setSaveError(null);
    try {
      const saved = await api.autosaveContent(item.id, cleanTitle, draft.contentMd);
      dirtyRef.current = false;
      setSaveState("saved");
      onItemSaved(saved);
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  }, [item.id, onItemSaved]);

  // Debounced autosave ~900ms after typing pause.
  useEffect(() => {
    if (!dirtyRef.current) return;
    const timer = window.setTimeout(() => {
      void flushContentAutosave();
    }, 900);
    return () => window.clearTimeout(timer);
  }, [title, contentMd, flushContentAutosave]);

  const handleCloseWithAutosave = useCallback(async () => {
    await flushContentAutosave();
    onClose();
  }, [flushContentAutosave, onClose]);

  // Esc closes popup (after autosave); Alt+Tab does NOT close it.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void handleCloseWithAutosave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [handleCloseWithAutosave]);

  const handleMetaUpdate = async (patch: {
    status?: ItemStatus;
    is_pinned?: boolean;
    tags?: string[];
    due_at_utc?: string | null;
  }) => {
    setSaveState("saving");
    try {
      const updated = await api.updateItem(item.id, patch);
      setSaveState("saved");
      onItemSaved(updated);
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleAddReminder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newRemTime) return;
    const dt = new Date(newRemTime);
    if (Number.isNaN(dt.getTime())) return;

    await api.addReminder({
      item_id: item.id,
      trigger_at_utc: dt.toISOString(),
      timezone: defaultTimezone,
      rrule: newRemRule || null,
      recurrence_mode: newRemMode,
      is_critical: newRemCritical,
    });
    setNewRemTime("");
    setNewRemRule("");
    await loadSideData(item.id);
  };

  return (
    <div
      className="popup-scrim"
      data-allow-list-swap={!expanded}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          void handleCloseWithAutosave();
        }
      }}
    >
      <section
        className="detail-popup"
        data-expanded={expanded}
        role="dialog"
        aria-modal="true"
        aria-labelledby="detail-popup-title"
      >
        <header className="detail-header">
          <label htmlFor="detail-popup-title" className="sr-only">
            Note title
          </label>
          <input
            id="detail-popup-title"
            name="title"
            type="text"
            className="detail-title-input"
            value={title}
            placeholder="Untitled note…"
            autoComplete="off"
            onChange={(e) => {
              dirtyRef.current = true;
              setSaveState("idle");
              setTitle(e.target.value);
            }}
            onBlur={() => void flushContentAutosave()}
          />

          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <span
              aria-live="polite"
              style={{
                fontSize: "12px",
                color: saveState === "error" ? "var(--color-danger)" : "var(--color-fg-muted)",
              }}
            >
              {saveState === "saving"
                ? "Saving…"
                : saveState === "error"
                  ? saveError ?? "Save failed"
                  : "Saved"}
            </span>

            <button
              type="button"
              className="btn btn-icon"
              aria-label={isPinned ? "Unpin item" : "Pin item"}
              aria-pressed={isPinned}
              onClick={() => {
                const next = !isPinned;
                setIsPinned(next);
                void handleMetaUpdate({ is_pinned: next });
              }}
            >
              <Pin
                size={15}
                aria-hidden="true"
                style={{ color: isPinned ? "var(--color-primary)" : undefined }}
              />
            </button>

            <button
              type="button"
              className="btn btn-icon"
              aria-label={expanded ? "Restore popup size" : "Expand popup"}
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? (
                <Minimize2 size={15} aria-hidden="true" />
              ) : (
                <Maximize2 size={15} aria-hidden="true" />
              )}
            </button>

            <button
              type="button"
              className="btn btn-icon btn-danger"
              aria-label="Move item to Trash"
              onClick={() => {
                onSoftDelete(item);
                onClose();
              }}
            >
              <Trash2 size={15} aria-hidden="true" />
            </button>

            <button
              type="button"
              className="btn btn-icon"
              aria-label="Save and close popup"
              onClick={() => void handleCloseWithAutosave()}
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div className="detail-body">
          <div className="detail-editor-pane">
            <div className="detail-editor-toolbar">
              <div style={{ display: "flex", gap: "4px" }} role="tablist" aria-label="Editor view">
                {(["edit", "split", "preview", "whiteboard"] as const).map((mode) => (
                  <button
                    key={mode}
                    type="button"
                    role="tab"
                    aria-selected={tab === mode}
                    className={`btn ${tab === mode ? "btn-primary" : ""}`}
                    style={{ minHeight: "28px", padding: "3px 10px", fontSize: "12px" }}
                    onClick={() => setTab(mode)}
                  >
                    {mode === "whiteboard" && <PenTool size={12} aria-hidden="true" />}
                    <span>
                      {mode === "edit"
                        ? "Write"
                        : mode === "split"
                          ? "Split"
                          : mode === "preview"
                            ? "Preview"
                            : "Whiteboard"}
                    </span>
                  </button>
                ))}
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                {voiceConfig.enabled && tab !== "preview" && tab !== "whiteboard" && (
                  <Suspense fallback={null}>
                    <LazyVoiceDictationButton
                      mode={voiceConfig.mode}
                      shortcut={voiceConfig.shortcut}
                      onTranscript={(text) => {
                        if (editorRef.current) {
                          editorRef.current.insertAtCursor(text);
                        } else {
                          dirtyRef.current = true;
                          setContentMd((prev) => (prev ? `${prev} ${text}` : text));
                        }
                      }}
                    />
                  </Suspense>
                )}
                <span style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
                  VS Code shortcuts + Mermaid · Esc closes
                </span>
              </div>
            </div>

            {tab === "whiteboard" ? (
              <div style={{ flex: 1, minHeight: 0 }}>
                <Suspense
                  fallback={
                    <div style={{ padding: "16px", color: "var(--color-fg-muted)" }}>
                      Loading Excalidraw whiteboard…
                    </div>
                  }
                >
                  <LazyExcalidrawWhiteboard itemId={item.id} itemTitle={title} />
                </Suspense>
              </div>
            ) : (
              <div
                style={{
                  flex: 1,
                  minHeight: 0,
                  display: "grid",
                  gridTemplateColumns: tab === "split" ? "1fr 1fr" : "1fr",
                }}
              >
                {tab !== "preview" && (
                  <div
                    style={{
                      minHeight: 0,
                      display: "flex",
                      borderRight:
                        tab === "split" ? "1px solid var(--color-border)" : "none",
                    }}
                  >
                    <Suspense
                      fallback={
                        <div style={{ padding: "16px", color: "var(--color-fg-muted)" }}>
                          Loading editor…
                        </div>
                      }
                    >
                      <LazyCodeMirrorEditor
                        ref={editorRef}
                        value={contentMd}
                        ariaLabel="Markdown note editor"
                        customKeybindings={importedKeybindings}
                        onChange={(next) => {
                          dirtyRef.current = true;
                          setSaveState("idle");
                          setContentMd(next);
                        }}
                      />
                    </Suspense>
                  </div>
                )}

                {tab !== "edit" && <MarkdownPreviewPane markdown={contentMd} />}
              </div>
            )}
          </div>

          <aside className="detail-side-pane" aria-label="Details and reminders">
            <label className="field-label">
              Status
              <select
                className="select-input"
                value={status}
                onChange={(e) => {
                  const next = e.target.value as ItemStatus;
                  setStatus(next);
                  void handleMetaUpdate({ status: next });
                }}
              >
                <option value="note">Note</option>
                <option value="todo">Task (To-Do)</option>
                <option value="done">Done</option>
              </select>
            </label>

            <label className="field-label">
              Due Date &amp; Time
              <input
                type="datetime-local"
                className="text-input"
                value={dueLocal}
                onChange={(e) => {
                  const val = e.target.value;
                  setDueLocal(val);
                  if (!val) {
                    void handleMetaUpdate({ due_at_utc: null });
                  } else {
                    const dt = new Date(val);
                    if (!Number.isNaN(dt.getTime())) {
                      void handleMetaUpdate({ due_at_utc: dt.toISOString() });
                    }
                  }
                }}
              />
            </label>

            <label className="field-label">
              Tags (comma separated)
              <input
                type="text"
                className="text-input"
                value={tagsInput}
                placeholder="work, errands…"
                autoComplete="off"
                onChange={(e) => setTagsInput(e.target.value)}
                onBlur={() => {
                  const tags = tagsInput
                    .split(",")
                    .map((t) => t.trim())
                    .filter(Boolean);
                  void handleMetaUpdate({ tags });
                }}
              />
            </label>

            <div style={{ borderTop: "1px solid var(--color-border)", paddingTop: "12px" }}>
              <h3 style={{ margin: "0 0 8px", fontSize: "13px", fontWeight: 700 }}>
                Reminders ({reminders.length})
              </h3>

              <form
                onSubmit={(e) => void handleAddReminder(e)}
                style={{ display: "flex", flexDirection: "column", gap: "8px" }}
              >
                <label className="field-label">
                  Remind At
                  <input
                    type="datetime-local"
                    className="text-input"
                    value={newRemTime}
                    onChange={(e) => setNewRemTime(e.target.value)}
                  />
                </label>

                <label className="field-label">
                  Repeat
                  <select
                    className="select-input"
                    value={newRemRule}
                    onChange={(e) => setNewRemRule(e.target.value)}
                  >
                    <option value="">Does not repeat</option>
                    <option value="FREQ=DAILY;INTERVAL=1">Every day</option>
                    <option value="FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR">Weekdays</option>
                    <option value="FREQ=WEEKLY;INTERVAL=1">Every week</option>
                    <option value="FREQ=MONTHLY;INTERVAL=1">Every month</option>
                  </select>
                </label>

                {newRemRule && (
                  <label className="field-label">
                    Recurrence Mode
                    <select
                      className="select-input"
                      value={newRemMode}
                      onChange={(e) => setNewRemMode(e.target.value as RecurrenceMode)}
                    >
                      <option value="fixed_schedule">Fixed schedule</option>
                      <option value="after_completion">After completion</option>
                    </select>
                  </label>
                )}

                <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" }}>
                  <input
                    type="checkbox"
                    checked={newRemCritical}
                    onChange={(e) => setNewRemCritical(e.target.checked)}
                  />
                  Critical urgency notification
                </label>

                <button type="submit" className="btn btn-primary" disabled={!newRemTime}>
                  <BellPlus size={14} aria-hidden="true" />
                  <span>Add Reminder</span>
                </button>
              </form>

              <div style={{ display: "flex", flexDirection: "column", gap: "6px", marginTop: "10px" }}>
                {reminders.map((rem) => (
                  <div
                    key={rem.id}
                    style={{
                      padding: "8px",
                      borderRadius: "var(--radius-sm)",
                      border: "1px solid var(--color-border)",
                      backgroundColor: "var(--color-surface)",
                      fontSize: "12px",
                    }}
                  >
                    <div style={{ fontWeight: 600 }}>
                      {formatShortDateTime(rem.snoozed_until_utc ?? rem.trigger_at_utc)}
                    </div>
                    <div style={{ color: "var(--color-fg-muted)", marginTop: "2px" }}>
                      {rem.state}
                      {rem.rrule ? ` · ${rem.rrule}` : ""}
                    </div>
                    {rem.state !== "acknowledged" && rem.state !== "skipped" && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: "4px", marginTop: "6px" }}>
                        <button
                          type="button"
                          className="btn"
                          style={{ minHeight: "26px", padding: "2px 6px", fontSize: "11px" }}
                          onClick={async () => {
                            await api.acknowledgeReminder(rem.id);
                            await loadSideData(item.id);
                          }}
                        >
                          <Check size={12} aria-hidden="true" />
                          <span>Done</span>
                        </button>
                        <button
                          type="button"
                          className="btn"
                          style={{ minHeight: "26px", padding: "2px 6px", fontSize: "11px" }}
                          onClick={async () => {
                            await api.snoozeReminder(rem.id, 10);
                            await loadSideData(item.id);
                          }}
                        >
                          +10m
                        </button>
                        {rem.rrule && (
                          <button
                            type="button"
                            className="btn"
                            style={{ minHeight: "26px", padding: "2px 6px", fontSize: "11px" }}
                            onClick={async () => {
                              await api.skipRecurrence(rem.id);
                              await loadSideData(item.id);
                            }}
                          >
                            <SkipForward size={12} aria-hidden="true" />
                            <span>Skip</span>
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-danger"
                          style={{ minHeight: "26px", padding: "2px 6px", fontSize: "11px" }}
                          aria-label="Delete reminder"
                          onClick={async () => {
                            await api.deleteReminder(rem.id);
                            await loadSideData(item.id);
                          }}
                        >
                          <Trash2 size={12} aria-hidden="true" />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {events.length > 0 && (
              <div style={{ borderTop: "1px solid var(--color-border)", paddingTop: "10px" }}>
                <h3 style={{ margin: "0 0 6px", fontSize: "13px", fontWeight: 700 }}>
                  History
                </h3>
                <ul style={{ margin: 0, paddingLeft: "16px", fontSize: "12px", color: "var(--color-fg-muted)" }}>
                  {events.slice(0, 6).map((ev) => (
                    <li key={ev.id}>
                      {ev.event_type} · {formatShortDateTime(ev.occurred_at_utc)}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </aside>
        </div>
      </section>
    </div>
  );
}

