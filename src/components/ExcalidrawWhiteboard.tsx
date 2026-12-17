import { useCallback, useEffect, useRef, useState } from "react";
import { Excalidraw, exportToBlob, exportToSvg } from "@excalidraw/excalidraw";
import "@excalidraw/excalidraw/index.css";
import { Download, FileImage, FileText, Trash2 } from "lucide-react";
import { api } from "../lib/api";

interface ExcalidrawWhiteboardProps {
  itemId: string;
  itemTitle: string;
}

interface StoredScene {
  elements: unknown[];
  appState?: Record<string, unknown>;
}

const MAX_UNCOMPRESSED_BLOB_BYTES = 1024 * 1024; // 1 MiB threshold for optional image compression

function isDarkThemeActive(): boolean {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark") return true;
  if (explicit === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

async function maybeCompressDataUrl(
  dataUrl: string,
  mimeType: string,
  compressEnabled: boolean
): Promise<{ dataUrl: string; mimeType: string }> {
  const approxBytes = Math.ceil((dataUrl.length * 3) / 4);
  if (!compressEnabled || approxBytes <= MAX_UNCOMPRESSED_BLOB_BYTES) {
    return { dataUrl, mimeType };
  }
  if (!mimeType.startsWith("image/") || mimeType === "image/svg+xml") {
    return { dataUrl, mimeType };
  }

  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => {
      const maxDim = 1600;
      const scale = Math.min(1, maxDim / Math.max(img.width, img.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.max(1, Math.round(img.width * scale));
      canvas.height = Math.max(1, Math.round(img.height * scale));
      const ctx = canvas.getContext("2d");
      if (!ctx) {
        resolve({ dataUrl, mimeType });
        return;
      }
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      const compressed = canvas.toDataURL("image/webp", 0.82);
      resolve({ dataUrl: compressed, mimeType: "image/webp" });
    };
    img.onerror = () => resolve({ dataUrl, mimeType });
    img.src = dataUrl;
  });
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

export function ExcalidrawWhiteboard({
  itemId,
  itemTitle,
}: ExcalidrawWhiteboardProps) {
  const [initialData, setInitialData] = useState<{
    elements: unknown[];
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  } | null>(null);
  const [compressOnImport, setCompressOnImport] = useState(true);
  const [statusLabel, setStatusLabel] = useState("Loading whiteboard…");

  const excalidrawApiRef = useRef<unknown>(null);
  const latestSceneRef = useRef<{
    elements: readonly unknown[];
    appState: Record<string, unknown>;
    files: Record<string, unknown>;
  } | null>(null);
  const savedBlobIdsRef = useRef<Set<string>>(new Set());
  const saveTimerRef = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    savedBlobIdsRef.current = new Set();
    setInitialData(null);
    setStatusLabel("Loading whiteboard…");

    void (async () => {
      try {
        const [drawing, blobs] = await Promise.all([
          api.getDrawing(itemId),
          api.listDrawingBlobs(itemId),
        ]);
        if (!active) return;

        const files: Record<string, unknown> = {};
        for (const b of blobs) {
          savedBlobIdsRef.current.add(b.blob_id);
          files[b.blob_id] = {
            id: b.blob_id,
            mimeType: b.mime_type,
            dataURL: `data:${b.mime_type};base64,${b.data_b64}`,
            created: Date.now(),
          };
        }

        let elements: unknown[] = [];
        let appState: Record<string, unknown> = {};
        if (drawing?.scene_json) {
          const parsed = JSON.parse(drawing.scene_json) as StoredScene;
          elements = parsed.elements ?? [];
          appState = parsed.appState ?? {};
        }

        setInitialData({
          elements,
          appState: {
            ...appState,
            theme: isDarkThemeActive() ? "dark" : "light",
          },
          files,
        });
        setStatusLabel(drawing ? "Whiteboard ready" : "New whiteboard");
      } catch (err) {
        if (active) {
          setStatusLabel(err instanceof Error ? err.message : "Failed loading whiteboard");
          setInitialData({ elements: [], appState: {}, files: {} });
        }
      }
    })();

    return () => {
      active = false;
      if (saveTimerRef.current !== null) {
        window.clearTimeout(saveTimerRef.current);
      }
    };
  }, [itemId]);

  const persistDrawing = useCallback(async () => {
    const snap = latestSceneRef.current;
    if (!snap) return;
    setStatusLabel("Saving drawing…");
    try {
      // Save any newly pasted image files as separate SQLite blobs.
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
        const byteSize = Math.ceil((b64.length * 3) / 4);

        await api.saveDrawingBlob({
          blob_id: fileId,
          item_id: itemId,
          mime_type: processed.mimeType,
          data_b64: b64,
          byte_size: byteSize,
        });
        savedBlobIdsRef.current.add(fileId);
      }

      const compactJson = JSON.stringify({
        elements: snap.elements,
        appState: {
          viewBackgroundColor: snap.appState.viewBackgroundColor,
          gridSize: snap.appState.gridSize,
        },
      });

      let svgPreview = "";
      try {
        const svgEl = await exportToSvg({
          elements: snap.elements as Parameters<typeof exportToSvg>[0]["elements"],
          appState: snap.appState as Parameters<typeof exportToSvg>[0]["appState"],
          files: snap.files as Parameters<typeof exportToSvg>[0]["files"],
        });
        svgPreview = svgEl.outerHTML;
      } catch {
        // empty scene or SVG export fallback
      }

      await api.saveDrawing(itemId, compactJson, svgPreview);
      setStatusLabel("Drawing saved");
    } catch (err) {
      setStatusLabel(err instanceof Error ? err.message : "Failed saving drawing");
    }
  }, [compressOnImport, itemId]);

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
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: "8px",
          padding: "6px 12px",
          borderBottom: "1px solid var(--color-border)",
          backgroundColor: "var(--color-surface-subtle)",
          fontSize: "12px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <span aria-live="polite" style={{ color: "var(--color-fg-muted)" }}>
            {statusLabel}
          </span>
          <label style={{ display: "flex", alignItems: "center", gap: "4px" }}>
            <input
              type="checkbox"
              checked={compressOnImport}
              onChange={(e) => setCompressOnImport(e.target.checked)}
            />
            <span>Compress large images</span>
          </label>
        </div>

        <div style={{ display: "flex", gap: "6px" }}>
          <button
            type="button"
            className="btn"
            style={{ minHeight: "26px", padding: "2px 8px", fontSize: "12px" }}
            onClick={() => void handleExportSvg()}
          >
            <Download size={12} aria-hidden="true" />
            <span>SVG</span>
          </button>
          <button
            type="button"
            className="btn"
            style={{ minHeight: "26px", padding: "2px 8px", fontSize: "12px" }}
            onClick={() => void handleExportPng()}
          >
            <FileImage size={12} aria-hidden="true" />
            <span>PNG</span>
          </button>
          <button
            type="button"
            className="btn"
            style={{ minHeight: "26px", padding: "2px 8px", fontSize: "12px" }}
            onClick={() => void handleExportPdf()}
          >
            <FileText size={12} aria-hidden="true" />
            <span>PDF</span>
          </button>
          <button
            type="button"
            className="btn btn-danger"
            style={{ minHeight: "26px", padding: "2px 8px", fontSize: "12px" }}
            aria-label="Clear whiteboard drawing"
            onClick={async () => {
              await api.deleteDrawing(itemId);
              savedBlobIdsRef.current.clear();
              setInitialData({ elements: [], appState: {}, files: {} });
              setStatusLabel("Drawing cleared");
            }}
          >
            <Trash2 size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
        {initialData && (
          <Excalidraw
            excalidrawAPI={(apiHandle) => {
              excalidrawApiRef.current = apiHandle;
            }}
            initialData={initialData as Parameters<typeof Excalidraw>[0]["initialData"]}
            onChange={(elements, appState, files) => {
              latestSceneRef.current = {
                elements,
                appState: appState as unknown as Record<string, unknown>,
                files: files as unknown as Record<string, unknown>,
              };
              if (saveTimerRef.current !== null) {
                window.clearTimeout(saveTimerRef.current);
              }
              saveTimerRef.current = window.setTimeout(() => {
                void persistDrawing();
              }, 1100);
            }}
          />
        )}
      </div>
    </div>
  );
}

