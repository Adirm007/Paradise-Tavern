/** Six dresses, every place, two widths: each line of text is held against what is really painted behind it. */
import assert from 'node:assert/strict';
import { after, describe, test } from 'node:test';
import { LOOKS } from '../../src/shared/looks.ts';
import { Ground } from './ground.mjs';

const rooms = [];
after(() => Promise.all(rooms.map((room) => room.close())));

/** The tabs of the place that is open; the switch between the card's views leads elsewhere. */
const TABS = `[...document.querySelectorAll('[role="tablist"]:not([aria-label="切换界面"]) [role="tab"]')]`;
/** Goes to the far end of whatever is longer than its window. */
const FAR = `(() => { let moved = false; for (const node of document.querySelectorAll('.pt-app *')) if (node.scrollHeight > node.clientHeight + 60 && /auto|scroll/.test(getComputedStyle(node).overflowY)) { node.scrollTo({ top: node.scrollHeight, behavior: 'instant' }); moved = true; } return moved; })()`;
const looks = Object.keys(LOOKS);

describe('六套装帧里，每一处的每一行字都看得清', { concurrency: 3 }, () => {
  for (const [width, height, label] of [[1280, 820, '全屏'], [420, 860, '窄栏']]) for (const pair of [looks.slice(0, 2), looks.slice(2, 4), looks.slice(4)]) test(`${label}：${pair.map((look) => LOOKS[look].name).join('、')}`, async () => {
    const room = await Ground.open(`read-${width}-${pair[0]}`, { cards: ['harbor', 'letters'], width, height });
    rooms.push(room);
    await room.lived();
    // The scenery may drift; the things on it hold still while they are looked at.
    await room.ui(`(() => { const sheet = document.createElement('style'); sheet.textContent = '.pt-app *, .pt-app *::before, .pt-app *::after { transition: none !important; animation-duration: 1ms !important; animation-delay: 0s !important }'; document.head.append(sheet); })()`);
    const drawers = await room.ui(`[...document.querySelectorAll('.pt-marks button')].map((item) => item.querySelector('span').textContent)`);
    const go = (route) => room.ui(`pt.desk.go(${JSON.stringify(route)})`);
    const id = room.packs.harbor;
    const places = [
      ['书库', () => go({ at: 'library' })], ['装订台', () => go({ at: 'intake' })], ['旧档迁入', () => go({ at: 'import', id })], ['卡片', () => go({ at: 'pack', id })],
      ['开局', async () => { await go({ at: 'start', id }); await room.until(`document.querySelector('.pt-start-form')`, '开局页'); }],
      ['规矩', () => go({ at: 'house' })], ['工坊', () => go({ at: 'workshop' })], ['身份', () => go({ at: 'me' })], ['改身份', () => go({ at: 'me', id: 'who_2' })], ['设置', () => go({ at: 'settings' })],
      ['书页', async () => { await go({ at: 'stage' }); await room.ui(`pt.desk.pref('ui.mode', 'book')`); await room.until(`document.querySelector('.pt-turn')`, '书页'); }],
      ...drawers.map((name) => [`${name}抽屉`, async () => { await room.ui(`[...document.querySelectorAll('.pt-marks button')].find((item) => item.textContent.includes(${JSON.stringify(name)})).click()`); await room.until(`(document.querySelector('.pt-drawer-body')?.innerText.length ?? 0) > 12`, `${name}抽屉`); }]),
      ['剧场', async () => { await room.chrome.key('Escape', 'Escape', 27); await room.ui(`pt.desk.pref('ui.mode', 'theatre')`); await room.until(`document.querySelector('.pt-theatre')?.dataset.beat`, '剧场'); }],
      ['剧场收尾', async () => { for (let step = 0; step < 24 && (await room.ui(`document.querySelector('.pt-theatre').dataset.beat`)) !== 'end'; step += 1) await room.ui(`document.querySelector('.pt-box-text').click()`); await room.until(`document.querySelector('.pt-finale')`, '收尾'); }],
    ];
    const faint = [];
    for (const look of pair) {
      await room.ui(`pt.desk.wear(${JSON.stringify(look)}, 'all', false)`);
      await room.until(`document.documentElement.dataset.look === ${JSON.stringify(look)}`, LOOKS[look].name);
      const hold = async (where) => { faint.push(...(await room.faint()).map((item) => `${LOOKS[look].name} · ${where} ${item}`)); };
      for (const [place, open] of places) {
        await open();
        const tabs = await room.ui(`${TABS}.map((item) => item.querySelector('span').textContent)`);
        for (const [at, tab] of (tabs.length ? tabs : ['']).entries()) {
          if (at) await room.ui(`${TABS}[${at}].click()`);
          await hold(`${place} ${tab}`);
          if (await room.ui(FAR)) await hold(`${place} ${tab} 末尾`);
        }
      }
    }
    assert.deepEqual([...new Set(faint)], [], `共 ${faint.length} 处`);
  });
});

test('剧场单击补全后逐帧保持整句，再单击只推进一句', async () => {
  const room = await Ground.open('read-skip', { cards: ['harbor'] });
  rooms.push(room);
  await room.lived();
  await room.ui(`pt.desk.pref('ui.mode', 'theatre')`);
  await room.until(`document.querySelector('.pt-box-text .pt-unsaid')?.textContent.length`, '剧场正在逐字显示');
  // Click and start sampling in the same browser task so a CDP round trip cannot hide a rollback.
  const { before, frames } = await room.ui(async () => {
    const sample = () => {
      const box = document.querySelector('.pt-box-text');
      return { text: box.textContent, unsaid: box.querySelector('.pt-unsaid')?.textContent.length ?? 0, next: !!box.querySelector('.pt-next') };
    };
    const before = sample();
    document.querySelector('.pt-box-text').click();
    const frames = [];
    for (let i = 0; i < 8; i += 1) {
      await new Promise(requestAnimationFrame);
      frames.push(sample());
    }
    return { before, frames };
  });
  assert.ok(before.unsaid > 0 && !before.next, '单击时尚未打完');
  assert.equal(frames.length, 8);
  for (const [i, frame] of frames.entries()) {
    assert.deepEqual(frame, { text: before.text, unsaid: 0, next: true }, `跳过后第 ${i + 1} 帧`);
  }
  await room.tap('.pt-box-text');
  await room.until(`document.querySelector('.pt-card-title h2')`, '行动之后的幕标题');
  assert.equal(await room.ui(`document.querySelector('.pt-card-title h2').textContent`), '票根背面的字');
});
