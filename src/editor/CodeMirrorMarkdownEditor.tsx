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
  insertBlockAtCursor: (block: string) => void;
}

interface CodeMirrorMarkdownEditorProps {
  value: string;
  onChange: (nextValue: string) => void;
  ariaLabel: string;
  customKeybindings?: MappedKeybinding[];
  onImageFiles?: (files: File[]) => void;
}

export const CodeMirrorMarkdownEditor = forwardRef<
  CodeMirrorEditorHandle,
  CodeMirrorMarkdownEditorProps
>(function CodeMirrorMarkdownEditor(
  { value, onChange, ariaLabel, customKeybindings = [], onImageFiles },
  ref
) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onImageFilesRef = useRef(onImageFiles);
  onImageFilesRef.current = onImageFiles;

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
      insertBlockAtCursor(block: string) {
        const view = viewRef.current;
        if (!view || !block) return;
        const { from, to } = view.state.selection.main;
        const before2 = view.state.sliceDoc(Math.max(0, from - 2), from);
        const after2 = view.state.sliceDoc(to, Math.min(view.state.doc.length, to + 2));
        const prefix =
          from === 0 ? "" : before2.endsWith("\n\n") ? "" : before2.endsWith("\n") ? "\n" : "\n\n";
        const suffix =
          to === view.state.doc.length
            ? "\n"
            : after2.startsWith("\n\n")
              ? ""
              : after2.startsWith("\n")
                ? "\n"
                : "\n\n";
        const insertStr = `${prefix}${block}${suffix}`;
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
        backgroundColor: "transparent",
        color: "var(--text)",
        height: "100%",
        fontFamily: "var(--font-sans)",
        fontSize: "14.5px",
        lineHeight: "1.52",
      },
      ".cm-content": {
        caretColor: "var(--accent)",
        fontFamily: "var(--font-sans)",
      },
      ".cm-cursor, .cm-dropCursor": {
        borderLeftColor: "var(--accent)",
        borderLeftWidth: "1.8px",
      },
      ".cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground": {
        backgroundColor: "var(--color-editor-selection-unfocused)",
      },
      "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, &.cm-focused .cm-selectionBackground, .cm-content ::selection":
        {
          backgroundColor: "var(--color-editor-selection)",
        },
      ".cm-activeLine": {
        backgroundColor: "var(--color-editor-active-line)",
      },
      ".cm-gutters": {
        display: "none",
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
        EditorView.domEventHandlers({
          paste(event) {
            const items = Array.from(event.clipboardData?.items ?? []);
            const imgs = items
              .filter((item) => item.type.startsWith("image/"))
              .map((item) => item.getAsFile())
              .filter((f): f is File => f !== null);
            if (imgs.length > 0 && onImageFilesRef.current) {
              event.preventDefault();
              onImageFilesRef.current(imgs);
              return true;
            }
            return false;
          },
          drop(event) {
            const files = Array.from(event.dataTransfer?.files ?? []).filter((f) =>
              f.type.startsWith("image/")
            );
            if (files.length > 0 && onImageFilesRef.current) {
              event.preventDefault();
              onImageFilesRef.current(files);
              return true;
            }
            return false;
          },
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

