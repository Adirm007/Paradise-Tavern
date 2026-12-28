/** The dressing room: every colour, face, frame, texture and line of CSS, changed while the whole panel wears it. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Area, Button, Chip, cx, Drop, Empty, Field, FileButton, Gauge, Pick, Rule, Slide, Switch, Tabs, Tap } from '../parts/basic';
import { useCard } from '../parts/art';
import { Code, type CodeHandle } from '../parts/Code';
import { Icon } from '../parts/Icon';
import { Modal } from '../parts/Modal';
import { Say } from '../stage/Prose';
import { desk, useDesk } from '../store/desk';
import { shrink } from '../store/media';
import { alter, carried, clone, dirty, dropTheme, isOwn, keepAndWear, receive, setVar, takeOff, wornId, wornTheme } from '../store/tailor';
import { rgbaOf, withAlpha } from '../theme/colour';
import { bundleOf, cssOf, outsideOf, readThemeFile } from '../theme/exchange';
import { FONT_CHOICES } from '../theme/fonts';
import { blankTheme, readTheme, tintVars, type Theme } from '../theme/model';
import { PRESET_LIST, PRESETS } from '../theme/presets';
import { HOOKS, TOKENS, type TokenInfo } from '../theme/tokens';

const swatchOf = (theme: Theme) => { const [bg, bg2, accent, ink] = PRESETS[theme.base].swatch as [string, string, string, string]; return { bg: theme.vars['--pt-bg'] ?? bg, bg2: theme.vars['--pt-bg-2'] ?? bg2, accent: theme.vars['--pt-accent'] ?? accent, ink: theme.vars['--pt-ink'] ?? ink, base: theme.base }; };
function Mannequin({ theme, on, worn, onPick }: { theme: Theme; on: boolean; worn: boolean; onPick: () => void }) {
  const { bg, bg2, accent, ink } = swatchOf(theme);
  return <button type="button" className={cx('pt-mannequin', on && 'is-on')} data-base={theme.base} aria-pressed={on} onClick={onPick} title={theme.note}><span className="pt-mannequin-art" style={{ background: `radial-gradient(120% 90% at 70% 0%, ${bg2}, ${bg} 70%)`, color: ink }}><i style={{ background: accent }} /><u style={{ borderColor: accent }}><b style={{ background: accent }} /><s /><s /></u></span><span className="pt-mannequin-name"><b>{theme.name}</b>{worn ? <Icon name="check" size={13} /> : null}</span></button>;
}

function Colour({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const seen = useMemo(() => rgbaOf(value), [value]);
  return <span className="pt-colour"><label style={{ background: value }}><input type="color" value={seen?.hex ?? '#000000'} aria-label="选颜色" onChange={(event) => onChange(withAlpha(event.target.value, seen?.alpha ?? 1))} /></label><input type="range" min={0} max={1} step={0.02} value={seen?.alpha ?? 1} aria-label="不透明度" title="不透明度" onChange={(event) => onChange(withAlpha(seen?.hex ?? '#000000', Number(event.target.value)))} /></span>;
}
function Token({ token, theme, shown }: { token: TokenInfo; theme: Theme; shown: string }) {
  const own = theme.vars[token.name];
  const value = own ?? shown;
  const set = (next: string) => setVar(theme, token.name, next);
  const [low, high, step, unit] = token.range ?? [0, 0, 0, ''];
  const fonts = [...theme.fonts.map((font) => ({ label: `${font.family}（自带）`, value: `"${font.family}", serif` })), ...FONT_CHOICES];
  return <div className={cx('pt-token', own !== undefined && 'is-own')} data-kind={token.kind}>
    <span title={token.hint}><b>{token.label}</b><code>{token.name}</code></span>
    {token.kind === 'color' ? <Colour value={value} onChange={set} /> : token.range ? <span className="pt-token-range"><input type="range" min={low} max={high} step={step} value={parseFloat(value) || 0} aria-label={token.label} onChange={(event) => set(`${event.target.value}${unit}`)} /><output>{value}</output></span> : token.kind === 'font' ? <select value={fonts.some((font) => font.value === value) ? value : ''} aria-label={token.label} onChange={(event) => set(event.target.value)}><option value="" disabled>{own ? '自定义写法' : '随底子'}</option>{fonts.map((font) => <option key={font.value} value={font.value}>{font.label}</option>)}</select> : null}
    {token.kind === 'color' || token.kind === 'font' || !token.range ? <input className="pt-token-text" value={value.length > 400 && own === undefined ? '（内置图样）' : value} spellCheck={false} aria-label={`${token.label}的写法`} onChange={(event) => { if (/[;{}]/.test(event.target.value.replace(/url\((?:"[^"]*"|'[^']*'|[^)]*)\)/g, ''))) return; set(event.target.value); }} /> : null}
    <Tap icon="again" tip="用回底子的值" size={14} disabled={own === undefined} onClick={() => setVar(theme, token.name, null)} />
  </div>;
}

const GROUPS = [...new Set(TOKENS.map((item) => item.group))];
function Tokens({ theme }: { theme: Theme }) {
  const [open, setOpen] = useState(GROUPS[0]!);
  const [find, setFind] = useState('');
  const shown = desk.dress?.vars ?? PRESETS[theme.base].vars;
  const word = find.trim().toLowerCase();
  const rows = word ? TOKENS.filter((item) => `${item.name} ${item.label} ${item.group} ${item.hint ?? ''}`.toLowerCase().includes(word)) : TOKENS.filter((item) => item.group === open);
  const [main, side] = [rgbaOf(shown['--pt-accent'] ?? '')?.hex ?? '#d8a657', rgbaOf(shown['--pt-accent-2'] ?? '')?.hex ?? '#7fa6c9'];
  const recolour = (accent: string, accent2: string) => alter(theme, { vars: { ...theme.vars, ...tintVars(theme.base, accent, accent2) }, tint: false });
  return <><section className="pt-board"><h4>一笔定调<small>改主色，描边、名牌、光晕一起跟上</small></h4><div className="pt-dyes"><label style={{ background: main }}><input type="color" value={main} onChange={(event) => recolour(event.target.value, side)} /><span>主色</span></label><label style={{ background: side }}><input type="color" value={side} onChange={(event) => recolour(main, event.target.value)} /><span>辅色</span></label><Switch on={theme.tint} onChange={(tint) => alter(theme, { tint })} label="随卡片封面着色" line="打开不同的卡，主色自动换成那张卡的颜色" /></div></section>
    <div className="pt-search"><Icon name="search" size={16} /><input value={find} placeholder="找一个变量，中文英文都行" onChange={(event) => setFind(event.target.value)} /></div>
    {word ? null : <div className="pt-filter">{GROUPS.map((name) => { const changed = TOKENS.filter((item) => item.group === name && item.name in theme.vars).length; return <button type="button" key={name} className={cx(open === name && 'is-on')} onClick={() => setOpen(name)}>{name}{changed ? <em>{changed}</em> : null}</button>; })}</div>}
    <div className="pt-tokens">{rows.map((token) => <Token key={token.name} token={token} theme={theme} shown={shown[token.name] ?? ''} />)}{!rows.length ? <p className="pt-dim">没有这个变量</p> : null}</div>
    {Object.keys(theme.vars).length ? <Button small icon="again" onClick={() => alter(theme, { vars: {} })}>全部用回底子（已改 {Object.keys(theme.vars).length} 处）</Button> : null}</>;
}

function Backdrop({ theme }: { theme: Theme }) {
  const { backdrop } = theme;
  const [busy, setBusy] = useState(false);
  const set = (patch: Partial<Theme['backdrop']>) => alter(theme, { backdrop: { ...backdrop, ...patch } });
  const take = async ([file]: File[]) => {
    if (!file) return;
    setBusy(true);
    const own = isOwn(theme) ? theme : { ...theme, id: `th-${crypto.randomUUID().slice(0, 8)}`, name: `${theme.name} · 我的`, note: '' };
    await desk.run(async () => { const blob = /gif|svg/.test(file.type) || file.size < 1_500_000 ? file : await shrink(file, 2560, 1600, 0.88).catch(() => file as Blob); const asset = await desk.addAsset(`theme:${own.id}`, blob, file.name); desk.set({ fitting: { ...own, backdrop: { ...backdrop, asset, url: '' } } }); });
    setBusy(false);
  };
  const has = Boolean(backdrop.asset || backdrop.url);
  return <><section className="pt-board"><h4>布景<small>六套手绘布景，会动，会随主色变</small></h4><div className="pt-swatches is-scenes">{PRESET_LIST.map((item) => <button type="button" key={item.id} className={cx(theme.base === item.id && 'is-on')} title={item.line} onClick={() => alter(theme, { base: item.id })}><i style={{ background: `linear-gradient(135deg, ${item.swatch[0]} 0 38%, ${item.swatch[1]} 38% 62%, ${item.swatch[2]} 62% 84%, ${item.swatch[3]} 84%)` }} /><span>{item.name}</span></button>)}</div><p className="pt-dim">换底子会连同边框、花饰、布景一起换；你改过的变量会保留。</p><Slide label="飘动的微粒" min={0} max={3} step={0.1} unit="×" value={theme.particles} onChange={(particles) => alter(theme, { particles })} /><Slide label="随鼠标的景深" min={0} max={3} step={0.1} unit="×" value={theme.parallax} onChange={(parallax) => alter(theme, { parallax })} /></section>
    <section className="pt-board"><h4>自己的背景图</h4><div className="pt-row"><FileButton icon="image" kind={has ? 'line' : 'main'} accept="image/*" disabled={busy} onFiles={(files) => void take(files)}>{busy ? '正在挂上…' : has ? '换一张' : '选一张图'}</FileButton>{has ? <Button kind="quiet" icon="close" onClick={() => set({ asset: '', url: '' })}>取下</Button> : null}</div><Field label="或者填图片网址" value={backdrop.url} placeholder="https://…" onChange={(url) => set({ url, ...(url ? { asset: '' } : {}) })} />{has ? <><Pick label="铺法" value={backdrop.fit} options={[{ value: 'cover', label: '铺满' }, { value: 'contain', label: '完整显示' }, { value: 'tile', label: '平铺' }]} onChange={(fit) => set({ fit: fit as 'cover' })} /><Slide label="压暗" min={0} max={0.95} step={0.05} value={backdrop.dim} onChange={(dim) => set({ dim })} /><Slide label="虚化" min={0} max={40} step={1} unit="px" value={backdrop.blur} onChange={(blur) => set({ blur })} /><Switch on={backdrop.scenery} onChange={(scenery) => set({ scenery })} label="和手绘布景叠在一起" /></> : null}</section></>;
}

function Faces({ theme }: { theme: Theme }) {
  const [busy, setBusy] = useState(false);
  const shown = desk.dress?.vars ?? {};
  const take = async (files: File[]) => { setBusy(true); let own = isOwn(theme) ? theme : { ...theme, id: `th-${crypto.randomUUID().slice(0, 8)}`, name: `${theme.name} · 我的`, note: '' }; await desk.run(async () => { for (const file of files) { const family = file.name.replace(/\.[^.]+$/, '').replace(/["\\;{}]/g, '').slice(0, 50) || '自带字体'; const asset = await desk.addAsset(`theme:${own.id}`, file, file.name); own = { ...own, fonts: [...own.fonts.filter((font) => font.family !== family), { family, asset }] }; } desk.set({ fitting: own }); }); setBusy(false); };
  const roles: [string, string, string][] = [['--pt-font-display', '标题', '乐园书库 Paradise 128'], ['--pt-font-label', '小标题与名牌', '第七幕 · 雾港的灯'], ['--pt-font-body', '正文', '灯影落在书脊上，像一行没写完的字。'], ['--pt-font-ui', '界面', '继续 · 存下 · 回到书库'], ['--pt-font-num', '数字', '0123456789 / 72%']];
  return <><section className="pt-board"><h4>五种场合</h4>{roles.map(([name, label, sample]) => { const token = TOKENS.find((item) => item.name === name)!; return <div className="pt-face" key={name}><p style={{ fontFamily: `var(${name})` }}>{sample}</p><Token token={{ ...token, label }} theme={theme} shown={shown[name] ?? ''} /></div>; })}</section>
    <section className="pt-board"><h4>自带字体<small>TTF、OTF、WOFF2，存在本机</small></h4>{theme.fonts.map((font) => <div className="pt-face is-own" key={font.asset}><p style={{ fontFamily: `"${font.family}"` }}>{font.family}　永和九年，岁在癸丑</p><Tap icon="trash" tip={`移除 ${font.family}`} size={15} onClick={() => alter(theme, { fonts: theme.fonts.filter((item) => item.asset !== font.asset) })} /></div>)}<FileButton icon="load" accept=".ttf,.otf,.woff,.woff2" multiple disabled={busy} onFiles={(files) => void take(files)}>{busy ? '正在装入…' : '放进一种字体'}</FileButton><p className="pt-dim">装好后，在上面五个场合里选它。字体文件的许可请自行确认。</p></section></>;
}

const SNIPPETS: [string, string][] = [
  ['圆头像', '.pt-portrait { border-radius: 50%; clip-path: none; }\n'], ['首字放大', '.pt-narr.is-first p:first-child::first-letter { font-size: 3.2em; float: left; line-height: .9; margin: .06em .12em 0 0; color: var(--pt-accent); }\n'], ['对白加粗', '.pt-line { font-weight: 600; }\n'], ['旁白斜体', '.pt-narr { font-style: italic; opacity: .92; }\n'], ['段首缩进', '.pt-narr p { text-indent: 2em; }\n'], ['毛玻璃更透', ':root { --pt-surface: color-mix(in srgb, var(--pt-bg) 55%, transparent); --pt-blur: 26px; }\n'], ['只给这张卡', ':root[data-card="卡的 id"] .pt-narr { }\n'], ['隐藏状态变化', '.pt-changes { display: none; }\n'], ['老电影颗粒', '.pt-scenery { filter: sepia(.35) contrast(1.05); }\n'],
];
function Sheet({ theme }: { theme: Theme }) {
  const code = useRef<CodeHandle>(null);
  const [guide, setGuide] = useState(false);
  const outside = outsideOf(theme);
  return <><p className="pt-dim">写到哪里，界面就变到哪里。写坏了也不怕：左下角的盾牌，或 Ctrl+Alt+0，随时回到原样。</p>
    <div className="pt-filter">{SNIPPETS.map(([label, text]) => <button type="button" key={label} onClick={() => code.current?.insert(text)}>{label}</button>)}<button type="button" className={cx(guide && 'is-on')} onClick={() => setGuide(!guide)}><Icon name="lore" size={13} /> 名字对照表</button></div>
    {guide ? <div className="pt-hooks">{HOOKS.map((group) => <details key={group.group} className="pt-record"><summary><b>{group.group}</b><small>{group.rows.length}</small></summary><div>{group.rows.map(([name, line]) => <button type="button" key={name} onClick={() => code.current?.insert(`${name.split(' / ')[0]} {\n  \n}\n`)}><code>{name}</code><span>{line}</span></button>)}</div></details>)}<p className="pt-dim">点一行就写进代码。酒馆主题常用的 #chat、.mes、.mes_text、.name_text、.avatar、--SmartTheme… 在这里同样有效。</p></div> : null}
    <Code value={theme.css} handle={code} onChange={(css) => { if (css !== theme.css) alter(desk.get().fitting ?? theme, { css }); }} />
    {outside.length ? <p className="pt-notice"><Icon name="globe" size={15} />用到了外部站点：{outside.map((item) => item.replace('https://', '')).join('、')}。存下后关掉面板再打开一次，反重力才会放行。</p> : null}</>;
}

/** A little of everything, so a change shows without leaving the room. */
export function Specimen() {
  return <div className="pt-specimen" aria-label="样片">
    <div className="pt-panel pt-specimen-page"><p className="pt-place"><span>旧港 · 灯塔下</span></p><div className="pt-narr is-first"><p>潮声退到很远的地方。灯塔的光每隔七秒扫过一次，把她的侧脸照亮，又还给夜色。</p></div><Say who="守灯人" mood="压低声音" text="你来得比信上说的早。先进来，“别让风把灯吹灭了”。" /><Say who="守灯人" text="（她手里那封信，封口还是完好的。）" inner /><Say who="你" text="我在路上看见了第二盏灯。" user /><div className="pt-choices"><div className="pt-choice"><button type="button"><i>1</i><span><b>跟她进去</b><small>灯塔里有别人的脚步声</small></span></button></div><div className="pt-choice"><button type="button"><i>2</i><span><b>先问信的事</b></span></button></div></div></div>
    <div className="pt-panel pt-specimen-side"><h3>守灯人</h3><Gauge label="体力" value={72} max={100} /><Gauge label="灯油" value={18} max={100} /><div className="pt-tags"><Chip tone="accent">旧港</Chip><Chip tone="good">信任 +4</Chip><Chip tone="bad">伤势</Chip><Chip>深夜</Chip></div><Rule /><div className="pt-row"><Button kind="main" icon="quill">落子</Button><Button icon="save">存下</Button><Button kind="quiet">算了</Button></div><Field value="还记得钥匙在谁那里吗" onChange={() => undefined} /></div>
  </div>;
}

function ImportDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState('');
  const [problem, setProblem] = useState('');
  const bring = async (name: string, body: string) => { try { await receive(readThemeFile(name, body)); onClose(); } catch (error) { setProblem((error as Error).message); } };
  return <Modal title="导入主题" wide onClose={onClose} foot={<Button kind="main" disabled={!text.trim()} onClick={() => void bring('粘贴的主题', text)}>穿上试试</Button>}><Drop hint="放下主题文件" onFiles={([file]) => void file?.text().then((body) => bring(file.name, body))}><p>乐园书库的主题包、酒馆的主题 JSON、一段 CSS，都认得出来。</p><FileButton icon="load" accept=".json,.css,.txt" onFiles={([file]) => void file!.text().then((body) => bring(file!.name, body))}>选文件</FileButton><Area label="或者粘贴在这里" value={text} onChange={(value) => { setText(value); setProblem(''); }} rows={8} spellCheck={false} />{problem ? <p className="pt-notice"><Icon name="warn" size={15} />{problem}</p> : null}</Drop></Modal>;
}

type Room = 'tokens' | 'backdrop' | 'faces' | 'sheet';
export function Workshop({ wide }: { wide: boolean }) {
  const library = useDesk((state) => state.library!);
  const card = useDesk((state) => state.story?.card ?? null);
  const fitting = useDesk((state) => state.fitting);
  const safe = useDesk((state) => state.safe);
  const { look } = useCard(card);
  const [room, setRoom] = useState<Room>('tokens');
  const [importing, setImporting] = useState(false);
  const [scope, setScope] = useState<'all' | 'card'>(card && desk.prefOf(`ui.theme:${card.id}`, '') ? 'card' : 'all');
  const worn = wornId(card?.id);
  const theme = useMemo(() => fitting ?? wornTheme(card?.id, look), [fitting, worn, library.themes, look, card?.id]);
  const own = library.themes.map(readTheme);
  const changed = dirty(theme);
  const top = useRef<HTMLDivElement>(null);
  useEffect(() => { if (!wide) top.current?.scrollIntoView({ block: 'nearest' }); }, [room]);
  const pick = async (next: Theme | null) => { if (await takeOff()) desk.set({ fitting: next }); };
  const out = async (kind: 'json' | 'css') => { const file = theme.name.replace(/[\\/:*?"<>|]/g, '_'); if (kind === 'css') { desk.save(`${file}.css`, cssOf(theme), 'text/css;charset=utf-8'); if (theme.backdrop.asset || theme.fonts.length) desk.toast('info', 'CSS 里不含背景图和字体，要完整带走请导出主题包'); } else { const made = await desk.run(async () => bundleOf(theme, await carried(theme))); if (made) desk.save(`${file}.paradise-theme.json`, made, 'application/json'); } };
  const auto = blankTheme(look?.base ?? 'library', { id: 'auto', name: '随卡', tint: true, note: '每张卡自己的装帧' });
  return <div className="pt-workshop" data-room={room}>
    <aside className="pt-wardrobe"><div className="pt-bar"><h2><Icon name="palette" size={19} />衣橱</h2><Button small icon="load" onClick={() => setImporting(true)}>导入</Button></div>
      <div className="pt-mannequins"><Mannequin theme={auto} on={theme.id === 'auto'} worn={worn === 'auto'} onPick={() => void pick(worn === 'auto' ? null : auto)} />{PRESET_LIST.map((item) => <Mannequin key={item.id} theme={blankTheme(item.id)} on={theme.id === item.id} worn={worn === item.id} onPick={() => void pick(blankTheme(item.id))} />)}{own.map((item) => <Mannequin key={item.id} theme={theme.id === item.id ? theme : item} on={theme.id === item.id} worn={worn === item.id} onPick={() => void (theme.id === item.id ? null : pick(item))} />)}{isOwn(theme) && !own.some((item) => item.id === theme.id) ? <Mannequin theme={theme} on worn={false} onPick={() => undefined} /> : null}</div></aside>
    <section className="pt-cutting pt-panel" ref={top}>
      {safe ? <div className="pt-notice is-safe"><Icon name="shield" size={18} /><p>现在是安全模式，面板穿着内置外观。写到一半的都还在，照常改，改好再恢复。</p><Button small kind="main" onClick={() => void desk.safety(false)}>恢复样式</Button></div> : null}
      <header className="pt-cutting-head">{isOwn(theme) ? <input className="pt-theme-name" value={theme.name} maxLength={60} aria-label="主题名字" onChange={(event) => alter(theme, { name: event.target.value })} /> : <h2>{theme.name}</h2>}<p>{isOwn(theme) ? theme.note || '你自己的一套' : `${theme.note}。动手一改，就会自动另存成你自己的一套。`}</p>
        <div className="pt-row"><Button small icon="copy" onClick={() => void desk.run(async () => { desk.set({ fitting: await clone(theme.id === 'auto' ? { ...theme, name: '新主题' } : theme) }); })}>克隆</Button><Button small icon="save" onClick={() => void out('json')}>导出主题包</Button><Button small icon="file" onClick={() => void out('css')}>导出 CSS</Button>{isOwn(theme) && own.some((item) => item.id === theme.id) ? <Button small kind="danger" icon="trash" onClick={() => void dropTheme(theme)}>删除</Button> : null}</div></header>
      <div className="pt-dialogues"><span>对白</span>{([['plate', '名牌', '立绘与名牌，像视觉小说'], ['bubble', '气泡', '一来一回，像聊天'], ['script', '剧本', '名字在左，话在右']] as const).map(([id, label, line]) => <button type="button" key={id} data-kind={id} className={cx(theme.dialogue === id && 'is-on')} aria-pressed={theme.dialogue === id} title={line} onClick={() => alter(theme, { dialogue: id })}><i><b /><u /><u /></i>{label}</button>)}</div>
      <Tabs label="工坊" value={room} onChange={setRoom} items={[{ id: 'tokens', label: '变量', icon: 'gauge', badge: Object.keys(theme.vars).length }, { id: 'backdrop', label: '布景', icon: 'image' }, { id: 'faces', label: '字体', icon: 'edit' }, { id: 'sheet', label: '代码', icon: 'page', ...(theme.css.trim() ? { badge: theme.css.split('\n').length } : {}) }]} />
      <div className="pt-cutting-body">{room === 'tokens' ? <Tokens theme={theme} /> : room === 'backdrop' ? <Backdrop theme={theme} /> : room === 'faces' ? <Faces theme={theme} /> : <Sheet key={theme.id} theme={theme} />}</div>
      <footer className="pt-fitbar" data-changed={changed}><span>{changed ? '有没存下的改动' : fitting ? '正在试穿' : '正穿着'}</span>{card ? <Pick value={scope} options={[{ value: 'all', label: '所有地方' }, { value: 'card', label: `只给「${card.title.slice(0, 12)}」` }]} onChange={(value) => setScope(value as 'all')} /> : null}{fitting ? <Button kind="quiet" onClick={() => void takeOff()}>{changed ? '放弃改动' : '脱下'}</Button> : null}<Button kind="main" icon="check" disabled={!fitting && !(card && scope === 'card' && desk.prefOf<string>(`ui.theme:${card.id}`, '') !== theme.id)} onClick={() => void keepAndWear(theme, card ? scope : 'all')}>{changed ? '存下并穿上' : '穿上'}</Button></footer>
    </section>
    <section className="pt-mirror"><div className="pt-bar"><h2><Icon name="eye" size={19} />样片</h2>{desk.get().story ? <Button small icon="stage" onClick={() => desk.go({ at: 'stage' })}>去舞台上看</Button> : null}</div><Specimen /><div className="pt-row"><Button small icon="shield" onClick={() => void desk.safety(!safe)}>{safe ? '恢复样式' : '安全模式'}</Button><Button small icon="again" onClick={() => void desk.confirm({ title: '全部恢复默认外观？', body: '所有卡都改回“随卡”，字号还原。你存下的主题还在衣橱里。', yes: '恢复' }).then(async (yes) => { if (!yes) return; desk.set({ fitting: null, trial: null }); for (const key of Object.keys(library.prefs)) if (/^ui\.theme(?::|$)|^ui\.size$/.test(key)) await desk.pref(key, null); desk.toast('good', '已经恢复默认外观'); })}>恢复默认外观</Button></div></section>
    {importing ? <ImportDialog onClose={() => setImporting(false)} /> : null}
  </div>;
}
