import DOMPurify from "dompurify";
import { Marked } from "marked";
import type { DrawingBlob } from "./types";

const parserDefaults = {
  breaks: true,
  gfm: true,
};

function resolveBlobHref(
  href: string,
  blobsById?: Record<string, DrawingBlob>
): { src: string; blobId?: string } {
  if (!href.startsWith("notify-blob://")) {
    return { src: href };
  }
  const blobId = href.slice("notify-blob://".length);
  const match = blobsById?.[blobId];
  if (!match) {
    return { src: href, blobId };
  }
  return {
    src: `data:${match.mime_type};base64,${match.data_b64}`,
    blobId,
  };
}

/**
 * Renders Markdown to strictly sanitized HTML (XSS-safe for WebKitGTK),
 * resolving inline `notify-blob://<blobId>` images/drawings when provided.
 */
export function renderSafeMarkdown(
  markdown: string,
  blobsById?: Record<string, DrawingBlob>
): string {
  const parser = new Marked({
    ...parserDefaults,
    renderer: {
      image({ href, title, text }) {
        const rawHref = href ?? "";
        const { src, blobId } = resolveBlobHref(rawHref, blobsById);
        const safeAlt = (text ?? "")
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        // Preserve blob id via allowed `title` marker so inline drawings can be edited in Preview.
        const markerTitle = blobId
          ? blobId.startsWith("draw-")
            ? `drawing:${blobId}`
            : `image:${blobId}`
          : (title ?? "");
        const safeTitle = markerTitle
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        const safeSrc = src
          .replace(/&/g, "&amp;")
          .replace(/"/g, "&quot;")
          .replace(/</g, "&lt;")
          .replace(/>/g, "&gt;");
        const titleAttr = safeTitle ? ` title="${safeTitle}"` : "";
        return `<img src="${safeSrc}" alt="${safeAlt}"${titleAttr}>`;
      },
    },
  });

  const rawHtml = parser.parse(markdown, { async: false }) as string;
  return DOMPurify.sanitize(rawHtml, {
    ALLOWED_TAGS: [
      "h1",
      "h2",
      "h3",
      "h4",
      "h5",
      "h6",
      "p",
      "br",
      "hr",
      "ul",
      "ol",
      "li",
      "blockquote",
      "pre",
      "code",
      "strong",
      "em",
      "del",
      "a",
      "img",
      "table",
      "thead",
      "tbody",
      "tr",
      "th",
      "td",
      "input",
    ],
    ALLOWED_ATTR: ["href", "title", "type", "checked", "disabled", "class", "src", "alt"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "style"],
    ALLOW_DATA_ATTR: false,
    ALLOWED_URI_REGEXP:
      /^(?:https?:|mailto:|notify-blob:|data:image\/(?:png|jpe?g|webp|gif|svg\+xml);base64,)/i,
  });
}

