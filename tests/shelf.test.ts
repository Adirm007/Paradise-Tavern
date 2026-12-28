/** The panel's own shelf of pictures, without a browser: what is asked, when, and what stays on the page when an answer is late or never comes. */
import assert from 'node:assert/strict';
import { beforeEach, mock, test } from 'node:test';
import type { ArtAsk } from '../src/shared/api';

/** Addresses that open. Everything else is a torn picture. */
const good = new Set<string>();
class Shown { onload: () => void = () => undefined; onerror: () => void = () => undefined; onloadedmetadata: () => void = () => undefined; preload = ''; set src(url: string) { queueMicrotask(() => { if (good.has(url)) { this.onload(); this.onloadedmetadata(); } else this.onerror(); }); } }
Object.assign(globalThis, { window: globalThis, Image: Shown, document: { createElement: () => new Shown() } });
const { ArtShelf } = await import('../src/ui/store/art');

const face = (name: string): ArtAsk => ({ name, use: 'face' });
const far = (name: string) => `https://img.example.org/${name}.png`;
/** Lets everything that is ready run on. */
const settle = async () => { for (let turn = 0; turn < 30; turn += 1) await Promise.resolve(); };
type Answer = ({ src: string[]; guessed?: true } | null)[];
function stand() {
  const asked: string[][] = [];
  const told: unknown[] = [];
  const open: { resolve: (answer: Answer) => void; reject: (error: Error) => void }[] = [];
  const link = { call: (op: string, input: { asks?: ArtAsk[]; tries?: unknown[] }) => { if (op === 'art.tried') { told.push(...input.tries!); return Promise.resolve(null); } asked.push(input.asks!.map((ask) => ask.name)); return new Promise((resolve, reject) => { open.push({ resolve, reject } as never); }); } };
  const shelf = new ArtShelf(link as never);
  shelf.follow('s1', 1);
  return { shelf, asked, told, answer: async (answer: Answer | Error) => { const next = open.shift()!; if (answer instanceof Error) next.reject(answer); else next.resolve(answer); await settle(); } };
}
beforeEach(() => { mock.timers.reset(); mock.timers.enable({ apis: ['setTimeout'] }); good.clear(); for (const name of ['a', 'b', 'c']) good.add(far(name)); });

test('一口气要的名字合成一问；第一个打不开就试下一个，并说一声哪个对', async () => {
  const { shelf, asked, told, answer } = stand();
  shelf.want(face('阿棠')); shelf.want(face('小满')); shelf.want(face('阿棠'));
  assert.deepEqual(asked, []);
  mock.timers.tick(40);
  assert.deepEqual(asked, [['阿棠', '小满']]);
  await answer([{ src: [far('torn'), far('a')] }, null]);
  assert.deepEqual([shelf.peek(face('阿棠')), shelf.peek(face('小满')), told], [far('a'), '', [{ src: far('a') }]]);
});

test('没人答复：画面上的不撤，过一会儿自己再问', async () => {
  const { shelf, asked, answer } = stand();
  shelf.want(face('阿棠'));
  mock.timers.tick(40);
  await answer([{ src: [far('a')] }]);
  shelf.follow('s1', 2);
  mock.timers.tick(40);
  const waiting = shelf.look(face('阿棠'));
  await answer(new Error('断了'));
  assert.deepEqual([shelf.peek(face('阿棠')), await waiting], [far('a'), far('a')]);
  mock.timers.tick(5000); mock.timers.tick(40);
  assert.equal(asked.length, 3);
  await answer([{ src: [far('b')] }]);
  assert.equal(shelf.peek(face('阿棠')), far('b'));
});

test('图库变了之后才来问的，等的是新答案，不拿路上那份旧的', async () => {
  const { shelf, asked, answer } = stand();
  shelf.want(face('阁楼'));
  mock.timers.tick(40);
  shelf.follow('s1', 2);
  const late = shelf.look(face('阁楼'));
  await answer([null]);
  mock.timers.tick(40);
  assert.equal(asked.length, 2);
  await answer([{ src: [far('c')] }]);
  assert.equal(await late, far('c'));
});

test('一时打不开的过后还能回来，换了故事从头来过', async () => {
  const { shelf } = stand();
  shelf.lose(far('a'));
  assert.ok(shelf.lost.has(far('a')));
  mock.timers.tick(5 * 60_000 + 10);
  assert.equal(shelf.lost.size, 0);
  shelf.lose(far('b'));
  const late = shelf.look(face('阿棠'));
  shelf.follow('s2', 1);
  assert.deepEqual([shelf.lost.size, await late], [0, '']);
  // A film is tried as a film.
  good.add('https://img.example.org/open.mp4');
  assert.equal(await shelf.open('https://img.example.org/open.mp4'), 'https://img.example.org/open.mp4');
});
