import { useEffect, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { renderSafeMarkdown } from "../lib/markdown";
import type { DrawingBlob } from "../lib/types";

interface MarkdownPreviewPaneProps {
  markdown: string;
  blobsById?: Record<string, DrawingBlob>;
  onEditDrawing?: (drawingId: string) => void;
  onRemoveMedia?: (blobId: string) => void;
}

function isDarkTheme(): boolean {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark") return true;
  if (explicit === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/**
 * Renders sanitized Markdown HTML, resolves inline images/drawings,
 * and lazy-loads Mermaid ONLY if a ```mermaid code fence exists.
 */
export function MarkdownPreviewPane({
  markdown,
  blobsById,
  onEditDrawing,
  onRemoveMedia,
}: MarkdownPreviewPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const onEditDrawingRef = useRef(onEditDrawing);
  onEditDrawingRef.current = onEditDrawing;
  const onRemoveMediaRef = useRef(onRemoveMedia);
  onRemoveMediaRef.current = onRemoveMedia;

  const safeHtml = useMemo(
    () => renderSafeMarkdown(markdown, blobsById),
    [markdown, blobsById]
  );

  // Decorate inline drawings & images with Edit/Remove actions right inside the note flow.
  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const mediaImgs = host.querySelectorAll<HTMLImageElement>(
      'img[title^="drawing:"], img[title^="image:"]'
    );
    mediaImgs.forEach((img) => {
      if (img.parentElement?.classList.contains("note-media-figure")) return;
      const titleTag = img.getAttribute("title") ?? "";
      const isDrawing = titleTag.startsWith("drawing:");
      const blobId = isDrawing
        ? titleTag.slice("drawing:".length)
        : titleTag.slice("image:".length);

      img.removeAttribute("title");
      img.classList.add("note-inline-media");

      const figure = document.createElement("figure");
      figure.className = "note-media-figure";
      img.replaceWith(figure);
      figure.appendChild(img);

      if (img.getAttribute("src")?.startsWith("notify-blob://")) {
        const missing = document.createElement("span");
        missing.className = "note-media-missing";
        missing.textContent = isDrawing ? "Loading drawing…" : "Loading image…";
        figure.appendChild(missing);
      }

      if ((isDrawing && onEditDrawingRef.current) || onRemoveMediaRef.current) {
        const actions = document.createElement("div");
        actions.className = "note-media-actions";

        if (isDrawing && onEditDrawingRef.current) {
          const editBtn = document.createElement("button");
          editBtn.type = "button";
          editBtn.className = "btn note-media-btn";
          editBtn.textContent = "Edit drawing";
          editBtn.addEventListener("click", () => onEditDrawingRef.current?.(blobId));
          actions.appendChild(editBtn);
        }

        if (onRemoveMediaRef.current) {
          const removeBtn = document.createElement("button");
          removeBtn.type = "button";
          removeBtn.className = "btn btn-danger note-media-btn";
          removeBtn.textContent = "Remove";
          removeBtn.addEventListener("click", () => onRemoveMediaRef.current?.(blobId));
          actions.appendChild(removeBtn);
        }

        figure.appendChild(actions);
      }
    });
  }, [safeHtml]);

  useEffect(() => {
    const host = containerRef.current;
    if (!host) return;

    const codeNodes = host.querySelectorAll<HTMLElement>("pre > code.language-mermaid");
    if (codeNodes.length === 0) return;

    let cancelled = false;
    void (async () => {
      const mermaidMod = await import("mermaid");
      const mermaid = mermaidMod.default;
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: isDarkTheme() ? "dark" : "default",
      });

      for (let idx = 0; idx < codeNodes.length; idx++) {
        if (cancelled) return;
        const codeEl = codeNodes[idx];
        const preEl = codeEl.parentElement;
        const source = codeEl.textContent ?? "";
        if (!preEl || !source.trim()) continue;

        try {
          const id = `nn-mermaid-${Date.now()}-${idx}`;
          const { svg } = await mermaid.render(id, source);
          if (cancelled) return;

          const cleanSvg = DOMPurify.sanitize(svg, {
            USE_PROFILES: { svg: true, svgFilters: true },
            FORBID_TAGS: ["script", "foreignObject"],
          });

          const wrapper = document.createElement("div");
          wrapper.className = "mermaid-diagram";
          wrapper.setAttribute("role", "img");
          wrapper.setAttribute("aria-label", "Mermaid diagram");
          wrapper.innerHTML = cleanSvg;
          preEl.replaceWith(wrapper);
        } catch (err) {
          const errBanner = document.createElement("div");
          errBanner.style.color = "var(--color-danger)";
          errBanner.style.fontSize = "12px";
          errBanner.textContent = `Mermaid syntax error: ${
            err instanceof Error ? err.message : String(err)
          }`;
          preEl.appendChild(errBanner);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [safeHtml]);

  return (
    <div
      ref={containerRef}
      className="markdown-preview"
      aria-label="Markdown preview"
      dangerouslySetInnerHTML={{
        __html: safeHtml || "<p><em>Nothing written yet.</em></p>",
      }}
    />
  );
}
