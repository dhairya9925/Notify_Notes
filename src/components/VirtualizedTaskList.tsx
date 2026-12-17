import { useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Circle,
  Clock,
  FileText,
  Pin,
  RotateCcw,
  Trash2,
} from "lucide-react";
import { formatShortDateTime, isPastDue } from "../lib/dates";
import type { Item } from "../lib/types";

interface VirtualizedTaskListProps {
  items: Item[];
  selectedId: string | null;
  compact: boolean;
  isTrashView: boolean;
  onSelect: (item: Item) => void;
  onToggleDone: (item: Item) => void;
  onDeleteOrRestore: (item: Item) => void;
}

const OVERSCAN = 6;
const ROW_GAP = 6;

export function VirtualizedTaskList({
  items,
  selectedId,
  compact,
  isTrashView,
  onSelect,
  onToggleDone,
  onDeleteOrRestore,
}: VirtualizedTaskListProps) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(560);

  const rowHeight = compact ? 36 : 42;
  const stride = rowHeight + ROW_GAP;
  const totalHeight = Math.max(0, items.length * stride - ROW_GAP);

  const visibleRange = useMemo(() => {
    const start = Math.max(0, Math.floor(scrollTop / stride) - OVERSCAN);
    const visibleCount = Math.ceil(viewportHeight / stride) + OVERSCAN * 2;
    const end = Math.min(items.length, start + visibleCount);
    return { start, end };
  }, [items.length, scrollTop, stride, viewportHeight]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    setScrollTop(el.scrollTop);
    if (el.clientHeight !== viewportHeight) {
      setViewportHeight(el.clientHeight);
    }
  };

  if (items.length === 0) {
    return (
      <div className="virtual-scroll" role="region" aria-label="Items list">
        <div
          style={{
            padding: "48px 24px",
            textAlign: "center",
            color: "var(--color-fg-muted)",
            border: "1px dashed var(--color-border)",
            borderRadius: "var(--radius-md)",
            marginTop: "16px",
          }}
        >
          <p style={{ margin: "0 0 8px", fontWeight: 600, color: "var(--color-fg)" }}>
            {isTrashView ? "Trash is empty" : "No items in this view"}
          </p>
          <p style={{ margin: 0, fontSize: "13px" }}>
            {isTrashView
              ? "Deleted notes stay here for 30 days before permanent removal."
              : "Press Quick Capture or New Note to add your first note or reminder."}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      ref={scrollRef}
      className="virtual-scroll"
      onScroll={handleScroll}
      role="list"
      aria-label="Notes and tasks"
    >
      <div style={{ position: "relative", height: `${totalHeight}px`, width: "100%" }}>
        {items.slice(visibleRange.start, visibleRange.end).map((item, offset) => {
          const index = visibleRange.start + offset;
          const top = index * stride;
          const isOverdue =
            !isTrashView &&
            item.status !== "done" &&
            item.due_at_utc !== null &&
            isPastDue(item.due_at_utc);

          return (
            <div
              key={item.id}
              role="listitem"
              className="task-row"
              data-selected={selectedId === item.id}
              style={{ top: `${top}px`, height: `${rowHeight}px` }}
            >
              <button
                type="button"
                className="btn-icon"
                style={{
                  border: "none",
                  background: "transparent",
                  color:
                    item.status === "done"
                      ? "var(--color-primary)"
                      : "var(--color-fg-muted)",
                }}
                aria-label={
                  item.status === "done"
                    ? `Mark ${item.title} active`
                    : `Mark ${item.title} done`
                }
                onClick={() => onToggleDone(item)}
              >
                {item.status === "done" ? (
                  <CheckCircle2 size={16} aria-hidden="true" />
                ) : item.status === "todo" ? (
                  <Circle size={16} aria-hidden="true" />
                ) : (
                  <FileText size={16} aria-hidden="true" />
                )}
              </button>

              <button
                type="button"
                className="task-row-select"
                onClick={() => onSelect(item)}
              >
                <span className="task-row-main">
                  {item.is_pinned && (
                    <>
                      <Pin
                        size={13}
                        aria-hidden="true"
                        style={{ color: "var(--color-primary)", flexShrink: 0 }}
                      />
                      <span className="sr-only">Pinned</span>
                    </>
                  )}
                  <span className="task-title" data-done={item.status === "done"}>
                    {item.title}
                  </span>
                </span>

                <span className="task-meta">
                  {item.tags.slice(0, 2).map((tag) => (
                    <span key={tag} className="badge">
                      #{tag}
                    </span>
                  ))}
                  {item.checklist.total > 0 && (
                    <span className="badge" aria-label="Checklist progress">
                      {item.checklist.done}/{item.checklist.total}
                    </span>
                  )}
                  {item.due_at_utc && (
                    <span
                      className={`badge ${isOverdue ? "badge-overdue" : "badge-due"}`}
                    >
                      {isOverdue ? (
                        <AlertCircle size={12} aria-hidden="true" />
                      ) : (
                        <Clock size={12} aria-hidden="true" />
                      )}
                      <span>
                        {isOverdue
                          ? `Overdue · ${formatShortDateTime(item.due_at_utc)}`
                          : formatShortDateTime(item.due_at_utc)}
                      </span>
                    </span>
                  )}
                </span>
              </button>

              <button
                type="button"
                className="btn-icon"
                style={{
                  border: "none",
                  background: "transparent",
                  color: "var(--color-fg-muted)",
                }}
                aria-label={
                  isTrashView
                    ? `Restore ${item.title}`
                    : `Move ${item.title} to Trash`
                }
                onClick={() => onDeleteOrRestore(item)}
              >
                {isTrashView ? (
                  <RotateCcw size={15} aria-hidden="true" />
                ) : (
                  <Trash2 size={15} aria-hidden="true" />
                )}
              </button>
            </div>
          );
        })}
      </div>
    </div>
  );
}
