import { describe, expect, it } from "vitest";
import {
  buildCustomVscodeKeybindings,
  parseVscodeKeybindingsBrowser,
} from "../editor/vscodeKeymap";
import { renderSafeMarkdown } from "../lib/markdown";
import { base64ToUtf8, utf8ToBase64 } from "../lib/noteMedia";
import type { DrawingBlob } from "../lib/types";

describe("Phase 4: keybindings.json importer", () => {
  it("leniently parses JSONC with comments, trailing commas, unmapped workbench cmds, and GNOME conflicts", () => {
    const raw = `
      // User overrides
      [
        /* Workspace conflict example */
        { "key": "ctrl+alt+down", "command": "editor.action.copyLinesDownAction" },
        { "key": "ctrl+shift+d", "command": "editor.action.deleteLines", },
        { "key": "ctrl+j", "command": "workbench.action.togglePanel" },
      ]
    `;
    const rep = parseVscodeKeybindingsBrowser(raw);
    expect(rep.mapped).toHaveLength(2);
    expect(rep.unmapped).toHaveLength(1);
    expect(rep.conflicts_count).toBe(1);
    expect(rep.mapped[0].has_desktop_conflict).toBe(true);
    expect(rep.mapped[0].enabled).toBe(false);
    expect(rep.mapped[1].codemirror_key).toBe("Mod-Shift-d");
    expect(rep.mapped[1].enabled).toBe(true);

    const cmBindings = buildCustomVscodeKeybindings(rep.mapped);
    expect(cmBindings).toHaveLength(1);
    expect(cmBindings[0].key).toBe("Mod-Shift-d");
  });
});

describe("Phase 4: Mermaid Markdown fenced block preservation", () => {
  it("keeps language-mermaid code blocks intact for lazy diagram rendering", () => {
    const md = "```mermaid\nflowchart TD\n  A[Start] --> B[Done]\n```";
    const html = renderSafeMarkdown(md);
    expect(html).toContain('class="language-mermaid"');
    expect(html).toContain("flowchart TD");
  });

  it("renders inline notify-blob drawings and images between paragraphs safely", () => {
    const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>Hello ✓</text></svg>';
    const svgB64 = utf8ToBase64(svg);
    expect(base64ToUtf8(svgB64)).toBe(svg);

    const blobs: Record<string, DrawingBlob> = {
      "draw-1": {
        blob_id: "draw-1",
        item_id: "item-1",
        mime_type: "image/svg+xml",
        data_b64: svgB64,
        byte_size: svg.length,
      },
      "img-2": {
        blob_id: "img-2",
        item_id: "item-1",
        mime_type: "image/png",
        data_b64: "AAAA",
        byte_size: 3,
      },
    };

    const md =
      'Before\n\n![Sketch](notify-blob://draw-1)\n\nMiddle\n\n![Photo](notify-blob://img-2)\n\n<img src="javascript:alert(1)" onerror="alert(2)">\n\nAfter';
    const html = renderSafeMarkdown(md, blobs);
    expect(html).toContain(`src="data:image/svg+xml;base64,${svgB64}"`);
    expect(html).toContain('title="drawing:draw-1"');
    expect(html).toContain('src="data:image/png;base64,AAAA"');
    expect(html).toContain('title="image:img-2"');
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("onerror");
  });
});

