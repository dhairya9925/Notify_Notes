import { useCallback, useEffect, useState } from "react";
import {
  Cloud,
  Download,
  FolderOpen,
  HardDrive,
  Lock,
  RefreshCw,
  ShieldCheck,
  Upload,
  X,
} from "lucide-react";
import { api } from "../lib/api";
import { formatShortDateTime } from "../lib/dates";
import type { BackupStatusInfo, RemoteBackupEntry } from "../lib/types";

interface BackupModalProps {
  onRestored: (message: string) => void;
  onClose: () => void;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupModal({ onRestored, onClose }: BackupModalProps) {
  const [status, setStatus] = useState<BackupStatusInfo | null>(null);
  const [backups, setBackups] = useState<RemoteBackupEntry[]>([]);
  const [passphrase, setPassphrase] = useState("");
  const [encryptionEnabled, setEncryptionEnabled] = useState(true);
  const [oauthJsonPath, setOauthJsonPath] = useState("");
  const [exportPath, setExportPath] = useState("");
  const [importPath, setImportPath] = useState("");
  const [busyMessage, setBusyMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const loadBackupInfo = useCallback(async () => {
    try {
      const st = await api.getBackupStatus();
      setStatus(st);
      setEncryptionEnabled(st.encryption_enabled);
      if (st.drive_connected) {
        const list = await api.listRemoteBackups();
        setBackups(list);
      } else {
        setBackups([]);
      }
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void loadBackupInfo();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [loadBackupInfo, onClose]);

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusyMessage(label);
    setErrorMessage(null);
    try {
      await fn();
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyMessage(null);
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
        style={{ width: "min(100%, 700px)", maxHeight: "86vh" }}
        role="dialog"
        aria-modal="true"
        aria-labelledby="backup-heading"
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
            <Cloud size={17} aria-hidden="true" style={{ color: "var(--color-primary)" }} />
            <h2 id="backup-heading" style={{ margin: 0, fontSize: "15px", fontWeight: 700 }}>
              Backup, Restore &amp; Export
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-icon"
            aria-label="Close backup dialog"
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
            gap: "16px",
          }}
        >
          {/* Health banner */}
          <div
            style={{
              padding: "10px 12px",
              borderRadius: "var(--radius-sm)",
              backgroundColor: status?.last_backup_error
                ? "var(--color-danger-soft)"
                : "var(--color-surface-subtle)",
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              gap: "12px",
            }}
          >
            <div>
              <div style={{ fontWeight: 600, fontSize: "13px" }}>
                {status?.last_backup_status ?? "Loading backup status…"}
              </div>
              <div style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
                {status?.last_backup_at_utc
                  ? `Last backup: ${formatShortDateTime(status.last_backup_at_utc)} · Folder: "${status.folder_name}"`
                  : `Drive folder: "${status?.folder_name ?? "Notes App Backups"}"`}
              </div>
              {status?.last_backup_error && (
                <div style={{ fontSize: "12px", color: "var(--color-danger)", marginTop: "4px" }}>
                  {status.last_backup_error}
                </div>
              )}
            </div>

            {status?.drive_connected && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(busyMessage)}
                onClick={() =>
                  void runAction("Uploading encrypted snapshot…", async () => {
                    await api.backupNow();
                    await loadBackupInfo();
                  })
                }
              >
                <Upload size={14} aria-hidden="true" />
                <span>Back Up Now</span>
              </button>
            )}
          </div>

          {busyMessage && (
            <div aria-live="polite" style={{ fontSize: "13px", color: "var(--color-primary)" }}>
              {busyMessage}
            </div>
          )}

          {errorMessage && (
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
              {errorMessage}
            </div>
          )}

          {/* Passphrase Encryption */}
          <div
            style={{
              padding: "12px",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700 }}>
              <Lock size={14} aria-hidden="true" />
              <span>Passphrase Encryption (AES-256-GCM)</span>
            </div>
            <p style={{ margin: 0, fontSize: "12px", color: "var(--color-fg-muted)" }}>
              Stored in GNOME Keyring. On by default — a lost passphrase cannot be recovered.
            </p>
            <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px" }}>
              <input
                type="checkbox"
                checked={encryptionEnabled}
                onChange={(e) => setEncryptionEnabled(e.target.checked)}
              />
              <span>Encrypt backups before uploading</span>
            </label>
            <div style={{ display: "flex", gap: "8px" }}>
              <label htmlFor="backup-passphrase-input" className="sr-only">
                Backup encryption passphrase
              </label>
              <input
                id="backup-passphrase-input"
                type="password"
                className="text-input"
                autoComplete="new-password"
                placeholder={
                  status?.has_passphrase
                    ? "Passphrase saved in keyring (enter new to change)…"
                    : "Enter backup passphrase…"
                }
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={Boolean(busyMessage)}
                onClick={() =>
                  void runAction("Saving encryption settings…", async () => {
                    const next = await api.setBackupEncryption(
                      encryptionEnabled,
                      passphrase || null
                    );
                    setStatus(next);
                    setPassphrase("");
                  })
                }
              >
                <ShieldCheck size={14} aria-hidden="true" />
                <span>Save Key</span>
              </button>
            </div>
          </div>

          {/* Google Drive OAuth */}
          <div
            style={{
              padding: "12px",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <span style={{ fontWeight: 700 }}>Google Drive (drive.file scope)</span>
              <span className="badge">
                {status?.drive_connected ? "Connected" : "Not connected"}
              </span>
            </div>

            <div style={{ display: "flex", gap: "8px" }}>
              <label htmlFor="oauth-json-path" className="sr-only">
                Path to Google OAuth Desktop client JSON
              </label>
              <input
                id="oauth-json-path"
                type="text"
                className="text-input"
                spellCheck={false}
                placeholder="/home/user/Downloads/client_secret_xxx.json…"
                value={oauthJsonPath}
                onChange={(e) => setOauthJsonPath(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={!oauthJsonPath.trim() || Boolean(busyMessage)}
                onClick={() =>
                  void runAction("Importing OAuth client into keyring…", async () => {
                    const st = await api.importGoogleOAuthClient(oauthJsonPath.trim());
                    setStatus(st);
                  })
                }
              >
                Import JSON
              </button>
            </div>

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
              {!status?.drive_connected ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!status?.has_oauth_client || Boolean(busyMessage)}
                  onClick={() =>
                    void runAction("Waiting for Google sign-in in browser…", async () => {
                      await api.startGoogleDriveAuth();
                      await loadBackupInfo();
                    })
                  }
                >
                  Sign In with Google
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="btn"
                    disabled={Boolean(busyMessage)}
                    onClick={() =>
                      void runAction("Refreshing Drive snapshots…", loadBackupInfo)
                    }
                  >
                    <RefreshCw size={14} aria-hidden="true" />
                    <span>Refresh List</span>
                  </button>
                  <button
                    type="button"
                    className="btn btn-danger"
                    disabled={Boolean(busyMessage)}
                    onClick={() =>
                      void runAction("Disconnecting Google Drive…", async () => {
                        await api.disconnectGoogleDrive();
                        await loadBackupInfo();
                      })
                    }
                  >
                    Disconnect
                  </button>
                </>
              )}
            </div>

            <details style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
              <summary style={{ cursor: "pointer" }}>
                One-time Google Cloud OAuth setup (Production mode)
              </summary>
              <ol style={{ margin: "6px 0 0", paddingLeft: "18px", lineHeight: 1.5 }}>
                <li>Create a Google Cloud project and enable Google Drive API.</li>
                <li>Configure OAuth consent screen (External) and add scope <code>drive.file</code>.</li>
                <li>Publish app to Production (avoids 7-day Testing token expiry).</li>
                <li>Create Desktop App OAuth client ID, download JSON, and import it above.</li>
              </ol>
            </details>
          </div>

          {/* Remote Restore List */}
          {status?.drive_connected && (
            <div
              style={{
                padding: "12px",
                borderRadius: "var(--radius-md)",
                border: "1px solid var(--color-border)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ fontWeight: 700 }}>
                Restore from &ldquo;{status.folder_name}&rdquo; ({backups.length})
              </div>
              {backups.length === 0 ? (
                <div style={{ fontSize: "12px", color: "var(--color-fg-muted)" }}>
                  No backups uploaded yet. Click Back Up Now above.
                </div>
              ) : (
                <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                  {backups.map((b) => (
                    <div
                      key={b.id}
                      style={{
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: "8px",
                        padding: "8px",
                        borderRadius: "var(--radius-sm)",
                        backgroundColor: "var(--color-surface-subtle)",
                        fontSize: "12px",
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontWeight: 600 }}>{b.name}</div>
                        <div style={{ color: "var(--color-fg-muted)" }}>
                          {formatShortDateTime(b.created_at_utc)} · {formatBytes(b.size_bytes)} ·{" "}
                          {b.encrypted ? "AES-256-GCM" : "Unencrypted"}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        disabled={Boolean(busyMessage)}
                        onClick={() =>
                          void runAction(
                            "Verifying checksum & creating safety snapshot…",
                            async () => {
                              const res = await api.restoreRemoteBackup(
                                b.id,
                                passphrase || null
                              );
                              onRestored(
                                `Restored ${res.restored_items} notes & ${res.restored_reminders} reminders`
                              );
                              onClose();
                            }
                          )
                        }
                      >
                        Restore
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}

          {/* Open Markdown + JSON Export / Import */}
          <div
            style={{
              padding: "12px",
              borderRadius: "var(--radius-md)",
              border: "1px solid var(--color-border)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "6px", fontWeight: 700 }}>
              <HardDrive size={14} aria-hidden="true" />
              <span>Local Open Export &amp; Import (Markdown + JSON)</span>
            </div>

            <div style={{ display: "flex", gap: "8px" }}>
              <label htmlFor="export-dest-input" className="sr-only">
                Destination folder or archive file path for export
              </label>
              <input
                id="export-dest-input"
                type="text"
                className="text-input"
                spellCheck={false}
                placeholder="/home/user/NotifyNotesExport or /home/user/backup.nnbk…"
                value={exportPath}
                onChange={(e) => setExportPath(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={!exportPath.trim() || Boolean(busyMessage)}
                onClick={() =>
                  void runAction("Exporting notes to folder…", async () => {
                    const count = exportPath.trim().endsWith(".nnbk")
                      ? await api.exportArchive(
                          exportPath.trim(),
                          passphrase || null,
                          encryptionEnabled && Boolean(passphrase)
                        )
                      : await api.exportToFolder(exportPath.trim());
                    onRestored(`Exported ${count} items to ${exportPath.trim()}`);
                  })
                }
              >
                <FolderOpen size={14} aria-hidden="true" />
                <span>Export</span>
              </button>
            </div>

            <div style={{ display: "flex", gap: "8px" }}>
              <label htmlFor="import-src-input" className="sr-only">
                Source folder or archive file path for import
              </label>
              <input
                id="import-src-input"
                type="text"
                className="text-input"
                spellCheck={false}
                placeholder="/home/user/NotifyNotesExport or /home/user/backup.nnbk…"
                value={importPath}
                onChange={(e) => setImportPath(e.target.value)}
              />
              <button
                type="button"
                className="btn"
                disabled={!importPath.trim() || Boolean(busyMessage)}
                onClick={() =>
                  void runAction("Importing & taking safety snapshot…", async () => {
                    const res = importPath.trim().endsWith(".nnbk")
                      ? await api.importArchive(importPath.trim(), passphrase || null)
                      : await api.importFromFolder(importPath.trim());
                    onRestored(`Imported ${res.restored_items} items (safety snapshot saved)`);
                    onClose();
                  })
                }
              >
                <Download size={14} aria-hidden="true" />
                <span>Import</span>
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}

