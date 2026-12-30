/** The smaller drawers: people, things handed over, dice, sealed letters, what the writer was given, and the story itself. */
import { useEffect, useState } from 'react';
import { ABILITIES, type AbilityId, type AbilityLevel } from '../../shared/abilities';
import type { AppApi, CheckRecord } from '../../shared/api';
import { Area, Button, Chip, cx, Empty, Field, FileButton, Pick, Rule, Switch, useAsync } from '../parts/basic';
import { Backup } from '../parts/Backup';
import { ActionForm } from '../parts/Actions';
import { GiftView, Portrait } from '../parts/art';
import { Icon } from '../parts/Icon';
import { keepAsPerson, WhoPicker } from '../parts/who';
import { LiveEvolution } from '../scenes/House';
import { WriterBoard } from '../parts/Writer';
import { TEMPO } from '../stage/Composer';
import { Journal } from './Journal';
import { redact } from '../../sandbox/diagnostics';
import { desk, effectiveOf, useDesk } from '../store/desk';
import { ago, clip, count, sceneOf, when, words } from '../store/text';

const looksLikeTitle = (name: string): boolean => !name || name.length > 14 || /[！!？?～~：《》「」『』【】\n]/.test(name);

export function CastDrawer() {
  const story = useDesk((state) => state.story!);
  const older = useDesk((state) => state.older);
  const { value } = useAsync(() => desk.call('memory', { story: story.id }), [story.id, story.rev]);
  const personNodes = (value?.graph.nodes ?? []).filter((item) => item.kind === '人物' || item.kind === 'person');
  const canonical = new Map<string, string>();
  const usesOf = new Map<string, number>();
  for (const node of personNodes) {
    canonical.set(node.name, node.name);
    usesOf.set(node.name, node.uses);
    for (const alias of node.aliases) canonical.set(alias, node.name);
  }
  const resolve = (name: string) => canonical.get(name) ?? name;
  const said = new Map<string, { lines: number; last: number }>();
  for (const turn of [...older, ...story.turns]) {
    for (const block of turn.blocks) if (block.who) {
      const name = resolve(block.who);
      const held = said.get(name) ?? { lines: 0, last: 0 };
      said.set(name, { lines: held.lines + 1, last: turn.depth });
    }
    for (const raw of turn.scene.present ?? []) {
      const name = resolve(raw);
      if (!said.has(name)) said.set(name, { lines: 0, last: turn.depth });
    }
  }
  const here = new Set((story.turns.at(-1)?.scene.present ?? []).map(resolve));
  const includeChar = Boolean(story.char) && (!looksLikeTitle(story.char) || said.has(resolve(story.char)) || canonical.has(story.char) || (!personNodes.length && !said.size));
  const candidates = [...new Set([
    ...(includeChar ? [resolve(story.char)] : []),
    ...said.keys(),
    ...personNodes.map((item) => item.name),
  ])].filter((name) => name && name !== story.user);
  const people = candidates.sort((a, b) =>
    Number(here.has(b)) - Number(here.has(a)) ||
    (said.get(b)?.lines ?? 0) - (said.get(a)?.lines ?? 0) ||
    (usesOf.get(b) ?? 0) - (usesOf.get(a) ?? 0) ||
    Number(includeChar && b === resolve(story.char)) - Number(includeChar && a === resolve(story.char))
  );
  const ties = (name: string) => { const nodes = value?.graph.nodes ?? []; const id = nodes.find((item) => item.name === name || item.aliases.includes(name))?.id; const at = new Map(nodes.map((item) => [item.id, item.name])); return id === undefined ? [] : (value?.graph.edges ?? []).filter((edge) => edge.from === id || edge.to === id).map((edge) => `${edge.from === id ? at.get(edge.to) : at.get(edge.from)}：${edge.rel}`); };
  const row = (name: string, line: string) => { const own = desk.castOf(story.card?.id)[name]; return <article className={cx('pt-person', here.has(name) && 'is-here')} key={name}><Portrait name={name} size={64} /><div><b>{name}{here.has(name) ? <Chip tone="good">在场</Chip> : null}</b><small>{line}</small>{ties(name).length ? <div className="pt-tags">{ties(name).map((item) => <Chip key={item}>{item}</Chip>)}</div> : null}</div><span><FileButton small kind="quiet" icon="image" tip="换立绘" accept="image/*" onFiles={([file]) => void desk.setPortrait(name, file!).catch((error: Error) => desk.toast('error', error.message))} />{own ? <Button small kind="quiet" icon="close" tip="用回原来的" onClick={() => void desk.setPortrait(name, null)} /> : null}</span></article>; };
  return <div className="pt-cast"><p className="pt-dim">给谁换上立绘，剧场和书页里就都用它。图片只存在本机。</p>{row(story.user || '你', story.persona ? clip(story.persona.replace(/\s+/g, ' '), 60) : '你扮演的人')}<Rule />{people.map((name) => { const seen = said.get(name); const uses = usesOf.get(name) ?? 0; return row(name, seen?.lines ? `${seen.lines} 句话 · 最近在第 ${seen.last} 幕` : includeChar && name === resolve(story.char) ? '本卡的主角' : uses ? `记有 ${uses} 条相关记忆` : '提到过'); })}</div>;
}

/** Everything that changed hands in this story: a record to look back on, not a place one has to go through. */
function Exchanged() {
  const story = useDesk((state) => state.story!);
  const { value } = useAsync(() => desk.call('files', { story: story.id }), [story.id, story.rev]);
  const [from, setFrom] = useState('');
  const all = (value ?? []).filter((gift) => gift.turn || gift.giver).reverse();
  const list = all.filter((gift) => !from || (from === 'me' ? !gift.giver : Boolean(gift.giver)));
  if (!all.length) return null;
  return <section className="pt-board pt-exchange"><h4>经手的东西<small>{all.length} 件</small></h4>{all.some((gift) => gift.giver) && all.some((gift) => !gift.giver) ? <div className="pt-filter">{[['', '全部'], ['me', '你给的'], ['them', '收到的']].map(([key, label]) => <button type="button" key={key} className={cx(from === key && 'is-on')} onClick={() => setFrom(key!)}>{label}</button>)}</div> : null}<div className="pt-gallery">{list.map((gift) => <div key={gift.id}><GiftView gift={gift} /><small className="pt-dim">{gift.turn ? `第 ${story.turns.find((turn) => turn.id === gift.turn)?.depth ?? '…'} 幕` : ''}{gift.delivery && ` · ${{ original: '原件', preview: '预览', reference: '引用', link: '链接' }[gift.delivery.mode]}${gift.delivery.direct ? '已直送' : '可按需取回'}${gift.delivery.reason ? ` · ${redact(gift.delivery.reason)}` : ''}`}</small></div>)}</div></section>;
}

export function DirectorDrawer() {
  const story = useDesk((state) => state.story!);
  const director = useDesk((state) => state.director);
  const set = (key: keyof typeof director, value: string) => desk.set({ director: { ...director, [key]: director[key] === value ? '' : value } });
  const levels: [AbilityLevel, string][] = [['off', '关'], ['auto', '需要时'], ['more', '多用']];
  const change = (id: AbilityId, level: AbilityLevel) => void desk.run(() => desk.call('story.abilities', { story: story.id, value: { ...story.abilities, [id]: level } as never }));
  return <div className="pt-director"><section className="pt-board"><h4>下一幕怎么写</h4>{TEMPO.map((row) => <div className="pt-tempo-row" key={row.key}><span>{row.label}</span><div>{row.options.map((option) => <button type="button" key={option} className={cx(director[row.key] === option && 'is-on')} aria-pressed={director[row.key] === option} onClick={() => set(row.key, option)}>{option}</button>)}</div></div>)}<Area label="悄悄嘱咐主笔" value={director.instruction ?? ''} onChange={(instruction) => desk.set({ director: { ...director, instruction } })} rows={3} hint="只对下一幕有效。角色不会知道你说过这些。" /><p className="pt-dim">上面几项会一直保留到你改掉为止。</p></section>
    <section className="pt-board"><h4>主笔的真本事<small>{story.ownAbilities ? '这段故事单独设的' : '跟随全局'}</small></h4><p className="pt-dim">这里不是假装：打开之后，主笔真的会去查、去画、去算。</p>{ABILITIES.map((item) => <div className="pt-ability" key={item.id}><div><b>{item.title}</b><small>{item.player}</small></div><span role="radiogroup" aria-label={item.title}>{levels.map(([level, label]) => <button type="button" role="radio" key={level} aria-checked={story.abilities[item.id] === level} className={cx(story.abilities[item.id] === level && 'is-on')} onClick={() => change(item.id, level)}>{label}</button>)}</span></div>)}{story.ownAbilities ? <Button small icon="again" onClick={() => void desk.run(() => desk.call('story.abilities', { story: story.id, value: null }), '已经跟随全局')}>改回跟随全局</Button> : null}</section></div>;
}

export function CheckDrawer() {
  const story = useDesk((state) => state.story!);
  const [dice, setDice] = useState('1d20');
  const [title, setTitle] = useState('');
  const [target, setTarget] = useState('');
  const [under, setUnder] = useState(false);
  const [rolling, setRolling] = useState(false);
  const [log, setLog] = useState<CheckRecord[]>([]);
  const record = (answer: CheckRecord) => setLog((previous) => [answer, ...previous]);
  const run = async (input: Omit<AppApi['check']['in'], 'story'>) => {
    setRolling(true);
    try { record(await desk.check(story, input)); }
    catch (error) { desk.toast('error', (error as Error).message); }
    finally { setRolling(false); }
  };
  const top = log[0];
  return <div className="pt-check"><div className={cx('pt-die', rolling && 'is-rolling')} data-ok={top?.ok === undefined ? undefined : String(top.ok)}><Icon name="dice" size={92} /><b>{rolling ? '' : top?.total ?? '?'}</b></div>{top && !rolling ? <p className="pt-verdict"><b>{top.title}</b>{top.result}<small>{top.detail}</small></p> : <p className="pt-dim">点数由引擎掷出，主笔只能照着写，改不了。</p>}
    <div className="pt-filter">{['1d20', '1d100', '2d6', '3d6', '1d6', '4d6k3'].map((item) => <button type="button" key={item} className={cx(dice === item && 'is-on')} onClick={() => setDice(item)}>{item}</button>)}</div>
    <div className="pt-grid2"><Field label="骰式" value={dice} onChange={setDice} /><Field label="目标值" value={target} onChange={setTarget} placeholder="可以不填" /></div><Field label="为了什么" value={title} onChange={setTitle} placeholder="翻过院墙" /><Switch on={under} onChange={setUnder} label="小于等于目标才算成功" /><Button kind="main" icon="dice" wide disabled={rolling || !dice.trim()} onClick={() => void run({ dice: dice.trim(), ...(title.trim() ? { title: title.trim() } : {}), ...(target.trim() && Number.isFinite(Number(target)) ? { target: Number(target), under } : {}) })}>掷</Button>
    {story.card?.actions.length ? <section className="pt-board"><h4>本卡的规则</h4>{story.card.actions.map((action) => <ActionForm key={JSON.stringify([story.id, action.id, action.revisionId])} action={action} onDone={record} />)}</section> : null}
    {log.length > 1 ? <section className="pt-board"><h4>先前</h4>{log.slice(1).map((item, index) => <p key={index} className="pt-pair is-long"><span>{item.title}</span><b>{item.result} · {item.detail}</b></p>)}</section> : null}</div>;
}

export function SealedDrawer() {
  const story = useDesk((state) => state.story!);
  if (!story.sealed.length) return <Empty icon="seal" title="还没有封存的幕后">势力在暗处的盘算、角色没说出口的打算，会封成信放在这里。拆不拆，由你。</Empty>;
  return <div className="pt-sealed"><p className="pt-dim">拆开就等于提前知道。主笔不会因此改写，只是你会少一点意外。</p>{[...story.sealed].reverse().map((item) => <article key={item.id} className={cx('pt-letter', item.open && 'is-open')}><header><i /><div><b>{item.author || '佚名'}</b><small>{[item.chapter, item.line, ago(item.at)].filter(Boolean).join(' · ')}</small></div>{item.open ? null : <Button small onClick={() => void desk.confirm({ title: '拆开这封信？', body: '里面是角色此刻不会告诉你的事。', yes: '拆开' }).then((yes) => (yes ? desk.run(() => desk.call('seal.open', { story: story.id, id: item.id })) : null))}>拆开</Button>}</header>{item.open ? <p>{item.body}</p> : null}</article>)}</div>;
}

const WHY: Record<string, string> = { constant: '常驻', keyword: '提到了关键词', recursion: '被另一条设定提到', sticky: '前几幕提过，还在延续', activated: '条件刚刚满足' };
export function PacketDrawer() {
  const story = useDesk(state => state.story!);
  return <Packet key={JSON.stringify([story.id, story.head, story.staged?.token, effectiveOf(story)?.stamp, story.liveEvolution])} />;
}

function Packet() {
  const story = useDesk((state) => state.story!);
  const { value, busy, problem, again } = useAsync(() => desk.call('inspect', { story: story.id }), [story.id, story.rev, story.head, story.staged?.token, story.staged?.status, story.staged?.read, effectiveOf(story)?.stamp]);
  const [page, setPage] = useState(0);
  const journal = <Journal story={story} packet={value} />;
  if (!value) return <div className="pt-packet">{journal}{busy ? <p className="pt-dim">正在取来…</p> : problem ? <p role="alert" className="pt-notice">{redact(problem)}<Button small onClick={again}>再试</Button></p> : <Empty icon="packet" title="还没有交过卷">主笔接下第一句话之后，这里能看到它究竟读到了什么。</Empty>}<Exchanged /></div>;
  const selected = page < value.pages.length ? page : 0;
  const text = value.pages[selected] ?? '';
  return <div className="pt-packet">{journal}<Exchanged /><p className="pt-dim">{ago(value.at)}交给主笔的 {value.pages.length} 页{value.ms >= 1 ? `，整理用了 ${Math.round(value.ms)} 毫秒` : ''}。</p>{value.problems.length ? <div className="pt-notice"><Icon name="warn" size={15} />{value.problems.map(redact).join('；')}</div> : null}
    <section className="pt-board"><h4>为什么带上这些设定</h4>{value.lore.length ? <div className="pt-pairs">{value.lore.map((item) => <div className="pt-pair is-long" key={item.id}><span>{item.title}</span><b>{WHY[item.why] ?? item.why} · {words(item.size)}</b></div>)}</div> : <p className="pt-dim">这一幕没有新的设定。先前送过的不会重复送。</p>}{value.overflow.length ? <p className="pt-dim">放不下、改为按需查阅：{value.overflow.map((item) => item.title).join('、')}</p> : null}</section>
    <section className="pt-board"><h4>想起了什么</h4><p className="pt-dim">{({ normal: '按眼前的事回想', 'look-back': '你在问过去的事，往深处找', idle: '只是闲聊，没有费力去想' } as Record<string, string>)[value.recall.mode] ?? value.recall.mode}{value.recall.entities.length ? `；认出 ${value.recall.entities.join('、')}` : ''}。共 {value.recall.hits.length} 条。</p>{value.recall.trace.map((trace, i) => <p key={i} className="pt-dim">{trace.channel} · {trace.ids.map((id) => `#${id}`).join('、') || '无'}</p>)}{value.recall.hits.map((hit) => <p key={hit.id} className="pt-pair is-long"><span>#{hit.id} · {hit.score}</span><b>{hit.why.join('、')}</b></p>)}</section>
    <section className="pt-board"><h4>原文</h4><div className="pt-filter">{value.pages.map((_item, index) => <button type="button" key={index} className={cx(selected === index && 'is-on')} onClick={() => setPage(index)}>第 {index + 1} 页</button>)}</div><pre className="pt-lens-text">{text}</pre><Button small icon="copy" onClick={() => void desk.copyOut(value.pages.join('\n\n'))}>复制全部</Button></section></div>;
}

export function StoryDrawer() {
  const story = useDesk((state) => state.story!);
  const library = useDesk((state) => state.library!);
  const [title, setTitle] = useState(story.title);
  const [user, setUser] = useState(story.user);
  const [persona, setPersona] = useState(story.persona);
  const [note, setNote] = useState(story.note);
  // Somebody else put on from here, or changed on the shelf, shows at once; words half typed for the same person stay.
  useEffect(() => { setTitle(story.title); }, [story.id, story.title]);
  useEffect(() => { setUser(story.user); setPersona(story.persona); }, [story.id, story.who, story.user, story.persona]);
  useEffect(() => { setNote(story.note); }, [story.id, story.note]);
  const changed = title !== story.title || user !== story.user || persona !== story.persona || note !== story.note;
  const save = () => desk.run(async () => { if (title !== story.title) await desk.call('story.rename', { id: story.id, title }); if (user !== story.user || persona !== story.persona) await desk.call('story.cast', { story: story.id, user, persona }); if (note !== story.note) await desk.call('story.note', { story: story.id, text: note }); return true; }, '存好了');
  const out = async (format: 'markdown' | 'jsonl') => { const made = await desk.run(() => desk.call('story.export', { story: story.id, format })); if (made) desk.saved(made.file); };
  const mine = library.personas.find((item) => item.id === story.who);
  const mates = library.sessions.filter((item) => item.packId === story.card?.id && item.id !== story.id);
  const share = Math.min(1, story.tokens / Math.max(1, story.limit));
  const shelf = library.packs.find(item => item.id === story.card?.id);
  const target = shelf?.recommendedPack?.version ?? story.card?.latest;
  const [upgrading, setUpgrading] = useState(false);
  const pageConflict = (story.migration?.conflicts ?? []).some(issue => issue.where?.startsWith('page/'));
  const upgrade = async (discardPageConflicts = false) => {
    if (!story.card || !target) return;
    setUpgrading(true);
    const result = await desk.run(() => desk.call('story.rebind', {
      story: story.id, packId: story.card!.id, version: target, ...(discardPageConflicts ? { discardPageConflicts: true } : {}),
    }));
    setUpgrading(false);
    if (!result) return;
    const issues = result.migration?.conflicts ?? [];
    if (issues.length || result.migration?.resume) {
      desk.toast('warning', redact(issues.map(issue => issue.message).join(' · ') || '换版仍有待处理项，请查看卷宗'), { label: '看卷宗', run: () => desk.drawer('packet') });
    } else if (desk.get().story?.id === story.id && desk.get().story?.card?.version === target) {
      desk.toast('good', '已换版，衔接记录可在卷宗查看');
    }
    if (result.backup?.file) desk.saved(result.backup.file);
  };
  return <div className="pt-storyinfo">
    {story.card && <p className="pt-dim pt-edition">本故事使用 {story.card.version}</p>}
    {story.card && target && target !== story.card.version && <div className="pt-notice pt-edition"><Icon name="spark" size={15} />
      <p>{shelf?.recommendedPack ? '可换到推荐版' : '这张卡有新版'} {target}。换版前会备份，原有进度按版本衔接。</p>
      <div className="pt-row">
        <Button small disabled={upgrading} onClick={() => void upgrade(false)}>{upgrading ? '正在衔接…' : '升级这段故事'}</Button>
        {pageConflict && <Button small disabled={upgrading} onClick={() => void upgrade(true)}>忽略过时页面暂存并升级</Button>}
      </div></div>}
    {story.problem ? <p className="pt-notice"><Icon name="warn" size={15} />{story.problem}</p> : null}
    <Field label="故事的名字" value={title} onChange={setTitle} />
    <section className="pt-board"><h4>你是谁<small>{mine ? (story.own ? '这段故事单独改过' : '跟着书架上的那位变') : '只在这段故事里'}</small></h4><WhoPicker value={story.who} onPick={(id) => void desk.playAs(id)} /><Field label="名字" value={user} onChange={setUser} /><Area label="样貌、身份、来历" value={persona} onChange={setPersona} rows={3} hint={mine ? '在这里改，只算这段故事的。想处处都变，去「身份」里改。' : '主笔和角色都会照着来。'} />
      <div className="pt-row">{mine && story.own ? <Button small icon="again" onClick={() => void desk.playAs(mine.id)}>换回书架上的「{mine.name}」</Button> : null}{!mine && story.user !== '玩家' && !changed ? <Button small icon="plus" onClick={() => void keepAsPerson()}>存成身份</Button> : null}</div>{story.before.length ? <p className="pt-dim">先前你是{story.before.map((item) => `「${item.name}」`).join('、')}，那时说过的话仍归那位。</p> : null}</section>
    <section className="pt-board"><h4>一直成立的事<small>只在这段故事里</small></h4><Area value={note} onChange={setNote} rows={2} aria-label="一直成立的事" placeholder="这一局的前提、约定、不许发生的事。" hint="主笔每次开新对话都会先读到。" /></section>
    {changed ? <Button small kind="main" icon="check" onClick={() => void save()}>存下</Button> : null}
    {story.imported ? <section className="pt-board"><h4>从旧档迁来<small>{story.tidied ? '清理过了' : '还没有清理过'}</small></h4><p className="pt-dim">{!story.tidied ? '正文里还留着旧环境的标签、思考稿和小结。清理只拆外壳，不改正文。' : story.digest ? (story.digest.read >= story.digest.total ? '旧剧情主笔已经读完，往事都记好了。' : `主笔读到 ${story.digest.read} / ${story.digest.total} 段。`) : '旧总结已经记进往事。想记得更细，可以让主笔把旧剧情读一遍。'}</p><Button small icon="spark" kind={story.tidied ? 'line' : 'main'} onClick={() => desk.set({ looking: story.id })}>{story.tidied ? '看看清理了什么' : '整理旧档'}</Button></section> : null}
    <LiveEvolution here />
    <WriterBoard />
    <section className="pt-board"><h4>换个新对话</h4><div className="pt-relaybar" style={{ '--at': share } as React.CSSProperties}><u /></div><p className="pt-dim">这段对话大约用了 {count(story.tokens)} 词元，写到 {count(story.limit)} 左右换个新对话，主笔会更清醒。{share > 0.8 ? '差不多该换了。' : ''}记忆、状态和最近几幕会完整带过去。</p><Button small icon="relay" kind={share > 0.8 ? 'main' : 'line'} onClick={() => void desk.relay()}>在新对话里续接</Button></section>
    <section className="pt-board"><h4>带走一份</h4><div className="pt-row"><Button small icon="save" onClick={() => void out('markdown')}>小说文本</Button><Button small icon="save" onClick={() => void out('jsonl')}>酒馆存档</Button></div></section>
    <Backup story={story} />
    {mates.length ? <section className="pt-board"><h4>这张卡的其他存档</h4>{mates.map((item) => <button type="button" className="pt-mate" key={item.id} onClick={() => void desk.open(item.id)}><b>{item.title}</b><small>{[sceneOf(item.turns), when(item.time, item.place), ago(item.updatedAt)].filter(Boolean).join(' · ')}</small></button>)}</section> : null}
    <div className="pt-row"><Button small icon="shelf" onClick={() => desk.go({ at: 'library' })}>回书库</Button>{story.card ? <Button small icon="book" onClick={() => desk.go({ at: 'pack', id: story.card!.id, version: story.card!.version })}>卡片档案</Button> : null}{story.card ? <Button small icon="plus" onClick={() => desk.go({ at: 'start', id: story.card!.id })}>另开一篇</Button> : null}</div>
  </div>;
}
