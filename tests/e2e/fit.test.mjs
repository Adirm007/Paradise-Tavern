/** Every screen at three widths: nothing sticks out, nothing traps the player. */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { Ground } from './ground.mjs';

let room;
before(async () => {
  room = await Ground.open('fit', { cards: ['harbor', 'letters'] });
  await room.lived();
});
after(() => room?.close());

const places = () => [
  ['library', { at: 'library' }], ...['about', 'openings', 'works', 'lore', 'ledger', 'research', 'domains', 'versions'].map((tab) => [`pack-${tab}`, { at: 'pack', id: room.packs.harbor, tab }]), ['start', { at: 'start', id: room.packs.harbor }], ['intake', { at: 'intake' }], ['import', { at: 'import', id: room.packs.harbor }],
  ['house', { at: 'house' }], ['powers', { at: 'house', tab: 'abilities' }], ['workshop', { at: 'workshop' }], ['people', { at: 'me' }], ['person', { at: 'me', id: 'who_2' }], ['mods', { at: 'mods' }], ['settings', { at: 'settings' }], ['stage', { at: 'stage' }],
];
for (const [width, height, label] of [[1280, 820, '全屏'], [560, 900, '侧栏'], [420, 860, '窄栏']]) {
  test(`${label}（${width} 宽）：每一处都放得下、都回得去`, async () => {
    await room.size(width, height);
    await room.until(`document.querySelector('.pt-app').dataset.wide === '${width >= 980}'`, `换成 ${width} 宽`);
    for (const [name, route] of places()) {
      await room.ui(`pt.desk.go(${JSON.stringify(route)})`);
      await room.until(`(document.querySelector('.pt-main')?.innerText.length ?? 0) > 30 && !document.querySelector('.pt-main .pt-broken')`, `${name} 有内容`);
      await room.fits(`${width}-${name}`);
      assert.equal(await room.ui(`document.querySelectorAll('nav[aria-label="主导航"] button:not([disabled])').length`), 7, `${name} 里主导航一直都在`);
    }
    for (const name of ['状态', '记忆', '时间线']) { await room.tap('.pt-marks button', { text: name }); await room.until(`document.querySelector('.pt-drawer-body')?.innerText.length > 12`, `${name}抽屉`); await room.fits(`${width}-drawer-${name}`); await room.tap('.pt-drawer header .pt-tap'); }
    await room.tap('nav[aria-label="主导航"] button', { text: '书库' });
    await room.until(`pt.desk.get().route.at === 'library'`, '回到书库');
  });
}

test('走遍每一处，浏览器一句抱怨也没有', () => { assert.deepEqual(room.complaints(), []); });
