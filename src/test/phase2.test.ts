import { describe, expect, it } from "vitest";
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { applySurroundSelection, VSCODE_KEYBINDINGS } from "../editor/vscodeKeymap";
import { renderSafeMarkdown } from "../lib/markdown";

describe("Markdown sanitization", () => {
  it("strips script tags, event handlers, and javascript URLs", () => {
    const dirty =
      '# Hello\n\n<script>alert(1)</script><img src=x onerror=alert(2)><a href="javascript:alert(3)">bad</a>\n\n- [x] Safe task';
    const html = renderSafeMarkdown(dirty);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("onerror");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("<h1>Hello</h1>");
    expect(html).toContain("Safe task");
  });
});

describe("CodeMirror 6 VS Code keymap & surround-selection", () => {
  it("includes required VS Code editor shortcuts", () => {
    const keys = VSCODE_KEYBINDINGS.map((k) => k.key);
    expect(keys).toContain("Shift-Alt-ArrowDown");
    expect(keys).toContain("Alt-ArrowUp");
    expect(keys).toContain("Mod-Shift-k");
    expect(keys).toContain("Mod-d");
    expect(keys).toContain("Mod-Shift-l");
    expect(keys).toContain("Ctrl-Alt-ArrowDown");
    expect(keys).toContain("Mod-l");
  });

  it("wraps selected text cleanly with matching delimiters", () => {
    const parent = document.createElement("div");
    const view = new EditorView({
      state: EditorState.create({
        doc: "hello world",
        selection: EditorSelection.range(0, 5),
      }),
      parent,
    });

    const handled = applySurroundSelection(view, "(", ")");
    expect(handled).toBe(true);
    expect(view.state.doc.toString()).toBe("(hello) world");
    expect(view.state.selection.main.from).toBe(1);
    expect(view.state.selection.main.to).toBe(6);
    view.destroy();
  });
});

