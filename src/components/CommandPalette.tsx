import { useEffect, useMemo, useState } from "react";
import type { Item } from "../lib/types";

export interface PaletteAction {
  id: string;
  label: string;
  shortcut?: string;
  run: () => void;
}

interface CommandPaletteProps {
  mode: "commands" | "quick-open";
  items: Item[];
  actions: PaletteAction[];
  onSelectItem: (item: Item) => void;
  onClose: () => void;
}

export function CommandPalette({
  mode,
  items,
  actions,
  onSelectItem,
  onClose,
}: CommandPaletteProps) {
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (mode === "commands") {
      return actions.filter((a) => a.label.toLowerCase().includes(q));
    }
    return items
      .filter((i) => !i.deleted_at_utc)
      .filter(
        (i) =>
          i.title.toLowerCase().includes(q) ||
          i.tags.some((t) => t.toLowerCase().includes(q))
      )
      .slice(0, 30);
  }, [actions, items, mode, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, mode]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      } else if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIndex((i) => Math.min(filtered.length - 1, i + 1));
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIndex((i) => Math.max(0, i - 1));
      } else if (e.key === "Enter" && filtered[activeIndex]) {
        e.preventDefault();
        if (mode === "commands") {
          (filtered[activeIndex] as PaletteAction).run();
        } else {
          onSelectItem(filtered[activeIndex] as Item);
        }
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [activeIndex, filtered, mode, onClose, onSelectItem]);

  return (
    <div
      className="modal-backdrop"
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={mode === "commands" ? "Command Palette" : "Quick Open"}
      >
        <div className="palette-search-row">
          <label htmlFor="palette-input" className="sr-only">
            {mode === "commands" ? "Filter commands" : "Filter notes and tasks"}
          </label>
          <input
            id="palette-input"
            type="text"
            autoFocus
            autoComplete="off"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              mode === "commands" ? "Type a command…" : "Jump to note or task…"
            }
          />
          <button
            type="button"
            className="btn-quiet"
            aria-label="Close palette"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div style={{ overflowY: "auto", padding: "6px", maxHeight: "340px" }}>
          {filtered.length === 0 ? (
            <div style={{ padding: "20px", textAlign: "center", color: "var(--muted)" }}>
              No matches found.
            </div>
          ) : mode === "commands" ? (
            (filtered as PaletteAction[]).map((act, idx) => (
              <button
                key={act.id}
                type="button"
                className="timeline-nav-btn"
                aria-current={idx === activeIndex ? "true" : undefined}
                onClick={() => {
                  act.run();
                  onClose();
                }}
              >
                <span>{act.label}</span>
                {act.shortcut && <span className="kbd">{act.shortcut}</span>}
              </button>
            ))
          ) : (
            (filtered as Item[]).map((it, idx) => (
              <button
                key={it.id}
                type="button"
                className="timeline-nav-btn"
                aria-current={idx === activeIndex ? "true" : undefined}
                onClick={() => {
                  onSelectItem(it);
                  onClose();
                }}
              >
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                  {it.title || "Untitled"}
                </span>
                {it.tags.length > 0 && (
                  <span style={{ fontSize: "12px", color: "var(--dim)" }}>#{it.tags[0]}</span>
                )}
              </button>
            ))
          )}
        </div>
      </section>
    </div>
  );
}

