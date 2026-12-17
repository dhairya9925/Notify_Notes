import {
  addCursorAbove,
  addCursorBelow,
  copyLineDown,
  copyLineUp,
  deleteGroupBackward,
  deleteGroupForward,
  deleteLine,
  indentLess,
  indentMore,
  insertBlankLine,
  moveLineDown,
  moveLineUp,
  selectLine,
  selectParentSyntax,
} from "@codemirror/commands";
import { foldCode, unfoldCode } from "@codemirror/language";
import { selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, keymap, type KeyBinding } from "@codemirror/view";

/** Pairs supported for surround-selection (`' " ( [ { ` * _ ~`). */
export const SURROUND_PAIRS: Record<string, string> = {
  "'": "'",
  '"': '"',
  "(": ")",
  "[": "]",
  "{": "}",
  "`": "`",
  "*": "*",
  _: "_",
  "~": "~",
};

/** Pure helper that wraps every non-empty selection in `open`/`close` and preserves inner selection. */
export function applySurroundSelection(
  view: EditorView,
  open: string,
  close: string
): boolean {
  const { state } = view;
  if (state.selection.ranges.every((r) => r.empty)) {
    return false;
  }

  const tr = state.changeByRange((range) => {
    if (range.empty) {
      return { range };
    }
    const selected = state.sliceDoc(range.from, range.to);
    return {
      changes: {
        from: range.from,
        to: range.to,
        insert: `${open}${selected}${close}`,
      },
      range: EditorSelection.range(
        range.from + open.length,
        range.to + open.length
      ),
    };
  });

  view.dispatch(tr);
  return true;
}

function insertBlankLineAbove(view: EditorView): boolean {
  const { state } = view;
  const head = state.selection.main.head;
  const line = state.doc.lineAt(head);
  view.dispatch({
    changes: { from: line.from, insert: "\n" },
    selection: EditorSelection.cursor(line.from),
  });
  return true;
}

export const VSCODE_KEYBINDINGS: KeyBinding[] = [
  { key: "Shift-Alt-ArrowDown", run: copyLineDown },
  { key: "Shift-Alt-ArrowUp", run: copyLineUp },
  { key: "Alt-ArrowDown", run: moveLineDown },
  { key: "Alt-ArrowUp", run: moveLineUp },
  { key: "Mod-Shift-k", run: deleteLine },
  { key: "Mod-Enter", run: insertBlankLine },
  { key: "Mod-Shift-Enter", run: insertBlankLineAbove },
  { key: "Ctrl-Alt-ArrowUp", run: addCursorAbove },
  { key: "Ctrl-Alt-ArrowDown", run: addCursorBelow },
  { key: "Mod-d", run: selectNextOccurrence, preventDefault: true },
  { key: "Mod-Shift-l", run: selectSelectionMatches, preventDefault: true },
  { key: "Mod-l", run: selectLine, preventDefault: true },
  { key: "Shift-Alt-ArrowRight", run: selectParentSyntax },
  { key: "Mod-]", run: indentMore },
  { key: "Mod-[", run: indentLess },
  { key: "Mod-Backspace", run: deleteGroupBackward },
  { key: "Mod-Delete", run: deleteGroupForward },
  { key: "Mod-Shift-[", run: foldCode },
  { key: "Mod-Shift-]", run: unfoldCode },
];

/** Extension enabling VS Code Linux shortcuts + surround-selection on selected text. */
export function vscodeEditorExtension(): Extension {
  const surroundHandler = EditorView.domEventHandlers({
    keydown(event, view) {
      if (event.ctrlKey || event.metaKey || event.altKey) return false;
      const close = SURROUND_PAIRS[event.key];
      if (!close) return false;
      if (applySurroundSelection(view, event.key, close)) {
        event.preventDefault();
        return true;
      }
      return false;
    },
  });

  return [keymap.of(VSCODE_KEYBINDINGS), surroundHandler];
}
