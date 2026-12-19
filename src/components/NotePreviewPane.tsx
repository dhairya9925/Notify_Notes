import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { blobsToMap } from "../lib/noteMedia";
import { saveItemReminder } from "../lib/reminders";
import type { DrawingBlob, Item, RecurrenceMode, Reminder } from "../lib/types";
import { MarkdownPreviewPane } from "./MarkdownPreviewPane";
import { ReminderScheduleBar } from "./ReminderScheduleBar";

interface NotePreviewPaneProps {
  item: Item;
  now: Date;
  defaultTimezone: string;
  scheduledDayKeys?: ReadonlySet<string>;
  isTrashView?: boolean;
  onItemSaved: (updated: Item) => void;
  onOpenEditor: () => void;
  onToggleDone: (item: Item) => void;
  onSoftDelete: (item: Item) => void;
}

function displayTitle(raw: string): { text: string; untitled: boolean } {
  const clean = raw.trim();
  if (!clean || clean === "Untitled" || clean === "Untitled note") {
    return { text: "Untitled", untitled: true };
  }
  return { text: raw, untitled: false };
}

export function NotePreviewPane({
  item,
  now,
  defaultTimezone,
  scheduledDayKeys,
  isTrashView = false,
  onItemSaved,
  onOpenEditor,
  onToggleDone,
  onSoftDelete,
}: NotePreviewPaneProps) {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [blobsById, setBlobsById] = useState<Record<string, DrawingBlob>>({});
  const [savingRem, setSavingRem] = useState(false);
  const [remError, setRemError] = useState<string | null>(null);

  useEffect(() => {
    setRemError(null);
    let cancelled = false;
    void Promise.all([
      api.listItemReminders(item.id),
      api.listDrawingBlobs(item.id),
    ])
      .then(([rems, blobs]) => {
        if (cancelled) return;
        setReminders(rems);
        setBlobsById(blobsToMap(blobs));
      })
      .catch(() => {
        // ignore transient load failures
      });
    return () => {
      cancelled = true;
    };
  }, [item.id, item.due_at_utc, item.updated_at_utc, item.content_md]);

  const activeReminder = reminders.find(
    (r) => r.state !== "acknowledged" && r.state !== "skipped"
  );
  const currentReminderIso =
    activeReminder?.snoozed_until_utc ?? activeReminder?.trigger_at_utc ?? item.due_at_utc;
  const heading = displayTitle(item.title);
  const hasBody = item.content_md.trim().length > 0;

  const applyReminder = async (
    target: Date | null,
    rrule: string,
    recurrenceMode: RecurrenceMode
  ) => {
    setSavingRem(true);
    setRemError(null);
    try {
      const { updatedItem, reminders: nextRems } = await saveItemReminder({
        itemId: item.id,
        existingReminders: reminders,
        target,
        timezone: defaultTimezone,
        rrule,
        recurrenceMode,
      });
      setReminders(nextRems);
      onItemSaved(updatedItem);
    } catch (err) {
      setRemError(err instanceof Error ? err.message : String(err));
    } finally {
      setSavingRem(false);
    }
  };

  return (
    <section className="timeline-editor-shell" aria-label="Note preview">
      <div className="timeline-editor-scroll">
        <div className="timeline-editor-inner">
          <div className="preview-header-row">
            <h2
              className="timeline-editor-title"
              style={{ color: heading.untitled ? "var(--muted)" : "var(--text)" }}
            >
              {heading.text}
            </h2>
          </div>

          {item.tags.length > 0 && (
            <div className="preview-tags-row">
              {item.tags.map((tag) => (
                <span key={tag} className="preview-tag-chip">
                  #{tag}
                </span>
              ))}
            </div>
          )}

          <ReminderScheduleBar
            currentReminderIso={currentReminderIso}
            activeReminder={activeReminder}
            scheduledDayKeys={scheduledDayKeys}
            now={now}
            saving={savingRem}
            error={remError}
            onApply={applyReminder}
          />

          <div className="preview-section-wrap">
            <div className="preview-section-bar">
              <div className="preview-section-meta">
                <span className="preview-section-label">Note</span>
                <span className="preview-mode-badge">Markdown preview</span>
              </div>
              <button
                type="button"
                className="preview-edit-link"
                onClick={onOpenEditor}
              >
                Edit
              </button>
            </div>

            <div
              role="button"
              tabIndex={0}
              className="preview-click-surface"
              aria-label="Open note to write, edit, or draw"
              onClick={onOpenEditor}
              onKeyDown={(e) => {
                if (e.key === "Enter" || e.key === " ") {
                  e.preventDefault();
                  onOpenEditor();
                }
              }}
            >
              {hasBody ? (
                <MarkdownPreviewPane markdown={item.content_md} blobsById={blobsById} />
              ) : (
                <div className="preview-empty-hint">
                  Nothing written yet. Click here to write, add images, or draw.
                </div>
              )}
            </div>
          </div>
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
              {item.status === "done" ? "Done" : "Mark done"}
            </button>
          )}
          <button
            type="button"
            className="btn-quiet is-danger"
            onClick={() => onSoftDelete(item)}
          >
            {isTrashView ? "Restore" : "Move to trash"}
          </button>
        </div>

        <span className="timeline-save-status">Click preview to edit</span>
      </footer>
    </section>
  );
}
