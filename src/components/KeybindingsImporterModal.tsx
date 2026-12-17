import { useEffect, useState } from "react";
import { AlertTriangle, Check, FileCode, X } from "lucide-react";
import { api } from "../lib/api";
import type { KeybindingsImportReport, MappedKeybinding } from "../lib/types";

interface KeybindingsImporterModalProps {
  existingBindings: MappedKeybinding[];
  onSaved: (bindings: MappedKeybinding[]) => void;
  onClose: () => void;
}

export function KeybindingsImporterModal({
  existingBindings,
  onSaved,
  onClose,
}: KeybindingsImporterModalProps) {
  const [filePath, setFilePath] = useState("~/.config/Code/User/keybindings.json");
  const [rawJsonc, setRawJsonc] = useState("");
  const [report, setReport] = useState<KeybindingsImportReport | null>(() =>
    existingBindings.length > 0
      ? {
          mapped: existingBindings,
          unmapped: [],
          conflicts_count: existingBindings.filter((b) => b.has_desktop_conflict).length,
        }
      : null
  );
  const [error, setError] = useState<string | null>(null);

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

  const handleImportFile = async () => {
    setError(null);
    try {
      const expanded = filePath.trim();
      const res = await api.importVscodeKeybindingsFile(expanded);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleParseText = async () => {
    setError(null);
    try {
      const res = await api.importVscodeKeybindingsRaw(rawJsonc);
      setReport(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const toggleBinding = (idx: number) => {
    if (!report) return;
    const nextMapped = report.mapped.map((m, i) =>
      i === idx ? { ...m, enabled: !m.enabled } : m
    );
    setReport({ ...report, mapped: nextMapped });
  };

  const handleApply = async () => {
    const toSave = report?.mapped ?? [];
    await api.saveImportedKeybindings(toSave);
    onSaved(toSave);
    onClose();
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
        style={{ width: "min(100%, 720px)", maxHeight: "86vh" }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="kb-importer-heading"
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
            <FileCode size={16} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
            <h2 id="kb-importer-heading" style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>
              Import VS Code keybindings.json
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Close keybindings importer"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <div
          style={{
            padding: "16px",
            overflowY: "auto",
            overscrollBehavior: "contain",
            display: "flex",
            flexDirection: "column",
            gap: "12px",
          }}
        >
          <div style={{ display: "flex", gap: "8px" }}>
            <label htmlFor="vscode-kb-path" className="sr-only">
              Path to VS Code keybindings.json
            </label>
            <input
              id="vscode-kb-path"
              type="text"
              className="text-input"
              spellCheck={false}
              value={filePath}
              onChange={(e) => setFilePath(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              onClick={() => void handleImportFile()}
            >
              Load File
            </button>
          </div>

          <label className="field-label">
            Or paste keybindings.json content (comments &amp; trailing commas allowed)
            <textarea
              className="text-input"
              rows={5}
              spellCheck={false}
              style={{ fontFamily: "var(--font-mono)", fontSize: "12px", minHeight: "100px" }}
              placeholder='// Example:\n[{ "key": "ctrl+shift+d", "command": "editor.action.deleteLines" }]…'
              value={rawJsonc}
              onChange={(e) => setRawJsonc(e.target.value)}
            />
          </label>
          <div style={{ display: "flex", justifyContent: "flex-end" }}>
            <button
              type="button"
              className="btn"
              disabled={!rawJsonc.trim()}
              onClick={() => void handleParseText()}
            >
              Analyze Pasted JSONC
            </button>
          </div>

          {error && (
            <div
              role="alert"
              style={{
                padding: "8px 12px",
                borderRadius: "var(--radius-sm)",
                backgroundColor: "var(--color-danger-soft)",
                color: "var(--color-danger)",
                fontSize: "13px",
              }}
            >
              {error}
            </div>
          )}

          {report && (
            <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
              <div style={{ fontSize: "13px", fontWeight: 600 }}>
                Mapped: {report.mapped.length} · Unmapped: {report.unmapped.length} · Desktop
                conflicts: {report.conflicts_count}
              </div>

              {report.mapped.length > 0 && (
                <div
                  style={{
                    border: "1px solid var(--color-border)",
                    borderRadius: "var(--radius-sm)",
                    padding: "8px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "6px",
                  }}
                >
                  <div style={{ fontSize: "12px", fontWeight: 700 }}>Mapped Editor Shortcuts</div>
                  {report.mapped.map((m, idx) => (
                    <label
                      key={`${m.vscode_command}-${m.raw_key}-${idx}`}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        fontSize: "12px",
                        padding: "4px 6px",
                        borderRadius: "4px",
                        backgroundColor: m.has_desktop_conflict
                          ? "var(--color-warning-soft)"
                          : "var(--color-surface-subtle)",
                      }}
                    >
                      <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                        <input
                          type="checkbox"
                          checked={m.enabled}
                          onChange={() => toggleBinding(idx)}
                        />
                        <span>
                          <strong>{m.editor_action}</strong> ({m.vscode_command})
                        </span>
                        {m.has_desktop_conflict && (
                          <span
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "4px",
                              color: "var(--color-warning)",
                            }}
                          >
                            <AlertTriangle size={12} aria-hidden="true" />
                            {m.conflict_reason}
                          </span>
                        )}
                      </span>
                      <span className="kbd">{m.codemirror_key}</span>
                    </label>
                  ))}
                </div>
              )}

              {report.unmapped.length > 0 && (
                <div
                  style={{
                    border: "1px solid var(--color-border)",
                    borderRadius: "var(--radius-sm)",
                    padding: "8px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "4px",
                  }}
                >
                  <div style={{ fontSize: "12px", fontWeight: 700 }}>
                    Unmapped Report ({report.unmapped.length})
                  </div>
                  {report.unmapped.map((u, idx) => (
                    <div
                      key={`${u.vscode_command}-${idx}`}
                      style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}
                    >
                      <span className="kbd">{u.raw_key}</span> <code>{u.vscode_command}</code> —{" "}
                      {u.reason}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "flex-end", gap: "8px" }}>
            <button type="button" className="btn" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => void handleApply()}
            >
              <Check size={14} aria-hidden="true" />
              <span>Apply Shortcuts</span>
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

