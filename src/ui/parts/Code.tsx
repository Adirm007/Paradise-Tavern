/** The style editor: knows every token and hook of this panel, points at what the browser would skip. */
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type Completion, type CompletionContext } from '@codemirror/autocomplete';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { css, cssLanguage } from '@codemirror/lang-css';
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting, syntaxTree } from '@codemirror/language';
import { linter, lintGutter, type Diagnostic } from '@codemirror/lint';
import { EditorState } from '@codemirror/state';
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers, placeholder } from '@codemirror/view';
import { tags } from '@lezer/highlight';
import { useEffect, useImperativeHandle, useRef, type Ref } from 'react';
import { HOOKS, TOKENS } from '../theme/tokens';

const TOKEN_WORDS: Completion[] = TOKENS.map((item) => ({ label: item.name, type: 'variable', detail: `${item.group} · ${item.label}`, ...(item.hint ? { info: item.hint } : {}) }));
const HOOK_WORDS: Completion[] = HOOKS.flatMap((group) => group.rows.flatMap(([names, line]) => names.split(' / ').map((label) => ({ label, type: 'class', detail: line }))));
function complete(context: CompletionContext) {
  const token = context.matchBefore(/--[\w-]*/);
  if (token) return { from: token.from, options: TOKEN_WORDS, validFor: /^--[\w-]*$/ };
  const hook = context.matchBefore(/[.#:[][\w-]*/);
  return hook && (hook.text.length > 1 || context.explicit) ? { from: hook.from, options: HOOK_WORDS, validFor: /^[.#:[][\w-]*$/ } : null;
}
/** Whatever the parser could not read is what a browser silently drops. */
const check = linter((view) => {
  const found: Diagnostic[] = [];
  syntaxTree(view.state).iterate({ enter: (node) => { if (node.type.isError && found.length < 20) { const from = Math.max(0, Math.min(node.from, view.state.doc.length - 1)); found.push({ from, to: Math.max(from, node.to), severity: 'warning', message: '这里没读通，可能少了分号、冒号或括号。浏览器会跳过这一段。' }); } } });
  return found;
}, { delay: 500 });
const ink = HighlightStyle.define([
  { tag: [tags.className, tags.tagName, tags.labelName, tags.modifier], color: 'var(--pt-accent-text)' }, { tag: [tags.propertyName, tags.variableName], color: 'var(--pt-say)' }, { tag: [tags.number, tags.unit, tags.color, tags.atom], color: 'var(--pt-good)' }, { tag: [tags.string, tags.special(tags.string)], color: 'var(--pt-think)' }, { tag: tags.comment, color: 'var(--pt-ink-3)', fontStyle: 'italic' }, { tag: [tags.keyword, tags.definitionKeyword], color: 'var(--pt-accent-2)' }, { tag: tags.invalid, color: 'var(--pt-bad)' },
]);
const skin = EditorView.theme({
  '&': { color: 'var(--pt-ink)', backgroundColor: 'transparent', fontSize: '13px', height: '100%' }, '.cm-content': { fontFamily: 'Consolas, "Courier New", monospace', caretColor: 'var(--pt-accent)', lineHeight: '1.65' }, '.cm-placeholder': { color: 'var(--pt-ink-2)' }, '.cm-gutters': { backgroundColor: 'var(--pt-surface-2)', color: 'var(--pt-ink-2)', border: 'none' }, '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'color-mix(in srgb, var(--pt-accent) 9%, transparent)' }, '&.cm-focused .cm-cursor': { borderLeftColor: 'var(--pt-accent)' }, '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': { backgroundColor: 'color-mix(in srgb, var(--pt-accent) 30%, transparent) !important' }, '.cm-tooltip': { backgroundColor: 'var(--pt-bg)', color: 'var(--pt-ink)', border: '1px solid var(--pt-line)' }, '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--pt-accent)', color: 'var(--pt-accent-ink)' }, '.cm-completionDetail': { opacity: '.75', fontStyle: 'normal', marginLeft: '10px' }, '&.cm-focused': { outline: 'none' }, '.cm-scroller': { overflow: 'auto' },
});

export interface CodeHandle { insert: (text: string) => void; focus: () => void }
export function Code({ value, onChange, handle }: { value: string; onChange: (value: string) => void; handle?: Ref<CodeHandle> }) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const tell = useRef(onChange);
  tell.current = onChange;
  useEffect(() => {
    const made = new EditorView({
      parent: box.current!,
      state: EditorState.create({ doc: value, extensions: [lineNumbers(), foldGutter(), lintGutter(), highlightActiveLineGutter(), highlightActiveLine(), history(), drawSelection(), indentOnInput(), bracketMatching(), closeBrackets(), autocompletion({ maxRenderedOptions: 60 }), css(), cssLanguage.data.of({ autocomplete: complete }), check, syntaxHighlighting(ink), skin, EditorView.lineWrapping, placeholder('/* 粘贴或手写 CSS，写到哪里，界面就变到哪里 */'), EditorView.contentAttributes.of({ 'aria-label': '主题样式代码' }), keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, indentWithTab]), EditorView.updateListener.of((update) => { if (update.docChanged) tell.current(update.state.doc.toString()); })] }),
    });
    view.current = made;
    return () => { made.destroy(); view.current = null; };
  }, []);
  // Another theme was picked: replace the text without touching what is being typed.
  useEffect(() => { const now = view.current; if (now && now.state.doc.toString() !== value) now.dispatch({ changes: { from: 0, to: now.state.doc.length, insert: value } }); }, [value]);
  useImperativeHandle(handle, () => ({ insert: (text) => { const now = view.current; if (!now) return; const { from, to } = now.state.selection.main; const line = now.state.doc.lineAt(from); const block = /\{/.test(text); const lead = block && line.text.trim() ? '\n' : ''; now.dispatch({ changes: { from: block ? line.to : from, to: block ? line.to : to, insert: lead + text }, selection: { anchor: (block ? line.to : from) + lead.length + text.length }, scrollIntoView: true }); now.focus(); }, focus: () => view.current?.focus() }), []);
  return <div className="pt-code" ref={box} />;
}
