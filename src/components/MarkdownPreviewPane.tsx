import { useEffect, useMemo, useRef } from "react";
import DOMPurify from "dompurify";
import { renderSafeMarkdown } from "../lib/markdown";

interface MarkdownPreviewPaneProps {
  markdown: string;
}

function isDarkTheme(): boolean {
  const explicit = document.documentElement.getAttribute("data-theme");
  if (explicit === "dark") return true;
  if (explicit === "light") return false;
  return window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? false;
}

/**
 * Renders sanitized Markdown HTML and lazy-loads Mermaid ONLY if a ```mermaid code fence exists.
 */
export function MarkdownPreviewPane({ markdown }: MarkdownPreviewPaneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const safeHtml = useMemo(() => renderSafeMarkdown(markdown), [markdown]);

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
