import { useRef, useState } from 'react';
import type { ModSettings } from '../../shared/mods';
import { Code, type CodeHandle } from '../../ui/parts/Code';
import { Button, Field, FileButton } from '../../ui/parts/basic';
import { Modal } from '../../ui/parts/Modal';
import { desk, useDesk } from '../../ui/store/desk';
import { readThemeFile } from '../../ui/theme/exchange';
import { Icon } from '../../ui/parts/Icon';

type Skin = { id: string; name: string; css: string };
const original: Skin = { id: '', name: '默认', css: '' };
const list = (s: ModSettings): Skin[] => Array.isArray(s.skins) ? (s.skins as Skin[]).filter((v) => v && typeof v.id === 'string' && typeof v.css === 'string' && typeof v.name === 'string') : [];
const current = (s: ModSettings) => list(s).find((v) => v.id === s.skin) || original;
const spec = 'paradise-chat/v1';
const template = `:scope {
  --pt-chat-blue: #295fe5;
  --pt-chat-bg: #f3f5f9;
  --pt-chat-surface: #ffffff;
  --pt-chat-ink: #162033;
  --pt-chat-muted: #57667d;
  --pt-chat-line: #e4e8ef;
  --pt-chat-own: var(--pt-chat-blue);
  --pt-chat-reply: var(--pt-chat-surface);
}
.pt-chat-bubble { border-radius: 16px; }
.pt-chat-mine .pt-chat-bubble { color: white; }
`;
function scoped(text: string, scope: string) {
  if (!text.trim()) return '';
  // Parse first: an unmatched closing brace in pasted CSS cannot end our scope.
  const sheet = new CSSStyleSheet();
  sheet.replaceSync(text);
  const styles = [...sheet.cssRules].map((rule) => rule.cssText).join('\n')
    .replace(/:root\b/g, ':scope')
    .replace(/#chat\b/g, '.pt-chat-board')
    .replace(/\.mes_text\b/g, '.pt-chat-bubble')
    .replace(/\.mes\[is_user=["']true["']\]/g, '.pt-chat-mine')
    .replace(/\.mes\[is_user=["']false["']\]/g, '.pt-chat-line:not(.pt-chat-mine)')
    .replace(/\.mes\b/g, '.pt-chat-line');
  return `@scope (${scope}) {\n${styles}\n}`;
}
export function SkinStyle({ settings }: { settings: ModSettings }) {
  const safe = useDesk((s) => s.safe);
  return safe ? null : <style>{scoped(current(settings).css, '.pt-chat-app')}</style>;
}

export function Skins({ settings, set }: { settings: ModSettings; set(s: ModSettings): void }) {
  const [editing, edit] = useState<Skin | null>(null);
  const [problem, warn] = useState('');
  const code = useRef<CodeHandle>(null);
  const own = list(settings), selected = current(settings);
  const open = (skin: Skin) => { warn(''); edit(skin); };
  const save = (skin: Skin, copy = false) => {
    const id = copy || !skin.id ? crypto.randomUUID() : skin.id;
    set({ skin: id, skins: [...own.filter((s) => s.id !== id), { id, name: skin.name.trim(), css: skin.css }] });
    edit(null);
  };
  const importFile = async (file: File) => {
    try {
      const raw = (await file.text()).replace(/^\uFEFF/, '');
      const json = /^\s*\{/.test(raw) ? JSON.parse(raw) : null;
      if (json?.spec === spec) {
        if (typeof json.css !== 'string') throw new Error('主题包缺少 CSS');
        open({ id: '', name: String(json.name || file.name), css: json.css });
      } else if (json) {
        const { theme } = readThemeFile(file.name, raw);
        const aliases: Record<string, string> = { '--pt-bg': 'bg', '--pt-surface': 'surface', '--pt-ink': 'ink', '--pt-ink-2': 'muted', '--pt-accent': 'blue', '--pt-line': 'line', '--pt-bubble-user': 'own', '--pt-bubble': 'reply' };
        const vars = Object.entries(theme.vars).filter(([k]) => aliases[k]).map(([k, v]) => `--pt-chat-${aliases[k]}: ${v};`).join('\n');
        open({ id: '', name: theme.name, css: `:scope {\n${vars}\n}\n${theme.css}` });
      } else {
        if (!raw.includes('{')) throw new Error('没有找到 CSS 规则');
        open({ id: '', name: file.name.replace(/\.css$/i, ''), css: raw });
      }
    } catch (e) { warn((e as Error).message); }
  };
  const remove = async () => {
    if (await desk.confirm({ title: '删除通讯主题', body: `删除「${selected.name}」并恢复默认外观？`, yes: '删除', danger: true }) !== null) set({ skin: '', skins: own.filter((v) => v.id !== selected.id) });
  };
  return <div className="pt-chat-skins"><div className="pt-row"><b>通讯主题</b>
    <select aria-label="通讯主题" value={selected.id} onChange={(e) => set({ skin: e.target.value })}>{[original, ...own].map((v) => <option value={v.id} key={v.id}>{v.name}</option>)}</select>
    <Button small icon="edit" onClick={() => open(selected.id ? selected : { id: '', name: '我的主题', css: template })}>编辑代码</Button>
    <FileButton icon="load" accept=".json,.css,.txt" onFiles={([file]) => { if (file) void importFile(file); }}>导入</FileButton>
    {selected.id && <><Button small onClick={() => void desk.save(selected.name + '.chat.json', JSON.stringify({ spec, name: selected.name, css: selected.css }, null, 2), 'application/json')}>导出主题包</Button>
    <Button small onClick={() => void desk.save(selected.name + '.css', selected.css, 'text/css;charset=utf-8')}>导出 CSS</Button>
    <Button small kind="danger" onClick={() => void remove()}>删除</Button></>}
  </div>{problem && <p role="alert">{problem}</p>}
  {editing && <Modal wide title="通讯主题 · 代码" onClose={() => edit(null)} foot={<>{editing.id && <Button disabled={!editing.name.trim()} onClick={() => save(editing, true)}>另存一份</Button>}<Button kind="main" disabled={!editing.name.trim()} onClick={() => save(editing)}>保存并使用</Button></>}>
    <Field label="主题名" value={editing.name} onChange={(name) => edit({ ...editing, name })}/>
    <div className="pt-chat-sample pt-chat-colors"><style>{scoped(editing.css, '.pt-chat-sample')}</style>
      <div className="pt-chat-head"><Icon name="left"/><b>聊天预览</b><Icon name="more"/></div>
      <div className="pt-chat-board"><div className="pt-chat-line"><div className="pt-chat-bubble">明天一起去看海吗？</div></div>
      <div className="pt-chat-line pt-chat-mine"><div className="pt-chat-bubble">好，老地方见。</div></div></div>
    </div>
    <p>样式只在通讯里生效。点选类名插入规则，可用 :scope 设置全局变量。</p>
    <div className="pt-filter">{['bubble', 'mine .pt-chat-bubble', 'head', 'item', 'line', 'face', 'board', 'nav', 'composer', 'post', 'thread'].map((s) => <button key={s} onClick={() => code.current?.insert(`\n.pt-chat-${s} {\n  \n}\n`)}>.pt-chat-{s}</button>)}</div>
    <Code handle={code} value={editing.css} onChange={(css) => edit((v) => v ? { ...v, css } : v)}/>
  </Modal>}
  </div>;
}
