/** The people a player plays as: a wall of faces, one tap to be somebody else. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { nameOfPicture, newPersona, personasFile, readPersonas, type Persona } from '../../shared/persona';
import { Area, Button, Chip, cx, Drop, Empty, Field, FileButton, Switch, Tap } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { Modal } from '../parts/Modal';
import { keepAsPerson, PersonFace } from '../parts/who';
import { desk, useDesk } from '../store/desk';
import { dataUrl, decode } from '../store/media';
import { words } from '../store/text';

const PICTURE = 'image/png,image/jpeg,image/webp,image/gif,image/avif';
const lockKey = (pack: string) => `persona.card:${pack}`;

/** One person's sheet. Nothing is written until it is saved, picture and all. */
function Sheet({ person, fresh, onClose }: { person: Persona; fresh: boolean; onClose: () => void }) {
  const library = useDesk((state) => state.library!);
  const trimming = useDesk((state) => Boolean(state.trimming));
  const locked = library.packs.filter((item) => library.prefs[lockKey(item.id)] === person.id).map((item) => item.id);
  const [draft, setDraft] = useState(person);
  const [picture, setPicture] = useState<Blob | null | undefined>(undefined);
  const [usual, setUsual] = useState(library.prefs['persona.default'] === person.id || (fresh && !library.personas.length));
  const [locks, setLocks] = useState<string[]>(locked);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const preview = useMemo(() => (picture ? URL.createObjectURL(picture) : ''), [picture]);
  useEffect(() => () => { if (preview) URL.revokeObjectURL(preview); }, [preview]);
  const changed = picture !== undefined || JSON.stringify(draft) !== JSON.stringify(person) || String([...locks].sort()) !== String([...locked].sort());
  const choose = async (file: File | undefined) => { if (!file) return; if (!file.type.startsWith('image/')) { desk.toast('warning', '头像要用图片'); return; } const made = await desk.trim(file); if (made) { setPicture(made); if (!draft.name) setDraft((old) => ({ ...old, name: nameOfPicture(file.name) })); } };
  const close = async () => { if (desk.get().trimming) return; if (changed && !(await desk.confirm({ title: '不存就关上？', body: '刚才的改动会丢掉。', yes: '不存了', danger: true }))) return; onClose(); };
  const save = async () => {
    setBusy(true);
    const done = await desk.keepPerson(draft, picture);
    if (done) {
      if (usual !== (library.prefs['persona.default'] === person.id)) await desk.pref('persona.default', usual ? person.id : null);
      for (const pack of library.packs) { const [on, was] = [locks.includes(pack.id), locked.includes(pack.id)]; if (on !== was) await desk.pref(lockKey(pack.id), on ? person.id : null); }
      desk.toast('good', fresh ? `「${draft.name.trim()}」存进书架了` : '存好了，正在用它的故事也跟着变');
      onClose();
    }
    setBusy(false);
  };
  const remove = async () => { const yes = await desk.confirm({ title: `删掉「${person.name}」？`, body: '用过它的故事照旧，名字和设定都留在那些故事里，只是以后不再跟着这里变。', yes: '删掉', danger: true }); if (yes && (await desk.run(async () => { await desk.call('persona.remove', { id: person.id }); return true; }, '已经删掉'))) onClose(); };
  return <Modal title={fresh ? '新的身份' : `编辑「${person.name}」`} wide onClose={() => { if (!trimming) void close(); }} foot={<>{fresh ? null : <Button kind="quiet" icon="trash" onClick={() => void remove()}>删掉</Button>}<i className="pt-gap" /><Button kind="main" icon="check" disabled={busy || !draft.name.trim()} onClick={() => void save()}>{busy ? '正在存…' : '存下'}</Button></>}>
    <Drop className="pt-sheet" hint="放下图片当头像" onFiles={([file]) => void choose(file)}>
      <div className="pt-sheet-face"><button type="button" onClick={() => input.current?.click()} title="换一张头像" aria-label="上传头像">{preview ? <span className="pt-portrait avatar"><img src={preview} alt="" draggable={false} /></span> : <PersonFace person={{ ...draft, face: picture === null ? '' : draft.face }} />}<span><Icon name="image" size={16} />{preview || (draft.face && picture !== null) ? '换一张' : '上传头像'}</span></button>{preview || (draft.face && picture !== null) ? <Button small kind="quiet" onClick={() => setPicture(null)}>不用头像</Button> : <small className="pt-dim">也可以把图片拖进来</small>}<input ref={input} type="file" hidden accept={PICTURE} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void choose(file); }} /></div>
      <div className="pt-sheet-words"><div className="pt-grid2"><Field label="名字" value={draft.name} onChange={(name) => setDraft({ ...draft, name })} placeholder="故事里怎么叫你" /><Field label="备注" value={draft.note} onChange={(note) => setDraft({ ...draft, note })} placeholder="只给自己看，比如“现代篇”" /></div>
        <Area label="样貌、身份、来历" value={draft.text} onChange={(text) => setDraft({ ...draft, text })} rows={9} max={520} placeholder="想写多细都行。主笔和角色都会照着来。" hint={draft.text ? `${words(draft.text.length)}，每个新对话送一次` : '留空也可以，让故事慢慢告诉大家。'} />
        <Switch on={usual} onChange={setUsual} label="开新故事时默认是它" />
        {library.packs.length ? <div className="pt-field"><span>开这些卡时自动用它</span><div className="pt-tags">{library.packs.map((item) => { const on = locks.includes(item.id); const other = !on && library.personas.find((one) => one.id !== person.id && one.id === library.prefs[lockKey(item.id)]); return <button type="button" key={item.id} className={cx('pt-chip', on && 'is-on')} aria-pressed={on} title={other ? `现在用的是「${other.name}」` : item.title} onClick={() => setLocks(on ? locks.filter((id) => id !== item.id) : [...locks, item.id])}>{on ? <Icon name="pin" size={13} /> : null}<span>{item.title}</span></button>; })}</div></div> : null}
      </div>
    </Drop>
  </Modal>;
}

/** Backups from the old host come as one JSON beside a folder of pictures: hand over both and they find each other. */
async function bring(files: File[]): Promise<void> {
  const pictures = files.filter((item) => item.type.startsWith('image/'));
  const papers = files.filter((item) => /\.json$/i.test(item.name) || item.type === 'application/json');
  const used = new Set<File>();
  const people: { person: Persona; picture?: Blob }[] = [];
  const known = desk.get().library?.personas ?? [];
  const notes: string[] = [];
  let same = 0;
  let usual = '';
  for (const paper of papers) {
    try {
      const read = readPersonas(await paper.text());
      notes.push(...read.notes);
      read.people.forEach((item, index) => {
        const file = pictures.find((picture) => picture.name.toLowerCase() === item.picture.split(/[\\/]/).at(-1)!.toLowerCase());
        if (file) used.add(file);
        const picture = file ?? (item.image ? new Blob([decode(item.image.slice(item.image.indexOf(',') + 1))], { type: /^data:([^;]+)/.exec(item.image)![1]! }) : undefined);
        const old = known.find((one) => one.name === item.name && one.text === item.text);
        // The same person again only fills in a picture that was missing.
        if (old && (old.face || !picture)) { same += 1; return; }
        const person = old ?? newPersona({ name: item.name, note: item.note, text: item.text });
        if (index === read.usual) usual = person.id;
        people.push({ person, ...(picture ? { picture } : {}) });
      });
    } catch (error) { desk.toast('error', `「${paper.name}」：${(error as Error).message}`); }
  }
  for (const file of pictures) if (!used.has(file) && !papers.length) people.push({ person: newPersona({ name: nameOfPicture(file.name) || '还没起名' }), picture: file });
  const lone = papers.length ? pictures.length - used.size : 0;
  if (lone) notes.push(`${lone} 张图片在备份里找不到主人，没有带进来`);
  let done = 0;
  for (const { person, picture } of people) if (await desk.keepPerson(person, picture)) done += 1;
  if (usual && !desk.usualPerson()) await desk.pref('persona.default', usual);
  const bare = people.filter((item) => !item.picture).length;
  if (done) desk.toast('good', `搬来 ${done} 个身份${done > bare ? `，${done - bare} 个带着头像` : ''}${same ? `；${same} 个早就有了，没有重复放` : ''}`); else if (same) desk.toast('info', '这些身份书架上都有了');
  if (bare && papers.length) desk.toast('info', '没带头像的，把 User Avatars 文件夹里的图片和 JSON 一起再选一次就会补上');
  for (const note of notes) desk.toast('info', note);
}

async function carryOff(people: Persona[]): Promise<void> {
  const all = await desk.run(() => Promise.all(people.map(async ({ name, note, text, face }) => ({ name, note, text, ...(face ? { image: await dataUrl((await desk.media.asset(face)).blob) } : {}) }))));
  if (all) await desk.save('我的身份.json', personasFile(all, people.findIndex((item) => item.id === desk.prefOf<string>('persona.default', ''))), 'application/json');
}

export function Me({ id }: { id?: string }) {
  const library = useDesk((state) => state.library!);
  const story = useDesk((state) => state.story);
  const people = library.personas;
  const [sheet, setSheet] = useState<{ person: Persona; fresh: boolean } | null>(() => { const found = people.find((item) => item.id === id); return found ? { person: found, fresh: false } : null; });
  const usual = library.prefs['persona.default'];
  const now = story ? people.find((item) => item.id === story.who) : people.find((item) => item.id === usual);
  const name = story?.user ?? now?.name ?? '';
  const text = story ? story.persona : now?.text ?? '';
  const create = () => setSheet({ person: newPersona(), fresh: true });
  const nameless = !name || name === '玩家';
  return <Drop className="pt-me" hint="放下图片，或酒馆备份的用户角色 JSON" onFiles={(files) => void bring(files)}><div className="pt-scroll">
    <section className="pt-iam pt-panel"><PersonFace person={now ?? { id: '', name: nameless ? '你' : name, face: '' }} /><div><p className="pt-kicker">{story ? `在《${story.title}》里，你是` : '开新故事时，你是'}</p><h1>{nameless ? '还没有名字' : name}</h1>{text ? <p>{text}</p> : <p className="pt-dim">{nameless ? '起个名字，写几句样貌和来历，就能在每段故事里直接用。' : '还没有写样貌和来历。'}</p>}
      <div className="pt-row">{now ? <Button small icon="edit" onClick={() => setSheet({ person: now, fresh: false })}>编辑这个身份</Button> : nameless ? <Button small kind="main" icon="plus" onClick={create}>新建身份</Button> : <Button small kind="main" icon="plus" onClick={() => void keepAsPerson()}>存成身份</Button>}{story?.own && now ? <><Chip tone="warn">这段故事单独改过</Chip><Button small icon="again" onClick={() => void desk.playAs(now.id)}>换回书架上的样子</Button></> : null}</div></div></section>
    <div className="pt-bar"><h2><Icon name="people" size={24} />身份<small>{people.length}</small></h2><Button small kind="main" icon="plus" onClick={create}>新建</Button><FileButton small icon="load" multiple accept={`.json,${PICTURE}`} tip="酒馆「用户设定管理」里备份出的 JSON，连同 User Avatars 文件夹里的头像一起选" onFiles={(files) => void bring(files)}>从酒馆搬来</FileButton>{people.length ? <Button small icon="save" onClick={() => void carryOff(people)}>带走一份</Button> : null}</div>
    {people.length ? <div className="pt-people">{people.map((item) => {
      const on = story ? story.who === item.id : usual === item.id;
      const packs = library.packs.filter((pack) => library.prefs[lockKey(pack.id)] === item.id);
      return <article className={cx('pt-persona pt-panel', on && 'is-on')} key={item.id}>
        <button type="button" className="pt-persona-main" aria-pressed={on} onClick={() => void (story ? desk.playAs(item.id) : desk.pref('persona.default', on ? null : item.id))} title={story ? (on ? '正在扮演' : `从这里开始，改用「${item.name}」`) : '开新故事时默认用它'}><PersonFace person={item} /><b>{item.name}</b>{item.note ? <small>{item.note}</small> : null}<p>{item.text || '没有写设定'}</p></button>
        <div className="pt-tags">{on && story ? <Chip tone="accent" icon="stage">正在扮演</Chip> : null}{usual === item.id ? <Chip icon="pin">默认</Chip> : null}{packs.slice(0, 2).map((pack) => <Chip key={pack.id} icon="book">{pack.title}</Chip>)}{packs.length > 2 ? <Chip>等 {packs.length} 张卡</Chip> : null}</div>
        <footer><Tap icon="pin" size={16} tip={usual === item.id ? '不再默认用它' : '开新故事时默认用它'} on={usual === item.id} onClick={() => void desk.pref('persona.default', usual === item.id ? null : item.id)} /><i className="pt-gap" /><Tap icon="copy" size={16} tip="照着它再写一个" onClick={() => setSheet({ person: newPersona({ name: item.name, note: item.note ? `${item.note} · 副本` : '副本', text: item.text }), fresh: true })} /><Tap icon="edit" size={16} tip="编辑" onClick={() => setSheet({ person: item, fresh: false })} /></footer>
      </article>;
    })}</div> : <Empty plate icon="people" title="书架上还没有你的身份">新建一个，或者把酒馆里备份的用户角色和头像一起拖进来。</Empty>}
    <p className="pt-dim pt-me-hint">改了这里的名字、设定或头像，正在用它的故事会跟着变；在故事里单独改过的，只算那段故事自己的。中途换人时，之前说过的话还是原来那位说的。</p>
    {sheet ? <Sheet key={sheet.person.id} person={sheet.person} fresh={sheet.fresh} onClose={() => setSheet(null)} /> : null}
  </div></Drop>;
}
