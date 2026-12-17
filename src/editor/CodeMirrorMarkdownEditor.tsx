import { forwardRef, useEffect, useImperativeHandle, useRef } from "react";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { bracketMatching, defaultHighlightStyle, foldGutter, syntaxHighlighting } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { EditorState } from "@codemirror/state";
import { EditorView, drawSelection, highlightActiveLine, keymap, placeholder } from "@codemirror/view";
import type { MappedKeybinding } from "../lib/types";
import { vscodeEditorExtension } from "./vscodeKeymap";

export interface CodeMirrorEditorHandle {
  insertAtCursor: (text: string) => void;
}

interface CodeMirrorMarkdownEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  ariaLabel: string;
  customKeybindings?: MappedKeybinding[];
}

export const CodeMirrorMarkdownEditor = forwardRef<
  CodeMirrorEditorHandle,
  CodeMirrorMarkdownEditorProps
>(function CodeMirrorMarkdownEditor(
  { value, onChange, ariaLabel, customKeybindings = [] },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  useImperativeHandle(
    ref,
    () => ({
      insertAtCursor(text: string) {
        const view = viewRef.current;
        if (!view || !text) return;
        const { from, to } = view.state.selection.main;
        const prefix =
          from > 0 && !/\s/.test(view.state.sliceDoc(from - 1, from)) ? " " : "";
        const insertStr = `${prefix}${text}`;
        view.dispatch({
          changes: { from, to, insert: insertStr },
          selection: { anchor: from + insertStr.length },
        });
        view.focus();
      },
    }),
    []
  );

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const theme = EditorView.theme({
      "&": {
        backgroundColor: "var(--color-surface)",
        color: "var(--color-fg)",
        height: "100%",
      },
      ".cm-content": {
        caretColor: "var(--color-primary)",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--color-primary)",
      },
      "&.cm-focused .cm-selectionBackground, .cm-selectionBackground": {
        backgroundColor: "var(--color-primary-soft)",
      },
      ".cm-activeLine": {
        backgroundColor: "var(--color-surface-subtle)",
      },
      ".cm-gutters": {
        backgroundColor: "var(--color-surface)",
        color: "var(--color-fg-muted)",
        border: "none",
      },
    });

    const state = EditorState.create({
      doc: value,
      extensions: [
        history(),
        drawSelection(),
        highlightActiveLine(),
        bracketMatching(),
        closeBrackets(),
        foldGutter(),
        syntaxHighlighting(defaultHighlightStyle),
        markdown(),
        EditorState.allowMultipleSelections.of(true),
        EditorView.lineWrapping,
        placeholder("Write Markdown notes or `- [ ]` checklist items…"),
        vscodeEditorExtension(customKeybindings),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({ "aria-label": ariaLabel }),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        theme,
      ],
    });

    const view = new EditorView({ state, parent: host });
    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Recreate editor when host mounts; value changes below handle item swaps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external item swap without clobbering active typing.
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current !== value) {
      view.dispatch({
        changes: { from: 0, to: current.length, insert: value },
      });
    }
  }, [value]);

  return <div ref={hostRef} className="cm-host" />;
});

