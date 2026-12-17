import { useEffect } from "react";
import { X } from "lucide-react";

interface ShortcutsModalProps {
  onClose: () => void;
}

const APP_SHORTCUTS = [
  ["Ctrl+N", "Quick Capture with natural-language dates"],
  ["Ctrl+K", "Focus global full-text search"],
  ["Ctrl+P", "Quick Open note or task"],
  ["Ctrl+Shift+P", "Command Palette"],
  ["Ctrl+/ or Ctrl+K Ctrl+S", "Open this shortcut cheat-sheet"],
  ["Esc", "Autosave and close active popup"],
];

const EDITOR_SHORTCUTS = [
  ["Shift+Alt+Down / Up", "Copy line down / up"],
  ["Alt+Up / Down", "Move line up / down"],
  ["Ctrl+Shift+K", "Delete line"],
  ["Ctrl+Enter / Ctrl+Shift+Enter", "Insert line below / above"],
  ["Ctrl+Alt+Up / Down", "Add cursor above / below (multi-cursor)"],
  ["Ctrl+D / Ctrl+Shift+L", "Select next match / all matches"],
  ["Ctrl+L", "Select current line"],
  ["Ctrl+] / Ctrl+[", "Indent / outdent line"],
  ["Ctrl+Shift+[ / ]", "Fold / unfold block"],
  ["Select + ' \" ( [ { ` * _ ~", "Surround selection with matching pair"],
];

export function ShortcutsModal({ onClose }: ShortcutsModalProps) {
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
        aria-labelledby="shortcuts-heading"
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
          <h2 id="shortcuts-heading" style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>
            Keyboard Shortcuts
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Close shortcuts"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div style={{ padding: "16px", overflowY: "auto", display: "grid", gap: "16px" }}>
          <div>
            <h3 style={{ margin: "0 0 8px", fontSize: "13px" }}>App Navigation</h3>
            <div style={{ display: "grid", gap: "6px" }}>
              {APP_SHORTCUTS.map(([keys, desc]) => (
                <div
                  key={keys}
                  style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}
                >
                  <span style={{ fontSize: "13px" }}>{desc}</span>
                  <span className="kbd">{keys}</span>
                </div>
              ))}
            </div>
          </div>

          <div>
            <h3 style={{ margin: "0 0 8px", fontSize: "13px" }}>Editor (VS Code Style)</h3>
            <div style={{ display: "grid", gap: "6px" }}>
              {EDITOR_SHORTCUTS.map(([keys, desc]) => (
                <div
                  key={keys}
                  style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}
                >
                  <span style={{ fontSize: "13px" }}>{desc}</span>
                  <span className="kbd">{keys}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

