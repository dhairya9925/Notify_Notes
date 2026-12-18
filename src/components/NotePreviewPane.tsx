import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { formatRelativeDue, formatShortDateTime } from "../lib/dates";
import { blobsToMap } from "../lib/noteMedia";
import type { DrawingBlob, Item, Reminder } from "../lib/types";
import { MarkdownPreviewPane } from "./MarkdownPreviewPane";

interface NotePreviewPaneProps {
  item: Item;
  now: Date;
  isTrashView?: boolean;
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
  isTrashView = false,
  onOpenEditor,
  onToggleDone,
  onSoftDelete,
}: NotePreviewPaneProps) {
  const [reminders, setReminders] = useState<Reminder[]>([]);
  const [blobsById, setBlobsById] = useState<Record<string, DrawingBlob>>({});

  useEffect(() => {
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
  }, [item.id, item.updated_at_utc, item.content_md]);

  const activeReminder = reminders.find(
    (r) => r.state !== "acknowledged" && r.state !== "skipped"
  );
  const currentReminderIso =
    activeReminder?.snoozed_until_utc ?? activeReminder?.trigger_at_utc ?? item.due_at_utc;
  const reminderRel = formatRelativeDue(currentReminderIso, now);
  const heading = displayTitle(item.title);
  const hasBody = item.content_md.trim().length > 0;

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
            <button type="button" className="btn-quiet" onClick={onOpenEditor}>
              Edit
            </button>
          </div>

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
            {item.tags.map((tag) => (
              <span key={tag} className="preview-tag-chip">
                #{tag}
              </span>
            ))}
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

