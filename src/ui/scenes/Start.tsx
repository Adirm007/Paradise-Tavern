/** From choosing a beginning to the first scene. Nothing here limits what the card itself allows. */
import { useEffect, useState, type CSSProperties } from 'react';
import type { OpeningView, PackRef } from '../../shared/api';
import { newPersona } from '../../shared/persona';
import { Area, Button, Chip, cx, Empty, Field, Pick, Switch, useAsync } from '../parts/basic';
import { Tome, useCard } from '../parts/art';
import { Icon } from '../parts/Icon';
import { WhoPicker } from '../parts/who';
import { PublicNotes } from '../parts/Observe';
import { desk, preferred, sameEdition, useDesk } from '../store/desk';

function Opening({ item, on, index, onPick }: { item: OpeningView; on: boolean; index: number; onPick: () => void }) {
  return <button type="button" role="radio" aria-checked={on} className={cx('pt-opening', on && 'is-on')} onClick={onPick}><i>{index + 1}</i><b>{item.title}</b>{item.panel ? <p>打开原卡自己的开局面板，在里面自由设定。</p> : <p>{item.excerpt || '这一篇没有正文，从空白开始。'}</p>}{item.facts.length ? <span className="pt-tags">{item.facts.slice(0, 4).map((fact) => <Chip key={fact.name} tip={fact.name}>{fact.value}</Chip>)}</span> : null}</button>;
}

/** With `into`, the beginning goes into a story that is already on the shelf but has none. */
export function StartScene({ id, version, reviewVersion, opening: wanted, into }: { id: string; version?: string; reviewVersion?: string; opening?: string; into?: string }) {
  const library = useDesk((state) => state.library!);
  const summary = library.packs.find((item) => item.id === id);
  const [initial] = useState(() => summary && preferred(summary));
  const selected = version ? { id, version, reviewVersion } : initial;
  const { value, problem, again } = useAsync(async () => {
    const detail = await desk.call('pack', selected ?? { id });
    if (selected && (detail.manifest.version !== selected.version ||
        selected.reviewVersion && detail.manifest.reviewVersion !== selected.reviewVersion)) throw new Error('返回的版本与选择不符，请重新读取档案。');
    return detail;
  }, [id, selected?.version, selected?.reviewVersion]);
  // useAsync retains its last value while fetching. Never submit the previous opening under another version.
  const detail = value && (!selected || (selected.version === value.manifest.version &&
    (!selected.reviewVersion || selected.reviewVersion === value.manifest.reviewVersion))) ? value : null;
  const { cover, accent } = useCard(detail?.manifest);
  const [opening, setOpening] = useState(wanted ?? '');
  useEffect(() => {
    if (detail && !opening && detail.openings.length) setOpening(detail.openings[0].id);
  }, [detail, opening]);
  const [first] = useState(() => { const { story } = desk.get(); return into && story ? { id: story.who, name: story.user === '玩家' ? '' : story.user, text: story.persona } : desk.usualPerson(id) ?? { id: '', name: library.personas.length ? '' : desk.prefOf<string>('player.name', ''), text: '' }; });
  const [who, setWho] = useState(first.id);
  const [user, setUser] = useState(first.name);
  const [persona, setPersona] = useState(first.text);
  const [keep, setKeep] = useState(false);
  const [title, setTitle] = useState('');
  const [house, setHouse] = useState('');
  const [busy, setBusy] = useState(false);
  if (!summary) return <Empty plate icon="book" title="书架上没有这本书"><Button onClick={() => desk.go({ at: 'library' })}>回书库</Button></Empty>;
  const switchTo = (ref: PackRef) => {
    if (!into && !busy) desk.go({ at: 'start', ...ref, opening }, { replace: true });
  };
  const recommended = summary.recommendedPack;
  const pickVersion = !into && <div className="pt-version-choice">
    <Pick label="开局版本" value={selected?.version ?? summary.version} onChange={next => switchTo(
      recommended?.version === next ? recommended : summary.playablePack?.version === next ? summary.playablePack : { id, version: next }
    )} options={[...new Set([selected?.version ?? summary.version, ...summary.versions])].map(item => ({
      value: item, label: [recommended?.version === item && '推荐', summary.playablePack?.version === item && '最近可玩', item].filter(Boolean).join(' · '),
    }))} />
    {recommended && !sameEdition(recommended, detail?.manifest ?? selected) && <div className="pt-row" role="status">
      <span>书架有另一份推荐版本，已保留当前选择。</span>
      <Button small data-start-switch="recommended" disabled={busy} onClick={() => switchTo(recommended)}>切换到推荐版</Button>
    </div>}
  </div>;
  if (problem) return <Empty plate icon="warn" title="这本书打不开"><p>{problem}</p>{pickVersion}<Button onClick={again}>再试</Button><Button onClick={() => desk.go({ at: 'library' })}>回书库</Button></Empty>;
  if (!detail) return <p className="pt-waiting" role="status">正在翻到扉页…</p>;
  const picked = opening ? detail.openings.find(item => item.id === opening) : detail.openings[0];
  const missingOpening = Boolean(opening && !picked);
  const chosen = library.personas.find((item) => item.id === who);
  const [name, about] = [user.trim(), persona.trim()];
  const reworded = Boolean(chosen && (chosen.name !== name || chosen.text !== about));
  const choose = (id_: string) => { const next = library.personas.find((item) => item.id === id_); setWho(id_); setUser(next?.name ?? ''); setPersona(next?.text ?? ''); setKeep(false); };
  const start = async () => {
    if (busy || missingOpening) return;
    setBusy(true);
    const made = await desk.run(async () => {
      let as = chosen?.id ?? '';
      if (keep && name && (reworded || !chosen)) { const person = chosen ? { ...chosen, name, text: about } : newPersona({ name, text: about }); await desk.call('persona.save', { persona: person }); as = person.id; }
      const own = !as || (reworded && !keep) ? { user: name, persona: about } : {};
      if (into) {
        if (title.trim()) await desk.call('story.rename', { id: into, title: title.trim() });
        await desk.call('story.wear', { story: into, id: as || null });
        if (own.user !== undefined) await desk.call('story.cast', { story: into, ...own });
        if (picked) await desk.call('story.opening', { story: into, openingId: picked.id });
      }
      const story = into ? { id: into, panel: Boolean(picked?.panel) } : await desk.call('story.create', { packId: id, version: detail.manifest.version, ...(picked ? { openingId: picked.id } : {}), ...(title.trim() ? { title: title.trim() } : {}), ...(as ? { who: as } : {}), ...own });
      if ('version' in story && ((story.version && story.version !== detail.manifest.version) ||
        (story.packId && story.packId !== id) || (picked && story.openingId !== undefined && story.openingId !== picked.id))) {
        desk.toast('warning', `服务端建档与所选版本或开场不同。实际使用 ${story.packId} · ${story.version} · ${story.openingId}`);
      }
      if (house) await desk.call('story.house', { story: story.id, id: house });
      return story;
    });
    setBusy(false);
    if (!made) return;
    desk.set({ view: made.panel ? 'page' : desk.get().view });
    if (!into) desk.go({ at: 'stage' }, { replace: true });
  };
  return <div className="pt-scroll pt-startscene" style={{ ...(accent ? { '--tome': accent } : {}), ...(cover ? { '--art': `url("${cover.url}")` } : {}) } as CSSProperties}>
    <div className="pt-start-cover"><Tome card={detail.manifest} size="l" /><h1>{detail.manifest.title}</h1><p>{into ? '这一卷还没有开场' : detail.manifest.creator}</p></div>
    <div className="pt-start-form pt-panel" data-start-version={detail.manifest.version}
      data-review-version={detail.manifest.reviewVersion} data-opening={picked?.id}>
      {pickVersion}
      <PublicNotes snapshot={detail.reviewSnapshot} />
      {missingOpening && <p className="pt-notice" role="alert">这一版没有先前选择的开场。请重新选择，其他填写内容已保留。
        {!detail.openings.length && <Button small onClick={() => setOpening('')}>接受空白开场</Button>}</p>}
      {detail.openings.length > 1 || missingOpening && detail.openings.length ? <><h3>从哪里开始</h3><div className="pt-openings" role="radiogroup" aria-label="开场">{detail.openings.map((item, index) => <Opening key={item.id} item={item} index={index} on={item.id === picked?.id} onPick={() => setOpening(item.id)} />)}</div></> : picked ? <><h3>{picked.title}</h3><p>{picked.panel ? '这张卡有自己的开局面板，下一步就打开它。所有选项、自由填写都在里面，这里不会替你决定任何事。' : picked.excerpt}</p></> : <p>这张卡没有写开场。会从空白的第一幕开始，由你先说话。</p>}
      <h3>你是谁</h3>{library.personas.length ? <WhoPicker value={who} onPick={choose} blank="新的一位" /> : null}<div className="pt-grid2"><Field label="名字" value={user} onChange={setUser} placeholder="故事里怎么叫你" /><Field label="给这段故事起个名" value={title} onChange={setTitle} placeholder={detail.manifest.title} /></div><Area label="样貌、身份、来历" value={persona} onChange={setPersona} rows={3} placeholder="想写多细都行，也可以留空，让故事慢慢告诉大家。" hint={picked?.panel ? '原卡的开局面板里若也有人设一栏，以那边填的为准。' : '之后随时能在“故事”抽屉里改。'} />
      {name && (reworded || !chosen) ? <Switch on={keep} onChange={setKeep} label={chosen ? `把改动也存回「${chosen.name}」` : `把「${name}」存成身份`} line={chosen ? '不开的话，只改这段故事里的你' : '下次开新故事，点一下头像就行'} /> : null}
      {library.prompts.length ? <Pick label="给主笔的规矩" value={house} onChange={setHouse} options={[{ value: '', label: `跟随全局（${library.prompts.find((item) => item.id === library.prefs['prompt.active'])?.name ?? '沿用反重力默认'}）` }, { value: 'none', label: '沿用反重力默认，什么也不加' }, ...library.prompts.map((item) => ({ value: item.id, label: item.name }))]} /> : null}
      <Button kind="main" icon="quill" wide disabled={busy || missingOpening} onClick={() => void start()}>{busy ? '正在铺纸…' : picked?.panel ? '打开开局面板' : '开始'}</Button>
      {detail.manifest.csp && desk.unreached({ csp: detail.manifest.csp }).length ? <p className="pt-reach"><Icon name="globe" size={15} />这张卡刚装上，外部素材要等面板重开一次才会显示。故事会存着，不耽误开始。</p> : null}
    </div>
  </div>;
}
