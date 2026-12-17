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
  redo,
  selectLine,
  selectParentSyntax,
  toggleComment,
  undo,
} from "@codemirror/commands";
import { foldCode, unfoldCode } from "@codemirror/language";
import { selectNextOccurrence, selectSelectionMatches } from "@codemirror/search";
import { EditorSelection, type Extension } from "@codemirror/state";
import { EditorView, keymap, type Command, type KeyBinding } from "@codemirror/view";
import type {
  KeybindingsImportReport,
  MappedKeybinding,
  UnmappedKeybinding,
} from "../lib/types";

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

const ACTION_MAP: Record<string, Command> = {
  copyLineDown,
  copyLineUp,
  moveLineDown,
  moveLineUp,
  deleteLine,
  insertBlankLine,
  insertBlankLineAbove,
  addCursorAbove,
  addCursorBelow,
  selectNextOccurrence,
  selectSelectionMatches,
  selectLine,
  selectParentSyntax,
  indentMore,
  indentLess,
  deleteGroupBackward,
  deleteGroupForward,
  foldCode,
  unfoldCode,
  toggleComment,
  undo,
  redo,
};

/** Converts enabled imported VS Code bindings into CodeMirror 6 KeyBindings. */
export function buildCustomVscodeKeybindings(imported: MappedKeybinding[]): KeyBinding[] {
  const result: KeyBinding[] = [];
  for (const item of imported) {
    if (!item.enabled) continue;
    const run = ACTION_MAP[item.editor_action];
    if (!run || !item.codemirror_key) continue;
    result.push({
      key: item.codemirror_key,
      run,
      preventDefault: true,
    });
  }
  return result;
}

/** Extension enabling VS Code Linux shortcuts + custom imported bindings + surround-selection. */
export function vscodeEditorExtension(imported: MappedKeybinding[] = []): Extension {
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

  return [
    keymap.of([...buildCustomVscodeKeybindings(imported), ...VSCODE_KEYBINDINGS]),
    surroundHandler,
  ];
}

/** Lenient JSONC keybindings parser fallback for browser preview & unit tests. */
export function parseVscodeKeybindingsBrowser(rawJsonc: string): KeybindingsImportReport {
  const stripped = rawJsonc
    .replace(/\\"|"(?:\\"|[^"])*"|(\/\/.*|\/\*[\s\S]*?\*\/)/g, (m, g) => (g ? "" : m))
    .replace(/,\s*([\]}])/g, "$1")
    .trim();

  if (!stripped) {
    return { mapped: [], unmapped: [], conflicts_count: 0 };
  }

  const rawEntries = JSON.parse(stripped) as Array<{ key?: string; command?: string }>;
  const cmdMap: Record<string, string> = {
    "editor.action.copyLinesDownAction": "copyLineDown",
    "editor.action.copyLinesUpAction": "copyLineUp",
    "editor.action.moveLinesDownAction": "moveLineDown",
    "editor.action.moveLinesUpAction": "moveLineUp",
    "editor.action.deleteLines": "deleteLine",
    "editor.action.insertLineAfter": "insertBlankLine",
    "editor.action.insertLineBefore": "insertBlankLineAbove",
    "editor.action.insertCursorAbove": "addCursorAbove",
    "editor.action.insertCursorBelow": "addCursorBelow",
    "editor.action.addSelectionToNextFindMatch": "selectNextOccurrence",
    "editor.action.selectHighlights": "selectSelectionMatches",
    expandLineSelection: "selectLine",
    "editor.action.smartSelect.expand": "selectParentSyntax",
    "editor.action.indentLines": "indentMore",
    "editor.action.outdentLines": "indentLess",
    deleteWordLeft: "deleteGroupBackward",
    deleteWordRight: "deleteGroupForward",
    "editor.fold": "foldCode",
    "editor.unfold": "unfoldCode",
    "editor.action.commentLine": "toggleComment",
    undo: "undo",
    redo: "redo",
  };

  const mapped: MappedKeybinding[] = [];
  const unmapped: UnmappedKeybinding[] = [];
  let conflicts_count = 0;

  for (const entry of rawEntries) {
    const raw_key = (entry.key ?? "").trim();
    const vscode_command = (entry.command ?? "").trim();
    if (!raw_key || !vscode_command) continue;

    const action = cmdMap[vscode_command];
    if (!action) {
      unmapped.push({
        raw_key,
        vscode_command,
        reason: vscode_command.startsWith("workbench.")
          ? "VS Code workbench command is not applicable in notes editor"
          : "Unsupported or extension-specific command",
      });
      continue;
    }

    const codemirror_key = raw_key
      .split(/\s+/)
      .map((part) =>
        part
          .split("+")
          .map((t) => {
            const l = t.trim().toLowerCase();
            if (l === "ctrl" || l === "cmd" || l === "meta") return "Mod";
            if (l === "shift") return "Shift";
            if (l === "alt") return "Alt";
            if (l === "win" || l === "super") return "Meta";
            if (l === "up") return "ArrowUp";
            if (l === "down") return "ArrowDown";
            if (l === "left") return "ArrowLeft";
            if (l === "right") return "ArrowRight";
            return l;
          })
          .join("-")
      )
      .join(" ");

    const lower = raw_key.toLowerCase();
    const conflict_reason =
      lower.includes("super+") || lower.includes("win+")
        ? "Super/Win combinations are reserved by GNOME Shell"
        : /ctrl\+alt\+(left|right|up|down)/.test(lower)
          ? "Ctrl+Alt+Arrows can conflict with GNOME workspace switching"
          : null;
    const has_desktop_conflict = conflict_reason !== null;
    if (has_desktop_conflict) conflicts_count += 1;

    mapped.push({
      vscode_command,
      editor_action: action,
      raw_key,
      codemirror_key,
      has_desktop_conflict,
      conflict_reason,
      enabled: !has_desktop_conflict,
    });
  }

  return { mapped, unmapped, conflicts_count };
}
