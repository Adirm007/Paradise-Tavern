/** Standing instructions of the player's own, and what the writer may really do. Nothing chosen means nothing added. */
import { useState } from 'react';
import { ABILITIES, readAbilities, type AbilityId, type AbilityLevel } from '../../shared/abilities';
import { newBlock, newPreset, onePerGroup, promptMarkdown, readPromptFile, renewPreset, type PromptBlock, type PromptPreset } from '../../shared/prompts';
import { Area, Button, cx, Drop, Empty, Field, FileButton, Switch, Tabs, Tap } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { Modal } from '../parts/Modal';
import { Backup } from '../parts/Backup';
import { resolveLiveEvolution } from '../../shared/evolution';
import { desk, useDesk } from '../store/desk';
import { count } from '../store/text';

const part = (title: string, text: string, place: PromptBlock['place'] = 'base') => newBlock({ title, text, place });
const STARTERS: { name: string; line: string; parts: () => PromptBlock[] }[] = [
  { name: '空白', line: '从头自己写', parts: () => [part('写作要求', '')] },
  { name: '细腻长文', line: '动作、气味、停顿都写足', parts: () => [part('笔法', '写得慢一些。动作要落到具体的手势、触感和声音上，情绪借动作和环境带出来，不直接点明。对白像真的在说话，允许停顿、打断、答非所问。'), part('临场提醒', '这一幕至少写到场面发生一次真正的变化。避免总结式收尾，避免“仿佛”“似乎”连用。', 'turn')] },
  { name: '轻快对白', line: '短句、多来回、少铺陈', parts: () => [part('笔法', '以对白推进，旁白每段不超过两句。角色之间要有来有回，允许拌嘴和玩笑。篇幅控制在五百字上下。')] },
  { name: '留白短章', line: '点到为止，余味留给你', parts: () => [part('笔法', '句子短，形容词少。只写看得见、听得到的东西，不解释角色在想什么。每一幕停在一个动作或一样物件上，不作总结。篇幅三百到六百字。')] },
  { name: '第二人称', line: '用“你”来写，像身在其中', parts: () => [part('视角', '全程用第二人称“你”称呼玩家角色，只写你能看见、听见、碰到的事。你不在场的事不写；别人的心思，只能从神情和举动上看出来。')] },
  { name: '只演对方', line: '绝不替你说话做决定', parts: () => [part('分寸', '玩家角色只由玩家来演。不替他说话，不替他做决定，不写他的内心，也不替他完成没有说过的动作。需要他回应时，就停在那里等。'), part('临场提醒', '写完检查一遍：有没有哪一句话、哪个决定是替玩家做的？有就删掉。', 'turn')] },
  { name: '一次一小步', line: '不跳时间，不急着推剧情', parts: () => [part('节奏', '一幕只推进一小步，时间连着往下走，不跳到第二天，不用几句话带过一段路。重大的转折先给出苗头，让玩家有机会插手，再让它发生。')] },
  { name: '世界自己在转', line: '每个人都有自己的事要忙', parts: () => [part('群像', '在场的每个人都有自己的打算、情绪和知道的事，不围着玩家转。他们会拒绝、会误会、会先去忙自己的，会记仇也会记恩。没有理由知道的事，就不知道。'), part('幕后', '隔几幕让不在场的人或势力往前走一步，用传闻、来信、街上的变化透露出来，不直接告诉玩家全部。')] },
];

function Preset({ preset, onChange, onDone }: { preset: PromptPreset; onChange: (preset: PromptPreset) => void; onDone: () => void }) {
  const [held, setHeld] = useState(-1);
  const [over, setOver] = useState(-1);
  const [tying, setTying] = useState('');
  const put = (index: number, patch: Partial<PromptBlock>) => onChange({ ...preset, blocks: onePerGroup(preset.blocks.map((block, at) => (at === index ? { ...block, ...patch } : block)), preset.blocks[index]!.id) });
  const groups = [...new Set(preset.blocks.flatMap((block) => (block.group ? [block.group] : [])))];
  const move = (from: number, to: number) => { if (to < 0 || to >= preset.blocks.length || from === to) return; const blocks = [...preset.blocks]; const [item] = blocks.splice(from, 1); blocks.splice(to, 0, item!); onChange({ ...preset, blocks }); };
  const size = (place: PromptBlock['place']) => preset.blocks.filter((block) => block.on && block.place === place).reduce((sum, block) => sum + block.text.length, 0);
  return <div className="pt-ruling"><div className="pt-grid2"><Field label="名字" value={preset.name} onChange={(name) => onChange({ ...preset, name })} /><Field label="备注" value={preset.note} onChange={(note) => onChange({ ...preset, note })} placeholder="给自己看的，不会交给主笔" /></div>
    <p className="pt-dim">开着的段落会原样交给主笔：“开场交代”只在新对话开头和你改动之后送一次，约 {count(size('base'))} 字；“每幕提醒”每一幕都送，约 {count(size('turn'))} 字，短一点更省。</p>
    <ol className="pt-blocks">{preset.blocks.map((block, index) => <li key={block.id} className={cx('pt-block', !block.on && 'is-off', held === index && 'is-held', over === index && held >= 0 && 'is-over')} onDragOver={(event) => { if (held >= 0) { event.preventDefault(); setOver(index); } }} onDrop={(event) => { if (held >= 0) { event.preventDefault(); event.stopPropagation(); move(held, index); } setHeld(-1); setOver(-1); }}>
      <header><span className="pt-grip" draggable title="拖动换位置" onDragStart={(event) => { event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('text/plain', String(index)); setHeld(index); }} onDragEnd={() => { setHeld(-1); setOver(-1); }}><Icon name="menu" size={16} /></span><label className={cx('pt-tick', block.group && 'is-one')}><input type="checkbox" checked={block.on} aria-label={`启用 ${block.title}`} onChange={(event) => put(index, { on: event.target.checked })} /><i /></label><input value={block.title} aria-label="段落名" onChange={(event) => put(index, { title: event.target.value })} />
        <span className="pt-place-pick" role="radiogroup" aria-label="什么时候送">{([['base', '开场交代'], ['turn', '每幕提醒']] as const).map(([place, label]) => <button type="button" role="radio" key={place} aria-checked={block.place === place} className={cx(block.place === place && 'is-on')} onClick={() => put(index, { place })}>{label}</button>)}</span>
        <Tap icon="link" tip={block.group ? `「${block.group}」只开一个，点这里改` : '和别的段落几选一'} size={14} on={Boolean(block.group) || tying === block.id} onClick={() => setTying(tying === block.id ? '' : block.id)} />
        <Tap icon="up" tip="上移" size={14} disabled={!index} onClick={() => move(index, index - 1)} /><Tap icon="down" tip="下移" size={14} disabled={index === preset.blocks.length - 1} onClick={() => move(index, index + 1)} /><Tap icon="trash" tip="删掉这段" size={14} onClick={() => onChange({ ...preset, blocks: preset.blocks.filter((_item, at) => at !== index) })} /></header>
      {tying === block.id ? <div className="pt-tie"><input value={block.group ?? ''} autoFocus aria-label="同组的名字" placeholder="给这一组起个名字，比如“篇幅”" onChange={(event) => { const { group: _old, ...rest } = block; const name = event.target.value; onChange({ ...preset, blocks: preset.blocks.map((item, at) => (at === index ? (name ? { ...rest, group: name } : rest) : item)) }); }} onKeyDown={(event) => { if (event.key === 'Enter') { put(index, {}); setTying(''); } }} />{groups.filter((name) => name !== block.group).map((name) => <button type="button" key={name} onClick={() => { put(index, { group: name }); setTying(''); }}>{name}</button>)}<small>同一组里只开一个，开了这个就关掉别的。留空就不分组。</small></div> : block.group ? <p className="pt-tied">「{block.group}」几选一</p> : null}
      <Area value={block.text} onChange={(text) => put(index, { text })} rows={3} max={640} aria-label={`${block.title}的内容`} placeholder="想让主笔一直记着的话" /></li>)}</ol>
    <div className="pt-row"><Button small icon="plus" onClick={() => onChange({ ...preset, blocks: [...preset.blocks, newBlock()] })}>加一段</Button><i className="pt-gap" /><Button small icon="save" onClick={() => { desk.save(`${preset.name}.md`, promptMarkdown(preset), 'text/markdown;charset=utf-8'); }}>导出 .md</Button><Button small icon="save" onClick={() => desk.save(`${preset.name}.json`, JSON.stringify(preset, null, 2), 'application/json')}>导出 JSON</Button><Button kind="main" icon="check" onClick={onDone}>存下</Button></div>
  </div>;
}

function Prompts() {
  const library = useDesk((state) => state.library!);
  const story = useDesk((state) => state.story);
  const [draft, setDraft] = useState<PromptPreset | null>(null);
  const [adding, setAdding] = useState(false);
  const [paste, setPaste] = useState('');
  const active = library.prefs['prompt.active'];
  const kept = draft ? library.prompts.find((item) => item.id === draft.id) : undefined;
  const changed = Boolean(draft && JSON.stringify(kept) !== JSON.stringify(draft));
  const edit = async (next: PromptPreset | null) => { if (changed && draft) { const yes = await desk.confirm({ title: '不要这些改动了？', body: `「${draft.name}」还没有存下。`, yes: '不要了', danger: true }); if (!yes) return; } setDraft(next ? structuredClone(next) : null); };
  const save = async (preset: PromptPreset) => desk.run(async () => { await desk.call('prompt.save', { preset: { ...preset, name: preset.name.trim() || '未命名' } }); return true; }, '存下了，下一幕就生效');
  /** The file's own switches decide; the same set brought in again is renewed in place, and what was switched here stays. */
  const bring = async (name: string, text: string) => {
    try {
      const read = readPromptFile(name, text);
      const old = library.prompts.find((item) => item.name === read.preset.name);
      const preset = old ? renewPreset(old, read) : read.preset;
      const done = await desk.run(async () => { await desk.call('prompt.save', { preset }); return true; });
      if (!done) return;
      setAdding(false); setPaste(''); setDraft(preset);
      const [on, off] = [preset.blocks.filter((item) => item.on).length, preset.blocks.filter((item) => !item.on).length];
      const line = `${old ? '更新了' : '收好了'}「${preset.name}」：开着 ${on} 段${off ? `，关着 ${off} 段` : ''}${old && read.marked.length < preset.blocks.length ? '，文件里没写开关的照你原来的' : ''}`;
      if (old) desk.toast('good', line, { label: '另存成一套', run: () => void desk.run(async () => { const other = { ...read.preset, name: `${read.preset.name} · 新` }; await desk.call('prompt.save', { preset: other }); await desk.call('prompt.save', { preset: old }); setDraft(other); return true; }, '原来那套没动，新的另存了一份') }); else desk.toast('good', line);
      for (const note of read.notes) desk.toast('info', note);
    } catch (error) { desk.toast('error', (error as Error).message); }
  };
  const remove = async (preset: PromptPreset) => { const yes = await desk.confirm({ title: `删掉「${preset.name}」？`, body: '正在用它的故事会改回沿用反重力默认。', yes: '删掉', danger: true }); if (yes) { setDraft(null); await desk.run(() => desk.call('prompt.remove', { id: preset.id }), '已经删掉'); } };
  const use = (id: string | null) => void desk.pref('prompt.active', id).then(desk.sync);
  const here = (id: string | null) => void desk.run(() => desk.call('story.house', { story: story!.id, id }), '只对这段故事生效');
  const row = (id: string, name: string, line: string, preset?: PromptPreset) => { const on = preset ? active === id : !active; return <article key={id} className={cx('pt-ruleset', on && 'is-on', draft?.id === id && 'is-open')}><button type="button" className="pt-ruleset-main" role="radio" aria-checked={on} onClick={() => use(preset ? id : null)}><i /><span><b>{name}</b><small>{line}</small></span></button>{story ? <Button small kind={story.ownHouse && (story.house?.id ?? 'none') === id ? 'main' : 'quiet'} tip="只给正翻开的这段故事用" onClick={() => here(story.ownHouse && (story.house?.id ?? 'none') === id ? null : id)}>{story.ownHouse && (story.house?.id ?? 'none') === id ? '这段故事在用' : '只给这段故事'}</Button> : null}{preset ? <><Tap icon="edit" tip="编辑" size={15} on={draft?.id === id} onClick={() => void edit(draft?.id === id ? null : preset)} /><Tap icon="copy" tip="克隆" size={15} onClick={() => { const copy: PromptPreset = { ...structuredClone(preset), id: newPreset('').id, name: `${preset.name} · 副本` }; void save(copy).then((done) => { if (done) setDraft(copy); }); }} /><Tap icon="trash" tip="删除" size={15} onClick={() => void remove(preset)} /></> : null}</article>; };
  return <Drop hint="放下 AGENTS.md、.md 或酒馆预设 JSON" onFiles={([file]) => void file?.text().then((text) => bring(file.name, text))}>
    <section className="pt-board"><h4>写给主笔的规矩<small>圆点是全局用哪一套</small></h4><p className="pt-dim">就像你自己的 AGENTS.md，只在演这里的故事时生效。换一套只要点一下，什么都不选就完全沿用反重力自己的默认，不多加一个字。</p>
      <div className="pt-rulesets" role="radiogroup" aria-label="提示词预设">{row('none', '沿用反重力默认', '什么也不加')}{library.prompts.map((item) => row(item.id, item.name, [item.note, `${item.blocks.filter((block) => block.on).length}/${item.blocks.length} 段`, `${count(item.blocks.filter((block) => block.on).reduce((sum, block) => sum + block.text.length, 0))} 字`].filter(Boolean).join(' · '), item))}</div>
      <div className="pt-row"><Button small icon="plus" kind="main" onClick={() => setAdding(true)}>新的一套</Button><FileButton small icon="load" accept=".md,.txt,.json" multiple onFiles={(files) => void files.reduce((before, file) => before.then(() => file.text()).then((text) => bring(file.name, text)), Promise.resolve())}>导入 .md / 酒馆预设</FileButton></div></section>
    {draft ? <section className="pt-board"><h4>编辑「{draft.name}」{changed ? <small>有没存下的改动</small> : null}</h4><Preset preset={draft} onChange={setDraft} onDone={() => void save(draft)} /></section> : null}
    {adding ? <Modal title="新的一套规矩" onClose={() => setAdding(false)} wide foot={<Button kind="main" disabled={!paste.trim()} onClick={() => void bring('粘贴的规矩.md', paste)}>用粘贴的内容</Button>}><div className="pt-starters">{STARTERS.map((item) => <button type="button" key={item.name} onClick={() => { const preset = newPreset(item.name === '空白' ? '我的规矩' : item.name, item.parts()); void save(preset).then((done) => { if (done) { setAdding(false); setDraft(preset); } }); }}><b>{item.name}</b><small>{item.line}</small></button>)}</div><Area label="或者粘贴现成的提示词" value={paste} onChange={setPaste} rows={7} placeholder={'## [x] 笔法\n写得慢一些……\n\n## [ ] 禁忌\n……\n\n## (x) 篇幅 / 长文\n……\n\n## ( ) 篇幅 / 短章\n……'} hint="按 ## 标题拆成段落。[x] 开着，[ ] 先关着；(x) 和 ( ) 是几选一；标题末尾写（每幕提醒）就每一幕都送。什么都不写就开着。" /></Modal> : null}
  </Drop>;
}

/** Shared by the house rules, settings and the open story. Changes only take effect on receipt. */
export function LiveEvolution({ here = false }: { here?: boolean }) {
  const library = useDesk(state => state.library?.liveEvolution);
  const story = useDesk(state => state.story);
  const saving = useDesk(state => state.savingPolicy);
  const global = library?.global ?? story?.liveEvolution?.global ?? false;
  const policy = story?.liveEvolution ?? resolveLiveEvolution(global);
  const active = here ? policy : resolveLiveEvolution(global);
  return <fieldset className="pt-board pt-evolution" disabled={saving} aria-busy={saving}
    data-live-evolution={here ? 'story' : 'global'} data-effective={active.effective} data-source={active.source}>
    <h4>边玩边扩展<small>实验 · 默认关闭</small></h4>
    {here && story ? <div className="pt-evolution-options" role="radiogroup" aria-label="本故事边玩边扩展">
      {([['inherit', '跟随全局'], ['on', '开启'], ['off', '关闭']] as const).map(([value, label]) =>
        <label key={value}><input type="radio" name="live-evolution" value={value} checked={policy.story === value}
          onChange={() => void desk.setLiveEvolution({ story: story.id, value })} /><span>{label}</span></label>)}
    </div> : <Switch name="全局边玩边扩展" label="允许主笔为游玩中的故事编写新机制"
      on={global} onChange={value => void desk.setLiveEvolution({ global: value })} />}
    <p role="status">{saving ? '正在保存…' : `${here ? '本故事' : '书库'}当前${active.effective ? '开启' : '关闭'} · ${active.source === 'story' ? '本故事单独设置' : '全局设置'}`}
      {here ? `（全局${global ? '开' : '关'}）` : story && policy.source === 'story' ? `。「${story.title}」单独设为${policy.effective ? '开启' : '关闭'}。` : null}</p>
    <p className="pt-dim">开启后可在本幕新增规则、工具和视图，可能额外消耗主笔用量。关闭后暂停尚未生效的扩展，首编增强和既有修订继续运行，正常游玩仍可能产生用量。</p>
  </fieldset>;
}

function Powers() {
  const saved = useDesk((state) => state.library!.prefs['engine.abilities']);
  const story = useDesk((state) => state.story);
  const levels = readAbilities(saved);
  const set = (id: AbilityId, level: AbilityLevel) => void desk.pref('engine.abilities', { ...levels, [id]: level }).then(desk.sync);
  return <section className="pt-board"><h4>主笔的真本事<small>对所有故事生效</small></h4><p className="pt-dim">单次回复只能假装查过、画过、算过。这里每一项都是真的工具调用：打开之后，角色发来的照片是真画出来的，查到的消息是真从网上找到的，账目是真算过的。</p>
    {ABILITIES.map((item) => <div className="pt-ability" key={item.id}><div><b>{item.title}</b><small>{item.player}</small></div><span role="radiogroup" aria-label={item.title}>{([['off', '关'], ['auto', '需要时'], ['more', '多用']] as const).map(([level, label]) => <button type="button" role="radio" key={level} aria-checked={levels[item.id] === level} className={cx(levels[item.id] === level && 'is-on')} onClick={() => set(item.id, level)}>{label}</button>)}</span></div>)}
    <div className="pt-ability is-fixed"><div><b>看你递来的东西</b><small>图片、文件、链接，主笔一定先打开看过，再写对方的反应。</small></div><span>一直开着</span></div>
    {story?.ownAbilities ? <p className="pt-notice"><Icon name="direct" size={15} />正翻开的「{story.title}」单独设过，不跟随这里。<Button small onClick={() => desk.go({ at: 'stage' })}>去导演台看</Button></p> : null}</section>;
}

export function House({ tab: start }: { tab?: 'prompts' | 'abilities' }) {
  const [tab, setTab] = useState<'prompts' | 'abilities'>(start ?? 'prompts');
  const ready = useDesk((state) => Boolean(state.library));
  if (!ready) return <Empty plate icon="house" title="还没有连上书库" />;
  return <div className="pt-scroll"><div className="pt-page pt-panel"><Tabs label="规矩与能耐" value={tab} onChange={setTab} items={[{ id: 'prompts', label: '规矩', icon: 'house' }, { id: 'abilities', label: '真本事', icon: 'spark' }]} />{tab === 'prompts' ? <Prompts /> : <><LiveEvolution /><Powers /><Backup /></>}</div></div>;
}
