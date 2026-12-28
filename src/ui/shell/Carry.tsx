/** When a line cannot find its own way to a conversation: the place is chosen once, or the phrase is carried by hand. And how to be asked less. */
import { useState } from 'react';
import { readHabit, TRUST_RULE } from '../../shared/courier';
import { errandOf, type Errand } from '../../shared/phrases';
import { Button, Switch, useAsync } from '../parts/basic';
import { Modal } from '../parts/Modal';
import { ModelPicker } from '../parts/Writer';
import { desk, useDesk, type Phrase } from '../store/desk';
import { ago } from '../store/text';

const STORY = { title: '这段故事交给哪段对话来写？', line: '选一次就好，往后每一幕都会自己送过去。', hand: '发到哪段对话，往后就认定哪段。' };
const ASK: Record<Errand, { title: string; line: string; hand: string }> = {
  turn: STORY, task: STORY,
  relay: { title: '在新对话里续接', line: '选好模型和思考强度后，点「新开对话」。记忆、状态和最近几幕都会带过去。', hand: '新开一段对话，把它发进去。' },
  digest: { title: '请谁来读这份旧档？', line: '会单独开一段对话来读，不占用正在写故事的那一段。', hand: '新开一段对话，把它发进去。' },
  aide: { title: '后台的事交给谁？', line: '它有自己的一段对话，不占用正在写故事的那一段。', hand: '新开一段对话，把它发进去。' },
  compile: { title: '请谁来补完这份清单？', line: '会单独开一段对话来做，补完自动入库。', hand: '新开一段对话，把它发进去。' },
};
const close = () => desk.set({ phrase: null });
const copy = (phrase: Phrase) => void desk.copyOut(phrase.text, '口令已经复制，发到对话里就行');

function Placing({ phrase }: { phrase: Phrase }) {
  const errand = errandOf(phrase.text)?.errand ?? 'turn';
  const mine = errand === 'turn' || errand === 'task';
  const { title, line, hand } = ASK[errand];
  const writer = useDesk((state) => (state.story?.id === phrase.story ? state.story?.writer : null));
  const habit = useDesk((state) => state.library?.prefs['ui.writer']);
  const { value, problem, busy } = useAsync(() => desk.call('writer.list', {}), []);
  const [always, setAlways] = useState(habit === undefined || readHabit(habit).way === 'new');
  const [model, setModel] = useState(phrase.destination?.model || writer?.want || writer?.model || readHabit(habit).model);
  const [all, setAll] = useState(false);
  const [going, setGoing] = useState('');
  const go = (id: string, work: () => Promise<void>) => { setGoing(id); void work().finally(() => setGoing('')); };
  const talks = value?.talks ?? [];
  return <Modal title={title} onClose={close}>
    <p tabIndex={-1} data-rest>{phrase.why === 'gone' ? '原来那段对话已经删掉或归档了。记忆和进度都在，换一段接着写就好。' : line}</p>
    {busy ? <p className="pt-dim" role="status">正在看有哪些对话…</p> : <div className="pt-placing">
      <section className="pt-board"><h4>新开一段对话<small>会出现在 Antigravity 的对话列表里</small></h4>
        <ModelPicker label="模型" model={model} last={value?.lastModel} onChange={setModel} disabled={Boolean(going)}
          onOpen={id => go(id, () => desk.placeNew(id, mine && phrase.text ? always : undefined))} />
        {mine && phrase.text ? <Switch on={always} onChange={setAlways} label="以后的新故事也用这个模型和强度，不再问" /> : null}</section>
      {mine ? <section className="pt-board"><h4>接到已有的对话</h4>{problem ? <p className="pt-dim">{problem}</p> : talks.length ? <div className="pt-talks">{talks.slice(0, all ? undefined : 4).map((talk) => <button type="button" className="pt-mate" key={talk.id} disabled={Boolean(going)} onClick={() => go(talk.id, () => desk.placeIn(talk.id))}><b>{talk.title || '没有名字的对话'}</b><small>{going === talk.id ? '正在送过去…' : [ago(talk.at), talk.busy ? '正忙着' : '', talk.id === writer?.conversation ? '这段故事现在就在这里' : talk.story ? `在写《${talk.story}》` : ''].filter(Boolean).join(' · ')}</small></button>)}{talks.length > 4 && !all ? <Button small kind="quiet" icon="down" onClick={() => setAll(true)}>再看 {talks.length - 4} 段</Button> : null}</div> : <p className="pt-dim">还没有别的对话。</p>}</section> : null}
      {phrase.text ? <section className="pt-board"><h4>自己发一次<small>{hand}</small></h4><div className="pt-byhand"><code>{phrase.text}</code><Button small icon="copy" onClick={() => copy(phrase)}>复制</Button></div></section> : null}
    </div>}
  </Modal>;
}

function ByHand({ phrase }: { phrase: Phrase }) {
  const errand = errandOf(phrase.text)?.errand ?? 'turn';
  const refused = phrase.why === 'refused';
  const [busy, setBusy] = useState(false);
  return <Modal title="把这句话交给主笔" onClose={close} foot={<>{refused ? <Button icon="again" disabled={busy} onClick={() => { setBusy(true); void desk.carry(phrase, phrase.destination).finally(() => setBusy(false)); }}>{busy ? '正在送…' : '再试一次'}</Button> : <Button kind="quiet" onClick={close}>知道了</Button>}<Button kind="main" icon="copy" onClick={() => copy(phrase)}>复制口令</Button></>}>
    <p>{refused ? phrase.note : '信使不在岗，这一句要请你自己发到对话里。重启一次 Antigravity 它就会上岗，往后不用再粘贴。'}</p>
    <code className="pt-phrase">{phrase.text}</code>
    <p className="pt-dim">{ASK[errand].hand}</p>
    {refused ? <div className="pt-row"><Button small icon="link" onClick={() => desk.set({ phrase: { ...phrase, why: 'choose' } })}>换一段对话</Button></div> : null}
  </Modal>;
}

export const Carrying = () => {
  const phrase = useDesk((state) => state.phrase)!;
  // Re-read the catalog when a selection became unavailable while the dialog was open.
  return phrase.why === 'choose' || phrase.why === 'gone'
    ? <Placing key={`${phrase.text}:${phrase.why}:${phrase.note}`} phrase={phrase} />
    : <ByHand key={phrase.text} phrase={phrase} />;
};

/** The application asks before every tool unless told otherwise. That is the player's to change, so it is only explained here. */
export const Trust = () => <Modal title="让主笔不用每次都等你点允许" onClose={() => desk.set({ trusting: false })} foot={<Button kind="main" icon="copy" onClick={() => void desk.copyOut(TRUST_RULE, '已经复制，贴进允许的规则里')}>复制这一行</Button>}>
  <p>Antigravity 默认每用一次工具都先问你一声，所以一幕会停下来好几回。把乐园书库的工具列进允许的规则，往后就能一口气写完。</p>
  <ol className="pt-how"><li>打开 Antigravity 的 <b>Settings → Permissions → Tool permissions → MCP tools</b></li><li>点 <b>Add</b>，选 <b>Allow</b></li><li>贴上这一行，存下</li></ol>
  <code className="pt-phrase">{TRUST_RULE}</code>
  <p className="pt-dim">它只管乐园书库自己的工具，别的照旧会先问你。</p>
</Modal>;
