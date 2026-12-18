import { useEffect, useRef, useState } from "react";
import { Excalidraw, exportToBlob, exportToSvg } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { Check, Download, FileImage, FileText, X } from "lucide-react";
import { api } from "../lib/api";
import {
  base64ToUtf8,
  blobToDataUrl,
  bytesToBase64,
  maybeCompressDataUrl,
  utf8ToBase64,
} from "../lib/noteMedia";
import type { DrawingBlob } from "../lib/types";

interface ExcalidrawWhiteboardProps {
  itemId: string;
  itemTitle: string;
  drawingId: string | null;
  onSaved: (savedDrawingId: string, updatedBlobs: DrawingBlob[]) => void;
  onClose: () => void;
}

interface StoredScene {
  elements: unknown[];
  appState?: Record<string, unknown>;
  fileIds?: string[];
}

function isDarkThemeActive(): boolean {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark") return true;
  if (explicit === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

/**
 * Inline Excalidraw composer modal: creates a new drawing snippet or edits an
 * existing inline `notify-blob://draw-<uuid>` inside the note flow.
 */
export function ExcalidrawWhiteboard({
  itemId,
  itemTitle,
  drawingId,
  onSaved,
  onClose,
}: ExcalidrawWhiteboardProps) {
  const [initialData, setInitialData] = useState<{
    elements: unknown[];
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  } | null>(null);
  const [compressOnImport, setCompressOnImport] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusLabel, setStatusLabel] = useState(
    drawingId ? "Loading drawing…" : "Draw anything — click Insert to place in note"
  );

  const latestSceneRef = useRef<{
    elements: readonly unknown[];
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  } | null>(null);
  const savedBlobIdsRef = useRef<Set<string>>(new Set());

  // Stop Escape at modal level so cancelling drawing doesn't close the note popup.
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [onClose]);

  useEffect(() => {
    let active = true;
    savedBlobIdsRef.current = new Set();
    setInitialData(null);

    void (async () => {
      try {
        const blobs = await api.listDrawingBlobs(itemId);
        if (!active) return;

        const files: Record<string, unknown> = {};
        let sceneBlob: DrawingBlob | undefined;

        for (const b of blobs) {
          savedBlobIdsRef.current.add(b.blob_id);
          if (drawingId && b.blob_id === `${drawingId}.excalidraw`) {
            sceneBlob = b;
          } else if (!b.blob_id.endsWith(".excalidraw") && b.mime_type.startsWith("image/")) {
            files[b.blob_id] = {
              id: b.blob_id,
              mimeType: b.mime_type,
              dataURL: blobToDataUrl(b),
              created: Date.now(),
            };
          }
        }

        let elements: unknown[] = [];
        let appState: Record<string, unknown> = {};
        if (sceneBlob) {
          const parsed = JSON.parse(base64ToUtf8(sceneBlob.data_b64)) as StoredScene;
          elements = parsed.elements ?? [];
          appState = parsed.appState ?? {};
        }

        const loaded = {
          elements,
          appState: {
            ...appState,
            theme: isDarkThemeActive() ? "dark" : "light",
          },
          files,
        };
        latestSceneRef.current = loaded;
        setInitialData(loaded);
        setStatusLabel(
          drawingId
            ? "Editing inline drawing"
            : "Sketch your diagram — click Insert into Note when done"
        );
      } catch (err) {
        if (active) {
          const empty = {
            elements: [],
            appState: { theme: isDarkThemeActive() ? "dark" : "light" },
            files: {},
          };
          latestSceneRef.current = empty;
          setInitialData(empty);
          setStatusLabel(err instanceof Error ? err.message : "Failed loading drawing");
        }
      }
    })();

    return () => {
      active = false;
    };
  }, [itemId, drawingId]);

  const handleSaveAndInsert = async () => {
    const snap = latestSceneRef.current;
    if (!snap || snap.elements.length === 0) {
      setStatusLabel("Draw at least one stroke or shape before inserting.");
      return;
    }

    setSaving(true);
    setStatusLabel("Saving inline drawing…");
    try {
      const targetId = drawingId ?? `draw-${crypto.randomUUID()}`;

      // Persist any image files pasted inside this Excalidraw canvas into drawing_blobs.
      for (const [fileId, rawFile] of Object.entries(snap.files)) {
        if (savedBlobIdsRef.current.has(fileId)) continue;
        const fileObj = rawFile as { mimeType?: string; dataURL?: string };
        if (!fileObj?.dataURL || !fileObj?.mimeType) continue;

        const processed = await maybeCompressDataUrl(
          fileObj.dataURL,
          fileObj.mimeType,
          compressOnImport
        );
        const commaIdx = processed.dataUrl.indexOf(",");
        if (commaIdx < 0) continue;
        const b64 = processed.dataUrl.slice(commaIdx + 1);
        await api.saveDrawingBlob({
          blob_id: fileId,
          item_id: itemId,
          mime_type: processed.mimeType,
          data_b64: b64,
          byte_size: Math.ceil((b64.length * 3) / 4),
        });
        savedBlobIdsRef.current.add(fileId);
      }

      // Render crisp SVG (pure vector) or PNG (when sketch embeds raster images) for inline <img> display.
      const hasEmbeddedImages = snap.elements.some(
        (el) => (el as { type?: string }).type === "image"
      );
      if (hasEmbeddedImages) {
        const pngBlob = await exportToBlob({
          elements: snap.elements as Parameters<typeof exportToBlob>[0]["elements"],
          appState: {
            ...snap.appState,
            exportBackground: true,
          } as Parameters<typeof exportToBlob>[0]["appState"],
          files: snap.files as Parameters<typeof exportToBlob>[0]["files"],
          mimeType: "image/png",
        });
        const pngBytes = new Uint8Array(await pngBlob.arrayBuffer());
        const pngB64 = bytesToBase64(pngBytes);
        await api.saveDrawingBlob({
          blob_id: targetId,
          item_id: itemId,
          mime_type: "image/png",
          data_b64: pngB64,
          byte_size: pngBytes.byteLength,
        });
      } else {
        const svgEl = await exportToSvg({
          elements: snap.elements as Parameters<typeof exportToSvg>[0]["elements"],
          appState: {
            ...snap.appState,
            exportBackground: true,
          } as Parameters<typeof exportToSvg>[0]["appState"],
          files: snap.files as Parameters<typeof exportToSvg>[0]["files"],
        });
        const svgB64 = utf8ToBase64(svgEl.outerHTML);
        await api.saveDrawingBlob({
          blob_id: targetId,
          item_id: itemId,
          mime_type: "image/svg+xml",
          data_b64: svgB64,
          byte_size: Math.ceil((svgB64.length * 3) / 4),
        });
      }

      // Save editable Excalidraw scene JSON so clicking "Edit drawing" reopens all strokes cleanly.
      const compactScene = JSON.stringify({
        elements: snap.elements,
        appState: {
          viewBackgroundColor: snap.appState.viewBackgroundColor,
          gridSize: snap.appState.gridSize,
        },
        fileIds: Object.keys(snap.files),
      });
      const sceneB64 = utf8ToBase64(compactScene);
      await api.saveDrawingBlob({
        blob_id: `${targetId}.excalidraw`,
        item_id: itemId,
        mime_type: "application/json",
        data_b64: sceneB64,
        byte_size: Math.ceil((sceneB64.length * 3) / 4),
      });

      const updatedBlobs = await api.listDrawingBlobs(itemId);
      onSaved(targetId, updatedBlobs);
    } catch (err) {
      setStatusLabel(err instanceof Error ? err.message : "Failed saving drawing");
      setSaving(false);
    }
  };

  const handleExportSvg = async () => {
    const snap = latestSceneRef.current;
    if (!snap) return;
    const svgEl = await exportToSvg({
      elements: snap.elements as Parameters<typeof exportToSvg>[0]["elements"],
      appState: snap.appState as Parameters<typeof exportToSvg>[0]["appState"],
      files: snap.files as Parameters<typeof exportToSvg>[0]["files"],
    });
    const blob = new Blob([svgEl.outerHTML], { type: "image/svg+xml;charset=utf-8" });
    triggerDownload(blob, `${itemTitle || "drawing"}.svg`);
  };

  const handleExportPng = async () => {
    const snap = latestSceneRef.current;
    if (!snap) return;
    const blob = await exportToBlob({
      elements: snap.elements as Parameters<typeof exportToBlob>[0]["elements"],
      appState: snap.appState as Parameters<typeof exportToBlob>[0]["appState"],
      files: snap.files as Parameters<typeof exportToBlob>[0]["files"],
      mimeType: "image/png",
    });
    triggerDownload(blob, `${itemTitle || "drawing"}.png`);
  };

  const handleExportPdf = async () => {
    const snap = latestSceneRef.current;
    if (!snap) return;
    const svgEl = await exportToSvg({
      elements: snap.elements as Parameters<typeof exportToSvg>[0]["elements"],
      appState: snap.appState as Parameters<typeof exportToSvg>[0]["appState"],
      files: snap.files as Parameters<typeof exportToSvg>[0]["files"],
    });
    const printWin = window.open("", "_blank", "noopener,noreferrer");
    if (!printWin) return;
    printWin.document.write(
      `<!doctype html><html><head><title>${itemTitle}</title><style>body{margin:0;display:flex;justify-content:center;align-items:center;min-height:100vh}svg{max-width:100%;height:auto}</style></head><body>${svgEl.outerHTML}</body></html>`
    );
    printWin.document.close();
    printWin.focus();
    printWin.print();
  };

  return (
    <div
      className="modal-backdrop"
      style={{ paddingTop: "5vh", zIndex: 70 }}
      role="presentation"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="drawing-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label={drawingId ? "Edit inline drawing" : "Draw inline sketch"}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            flexWrap: "wrap",
            gap: "8px",
            padding: "8px 12px",
            borderBottom: "1px solid var(--color-border)",
            backgroundColor: "var(--color-surface-subtle)",
            fontSize: "12px",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
            <strong style={{ fontSize: "13px" }}>
              {drawingId ? "Edit Inline Drawing" : "Draw & Insert into Note"}
            </strong>
            <span aria-live="polite" style={{ color: "var(--color-fg-muted)" }}>
              {statusLabel}
            </span>
          </div>

          <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
            <label style={{ display: "flex", alignItems: "center", gap: "4px", marginRight: "4px" }}>
              <input
                type="checkbox"
                checked={compressOnImport}
                onChange={(e) => setCompressOnImport(e.target.checked)}
              />
              <span>Compress images</span>
            </label>

            <button
              type="button"
              className="btn"
              style={{ minHeight: "28px", padding: "2px 8px", fontSize: "12px" }}
              onClick={() => void handleExportSvg()}
            >
              <Download size={12} aria-hidden="true" />
              <span>SVG</span>
            </button>
            <button
              type="button"
              className="btn"
              style={{ minHeight: "28px", padding: "2px 8px", fontSize: "12px" }}
              onClick={() => void handleExportPng()}
            >
              <FileImage size={12} aria-hidden="true" />
              <span>PNG</span>
            </button>
            <button
              type="button"
              className="btn"
              style={{ minHeight: "28px", padding: "2px 8px", fontSize: "12px" }}
              onClick={() => void handleExportPdf()}
            >
              <FileText size={12} aria-hidden="true" />
              <span>PDF</span>
            </button>

            <button
              type="button"
              className="btn"
              style={{ minHeight: "28px", padding: "4px 10px", fontSize: "12px" }}
              onClick={onClose}
            >
              <X size={13} aria-hidden="true" />
              <span>Cancel</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving}
              style={{ minHeight: "28px", padding: "4px 12px", fontSize: "12px" }}
              onClick={() => void handleSaveAndInsert()}
            >
              <Check size={13} aria-hidden="true" />
              <span>{saving ? "Saving…" : drawingId ? "Save Drawing" : "Insert into Note"}</span>
            </button>
          </div>
        </div>

        <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
          {initialData && (
            <Excalidraw
              initialData={initialData as Parameters<typeof Excalidraw>[0]["initialData"]}
              onChange={(elements, appState, files) => {
                latestSceneRef.current = {
                  elements,
                  appState: appState as unknown as Record<string, unknown>,
                  files: files as unknown as Record<string, unknown>,
                };
              }}
            />
          )}
        </div>
      </section>
    </div>
  );
}
