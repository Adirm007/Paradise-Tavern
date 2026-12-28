/** Four cards of four different makes, each with its own interface: what the player does there reaches the writer, what the writer files shows there. */
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { CARDS, Ground, PAGE, wait } from './ground.mjs';

let room;
let film = Buffer.alloc(0);
/** Half a second of a quiet tone, standing in for a card's music. */
const tone = (() => { const rate = 8000; const count = rate / 2; const out = Buffer.alloc(44 + count * 2); out.write('RIFF', 0); out.writeUInt32LE(36 + count * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(rate, 24); out.writeUInt32LE(rate * 2, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(count * 2, 40); for (let at = 0; at < count; at += 1) out.writeInt16LE(Math.round(Math.sin(at / 6) * 900), 44 + at * 2); return out; })();
const picture = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#254"/><circle cx="240" cy="60" r="30" fill="#fd8"/></svg>');

/** Runs in the browser: paints a few frames and hands back a real WebM of them. */
const FILM = `(async () => {
  const board = Object.assign(document.createElement('canvas'), { width: 160, height: 90 });
  board.style.cssText = 'position:fixed;left:0;top:0;z-index:9';
  document.body.append(board);
  const pen = board.getContext('2d');
  const stream = board.captureStream(0);
  const tape = new MediaRecorder(stream, { mimeType: 'video/webm' });
  const parts = [];
  const track = stream.getVideoTracks()[0];
  let turn = 0;
  const paint = () => { pen.fillStyle = ['#246', '#642', '#264'][turn++ % 3]; pen.fillRect(0, 0, 160, 90); track.requestFrame(); };
  // A busy encoder can still be starting when a fixed number of paint calls ends.
  // Record two actual chunks so the WebM contains more than the container header.
  const done = new Promise((resolve, reject) => {
    tape.onerror = (event) => reject(event.error);
    tape.ondataavailable = (event) => {
      if (event.data.size) parts.push(event.data);
      if (parts.length >= 2 && tape.state === 'recording') tape.stop();
    };
    tape.onstop = resolve;
  });
  tape.start(300);
  const painting = setInterval(paint, 40);
  try { await done; }
  finally { clearInterval(painting); track.stop(); board.remove(); }
  const clip = new Blob(parts, { type: tape.mimeType });
  const check = document.createElement('video');
  check.src = URL.createObjectURL(clip);
  try {
    await new Promise((resolve, reject) => { check.onloadeddata = resolve; check.onerror = () => reject(check.error); });
    if (check.videoWidth !== 160) throw new Error('测试影片的首帧尺寸不对');
  } finally { URL.revokeObjectURL(check.src); }
  const reader = new FileReader();
  return new Promise((resolve, reject) => { reader.onload = () => resolve(reader.result.split(',')[1]); reader.onerror = () => reject(reader.error); reader.readAsDataURL(clip); });
})()`;

before(async () => {
  room = await Ground.open('cards', { cards: ['atelier', 'harbor', 'radio', 'phone'], height: 860 });
  // The sites named in the test cards exist nowhere else.
  await room.chrome.pretend('https://*.example.org/*', (url) => (/\/cg\//.test(url) ? { type: 'video/webm', body: film } : /\/(?:bgm|voice)\//.test(url) ? { type: 'audio/wav', body: tone } : /\/summer\//.test(url) ? { type: 'image/svg+xml', body: picture } : null));
  film = Buffer.from(await room.chrome.eval(FILM), 'base64');
});
after(() => room?.close());

/** Runs in the card's own page; `frames` are the documents of the panels inside it. */
const page = (code) => `(() => { const doc = document.querySelector('${PAGE}')?.contentDocument; if (!doc) return null; const frames = [...doc.querySelectorAll('iframe')].map((item) => item.contentDocument).filter(Boolean); return (${code}); })()`;
const onPage = (code, what, timeout) => room.until(page(code), what, timeout);
const read = (code) => room.ui(page(code));
const shown = async () => { await room.until(`pt.desk.get().page.state === 'ready'`, '原卡界面打开'); await onPage(`doc.querySelector('.mes')`, '楼层'); };
const words = () => read(`doc.body.innerText + frames.map((item) => item.body?.innerText ?? '').join(' ')`);
/** What an uncompiled card would still be asking for. */
const CHORES = /未检测到|请先安装|JS-Slash-Runner|ST-Prompt-Template|LittleWhiteBox|酒馆助手|环境自检/;
const quiet = async () => { const { missing, errors } = await room.ui('pt.desk.get().page.report'); assert.deepEqual([missing, errors], [[], []], '原卡脚本没有缺的接口，也没有报错'); assert.doesNotMatch(await words(), CHORES); };
const view = (label) => room.tap('.pt-views [role=tab]', { text: label });

test('变量框架卡：在原卡界面里说话，落盘之后状态栏自己变', async () => {
  await room.story('atelier');
  await shown();
  const hud = `frames.map((item) => item.querySelector('#hud')).filter(Boolean).at(-1)?.innerText.replace(/\\s+/g, ' ')`;
  await onPage(`/等级 1 资金 100/.test(${hud})`, '状态栏读到初始数值');
  await quiet();
  await room.write('#send_textarea', '我把第一瓶药剂卖给了隔壁的面包师。', { within: [PAGE] });
  await room.enterKey();
  const phrase = await room.said(1);
  const { packet } = await room.agent(phrase, { prose: '面包师闻了闻瓶口，笑了。\n\n露米（小声）：「他真的付钱了！」\n\n☆‹「また来てね」›\n露米：「要再来啊。」', state: '工坊.资金 += 35\n工坊.经验 += 120\n露米.好感 += 9\n库存.月光草 -= 1', scene: { place: '南街工坊', present: ['露米'] }, memory: '事件：第一瓶药剂卖给了面包师' });
  assert.match(packet, /我把第一瓶药剂卖给了隔壁的面包师/);
  assert.doesNotMatch(packet, /<UpdateVariable>|<%|getvar\(/, '单次回复的咒语不会交给主笔');
  await onPage(`/等级 2 资金 135[\\s\\S]*月光草 × 2/.test(${hud})`, '状态栏跟着落盘走，升级也由规则算好');
  const { story } = await room.wire.app('sync', {});
  assert.equal(story.state.露米.好感, 25, '卡里写的“一次最多加五”照样算数');
  // The bilingual habit comes from a preset, and this card has no rule for its signs.
  const twin = await read(`({ small: [...doc.querySelectorAll('.mes_text small')].map((item) => [item.textContent, getComputedStyle(item).display]), text: doc.querySelector('#chat').innerText })`);
  assert.deepEqual(twin.small, [['「また来てね」', 'block']]);
  assert.match(twin.text, /「また来てね」\n+露米：「要再来啊。」/);
  assert.doesNotMatch(twin.text, /☆|‹|›/, '预设留给正则的记号不会露在外面');
  await quiet();
  await room.shot('atelier');
});

test('小白X 卡：定时任务改章节，状态卡片显示的是刚落盘的数', async () => {
  await room.story('harbor', '林越', (await room.wire.app('pack', { id: room.packs.harbor })).openings[1].id);
  await room.ui(`pt.desk.setView('page')`);
  await shown();
  await room.write('#send_textarea', '我在灯塔里守了四天。', { within: [PAGE] });
  await room.enterKey();
  const { receipt } = await room.agent(await room.said(2), { prose: '第四夜，地板下传来敲击声。\n\n[状态]', state: '剧情.天数 = 6\n主角.体力 -= 20', scene: { place: '灯塔' }, memory: '事件：地板下有敲击声' });
  assert.match(receipt, /地窖/, '换章节是规则算出来的，回执里写明');
  const cards = () => read(`[...doc.querySelectorAll('[class*="harbor-card"]')].map((item) => item.innerText.replace(/\\s+/g, ' ').trim())`);
  await onPage(`/第 6 天/.test(doc.querySelector('[class*="harbor-card"]')?.innerText)`, '状态卡片');
  assert.deepEqual(await cards(), ['第 6 天 体力 40 地窖']);
  assert.deepEqual(await room.ui(`pt.desk.get().story.turns.at(-1).blocks.map((item) => item.text)`), ['第四夜，地板下传来敲击声。'], '占位记号不会在自带舞台里念出来');
  await room.write('#send_textarea', '我撬开那块地板。', { within: [PAGE] });
  await room.enterKey();
  await room.agent(await room.said(3), { prose: '地板下是一段石阶。\n\n[状态]', state: '主角.体力 -= 6', scene: { place: '地窖' }, memory: '事件：地板下有石阶' });
  await onPage(`doc.querySelectorAll('[class*="harbor-card"]').length === 2`, '第二张状态卡片');
  assert.deepEqual(await cards(), ['第 6 天 体力 40 地窖', '第 6 天 体力 34 地窖'], '每一楼留着它自己那时的数');
  await quiet();
  await room.shot('harbor');
});

test('视觉小说卡：开局面板照填，背景、立绘、插画、影片、配乐在原卡界面和自带舞台都登场', async () => {
  await room.story('radio');
  await room.ui(`pt.desk.setView('page')`);
  await shown();
  await onPage(`frames.some((item) => item.querySelector('#go'))`, '开局面板');
  await quiet();
  assert.equal(await read(`frames.some((item) => item.querySelector('.env-check')?.innerText.trim())`), false, '自检提示在编译时就清掉了');
  const within = [PAGE, '#TH-message--0--0'];
  await room.write('#name', '阿澈', { within });
  await room.write('#past', '转学生，会修收音机', { within });
  await room.tap('[data-route="天台"]', { within });
  await room.shot('radio-opening');
  await room.tap('#go', { within });
  const { packet } = await room.agent(await room.said(4), {
    prose: '[背景:天台]\n[状态条]\n[BGM:晚潮]\n[立绘:千夏|害羞]\n千夏：「你真的来了，{{user}}。」\n风把她的话吹散了一半。\n[插画:rooftop]\n[CG:03]\n[语音:千夏|12]\n千夏：「再不来，这一期就没人听了。」', state: '好感_千夏 += 2',
    scene: { time: '傍晚', place: '天台', present: ['千夏'], player: '阿澈' }, memory: '约定：@千夏 和 @阿澈 约好在天台听最后一期节目',
  });
  assert.match(packet, /天台路线：她在等一场流星雨/, '面板里选的路线进了条件');
  assert.match(packet, /转学生，会修收音机/);
  await onPage(`doc.querySelectorAll('[class*="gal-line"]').length === 2`, '两句对白');
  assert.match(await read(`doc.querySelector('[class*="gal-hud"]').innerText`), /好感 14 · 还剩 7 天/);
  await onPage(`(() => {
    const art = doc.querySelector('[class*="gal-art"]');
    const face = doc.querySelector('[class*="gal-sprite"] img');
    const reel = doc.querySelector('[class*="gal-cg"] video');
    if (art?.naturalWidth > 0 && face?.naturalWidth > 0 && reel?.videoWidth === 160) return true;
    throw new Error(JSON.stringify({ art: art?.naturalWidth, face: face?.naturalWidth, filmBytes: ${film.length}, width: reel?.videoWidth, state: reel?.readyState, error: reel?.error?.message }));
  })()`, '插画、立绘、影片都真的载入');
  assert.match(await read(`doc.querySelector('[class*="gal-bgm"]').getAttribute('src')`), /media\.example\.org\/bgm\//);
  assert.match(await read(`doc.querySelectorAll('[class*="gal-line"]')[0].innerText`), /阿澈/);
  assert.equal(await room.ui(`document.querySelector('${PAGE}').contentDocument.querySelector('.mes[is_user="true"] .avatar img').src === pt.desk.avatars(pt.desk.get().story.card).user`), true, '头像跟着新名字换');
  await quiet();
  await room.shot('radio-page');
  await view('自带舞台');
  await room.until(`document.querySelector('.pt-theatre')`, '剧场');
  const told = { film: false, music: false, face: false, wall: false };
  for (let step = 0; step < 24; step += 1) {
    const now = await room.ui(`(() => { const reel = document.querySelector('.pt-cg:not([hidden]) video'); return { beat: document.querySelector('.pt-theatre').dataset.beat, wall: Boolean(pt.desk.get().setpiece?.url), film: Boolean(reel?.videoWidth), music: [...document.querySelectorAll('.pt-theatre audio')].some((item) => !item.paused || item.currentTime > 0), face: document.querySelector('.pt-figure')?.dataset.who === '千夏' && document.querySelector('.pt-figure img').naturalWidth > 0 }; })()`);
    if (now.film && !told.film) await room.shot('radio-film');
    if (now.face && !told.face) await room.shot('radio-stage');
    for (const key of Object.keys(told)) told[key] ||= now[key];
    if (now.beat === 'end') break;
    await room.chrome.key(' ', 'Space', 32);
    await wait(170);
  }
  assert.deepEqual(told, { film: true, music: true, face: true, wall: true }, '影片、配乐、立绘、背景逐一登场');
  assert.ok(!(await room.ui(`pt.desk.get().story.turns.at(-1).blocks.map((item) => item.text)`)).includes('状态条'));
  assert.equal(await room.ui('pt.desk.get().story.user'), '阿澈', '名字用的是面板里填的');
});

test('手机卡：递出的照片和链接真的到了主笔手里，对方回的照片在气泡里打得开', async () => {
  await room.story('phone');
  await view('自带舞台');
  await room.chrome.files(`document.querySelector('.pt-inkwell input[type=file]')`, 'panel', [CARDS.harbor.file]);
  await room.until(`document.querySelectorAll('.pt-tray .pt-gift').length === 1`, '照片在手上');
  await room.write('#send_textarea', '看，我窗外的灯塔！资料在这：https://harbour.example.org/lighthouse');
  await room.fits('phone-tray');
  await room.enterKey();
  const { packet, content } = await room.agent(await room.said(5), {
    prose: '手机又震了一下。\n<sms from="阿棠">我这边看得更清楚，给你。</sms>\n<photo>gift://天台.png</photo>', files: [{ path: CARDS.radio.file, name: '天台.png', from: '阿棠', note: '从天台拍的灯塔' }],
    scene: { place: '公寓', present: ['阿棠'] }, memory: '事件：@阿棠 发来天台拍的灯塔照片',
  });
  assert.ok(content.some((item) => item.type === 'image'), '照片以图片的形式交给主笔看');
  assert.match(packet, /https:\/\/harbour\.example\.org\/lighthouse/);
  assert.match(packet, /harbor\.png/);
  await room.until(`document.querySelector('.pt-theatre, .pt-read') && pt.desk.get().story.turns.length === 2`, '回信送达');
  await view('原卡界面');
  await shown();
  await onPage(`[...doc.querySelectorAll('img')].some((item) => /phone-photo/.test(item.className) && item.naturalWidth > 0)`, '气泡里的照片真的载入');
  assert.doesNotMatch(await words(), /gift:\/\/|image###|<sms/);
  await quiet();
  await room.shot('phone-page');
  await room.tap('.pt-marks button', { text: '卷宗' });
  await room.until(`document.querySelectorAll('.pt-gallery .pt-gift').length === 3`, '照片、链接、回赠都记在卷宗里');
  await room.until(`[...document.querySelectorAll('.pt-gallery .pt-gift-art img')].filter((item) => item.naturalWidth > 0).length === 2`, '两张图都看得见');
  await room.fits('phone-gifts');
});

test('在卡自己的手机里贴一张图，图就跟着这句话到了对方手里', async () => {
  await room.story('phone');
  await view('原卡界面');
  await shown();
  await onPage(`frames.some((item) => item.getElementById('line'))`, '手机画出来');
  // Icon fonts travel as bytes, because the host lets no address made here through.
  await onPage(`frames.some((item) => item.getElementById('line') && [...item.fonts].some((face) => /Awesome 7 Free/.test(face.family) && face.status === 'loaded'))`, '手机里的图标字体到位');
  assert.ok(await read(`doc.fonts.check('900 16px "Font Awesome 7 Free"', '\\uf1d8')`), '页面自己的图标字体也在');
  const box = `frames.find((item) => item.getElementById('line'))`;
  await read(`(() => { const win = ${box}.defaultView; const line = ${box}.getElementById('line'); line.value = '你看这个'; line.focus(); line.setSelectionRange(4, 4); const data = new win.DataTransfer(); data.items.add(new win.File([Uint8Array.from(atob('${readFileSync(CARDS.harbor.file).toString('base64')}'), (char) => char.charCodeAt(0))], '窗外.png', { type: 'image/png' })); line.dispatchEvent(new win.ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true })); return true; })()`);
  await onPage(`${box}.getElementById('line').value === '你看这个[附件:窗外.png]'`, '贴的位置留下了记号');
  await onPage(`doc.querySelectorAll('#pt-hand .pt-held img').length === 1`, '发送框上方看得见这张图');
  const count = (await room.stand.messages()).length;
  await read(`(${box}.getElementById('go').click(), true)`);
  const { packet, content } = await room.agent(await room.said(count + 1), { prose: '<sms from="阿棠">拍得真清楚。</sms>\n<phone/>', scene: { place: '公寓', present: ['阿棠'] } });
  assert.match(packet, /我给阿棠发消息：你看这个\[附件:窗外\.png\]/);
  assert.ok(content.some((item) => item.type === 'image'), '图片真的交给主笔看');
  await onPage(`!doc.querySelector('#pt-hand .pt-held')`, '递出之后不再停在手上');
  // The host lets no page download anything, and the card does not know that.
  const file = path.join(room.data, 'downloads', '阿棠.txt');
  await read(`(${box}.getElementById('keep').click(), true)`);
  for (let turn = 0; turn < 40 && !existsSync(file); turn += 1) await wait(80);
  assert.equal(readFileSync(file, 'utf8'), '阿棠：明天见。', '卡自己的下载按钮照样存得下来');
  await room.until(`[...document.querySelectorAll('.pt-toast')].some((item) => item.textContent.includes('阿棠.txt') && item.textContent.includes('打开文件夹'))`, '说清楚存在哪里');
  await quiet();
});

test('原卡自带的按钮一个不少，平时收着，要用时点得到，常用的固定得住', async () => {
  const total = `doc.querySelectorAll('#qr--bar .qr--button').length`;
  assert.equal(await read(total), 6);
  assert.equal(await read(`doc.querySelector('#qr--bar').offsetHeight`), 0, '平时不占地方');
  await room.tap('#pt-tools', { within: [PAGE] });
  await room.tap('.qr--button', { text: '通讯录', within: [PAGE] });
  await onPage(`/通讯录/.test(doc.querySelector('#toast-container')?.textContent ?? '')`, '按钮真的管用');
  await room.tap('#pt-tools-head [data-do=pin]', { within: [PAGE] });
  await room.tap('.qr--button', { text: '铃声', within: [PAGE] });
  await room.tap('#pt-tools-head [data-do=pin]', { within: [PAGE] });
  await room.shot('phone-tools');
  await room.tap('#pt-tools', { within: [PAGE] });
  await room.tap('.pt-pin', { text: '铃声', within: [PAGE] });
  await onPage(`/铃声已关闭/.test(doc.querySelector('#toast-container')?.textContent ?? '')`, '固定出来的也管用');
  // Closing the panel and coming back finds the same button in the same place.
  await room.enter();
  await shown();
  await onPage(`[...doc.querySelectorAll('.pt-pin')].map((item) => item.textContent).join() === '铃声'`, '固定的还在');
  // The built-in stage keeps the same order: what was pinned is at hand, the rest one press away, and the line never outgrows its box.
  await room.tap('.pt-views [role=tab]', { text: '自带舞台' });
  const chips = `[...document.querySelectorAll('.pt-cardbuttons .pt-chip')].map((item) => item.textContent)`;
  const inside = `document.querySelector('#send_but').getBoundingClientRect().right <= document.querySelector('.pt-composer').getBoundingClientRect().right`;
  for (const width of [1280, 430]) {
    await room.size(width, 860);
    await room.until(`${chips}.join() === '铃声'`, '自带舞台上也只摆固定的那个');
    assert.ok(await room.ui(inside), `${width} 宽时送出键还在框里`);
    await room.tap('.pt-toolbox');
    await room.until(`${chips}.length === 6`, '点开工具箱，六个都在');
    await room.fits(`stage-tools-${width}`);
    assert.ok(await room.ui(inside), `${width} 宽、工具箱开着，送出键也在框里`);
    await room.tap('.pt-toolbox');
  }
  await room.size(1280, 860);
  await room.tap('.pt-views [role=tab]', { text: '原卡界面' });
  await shown();
});

test('页面宽窄跟着面板走，也听你的；头像有地方就站外面，没地方也不挤正文', async () => {
  const look = () => read(`({ view: doc.defaultView.innerWidth, column: doc.getElementById('sheld').offsetWidth, text: doc.querySelector('.mes_text').offsetWidth, roomy: doc.documentElement.hasAttribute('data-roomy'), over: doc.documentElement.scrollWidth - doc.defaultView.innerWidth })`);
  const seen = [];
  for (const width of [1700, 1280, 900, 760, 430]) { await room.size(width, 860); await wait(350); const now = await look(); seen.push(now); assert.equal(now.over, 0, `${width} 宽时没有横向溢出`); assert.ok(now.column - now.text <= 24, `${width} 宽时正文占满整列，而不是被头像和箭头挤窄（${now.text}/${now.column}）`); }
  assert.ok(seen[0].column > seen[1].column && seen[1].column > seen[4].column, `宽的地方多用一点：${JSON.stringify(seen)}`);
  assert.deepEqual(seen.map((item) => item.roomy), [true, true, true, false, false], JSON.stringify(seen));
  await room.size(1700, 860);
  await wait(350);
  const grip = await room.ui(`(() => { const frame = document.querySelector('${PAGE}'); const at = frame.getBoundingClientRect(); const bar = frame.contentDocument.querySelector('.pt-grip[data-side=right]').getBoundingClientRect(); return { x: at.left + bar.left + bar.width / 2, y: at.top + 300 }; })()`);
  await room.chrome.drag(grip, { x: grip.x + 90, y: grip.y });
  await onPage(`Math.abs(doc.getElementById('sheld').offsetWidth - ${seen[0].column + 180}) < 14`, '拖动边缘就变宽');
  const held = (await look()).column;
  await room.enter();
  await shown();
  await onPage(`Math.abs(doc.getElementById('sheld').offsetWidth - ${held}) < 3`, '下次打开还是这么宽');
  await room.tap('#options_button', { within: [PAGE] });
  await room.tap('.pt-widths button', { text: '自适应', within: [PAGE] });
  await onPage(`doc.getElementById('sheld').offsetWidth === ${seen[0].column}`, '一点就回到自适应');
  await room.size(1280, 860);
});

test('停在自带舞台时关掉面板，再打开，卡自己的状态栏还是一点就到', async () => {
  const { library } = await room.wire.app('sync', {});
  await room.ui(`pt.desk.open('${library.sessions.find((item) => item.packId === room.packs.atelier).id}')`);
  await room.until(`pt.desk.get().story?.card?.id === '${room.packs.atelier}'`, '第一段故事');
  await view('原卡界面');
  await shown();
  await room.until(`document.querySelectorAll('.pt-views [role=tab]').length > 2`, '状态栏有自己的一页');
  const tabs = () => room.ui(`[...document.querySelectorAll('.pt-views [role=tab]')].map((item) => item.textContent.trim())`);
  const before = await tabs();
  await view('自带舞台');
  await wait(1500);
  await room.enter();
  await room.until(`document.querySelector('.pt-views')`, '视图条');
  assert.deepEqual(await tabs(), before);
  await view(before[1]);
  await room.until(`pt.desk.get().page.state === 'ready' && pt.desk.get().view !== 'stage'`, '直接切到状态栏');
});

test('四张卡走完，浏览器一句抱怨也没有', () => { assert.deepEqual(room.complaints(), []); });
