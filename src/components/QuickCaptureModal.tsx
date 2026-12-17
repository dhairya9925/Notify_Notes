import { useEffect, useState } from "react";
import { Sparkles, X } from "lucide-react";
import { api } from "../lib/api";
import type { Item, QuickCaptureResult } from "../lib/types";

interface QuickCaptureModalProps {
  timezone: string;
  onCreated: (item: Item) => void;
  onClose: () => void;
}

export function QuickCaptureModal({
  timezone,
  onCreated,
  onClose,
}: QuickCaptureModalProps) {
  const [input, setInput] = useState("");
  const [preview, setPreview] = useState<QuickCaptureResult | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      if (!input.trim()) {
        setPreview(null);
        return;
      }
      try {
        const res = await api.previewQuickCapture(input, timezone);
        setPreview(res);
      } catch {
        // ignore transient errors
      }
    }, 80);
    return () => window.clearTimeout(timer);
  }, [input, timezone]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!input.trim() || submitting) return;
    setSubmitting(true);
    try {
      const created = await api.createFromQuickCapture(input, timezone);
      onCreated(created);
      onClose();
    } finally {
      setSubmitting(false);
    }
  };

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
        aria-labelledby="quick-capture-heading"
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            padding: "12px 16px",
            borderBottom: "1px solid var(--color-border)",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <Sparkles size={16} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
            <h2 id="quick-capture-heading" style={{ margin: 0, fontSize: "14px", fontWeight: 700 }}>
              Quick Capture
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Close quick capture"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} style={{ padding: "16px" }}>
          <label htmlFor="quick-capture-input" className="sr-only">
            Task or note in plain English
          </label>
          <input
            id="quick-capture-input"
            name="quick_capture"
            type="text"
            autoFocus
            autoComplete="off"
            className="text-input"
            style={{ fontSize: "15px", padding: "10px 12px" }}
            placeholder='e.g. "Pay rent tomorrow 6pm #finance" or "Call dentist in 2 hours"…'
            value={input}
            onChange={(e) => setInput(e.target.value)}
          />

          <div
            aria-live="polite"
            style={{
              marginTop: "10px",
              padding: "8px 10px",
              borderRadius: "var(--radius-sm)",
              backgroundColor: "var(--color-surface-subtle)",
              fontSize: "13px",
              color: preview?.is_ambiguous ? "var(--color-warning)" : "var(--color-fg-muted)",
            }}
          >
            {preview ? (
              <div>
                <strong style={{ color: "var(--color-fg)" }}>{preview.title}</strong>
                <div>{preview.preview_summary}</div>
              </div>
            ) : (
              "Type a task and optional date/time (tomorrow 6pm, in 2 hours, every Sunday 5pm)…"
            )}
          </div>

          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginTop: "14px",
            }}
          >
            <span style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
              Press <span className="kbd">Enter</span> to save · <span className="kbd">Esc</span> to cancel
            </span>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!input.trim() || submitting}
            >
              {submitting ? "Saving…" : "Save Task"}
            </button>
          </div>
        </form>
      </section>
    </div>
  );
}

