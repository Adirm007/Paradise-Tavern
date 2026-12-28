/** Common ground for the browser tests: a fresh library per file, real clicks and keys, a stand-in for the writer. */
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeHost } from '../host.ts';
import { wait } from './chrome.mjs';
import { readPng } from './png.mjs';
import { Stand } from './stand.mjs';

export { wait };
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
/** Where the runner left the compiled cards, and where pictures go. */
export const OUT = process.env.PARADISE_E2E ?? path.join(root, 'dist/e2e');
/** Card name → `{ file, dir }`: the card as a player keeps it, and its compiled pack. */
export const CARDS = JSON.parse(readFileSync(path.join(OUT, 'cards.json'), 'utf8'));

/** Entrances done (the painted scenery may go on fading behind). */
const SETTLED = `Promise.race([Promise.all(document.getAnimations().filter((item) => item.effect?.getComputedTiming().iterations !== Infinity && !item.effect?.target?.closest?.('.pt-scenery')).map((item) => item.finished.catch(() => 0))), new Promise((done) => setTimeout(done, 450))]).then(() => new Promise(requestAnimationFrame)).then(() => true)`;
/** What sticks out of the window, or is cut off with no way to scroll to it. */
const AUDIT = `(() => {
  const bad = [];
  const kept = (node) => { for (let up = node.parentElement; up; up = up.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(up).overflowX)) return true; return false; };
  for (const node of document.querySelectorAll('.pt-app *')) {
    const at = node.getBoundingClientRect();
    if (!at.width || !at.height) continue;
    const style = getComputedStyle(node);
    if (style.visibility === 'hidden' || style.opacity === '0') continue;
    const name = node.className?.baseVal ?? node.className;
    if ((at.right > innerWidth + 1 || at.left < -1) && !kept(node)) bad.push('伸出窗口 .' + name + ' ' + Math.round(at.left) + '..' + Math.round(at.right));
    if (!node.children.length && node.textContent.trim() && node.scrollWidth > node.clientWidth + 2 && style.overflowX === 'visible' && style.display !== 'inline') bad.push('字挤出框 .' + name + '「' + node.textContent.trim().slice(0, 20) + '」');
  }
  if (document.documentElement.scrollWidth > innerWidth) bad.push('整页能左右滚动');
  return [...new Set(bad)];
})()`;

/** Every line of text wholly on screen: where it is, what it is written in, and whether it is large. */
const WORDS = `(() => {
  const out = [];
  const pen = Object.assign(document.createElement('canvas'), { width: 1, height: 1 }).getContext('2d', { willReadFrequently: true });
  const walker = document.createTreeWalker(document.querySelector('.pt-app'), NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const host = node.parentElement;
    const text = node.textContent.trim();
    // Marks are pictures, and what cannot be used now is meant to step back.
    if (!text || /^(STYLE|SCRIPT|OPTION)$/.test(host.tagName) || host.closest(':disabled, .pt-emblem, .pt-portrait, .pt-tome')) continue;
    const style = getComputedStyle(host);
    if (!host.checkVisibility({ visibilityProperty: true, contentVisibilityAuto: true })) continue;
    let alpha = 1;
    const frames = [];
    for (let up = host; up; up = up.parentElement) { const own = getComputedStyle(up); alpha *= Number(own.opacity); if (own.overflowX !== 'visible' || own.overflowY !== 'visible') frames.push(up.getBoundingClientRect()); }
    pen.clearRect(0, 0, 1, 1); pen.fillStyle = host instanceof SVGElement ? style.fill : style.webkitTextFillColor || style.color; pen.fillRect(0, 0, 1, 1);
    const [r, g, b, a] = pen.getImageData(0, 0, 1, 1).data;
    if (alpha < .05 || a < 20) continue;
    const range = document.createRange();
    range.selectNodeContents(node);
    for (const at of [...range.getClientRects()].slice(0, 3)) {
      if (at.width < 4 || at.height < 6 || [...frames, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }].some((box) => at.left < box.left - 1 || at.right > box.right + 1 || at.top < box.top - 1 || at.bottom > box.bottom + 1)) continue;
      const bare = [[.5, .5], [.1, .1], [.9, .9], [.1, .9], [.9, .1]].every(([x, y]) => { const hit = document.elementFromPoint(at.left + at.width * x, at.top + at.height * y); return hit && (host.contains(hit) || hit.contains(host)); });
      if (bare) out.push({ text: text.slice(0, 20), where: host.closest('[class]')?.getAttribute('class') ?? host.tagName, box: [at.left, at.top, at.right, at.bottom].map(Math.round), colour: [r, g, b], alpha: alpha * a / 255, large: parseFloat(style.fontSize) >= 24 || (parseFloat(style.fontSize) >= 18.6 && Number(style.fontWeight) >= 700) });
    }
  }
  return out;
})()`;
/** Takes the letters away and leaves everything they were written on, their own halo included. */
const BARE = `(() => { const sheet = document.createElement('style'); sheet.id = 'e2e-bare'; sheet.textContent = '.pt-app, .pt-app * { -webkit-text-fill-color: transparent !important; caret-color: transparent !important } .pt-app svg text { fill: transparent !important }'; document.head.append(sheet); return new Promise(requestAnimationFrame).then(() => new Promise(requestAnimationFrame)).then(() => true); })()`;
const bright = (colour) => { const [r, g, b] = colour.map((item) => { const part = item / 255; return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };

/** Finds something on screen, brings it into view, and tells whether a pointer there would really reach it. `within` walks into frames. */
const SPOT = (selector, { text = '', within = [], nth = 0 } = {}) => `(() => {
  const frames = [];
  let doc = document;
  for (const step of ${JSON.stringify(within)}) { const frame = doc.querySelector(step); if (!frame?.contentDocument) return null; frames.unshift(frame); doc = frame.contentDocument; }
  const seen = [...doc.querySelectorAll(${JSON.stringify(selector)})].filter((node) => { const at = node.getBoundingClientRect(); return at.width && at.height && doc.defaultView.getComputedStyle(node).visibility !== 'hidden' && (node.textContent + (node.title ?? '')).includes(${JSON.stringify(text)}); });
  const node = seen.at(${nth});
  if (!node) return null;
  node.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const at = node.getBoundingClientRect();
  const point = { x: at.left + at.width / 2, y: at.top + at.height / 2 };
  const hit = doc.elementFromPoint(point.x, point.y);
  const clear = Boolean(hit && (node.contains(hit) || hit.closest('label')?.contains(node)));
  for (const frame of frames) { const edge = frame.getBoundingClientRect(); point.x += edge.left + frame.clientLeft; point.y += edge.top + frame.clientTop; }
  return { ...point, clear, over: clear ? '' : (hit?.outerHTML ?? '窗口外').slice(0, 160) };
})()`;

/** The card's own page, then a frame inside it. */
export const PAGE = 'iframe[name^="pt-page-"]';

export class Ground {
  /** Installs the cards, starts the server, the browser and the panel. With `courier` the application's side of it stands ready too, in `ground.app`. */
  static async open(name, { cards = [], width = 1280, height = 820, courier = false, server, ...options } = {}) {
    const ground = new Ground();
    ground.name = name;
    ground.data = mkdtempSync(path.join(os.tmpdir(), `paradise-e2e-${name}-`));
    ground.stand = await Stand.start({ data: ground.data, home: path.join(ground.data, 'home'), width, height, offline: true, ...(server ? { server } : {}) });
    ground.packs = {};
    for (const card of cards) {
      const done = await ground.wire.tool('rp_compile_card', { path: CARDS[card].dir });
      if (done.error) throw new Error(`${card}：${done.text}`);
      ground.packs[card] = (await ground.wire.app('sync', {})).library.packs.find((item) => !Object.values(ground.packs).includes(item.id)).id;
    }
    if (courier) { ground.app = new FakeHost({ data: ground.data, dist: path.join(root, 'dist'), folder: path.join(ground.data, 'side') }); await ground.app.start(); }
    await ground.enter(options);
    return ground;
  }

  get wire() { return this.stand.wire; }
  get chrome() { return this.stand.chrome; }
  ui(code) { return this.stand.ui(code); }
  until(code, what, timeout = 12_000) { return this.stand.until(`Boolean(${code})`, { what, timeout }); }

  /** Opens the panel, or opens it again after the player closed it. */
  async enter(options = {}) { this.kept = [...this.kept ?? [], ...this.stand.chrome.log]; await this.stand.open(options); await this.until(`window.pt?.desk.get().phase === 'ready'`, '面板打开'); }
  /** Changes the window. The panel goes by its own width and hears of a new one a frame late: whoever measures right away would find the old layout in the new window. */
  async size(width, height) {
    await this.chrome.size(width, height);
    await this.ui(`new Promise((done) => { let left = 3; const tick = () => { if (left) { left -= 1; requestAnimationFrame(tick); } else done(true); }; tick(); })`);
  }

  /** A pointer goes to the middle of the thing and presses. It has to be there, and nothing may lie over it. */
  async tap(selector, options = {}) {
    const what = `${options.text ? `「${options.text}」` : ''}${selector}`;
    const end = Date.now() + (options.timeout ?? 8000);
    let last = null;
    for (;;) {
      const spot = await this.ui(SPOT(selector, options)).catch(() => null);
      // An entrance still moving would make the press miss: the place has to be the same twice.
      if (spot?.clear && last && Math.abs(spot.x - last.x) < 1 && Math.abs(spot.y - last.y) < 1) { await this.chrome.click(spot.x, spot.y); await wait(60); return; }
      last = spot;
      if (Date.now() > end) throw new Error(spot ? `点不到 ${what}，被这个挡住了：${spot.over}` : `找不到 ${what}`);
      await wait(70);
    }
  }
  /** Clicks into a field, clears it and types. */
  async write(selector, text, options = {}) {
    await this.tap(selector, options);
    await this.chrome.key('a', 'KeyA', 65, { ctrl: true });
    await this.chrome.type(text);
  }
  enterKey() { return this.chrome.key('Enter', 'Enter', 13); }

  /** Opens a story on an installed card, straight from the shelf. */
  async story(card, user = '林越', openingId) {
    const { id } = await this.wire.app('story.create', { packId: this.packs[card], user, ...(openingId ? { openingId } : {}) });
    await this.ui(`pt.desk.open(${JSON.stringify(id)})`);
    await this.until(`pt.desk.get().story?.id === ${JSON.stringify(id)} && pt.desk.get().route.at === 'stage'`, `${card} 的故事打开`);
    return id;
  }
  /** A story with a little of everything in it, some of it long: checks, changes, a secret, choices. */
  async lived() {
    await this.story('harbor');
    await this.ui(`(async () => { await pt.desk.pref('ui.mode', 'book'); pt.desk.setView('stage'); })()`);
    await this.write('#send_textarea', '我去问问那条夜里开出去的船，顺便把口袋里这张被雨泡得看不清字的票根拿给他看。');
    await this.enterKey();
    await this.agent(await this.said(1), {
      prose: '【旧港 · 三号码头的铁皮棚】\n\n雨声把话都盖住了。\n\n阿舟（不看你）：「那张票根我见过。背面有字，你自己翻。」\n\n背面写着一行很长的编号：H-07-1927-0416-LIGHTHOUSE-KEEPER-SHENYAN。\n\n☆‹「波の音がうるさいな」›\n阿舟：「浪声真吵。」\n\n<beam name="灯塔的光">\n☆‹灯台の光が、一度だけ水面を撫でた。›\n灯塔的光只在水面上掠过一次。\n</beam>',
      state: '主角.体力 -= 4\n主角.背包 << "被雨泡过、只剩一半编号的旧船票票根"', scene: { title: '票根背面的字', time: '深夜', place: '旧港三号码头', present: ['阿舟'] },
      memory: '事件：@林越 把票根给 @阿舟 看\n秘密（知情 阿舟）：票根是沈砚的\n约定：明晚涨潮前在灯塔见', choices: [{ label: '翻到背面，把编号一个字一个字念出来', hint: '阿舟会听出那是谁的编号' }, { label: '先不翻，问他是在哪里见过' }],
    });
    await this.until(`pt.desk.get().story.turns.length === 2 && !pt.desk.get().story.staged`, '第二幕送达');
    for (const [name, note, text] of [['林越', '平时用的', '灯塔守的孙子。左手虎口有一道旧疤，说话慢，记性好。'], ['一位名字长得放不下还要再长一点的旅人', '', '']]) await this.wire.app('persona.save', { persona: { id: `who_${name.length}`, name, note, text, face: '' } });
    await this.ui(`pt.desk.sync()`);
  }
  /** What the panel last said to the conversation. */
  async said(count) { await this.chrome.until(`host.messages.length >= ${count}`, undefined, { what: `第 ${count} 条口令`, timeout: 8000 }); return (await this.stand.messages()).at(-1).text; }

  /** Plays the writer: opens the packet named in the pass phrase, reads every page, files the scene. With `ctx` the same conversation goes on; without it a new one starts. */
  async agent(phrase, scene, ctx) {
    const token = /TK-[0-9A-F]{8}/i.exec(phrase)?.[0];
    assert.ok(token, `口令里没有令牌：${phrase}`);
    const first = await this.wire.tool('rp_begin_turn', { turn_token: token, ...(ctx ? { ctx } : {}) });
    assert.equal(first.error, false, first.text);
    const texts = [first.text];
    const pages = Number(/第 1\/(\d+) 页/.exec(first.text)?.[1] ?? 1);
    for (let page = 2; page <= pages; page += 1) texts.push((await this.wire.tool('rp_more', { turn_token: token, page })).text);
    const packet = texts.join('\n');
    const held = /ctx (c\d+-[0-9a-f]+)/.exec(packet)?.[1];
    const done = await this.wire.tool('rp_commit_turn', { turn_token: token, ctx: held, ...scene });
    assert.equal(done.error, false, done.text);
    // The card's own page may hear of a scene a moment before the desk around it does.
    const { story } = await this.wire.app('sync', {});
    await this.until(`(({ story }) => story?.id !== '${story.id}' || story.head === ${story.head})(pt.desk.get())`, '面板看到新的一幕');
    return { packet, ctx: held, receipt: done.text, content: first.content };
  }

  /** Nothing may stick out of the window; a picture is kept for whoever wants to look. */
  async fits(name) {
    await this.ui(SETTLED);
    const bad = await this.ui(AUDIT);
    await this.shot(name);
    assert.deepEqual(bad, [], `${name} 有东西放不下`);
  }
  /** Holds every line of text against the pixels really painted behind it. Lists those too close to their ground. */
  async faint({ small = 4.5, large = 3 } = {}) {
    await this.ui(SETTLED);
    let [words, page] = [];
    // A page still scrolling into place would pair the words with the wrong pixels: they have to be where they were once the picture is taken.
    for (let tries = 0, still = false; !still; tries += 1) {
      if (tries > 12) throw new Error('页面一直在动，量不准');
      if (tries) await wait(120);
      words = await this.ui(WORDS);
      await this.ui(BARE);
      page = readPng(await this.chrome.picture({ optimizeForSpeed: true }));
      await this.ui(`document.getElementById('e2e-bare').remove()`);
      still = JSON.stringify(await this.ui(WORDS)) === JSON.stringify(words);
    }
    return words.flatMap(({ text, where, box: [left, top, right, bottom], colour, alpha, large: big }) => {
      const found = [];
      for (let y = Math.max(0, top); y < Math.min(page.height, bottom); y += 2) for (let x = Math.max(0, left); x < Math.min(page.width, right); x += 3) {
        const behind = page.at(x, y);
        const [one, two] = [bright(colour.map((item, at) => item * alpha + behind[at] * (1 - alpha))), bright(behind)];
        found.push((Math.max(one, two) + 0.05) / (Math.min(one, two) + 0.05));
      }
      // One bright speck in the scenery does not make a line unreadable; a seventh of it does.
      const worst = found.sort((a, b) => a - b)[Math.floor(found.length / 7)] ?? 21;
      return worst < (big ? large : small) ? [`「${text}」${worst.toFixed(2)} .${where}`] : [];
    });
  }
  async shot(name) { mkdirSync(path.join(OUT, 'shots'), { recursive: true }); await this.chrome.shot(path.join(OUT, 'shots', `${this.name}-${name}.png`)); }

  /** Everything the browser complained about since the panel first opened, from any frame. */
  complaints() { return [...this.kept ?? [], ...this.chrome.log].filter((item) => ['error', 'exception', 'log:error', 'assert'].includes(item.level)).map((item) => `${item.level} ${item.text}`.slice(0, 300)); }

  async close() { await this.stand?.stop(); await this.app?.stop(); rmSync(this.data, { recursive: true, force: true, maxRetries: 8, retryDelay: 120 }); }
}
