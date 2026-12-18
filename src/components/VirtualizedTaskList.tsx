import { formatNowLabel, formatRelativeDue } from "../lib/dates";
import { buildAllTimelineSections, getRowTitleAndPreview } from "../lib/timeline";
import type { Item } from "../lib/types";

interface VirtualizedTaskListProps {
  items: Item[];
  selectedId: string | null;
  now: Date;
  groupedTimeline: boolean;
  isTrashView: boolean;
  onSelect: (item: Item) => void;
  onToggleDone: (item: Item) => void;
}

export function VirtualizedTaskList({
  items,
  selectedId,
  now,
  groupedTimeline,
  isTrashView,
  onSelect,
  onToggleDone,
}: VirtualizedTaskListProps) {
  const renderRow = (item: Item) => {
    const display = getRowTitleAndPreview(item.title, item.content_md);
    const due =
      !isTrashView && item.status !== "done"
        ? formatRelativeDue(item.due_at_utc, now)
        : { label: "", isOverdue: false };

    return (
      <div
        key={item.id}
        role="listitem"
        className="timeline-row"
        data-selected={selectedId === item.id}
      >
        <button
          type="button"
          className="round-checkbox"
          data-checked={item.status === "done"}
          aria-label={
            item.status === "done"
              ? `Mark ${display.title} active`
              : `Mark ${display.title} done`
          }
          aria-pressed={item.status === "done"}
          onClick={() => onToggleDone(item)}
        />

        <button
          type="button"
          className="timeline-row-body"
          onClick={() => onSelect(item)}
        >
          <span className="timeline-row-text">
            <span
              className="timeline-row-title"
              data-untitled={display.isUntitled}
              data-done={item.status === "done"}
            >
              {display.title}
            </span>
            {display.preview && (
              <span className="timeline-row-preview">{display.preview}</span>
            )}
          </span>

          {due.label && (
            <span
              className={`timeline-row-due ${due.isOverdue ? "is-overdue" : ""}`}
            >
              {due.label}
            </span>
          )}
        </button>
      </div>
    );
  };

  if (items.length === 0) {
    return (
      <div className="timeline-list-scroll" role="region" aria-label="Notes list">
        <div className="timeline-empty">
          {isTrashView
            ? "Trash is empty."
            : "Nothing here yet. Type above and press Enter."}
        </div>
      </div>
    );
  }

  if (groupedTimeline) {
    const groups = buildAllTimelineSections(items, now);
    return (
      <div
        className="timeline-list-scroll"
        role="list"
        aria-label="Timeline of notes and reminders"
      >
        {groups.missed.length > 0 && (
          <div>
            <div className="timeline-group-heading">Missed</div>
            {groups.missed.map(renderRow)}
          </div>
        )}

        <div className="now-line-row" aria-label={formatNowLabel(now)}>
          <span className="now-line-dot" aria-hidden="true" />
          <span className="now-line-label">{formatNowLabel(now)}</span>
          <span className="now-line-rule" aria-hidden="true" />
        </div>

        {groups.today.length > 0 && (
          <div>
            <div className="timeline-group-heading">Today</div>
            {groups.today.map(renderRow)}
          </div>
        )}

        {groups.upcoming.length > 0 && (
          <div>
            <div className="timeline-group-heading">Upcoming</div>
            {groups.upcoming.map(renderRow)}
          </div>
        )}

        {groups.someday.length > 0 && (
          <div>
            <div className="timeline-group-heading">Someday</div>
            {groups.someday.map(renderRow)}
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="timeline-list-scroll" role="list" aria-label="Notes and tasks">
      {items.map(renderRow)}
    </div>
  );
}
