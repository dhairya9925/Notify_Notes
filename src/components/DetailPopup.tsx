import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { api } from "../lib/api";
import {
  computePresetReminderDate,
  formatRelativeDue,
  formatShortDateTime,
  toLocalDatetimeInputValue,
} from "../lib/dates";
import { blobsToMap, NOTIFY_BLOB_SCHEME, saveImageFileBlob } from "../lib/noteMedia";
import type { CodeMirrorEditorHandle } from "../editor/CodeMirrorMarkdownEditor";
import type {
  DrawingBlob,
  Item,
  ItemStatus,
  MappedKeybinding,
  RecurrenceMode,
  Reminder,
} from "../lib/types";
import { MarkdownPreviewPane } from "./MarkdownPreviewPane";
import { WindowControls } from "./WindowControls";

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
  now: Date;
  defaultTimezone: string;
  importedKeybindings: MappedKeybinding[];
  isCompactViewport?: boolean;
  isModal?: boolean;
  isTrashView?: boolean;
  voiceConfig: {
    enabled: boolean;
    mode: "toggle" | "push_to_talk";
    shortcut: string;
  };
  onItemSaved: (updated: Item) => void;
  onClose: () => void;
  onToggleDone: (item: Item) => void;
  onSoftDelete: (item: Item) => void;
}

type EditorTab = "edit" | "split" | "preview";

function normalizeEditableTitle(raw: string): string {
  const clean = raw.trim();
  if (!clean || clean === "Untitled" || clean === "Untitled note") {
    return "";
  }
  return raw;
}

export function DetailPopup({
  item,
  now,
  defaultTimezone,
  importedKeybindings,
  isCompactViewport = false,
  isModal = false,
  isTrashView = false,
  voiceConfig,
  onItemSaved,
  onClose,
  onToggleDone,
  onSoftDelete,
}: DetailPopupProps) {
  const [title, setTitle] = useState(() => normalizeEditableTitle(item.title));
  const [contentMd, setContentMd] = useState(item.content_md);
  const [tagsInput, setTagsInput] = useState(item.tags.join(", "));
  const [dueLocal, setDueLocal] = useState(toLocalDatetimeInputValue(item.due_at_utc));
  const [status, setStatus] = useState<ItemStatus>(item.status);
  const [isPinned, setIsPinned] = useState(item.is_pinned);
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("saved");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [tab, setTab] = useState<EditorTab>(isCompactViewport ? "edit" : "split");
  const [showDetails, setShowDetails] = useState(false);

  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [blobsById, setBlobsById] = useState<Record<string, DrawingBlob>>({});
  const [drawingModal, setDrawingModal] = useState<{
    open: boolean;
    drawingId: string | null;
  }>({ open: false, drawingId: null });
  const [newRemRule, setNewRemRule] = useState("");
  const [newRemMode, setNewRemMode] = useState<RecurrenceMode>("fixed_schedule");
  const [newRemCritical, setNewRemCritical] = useState(false);

  const dirtyRef = useRef(false);
  const editorRef = useRef<CodeMirrorEditorHandle | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const latestDraftRef = useRef({ title, contentMd });
  latestDraftRef.current = { title, contentMd };

  const loadSideData = useCallback(async (itemId: string) => {
    try {
      const [rems, blobs] = await Promise.all([
        api.listItemReminders(itemId),
        api.listDrawingBlobs(itemId),
      ]);
      setReminders(rems);
      setBlobsById(blobsToMap(blobs));
    } catch {
      // ignore transient load failures
    }
  }, []);

  useEffect(() => {
    setTitle(normalizeEditableTitle(item.title));
    setContentMd(item.content_md);
    setTagsInput(item.tags.join(", "));
    setDueLocal(toLocalDatetimeInputValue(item.due_at_utc));
    setStatus(item.status);
    setIsPinned(item.is_pinned);
    setSaveState("saved");
    setSaveError(null);
    setDrawingModal({ open: false, drawingId: null });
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

  const insertMarkdownBlock = useCallback((block: string) => {
    if (editorRef.current) {
      editorRef.current.insertBlockAtCursor(block);
    } else {
      dirtyRef.current = true;
      setSaveState("idle");
      setContentMd((prev) => (prev ? `${prev.trimEnd()}\n\n${block}\n` : `${block}\n`));
    }
  }, []);

  const handleInsertImageFiles = useCallback(
    async (files: File[]) => {
      for (const file of files) {
        try {
          setSaveState("saving");
          const { blob, markdownSnippet } = await saveImageFileBlob(item.id, file);
          setBlobsById((prev) => ({ ...prev, [blob.blob_id]: blob }));
          insertMarkdownBlock(markdownSnippet);
          setSaveState("idle");
        } catch (err) {
          setSaveState("error");
          setSaveError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [insertMarkdownBlock, item.id]
  );

  const handleRemoveMedia = useCallback((blobId: string) => {
    const escaped = blobId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const linePattern = new RegExp(
      `\\n?!\\[[^\\]]*\\]\\(notify-blob://${escaped}\\)\\n?`,
      "g"
    );
    dirtyRef.current = true;
    setSaveState("idle");
    setContentMd((prev) => prev.replace(linePattern, "\n").replace(/\n{3,}/g, "\n\n"));
  }, []);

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

  useEffect(() => {
    if (!isCompactViewport && !isModal) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !drawingModal.open) {
        e.preventDefault();
        void handleCloseWithAutosave();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [drawingModal.open, handleCloseWithAutosave, isCompactViewport, isModal]);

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

  const applyReminderTarget = async (target: Date | null) => {
    setSaveState("saving");
    try {
      const pendingReminders = reminders.filter(
        (r) => r.state !== "acknowledged" && r.state !== "skipped"
      );
      for (const rem of pendingReminders) {
        await api.deleteReminder(rem.id);
      }
      if (target) {
        const iso = target.toISOString();
        setDueLocal(toLocalDatetimeInputValue(iso));
        const updated = await api.updateItem(item.id, { due_at_utc: iso });
        await api.addReminder({
          item_id: item.id,
          trigger_at_utc: iso,
          timezone: defaultTimezone,
          rrule: newRemRule || null,
          recurrence_mode: newRemMode,
          is_critical: newRemCritical,
        });
        onItemSaved(updated);
      } else {
        setDueLocal("");
        const updated = await api.updateItem(item.id, { due_at_utc: null });
        onItemSaved(updated);
      }
      await loadSideData(item.id);
      setSaveState("saved");
    } catch (err) {
      setSaveState("error");
      setSaveError(err instanceof Error ? err.message : String(err));
    }
  };

  const activeReminder = reminders.find(
    (r) => r.state !== "acknowledged" && r.state !== "skipped"
  );
  const currentReminderIso =
    activeReminder?.snoozed_until_utc ?? activeReminder?.trigger_at_utc ?? item.due_at_utc;
  const reminderRel = formatRelativeDue(currentReminderIso, now);

  const workspace = (
    <section
      className={isModal ? "modal-card detail-popup-modal" : "timeline-editor-shell"}
      role={isModal ? "dialog" : undefined}
      aria-modal={isModal ? "true" : undefined}
      aria-label="Note editor"
    >
      {isCompactViewport && !isModal && (
        <div className="glance-detail-topbar" data-tauri-drag-region>
          <button
            type="button"
            className="btn-quiet"
            onClick={() => void handleCloseWithAutosave()}
          >
            Back
          </button>
          <WindowControls showMaximize={false} />
        </div>
      )}
      {isModal && (
        <div className="detail-popup-topbar">
          <span style={{ fontSize: "12px", color: "var(--muted)" }}>
            Edit note · Esc saves &amp; closes
          </span>
          <button
            type="button"
            className="btn-quiet"
            onClick={() => void handleCloseWithAutosave()}
          >
            Close
          </button>
        </div>
      )}
      <div className="timeline-editor-scroll">
        <div className={`timeline-editor-inner ${isModal ? "is-modal-wide" : ""}`}>

          <label htmlFor="detail-popup-title" className="sr-only">
            Note title
          </label>
          <input
            id="detail-popup-title"
            name="title"
            type="text"
            className="timeline-editor-title"
            value={title}
            placeholder="Untitled"
            autoComplete="off"
            onChange={(e) => {
              dirtyRef.current = true;
              setSaveState("idle");
              setTitle(e.target.value);
            }}
            onBlur={() => void flushContentAutosave()}
          />

          <div className="timeline-reminder-bar">
            <span className="timeline-reminder-label">Reminder</span>

            {currentReminderIso ? (
              <span
                className={`timeline-reminder-pill ${
                  reminderRel.isOverdue ? "is-overdue" : ""
                }`}
              >
                {formatShortDateTime(currentReminderIso)}
                {reminderRel.label ? ` (${reminderRel.label})` : ""}
              </span>
            ) : (
              <span style={{ fontSize: "12.5px", color: "var(--dim)" }}>None</span>
            )}

            <button
              type="button"
              className="timeline-preset-btn"
              onClick={() => void applyReminderTarget(computePresetReminderDate("1h"))}
            >
              In 1 hour
            </button>
            <button
              type="button"
              className="timeline-preset-btn"
              onClick={() => void applyReminderTarget(computePresetReminderDate("3h"))}
            >
              In 3 hours
            </button>
            <button
              type="button"
              className="timeline-preset-btn"
              onClick={() =>
                void applyReminderTarget(computePresetReminderDate("tomorrow_9"))
              }
            >
              Tomorrow 9:00
            </button>
            <button
              type="button"
              className="timeline-preset-btn"
              onClick={() =>
                void applyReminderTarget(computePresetReminderDate("next_monday"))
              }
            >
              Next Monday
            </button>
            {currentReminderIso && (
              <button
                type="button"
                className="timeline-preset-btn"
                onClick={() => void applyReminderTarget(null)}
              >
                Clear
              </button>
            )}
          </div>

          <div className="timeline-tools-row">
            <div role="tablist" aria-label="Editor view" style={{ display: "flex", gap: "6px" }}>
              <button
                type="button"
                role="tab"
                aria-selected={tab === "edit"}
                className={`btn-quiet ${tab === "edit" ? "is-active" : ""}`}
                onClick={() => setTab("edit")}
              >
                Write
              </button>
              {!isCompactViewport && (
                <button
                  type="button"
                  role="tab"
                  aria-selected={tab === "split"}
                  className={`btn-quiet ${tab === "split" ? "is-active" : ""}`}
                  onClick={() => setTab("split")}
                >
                  Split
                </button>
              )}
              <button
                type="button"
                role="tab"
                aria-selected={tab === "preview"}
                className={`btn-quiet ${tab === "preview" ? "is-active" : ""}`}
                onClick={() => setTab("preview")}
              >
                Preview
              </button>
            </div>

            <button
              type="button"
              className="btn-quiet"
              onClick={() => setDrawingModal({ open: true, drawingId: null })}
            >
              Draw
            </button>

            <button
              type="button"
              className="btn-quiet"
              onClick={() => imageInputRef.current?.click()}
            >
              Add image
            </button>

            <input
              ref={imageInputRef}
              type="file"
              accept="image/*"
              multiple
              className="sr-only"
              aria-label="Choose image files to insert into note"
              onChange={(e) => {
                const files = Array.from(e.target.files ?? []);
                if (files.length > 0) {
                  void handleInsertImageFiles(files);
                }
                e.target.value = "";
              }}
            />

            <button
              type="button"
              className={`btn-quiet ${showDetails ? "is-active" : ""}`}
              aria-expanded={showDetails}
              onClick={() => setShowDetails((v) => !v)}
            >
              Options
            </button>

            {voiceConfig.enabled && tab === "edit" && (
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
          </div>

          <div className={`timeline-body-area ${tab === "split" && !isCompactViewport ? "is-split" : ""}`}>
            {tab !== "preview" && (
              <div className="timeline-split-editor">
                <Suspense
                  fallback={
                    <div style={{ color: "var(--muted)", fontSize: "14px" }}>
                      Loading editor…
                    </div>
                  }
                >
                  <LazyCodeMirrorEditor
                    ref={editorRef}
                    value={contentMd}
                    ariaLabel="Note content"
                    customKeybindings={importedKeybindings}
                    onImageFiles={(files) => void handleInsertImageFiles(files)}
                    onChange={(next) => {
                      dirtyRef.current = true;
                      setSaveState("idle");
                      setContentMd(next);
                    }}
                  />
                </Suspense>
              </div>
            )}
            {tab !== "edit" && (
              <div className="timeline-split-preview">
                <MarkdownPreviewPane
                  markdown={contentMd}
                  blobsById={blobsById}
                  onEditDrawing={(drawingId) => setDrawingModal({ open: true, drawingId })}
                  onRemoveMedia={handleRemoveMedia}
                />
              </div>
            )}
          </div>

          {showDetails && (
            <div className="timeline-details-panel">
              <div className="timeline-details-grid">
                <label className="field-label">
                  Custom reminder time
                  <input
                    type="datetime-local"
                    className="text-input"
                    value={dueLocal}
                    onChange={(e) => {
                      const val = e.target.value;
                      setDueLocal(val);
                      if (!val) {
                        void applyReminderTarget(null);
                      } else {
                        const dt = new Date(val);
                        if (!Number.isNaN(dt.getTime())) {
                          void applyReminderTarget(dt);
                        }
                      }
                    }}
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
                    Recurrence mode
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

                <label className="field-label">
                  Tags
                  <input
                    type="text"
                    className="text-input"
                    value={tagsInput}
                    placeholder="work, errands"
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

                <label className="field-label">
                  Type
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
                    <option value="todo">Task</option>
                    <option value="done">Done</option>
                  </select>
                </label>
              </div>

              <div style={{ display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" }}>
                <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "13px" }}>
                  <input
                    type="checkbox"
                    checked={newRemCritical}
                    onChange={(e) => setNewRemCritical(e.target.checked)}
                  />
                  Critical notification
                </label>

                <button
                  type="button"
                  className="btn-quiet"
                  aria-pressed={isPinned}
                  onClick={() => {
                    const next = !isPinned;
                    setIsPinned(next);
                    void handleMetaUpdate({ is_pinned: next });
                  }}
                >
                  {isPinned ? "Unpin" : "Pin"}
                </button>
              </div>
            </div>
          )}
        </div>
      </div>

      <footer className="timeline-editor-footer">
        <div className="timeline-footer-actions">
          {!isTrashView && (
            <button
              type="button"
              className="btn-quiet"
              onClick={() => onToggleDone(item)}
            >
              {status === "done" ? "Done" : "Mark done"}
            </button>
          )}
          <button
            type="button"
            className="btn-quiet is-danger"
            onClick={() => {
              onSoftDelete(item);
              if (isCompactViewport || isModal) onClose();
            }}
          >
            {isTrashView ? "Restore" : "Move to trash"}
          </button>
        </div>

        <span
          className={`timeline-save-status ${saveState === "error" ? "is-error" : ""}`}
          aria-live="polite"
        >
          {saveState === "saving"
            ? "Saving…"
            : saveState === "error"
              ? saveError ?? "Save failed"
              : ""}
        </span>
      </footer>

      {drawingModal.open && (
        <Suspense
          fallback={
            <div className="modal-backdrop" style={{ zIndex: 70 }}>
              <div className="modal-card" style={{ padding: "20px" }}>
                Loading drawing canvas…
              </div>
            </div>
          }
        >
          <LazyExcalidrawWhiteboard
            itemId={item.id}
            itemTitle={title || "Untitled"}
            drawingId={drawingModal.drawingId}
            onSaved={(savedId, updatedBlobs) => {
              setBlobsById(blobsToMap(updatedBlobs));
              if (!drawingModal.drawingId) {
                insertMarkdownBlock(`![Drawing](${NOTIFY_BLOB_SCHEME}${savedId})`);
              }
              setDrawingModal({ open: false, drawingId: null });
            }}
            onClose={() => setDrawingModal({ open: false, drawingId: null })}
          />
        </Suspense>
      )}
    </section>
  );

  if (isModal) {
    return (
      <div
        className="modal-backdrop detail-modal-backdrop"
        role="presentation"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !drawingModal.open) {
            void handleCloseWithAutosave();
          }
        }}
      >
        {workspace}
      </div>
    );
  }

  return workspace;
}
