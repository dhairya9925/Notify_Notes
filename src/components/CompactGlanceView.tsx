import { useState, type RefObject } from "react";
import { formatNextUpLabel, formatRelativeDue } from "../lib/dates";
import { getRowTitleAndPreview } from "../lib/timeline";
import type { Item } from "../lib/types";
import { WindowControls } from "./WindowControls";

interface CompactGlanceViewProps {
  items: Item[];
  nextUpItem: Item | null;
  selectedId: string | null;
  now: Date;
  captureInputRef: RefObject<HTMLInputElement | null>;
  searchInputRef: RefObject<HTMLInputElement | null>;
  showSearch: boolean;
  searchQuery: string;
  onSearchChange: (q: string) => void;
  onCloseSearch: () => void;
  onQuickAdd: (text: string) => Promise<void>;
  onSelectItem: (item: Item) => void;
  onOpenMain: () => void;
}

export function CompactGlanceView({
  items,
  nextUpItem,
  selectedId,
  now,
  captureInputRef,
  searchInputRef,
  showSearch,
  searchQuery,
  onSearchChange,
  onCloseSearch,
  onQuickAdd,
  onSelectItem,
  onOpenMain,
}: CompactGlanceViewProps) {
  const [quickInput, setQuickInput] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = quickInput.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    try {
      await onQuickAdd(trimmed);
      setQuickInput("");
    } finally {
      setSubmitting(false);
    }
  };

  const nextUpInfo = nextUpItem?.due_at_utc
    ? formatNextUpLabel(nextUpItem.due_at_utc, now)
    : null;
  const nextUpDisplay = nextUpItem
    ? getRowTitleAndPreview(nextUpItem.title, nextUpItem.content_md)
    : null;

  return (
    <div className="glance-shell">
      <a href="#glance-list" className="skip-link">
        Skip to notes
      </a>

      <header className="glance-header" data-tauri-drag-region>
        <h1 className="glance-brand" data-tauri-drag-region>
          Notify Notes
        </h1>
        <div className="glance-header-actions">
          <button type="button" className="btn-quiet" onClick={onOpenMain}>
            Open main
          </button>
          <WindowControls showMaximize={false} />
        </div>
      </header>

      {nextUpItem && nextUpInfo && nextUpDisplay ? (
        <button
          type="button"
          className="glance-nextup"
          onClick={() => onSelectItem(nextUpItem)}
        >
          <span
            className={`glance-nextup-time ${nextUpInfo.isOverdue ? "is-overdue" : ""}`}
          >
            {nextUpInfo.label}
          </span>
          <span className="glance-nextup-title">{nextUpDisplay.title}</span>
          {nextUpDisplay.preview && (
            <span className="glance-nextup-preview">{nextUpDisplay.preview}</span>
          )}
        </button>
      ) : (
        <div className="glance-nextup">
          <span className="glance-nextup-clear">You&apos;re clear for now.</span>
        </div>
      )}

      <form
        className="glance-capture-wrap"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <label htmlFor="glance-capture-input" className="sr-only">
          Quick note or reminder
        </label>
        <input
          ref={captureInputRef}
          id="glance-capture-input"
          type="text"
          className="timeline-capture-input"
          placeholder="Quick note or reminder"
          autoComplete="off"
          disabled={submitting}
          value={quickInput}
          onChange={(e) => setQuickInput(e.target.value)}
        />
      </form>

      {(showSearch || searchQuery.length > 0) && (
        <div
          style={{
            display: "flex",
            gap: "6px",
            padding: "0 14px 10px",
            alignItems: "center",
          }}
        >
          <label htmlFor="glance-search-input" className="sr-only">
            Search notes
          </label>
          <input
            ref={searchInputRef}
            id="glance-search-input"
            type="search"
            className="timeline-search-input"
            placeholder="Search (Ctrl+K)"
            value={searchQuery}
            onChange={(e) => onSearchChange(e.target.value)}
          />
          <button
            type="button"
            className="btn-quiet"
            onClick={() => {
              onSearchChange("");
              onCloseSearch();
            }}
          >
            Clear
          </button>
        </div>
      )}

      <main id="glance-list" className="glance-list">
        {items.length === 0 ? (
          <div className="timeline-empty">
            Nothing here yet. Type above and press Enter.
          </div>
        ) : (
          <div role="list" aria-label="Notes and reminders">
            {items.map((item) => {
              const display = getRowTitleAndPreview(item.title, item.content_md);
              const due = formatRelativeDue(item.due_at_utc, now);
              return (
                <button
                  key={item.id}
                  type="button"
                  role="listitem"
                  className="glance-row"
                  data-selected={selectedId === item.id}
                  onClick={() => onSelectItem(item)}
                >
                  <span className="glance-row-copy">
                    <span
                      className="glance-row-title"
                      data-untitled={display.isUntitled}
                    >
                      {display.title}
                    </span>
                    {display.preview && (
                      <span className="glance-row-preview">{display.preview}</span>
                    )}
                  </span>
                  {due.label && (
                    <span
                      className={`glance-row-due ${due.isOverdue ? "is-overdue" : ""}`}
                    >
                      {due.label}
                    </span>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </main>
    </div>
  );
}

