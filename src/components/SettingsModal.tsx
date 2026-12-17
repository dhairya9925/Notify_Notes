import { useEffect, useState } from "react";
import { Keyboard, X } from "lucide-react";
import { api } from "../lib/api";
import type { AppSettings, DaemonStatus } from "../lib/types";

interface SettingsModalProps {
  settings: AppSettings;
  onSaved: (next: AppSettings, message: string) => void;
  onOpenKeybindingsImporter: () => void;
  onClose: () => void;
}

export function SettingsModal({
  settings,
  onSaved,
  onOpenKeybindingsImporter,
  onClose,
}: SettingsModalProps) {
  const [draft, setDraft] = useState<AppSettings>(settings);
  const [status, setStatus] = useState<DaemonStatus | null>(null);
  const [shortcutFeedback, setShortcutFeedback] = useState<string | null>(null);
  const [sttKeyInput, setSttKeyInput] = useState("");
  const [hasSttKey, setHasSttKey] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    void api.daemonStatus().then(setStatus).catch(() => {});
    void api.hasSttApiKey().then(setHasSttKey).catch(() => {});
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      if (sttKeyInput.trim()) {
        await api.setSttApiKey(sttKeyInput.trim());
      }
      const msg = await api.saveSettings(draft);
      onSaved(draft, msg);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleRegisterShortcut = async () => {
    setShortcutFeedback("Registering shortcut…");
    try {
      const rep = await api.registerGlobalShortcut(draft.global_shortcut);
      setShortcutFeedback(`${rep.method}: ${rep.detail}`);
    } catch (err) {
      setShortcutFeedback(err instanceof Error ? err.message : String(err));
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
        aria-labelledby="settings-heading"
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
          <h2 id="settings-heading" style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>
            Settings
          </h2>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Close settings"
            onClick={onClose}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </div>

        <form
          onSubmit={(e) => void handleSave(e)}
          style={{
            padding: "16px",
            overflowY: "auto",
            display: "flex",
            flexDirection: "column",
            gap: "14px",
          }}
        >
          <label className="field-label">
            Appearance
            <select
              className="select-input"
              value={draft.theme}
              onChange={(e) =>
                setDraft({ ...draft, theme: e.target.value as AppSettings["theme"] })
              }
            >
              <option value="system">Follow GNOME System Theme</option>
              <option value="light">Light</option>
              <option value="dark">Dark</option>
            </select>
          </label>

          <label className="field-label">
            Default Timezone (IANA)
            <input
              type="text"
              className="text-input"
              spellCheck={false}
              value={draft.default_timezone}
              onChange={(e) => setDraft({ ...draft, default_timezone: e.target.value })}
            />
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <input
              type="checkbox"
              checked={draft.compact_mode}
              onChange={(e) => setDraft({ ...draft, compact_mode: e.target.checked })}
            />
            <span>Compact list density (36px rows)</span>
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <input
              type="checkbox"
              checked={draft.autostart_daemon}
              onChange={(e) => setDraft({ ...draft, autostart_daemon: e.target.checked })}
            />
            <span>Start background reminder service on Fedora login (systemd --user)</span>
          </label>

          <label style={{ display: "flex", alignItems: "center", gap: "8px" }}>
            <input
              type="checkbox"
              checked={draft.keep_warm_on_close}
              onChange={(e) => setDraft({ ...draft, keep_warm_on_close: e.target.checked })}
            />
            <span>Keep UI window warm in memory on close (instant reopen, uses ~100+ MB)</span>
          </label>

          <div
            style={{
              padding: "10px",
              borderRadius: "var(--radius-sm)",
              backgroundColor: "var(--color-surface-subtle)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <label className="field-label">
              Global Toggle Shortcut (GNOME Portal / Custom Keybinding)
              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  type="text"
                  className="text-input"
                  spellCheck={false}
                  value={draft.global_shortcut}
                  onChange={(e) => setDraft({ ...draft, global_shortcut: e.target.value })}
                />
                <button
                  type="button"
                  className="btn"
                  onClick={() => void handleRegisterShortcut()}
                >
                  <Keyboard size={14} aria-hidden="true" />
                  <span>Register</span>
                </button>
              </div>
            </label>
            {shortcutFeedback && (
              <div style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
                {shortcutFeedback}
              </div>
            )}
          </div>

          {/* Optional Online Voice Typing (off by default) */}
          <div
            style={{
              padding: "10px",
              borderRadius: "var(--radius-sm)",
              border: "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={draft.voice_enabled}
                onChange={(e) => setDraft({ ...draft, voice_enabled: e.target.checked })}
              />
              <span>Enable online voice typing (off by default)</span>
            </label>
            <p style={{ margin: 0, fontSize: "12px", color: "var(--color-fg-muted)" }}>
              Silence-trimmed audio is sent to your OpenAI-compatible{" "}
              <code>/v1/audio/transcriptions</code> endpoint when you stop speaking (1–3 s chunked
              delay). API key is stored in GNOME Keyring.
            </p>
            {draft.voice_enabled && (
              <div style={{ display: "grid", gap: "8px" }}>
                <label className="field-label">
                  Transcription Endpoint URL
                  <input
                    type="url"
                    className="text-input"
                    spellCheck={false}
                    value={draft.voice_endpoint_url}
                    onChange={(e) =>
                      setDraft({ ...draft, voice_endpoint_url: e.target.value })
                    }
                  />
                </label>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                  <label className="field-label">
                    Model
                    <input
                      type="text"
                      className="text-input"
                      spellCheck={false}
                      value={draft.voice_model}
                      onChange={(e) => setDraft({ ...draft, voice_model: e.target.value })}
                    />
                  </label>
                  <label className="field-label">
                    Language (optional ISO code)
                    <input
                      type="text"
                      className="text-input"
                      spellCheck={false}
                      placeholder="auto or en…"
                      value={draft.voice_language}
                      onChange={(e) => setDraft({ ...draft, voice_language: e.target.value })}
                    />
                  </label>
                </div>
                <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                  <label className="field-label">
                    Dictation Mode
                    <select
                      className="select-input"
                      value={draft.voice_mode}
                      onChange={(e) =>
                        setDraft({
                          ...draft,
                          voice_mode: e.target.value as AppSettings["voice_mode"],
                        })
                      }
                    >
                      <option value="toggle">Toggle (press to start/stop)</option>
                      <option value="push_to_talk">Push-to-talk (hold button)</option>
                    </select>
                  </label>
                  <label className="field-label">
                    API Key (GNOME Keyring)
                    <input
                      type="password"
                      className="text-input"
                      autoComplete="off"
                      placeholder={hasSttKey ? "Saved in keyring (enter to update)…" : "sk-…"}
                      value={sttKeyInput}
                      onChange={(e) => setSttKeyInput(e.target.value)}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          {status && (
            <div
              style={{
                fontSize: "12px",
                color: "var(--color-fg-muted)",
                borderTop: "1px solid var(--color-border)",
                paddingTop: "10px",
              }}
            >
              Daemon v{status.version} (PID {status.pid}) · Active items: {status.active_items_count} ·
              Trash: {status.trash_count}
            </div>
          )}

          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <button
              type="button"
              className="btn"
              onClick={() => {
                onClose();
                onOpenKeybindingsImporter();
              }}
            >
              <Keyboard size={14} aria-hidden="true" />
              <span>Import VS Code keybindings.json…</span>
            </button>

            <div style={{ display: "flex", gap: "8px" }}>
              <button type="button" className="btn" onClick={onClose}>
                Cancel
              </button>
              <button type="submit" className="btn btn-primary" disabled={saving}>
                {saving ? "Saving…" : "Save Settings"}
              </button>
            </div>
          </div>
        </form>
      </section>
    </div>
  );
}

