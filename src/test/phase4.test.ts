import { describe, expect, it } from "vitest";
import {
  buildCustomVscodeKeybindings,
  parseVscodeKeybindingsBrowser,
} from "../editor/vscodeKeymap";
import { renderSafeMarkdown } from "../lib/markdown";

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
});

