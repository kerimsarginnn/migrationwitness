import { useEffect, useRef } from 'react';
import { EditorState } from '@codemirror/state';
import { EditorView, keymap, lineNumbers, highlightActiveLine, drawSelection } from '@codemirror/view';
import { defaultKeymap, history } from '@codemirror/commands';
import { sql } from '@codemirror/lang-sql';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { tags as t } from '@lezer/highlight';

const witnessTheme = EditorView.theme(
  {
    '&': {
      backgroundColor: '#101314',
      color: '#E6E9EC',
      height: '100%',
      fontSize: '13px',
    },
    '.cm-content': {
      fontFamily: "'JetBrains Mono', ui-monospace, 'SF Mono', Menlo, Consolas, monospace",
      caretColor: '#8FC1F7',
      padding: '12px 0',
    },
    '.cm-line': { lineHeight: '1.65', padding: '0 12px 0 8px' },
    '.cm-gutters': {
      backgroundColor: '#101314',
      color: '#5F6B74',
      border: 'none',
      minWidth: '40px',
    },
    '.cm-lineNumbers .cm-gutterElement': { padding: '0 10px 0 12px', minWidth: '20px' },
    '.cm-activeLine': { backgroundColor: 'rgba(108,178,245,0.05)' },
    '.cm-activeLineGutter': { backgroundColor: 'transparent', color: '#A7B0BA' },
    '.cm-selectionBackground, ::selection': {
      backgroundColor: 'rgba(108,178,245,0.28) !important',
    },
    '.cm-cursor': { borderLeftColor: '#8FC1F7' },
    '&.cm-focused': { outline: 'none' },
    '.cm-scroller': { fontFamily: 'inherit' },
  },
  { dark: true },
);

const witnessHighlight = HighlightStyle.define([
  { tag: t.keyword, color: '#9FB2C8', fontWeight: '600' },
  { tag: [t.string, t.special(t.string)], color: '#E8C98A' },
  { tag: [t.number, t.bool], color: '#9ED6B5' },
  { tag: t.comment, color: '#6E7B86', fontStyle: 'italic' },
  { tag: [t.typeName, t.standard(t.typeName)], color: '#A7B0BA' },
  { tag: t.name, color: '#E6E9EC' },
  { tag: t.operator, color: '#9FB2C8' },
]);

interface Props {
  value: string;
  onChange: (v: string) => void;
  ariaLabel: string;
  keymapMod?: boolean;
}

export default function CodeEditor({ value, onChange, ariaLabel }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const onChangeRef = useRef(onChange);
  useEffect(() => {
    onChangeRef.current = onChange;
  }, [onChange]);

  useEffect(() => {
    if (!hostRef.current) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        history(),
        drawSelection(),
        highlightActiveLine(),
        keymap.of(defaultKeymap),
        sql(),
        syntaxHighlighting(witnessHighlight),
        witnessTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            onChangeRef.current(update.state.doc.toString());
          }
        }),
        EditorView.contentAttributes.of({ 'aria-label': ariaLabel, spellcheck: 'false' }),
      ],
    });
    const view = new EditorView({ state, parent: hostRef.current });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // Initial doc only; external changes are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sync external changes (example selection) into the editor.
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

  return <div className="cm-host" ref={hostRef} />;
}
