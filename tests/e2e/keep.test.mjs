/** An old chat log handed to the panel becomes a clean story that remembers its past, and can be read through at leisure. */
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { after, before, test } from 'node:test';
import { Ground, wait } from './ground.mjs';

let room;
let log;
const scene = (index) => `他拆开第 ${index} 封信，信纸是空的。\n\n局长（没有抬头）：「放下吧，第 ${index} 封也一样。」`;
const reply = (index) => `<planning>第 ${index} 封信怎么写</planning>\n<story_text>\n${index % 2 ? '<murmur>有人低声数数</murmur>\n\n' : ''}${scene(index)}\n</story_text>\n<scene_summary>时间：10月3日 夜里\n地点：旧邮局\n剧情：林越拆开第 ${index} 封信，里面是空的，局长让林越放下。</scene_summary>`;
before(async () => {
  room = await Ground.open('keep', { cards: ['letters'] });
  log = path.join(room.data, '旧档.jsonl');
  writeFileSync(log, [{ user_name: '林越', character_name: '局长', chat_metadata: { note_prompt: '信都是空的，谁也不知道为什么。' } }, { name: '局长', is_user: false, mes: '邮局的灯还亮着。' }, ...Array.from({ length: 8 }, (_item, index) => [{ name: '林越', is_user: true, mes: `拆第 ${index + 1} 封。` }, { name: '局长', is_user: false, mes: reply(index + 1) }]).flat()].map((row) => JSON.stringify(row)).join('\n'));
});
after(() => room?.close());
const words = (selector) => room.ui(`document.querySelector(${JSON.stringify(selector)})?.innerText ?? ''`);
const drawer = async () => { await room.tap('.pt-marks button', { text: '故事' }); await room.until(`document.querySelector('.pt-storyinfo')`, '故事抽屉'); };
const id = () => room.ui(`pt.desk.get().story.id`);

test('选中聊天记录：当场得到一份干净的新故事，清理了什么一项项看得见，不认可的能改判', async () => {
  await room.ui(`pt.desk.go({ at: 'import', id: ${JSON.stringify(room.packs.letters)} })`);
  await room.chrome.files(`document.querySelector('.pt-bench input[type=file]')`, 'panel', [log]);
  await room.until(`document.querySelector('.pt-oldsave .pt-shrink')`, '迁完就看得到整理的结果');
  await room.until(`pt.desk.get().story?.turns.length > 1 && pt.desk.get().route.at === 'import'`, '新故事已经在手边，人还留在这一页');
  await room.fits('report');
  const text = await words('.pt-oldsave');
  assert.match(text, /一个字没有改/);
  assert.match(text, /拿不准的 1[\s\S]*拿掉的 1[\s\S]*挪走的 1/);
  assert.match(text, /9\n件事/);
  // What only a reader can tell comes first, already open, with a piece of it to look at.
  assert.match(await words('.pt-oldsave .pt-record[open]'), /<murmur>[\s\S]*4 处[\s\S]*有人低声数数/);
  await room.ui(`(() => { const pick = document.querySelector('.pt-oldsave .pt-record[open] select'); Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(pick, 'aside'); pick.dispatchEvent(new Event('change', { bubbles: true })); })()`);
  await room.tap('.pt-oldsave button', { text: '重新整理' });
  await room.until(`document.querySelector('.pt-oldsave .pt-filter') && !document.querySelector('.pt-oldsave').innerText.includes('拿不准的')`, '改判之后重新整理');
  assert.match(await words('.pt-oldsave'), /挪走的 2/);
  await room.tap('.pt-bench button', { text: '接着玩' });
  await room.until(`pt.desk.get().route.at === 'stage' && pt.desk.get().story?.turns.length > 1`, '打开新故事');
  assert.equal(await room.ui(`(async () => (await pt.desk.call('turn', { story: pt.desk.get().story.id, id: pt.desk.get().story.turns[1].id })).prose)()`), scene(1));
});

test('一直成立的事能改；请主笔通读：口令发到新对话，进度看得见，停下也接得上', async () => {
  await drawer();
  assert.match(await words('.pt-storyinfo'), /一直成立的事[\s\S]*从旧档迁来[\s\S]*清理过了/);
  assert.equal(await room.ui(`document.querySelector('.pt-storyinfo textarea[aria-label="一直成立的事"]').value`), '信都是空的，谁也不知道为什么。');
  await room.write('.pt-storyinfo textarea[aria-label="一直成立的事"]', '信里其实有字，只有局长看得见。');
  await room.tap('.pt-storyinfo button', { text: '存下' });
  await room.until(`pt.desk.get().story.note === '信里其实有字，只有局长看得见。'`, '前提改好了');
  await room.tap('.pt-storyinfo button', { text: '看看清理了什么' });
  await room.until(`document.querySelector('.pt-modal .pt-ways')`, '再看一次报告');
  await room.fits('again');
  await room.tap('.pt-modal .pt-ways button', { text: '通读全文' });
  const phrase = await room.said(1);
  assert.equal(phrase, `整理旧档 ${await id()}`);
  await room.until(`document.querySelector('.pt-modal [role=progressbar]')?.innerText.includes('0 / 2')`, '还没开始读');
  const taken = await room.wire.tool('rp_digest', { story: await id(), part: 1 });
  assert.match(taken.text, /## @2[\s\S]*他拆开第 1 封信/);
  await room.wire.tool('rp_digest', { story: await id(), part: 1, memory: '@2\n事件：林越拆开第一封信，是空的\n关系：局长→林越：不肯说实话\n@9\n事件：八封信全是空的' });
  await room.until(`document.querySelector('.pt-modal [role=progressbar]')?.innerText.includes('1 / 2')`, '读过一段');
  await room.fits('reading');
  await room.tap('.pt-modal button', { text: '接着读' });
  assert.equal(await room.said(2), phrase);
  await room.wire.tool('rp_digest', { story: await id(), part: 2, memory: '人物：@局长 看得见信上的字' });
  await room.until(`document.querySelector('.pt-readover')?.innerText.includes('往事都记好了')`, '读完了');
  await room.tap('.pt-modal header button');
  await room.until(`!document.querySelector('.pt-modal')`, '合上');
  // What the reader wrote down is there for the next scene.
  await room.ui(`pt.desk.setView('stage')`);
  await room.write('#send_textarea', '我问局长，第一封信上到底写了什么。');
  await room.enterKey();
  const { packet } = await room.agent(await room.said(3), { prose: '局长把信翻了过去。' });
  assert.match(packet, /不肯说实话/);
  assert.match(packet, /信里其实有字，只有局长看得见。/);
  assert.doesNotMatch(packet, /planning|scene_summary|murmur|story_text/);
});

test('早先迁来、还没清理过的故事：问一次，回绝了就不再问，抽屉里随时还能整理', async () => {
  const story = await id();
  const file = new DatabaseSync(path.join(room.data, 'sessions', `${story}.db`));
  // As the first version left it: the text with everything around it, and no account of any cleaning.
  file.prepare(`DELETE FROM prefs WHERE key = 'import:report'`).run();
  const third = file.prepare('SELECT id FROM turns ORDER BY id LIMIT 1 OFFSET 2').get();
  file.prepare('UPDATE turns SET prose = ? WHERE id = ?').run(reply(2), third.id);
  file.close();
  await room.wire.app('story.note', { story, text: '' });
  await room.ui(`pt.desk.sync()`);
  await room.until(`!pt.desk.get().story.tidied`, '认得出还没有清理过');
  await room.ui(`pt.desk.set({ drawer: null })`);
  await room.until(`document.querySelector('.pt-notice.is-bar')?.innerText.includes('正文一个字不动')`, '舞台上问一句');
  await room.fits('leftovers');
  await room.tap('.pt-notice.is-bar button', { text: '先不用' });
  await room.until(`!document.querySelector('.pt-notice.is-bar')`, '不再问');
  await room.enter();
  await room.ui(`pt.desk.open(${JSON.stringify(story)})`);
  await room.until(`pt.desk.get().route.at === 'stage' && pt.desk.get().story?.id === ${JSON.stringify(story)}`, '重新打开');
  await wait(300);
  assert.equal(await room.ui(`Boolean(document.querySelector('.pt-notice.is-bar'))`), false);
  await drawer();
  await room.tap('.pt-storyinfo button', { text: '整理旧档' });
  await room.tap('.pt-modal button', { text: '整理旧档' });
  await room.until(`document.querySelector('.pt-modal .pt-shrink')`, '清理好就给出清单');
  assert.equal(await room.ui(`(async () => (await pt.desk.call('turn', { story: pt.desk.get().story.id, id: ${third.id} })).prose)()`), scene(2));
  await room.until(`pt.desk.get().story.digest?.read === 2`, '读过的往事还在');
});

test('窄侧栏里同样放得下，浏览器一句抱怨也没有', async () => {
  await room.size(420, 860);
  await room.until(`document.querySelector('.pt-app').dataset.wide === 'false'`, '换成窄栏');
  await room.fits('narrow');
  await room.tap('.pt-modal .pt-filter button', { text: '拿掉的' });
  await room.tap('.pt-modal .pt-record summary');
  await room.fits('narrow-open');
  assert.deepEqual(await room.faint(), [], '字都看得清');
  assert.deepEqual(room.complaints(), []);
});
