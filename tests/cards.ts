/**
 * Invented cards, each built the way a different corner of the card community builds them.
 * Everything in here was written for these tests; no published work is quoted.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';

type Dict = Record<string, unknown>;

// -- Pictures ----------------------------------------------------------------------------------------

const CRC = Array.from({ length: 256 }, (_item, index) => { let value = index; for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1; return value >>> 0; });
const crc = (data: Buffer) => { let value = 0xffffffff; for (const byte of data) value = CRC[(value ^ byte) & 255]! ^ (value >>> 8); return (value ^ 0xffffffff) >>> 0; };
const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const size = Buffer.alloc(4); size.writeUInt32BE(data.length); const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body)); return Buffer.concat([size, body, sum]); };

/** A small painted cover: sky, a light source, layered land. */
export function cover(hue: [number, number, number], glow: [number, number, number], seed: number, width = 300, height = 440): Buffer {
  const rows: Buffer[] = [];
  const wave = (x: number, scale: number, shift: number) => Math.sin(x / scale + shift) * 0.5 + Math.sin(x / (scale * 0.37) + shift * 2.1) * 0.3;
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    for (let x = 0; x < width; x += 1) {
      const v = y / height;
      const light = Math.max(0, 1 - Math.hypot(x - width * (0.3 + (seed % 5) * 0.1), y - height * 0.3) / (width * 0.55));
      let shade = 0.35 + v * 0.4;
      for (let layer = 0; layer < 3; layer += 1) if (v > 0.55 + layer * 0.13 + wave(x, 46 - layer * 9, seed + layer) * 0.05) shade = 0.3 - layer * 0.09;
      for (let c = 0; c < 3; c += 1) row[1 + x * 3 + c] = Math.max(0, Math.min(255, Math.round(hue[c]! * shade + glow[c]! * light ** 2 * (v < 0.6 ? 0.9 : 0.25) + ((x * 7 + y * 13 + seed) % 5))));
    }
    rows.push(row);
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}

export function pngCard(card: Dict, image: Buffer, spec: 'chara' | 'ccv3' = 'chara'): Buffer {
  const text = chunk('tEXt', Buffer.concat([Buffer.from(`${spec}\0`, 'latin1'), Buffer.from(Buffer.from(JSON.stringify(card), 'utf8').toString('base64'), 'latin1')]));
  return Buffer.concat([image.subarray(0, image.length - 12), text, image.subarray(image.length - 12)]);
}

const svg = (body: string, width = 360, height = 640) => `data:image/svg+xml;utf8,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}">${body}</svg>`)}`;

// -- Shared shapes -----------------------------------------------------------------------------------

interface Entry { title: string; content: string; keys?: string[]; constant?: boolean; enabled?: boolean; depth?: number; order?: number; extra?: Dict }
const book = (name: string, entries: Entry[]) => ({
  name, entries: entries.map((entry, index) => ({
    id: index, comment: entry.title, name: entry.title, content: entry.content, keys: entry.keys ?? [], secondary_keys: [], constant: entry.constant ?? !entry.keys?.length, enabled: entry.enabled ?? true, insertion_order: entry.order ?? 100 + index, position: 'before_char', selective: false,
    extensions: { position: entry.depth === undefined ? 0 : 4, depth: entry.depth ?? 4, probability: 100, useProbability: true, ...entry.extra },
  })),
});
const regex = (name: string, find: string, replace: string, options: Dict = {}) => ({ id: `re-${name}`, scriptName: name, findRegex: find, replaceString: replace, trimStrings: [], placement: [2], disabled: false, markdownOnly: true, promptOnly: false, runOnEdit: true, substituteRegex: 0, minDepth: null, maxDepth: null, ...options });
const script = (name: string, content: string, options: Dict = {}) => ({ type: 'script', id: `sc-${name}`, name, content, enabled: true, info: '', button: { enabled: true, buttons: [] }, data: {}, ...options });
const card = (data: Dict) => ({ spec: 'chara_card_v2', spec_version: '2.0', data: { name: '', description: '', personality: '', scenario: '', first_mes: '', mes_example: '', creator_notes: '', system_prompt: '', post_history_instructions: '', alternate_greetings: [], tags: [], creator: '测试作者', character_version: '1.0', extensions: {}, ...data } });

// -- 1. Second-generation state blocks, timed tasks, a chapter machine --------------------------------

export const harbor = (): Dict => card({
  name: '雾港灯塔', character_version: '2.3', tags: ['悬疑', '港口'], creator_notes: '一座总在起雾的港口。\n\n使用说明：\n1. 请先安装小白X（LittleWhiteBox）扩展并启用\n2. 导入世界书\n3. 新建聊天开始\n\n作者：测试作者，转载请注明出处。',
  description: '{{char}}是一座常年起雾的港口。守塔人沈砚三天前失踪，灯塔熄了。\n阿舟是码头的搬运工，说话直，左手有旧伤。',
  first_mes: '【深夜 · 旧港三号码头】\n\n雨从铁皮棚顶砸下来。\n\n阿舟（压低声音）：「灯塔的灯灭了三天，{{user}}，你没觉得奇怪？」\n\n<state>\n$schema 人物\n  阿舟:\n    好感: 0\n    伤势: 无\n$range=[0,100] 主角.体力: 80\n$enum={序章;灯塔;地窖;终章} 剧情.章节: 序章\n$range=[1,30] 剧情.天数: 1\n$ro 剧情.编号: "H-07"\n人物.阿舟.好感: 10\n人物.阿舟.伤势: 旧伤\n主角.背包:\n  - 湿火柴\n剧情.灯塔已亮: false\n</state>',
  alternate_greetings: ['【清晨 · 灯塔下】\n\n门没有锁。\n\n<state>\n剧情.章节: 灯塔\n剧情.天数: 2\n主角.体力: 60\n主角.背包: ["灯塔钥匙"]\n人物.阿舟.好感: 25\n人物.阿舟.伤势: 旧伤\n剧情.编号: "H-07"\n剧情.灯塔已亮: false\n</state>'],
  character_book: book('雾港', [
    { title: '变量更新规则', content: '每次回复的末尾必须输出 <state> 块更新变量，格式：\n<state>\n主角.体力: -5\n主角.背包: +"新物品"\n</state>\n\n主角.体力：剧烈活动扣 3 到 10 点，休息一夜恢复 20 点。\n人物.阿舟.好感：被信任时增加 1 到 5，被欺骗时减少 5 到 15。\n剧情.天数：睡过一夜加 1。' },
    { title: '当前状态', content: '第 {{xbgetvar::剧情.天数}} 天，体力 {{xbgetvar::主角.体力}}，章节 {{xbgetvar::剧情.章节}}。' },
    { title: '章节：序章', content: '序章写法：只写码头与流言，不提地窖。', extra: {} },
    { title: '章节：灯塔', content: '灯塔写法：塔里有人住过的痕迹，第三层的门从里面反锁。', enabled: false },
    { title: '章节：地窖', content: '地窖写法：沈砚还活着，守着一台老式发报机。', enabled: false },
    { title: '沈砚', content: '沈砚，守塔人，五十岁上下，写一手好字，欠着码头老板一笔旧账。', keys: ['沈砚', '守塔人'] },
    { title: '码头老板', content: '码头老板姓罗，左眼蒙着布，掌管所有夜里的船。', keys: ['罗老板', '老板'] },
    { title: '好感剧情', content: "阿舟近来的态度：\n<varevent>\n[event.1]\ncondition: var(`人物.阿舟.好感`) >= val(`20`)\ndisplay: \"阿舟说话不再绕弯子，叫得出{{user}}的名字。\"\n\n[event.2]\ncondition: var(`人物.阿舟.好感`) >= val(`40`) && var(`剧情.灯塔已亮`) == val(`false`)\ndisplay: \"阿舟会主动说出沈砚离开那晚的事。\n说完他就去修船，不等人追问。\"\njs_execute: \"await STscript('/xbsetvar 剧情.阿舟坦白 true'); setVar('坦白次数', Number(getVar('坦白次数') || 0) + 1);\"\n</varevent>\n其余言行按他的性子来。" },
  ]),
  extensions: {
    'xiaobaix-tasks': { tasks: [
      { id: 't1', name: '章节切换', triggerTiming: 'after_ai', interval: 0, disabled: false, commands: "<<taskjs>>\nconst day = Number(await STscript('/xbgetvar 剧情.天数')) || 1;\nconst chapter = day >= 6 ? '地窖' : day >= 2 ? '灯塔' : '序章';\nif (chapter !== await STscript('/xbgetvar 剧情.章节')) await STscript(`/xbsetvar 剧情.章节 ${chapter}`);\nawait updateWorldbookWith('雾港', (entries) => entries.map((entry) => (entry.name.startsWith('章节：') ? { ...entry, enabled: entry.name === `章节：${chapter}` } : entry)));\n<</taskjs>>" },
      { id: 't2', name: '体力归零', triggerTiming: 'after_ai', interval: 0, disabled: false, commands: "<<taskjs>>\nif (Number(await STscript('/xbgetvar 主角.体力')) <= 0) { await STscript('/xbsetvar 主角.体力 1'); await STscript('/xbsetvar 主角.状态 昏迷'); }\n<</taskjs>>" },
    ] },
    regex_scripts: [
      regex('隐藏状态块', '/<state>[\\s\\S]*?<\\/state>/g', ''),
      regex('状态卡片', '/\\[状态\\]/g', '<div class="harbor-card" style="border:1px solid #56788a;padding:12px;border-radius:8px"><b>第 {{xbgetvar::剧情.天数}} 天</b><span class="hp"> 体力 {{xbgetvar::主角.体力}} </span><em>{{xbgetvar::剧情.章节}}</em></div>'),
    ],
  },
});

// -- 2. Replacement-driven visual novel on native variables --------------------------------------------

const sprite = svg('<defs><linearGradient id="g" x2="0" y2="1"><stop stop-color="#f6c9a8"/><stop offset="1" stop-color="#8d4f6d"/></linearGradient></defs><ellipse cx="180" cy="150" rx="76" ry="92" fill="url(#g)"/><path d="M70 640c0-220 40-330 110-330s110 110 110 330z" fill="#3b4a7a"/>');
const backdrop = svg('<rect width="960" height="540" fill="#22304f"/><circle cx="700" cy="140" r="60" fill="#ffd9a0"/><rect y="390" width="960" height="150" fill="#101828"/>', 960, 540);

const openingPanel = `\`\`\`html
<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8"><style>
body{margin:0;font-family:serif;background:linear-gradient(160deg,#1b2440,#3c2a4d);color:#f7ecdc;padding:18px}
.routes{display:grid;grid-template-columns:repeat(3,1fr);gap:10px}.route{border:1px solid #c79a6b;padding:12px;border-radius:10px;cursor:pointer}.route.on{background:#c79a6b;color:#1b2440}
.env-check{border:1px dashed #d66;padding:8px;margin-bottom:12px}
</style></head><body>
<section class="env-check" id="env-check"><h3>环境自检</h3><ul><li>✘ 未检测到酒馆助手 JS-Slash-Runner，请先安装并启用</li><li>✘ 未检测到提示词模板 ST-Prompt-Template，请先安装</li></ul></section>
<h1>夏末电台</h1>
<label>名字 <input id="name" value="" placeholder="自己起一个"></label>
<label>自定义背景 <textarea id="past" placeholder="想写什么都可以"></textarea></label>
<div class="routes"><div class="route" data-route="广播室">广播室</div><div class="route" data-route="天台">天台</div><div class="route" data-route="旧校舍">旧校舍</div></div>
<button id="go">开始</button><p id="out"></p>
<script>
function renderEnvironmentReport() {
  const box = document.createElement('div');
  const lines = [];
  if (typeof TavernHelper === 'undefined') lines.push('✘ 未检测到酒馆助手，请安装 JS-Slash-Runner 扩展');
  if (typeof EjsTemplate === 'undefined') lines.push('✘ 未检测到提示词模板 ST-Prompt-Template，请先安装并启用');
  box.innerHTML = lines.map((line) => '<p>' + line + '</p>').join('') || '<p>环境自检通过：酒馆助手已安装</p>';
  document.getElementById('env-check')?.appendChild(box);
}
renderEnvironmentReport();
let route = '广播室';
document.querySelectorAll('.route').forEach((node) => node.addEventListener('click', () => { route = node.dataset.route; document.querySelectorAll('.route').forEach((item) => item.classList.toggle('on', item === node)); }));
document.getElementById('go').addEventListener('click', async () => {
  const name = document.getElementById('name').value || '听众';
  const past = document.getElementById('past').value || '普通学生';
  await triggerSlash('/setvar key=路线 ' + route);
  await triggerSlash('/setvar key=主角背景 ' + past);
  await triggerSlash('/setvar key=好感_千夏 12');
  await triggerSlash('/setvar key=剩余天数 7');
  await triggerSlash('/send 我叫' + name + '，去了' + route + '。|/trigger');
  document.getElementById('out').textContent = '已开始：' + route;
});
</script></body></html>
\`\`\``;

export const radio = (): Dict => card({
  name: '夏末电台', character_version: '1.4.2', tags: ['视觉小说', '校园'], creator: '测试作者', creator_notes: '<p>需要：酒馆助手、提示词模板。</p><p>三条路线，都有立绘与配乐。</p>',
  description: '海边小镇的高中，暑假最后一周。广播社只剩千夏一个人。', personality: '千夏：语速快，爱逞强，怕打雷。', scenario: '故事从暑假倒数第七天开始。',
  first_mes: '[夏末开局]',
  alternate_greetings: ['[背景:海边]\n[BGM:晚潮]\n[立绘:千夏|微笑]\n千夏：「你终于来了，{{user}}。」\n{{setvar::路线::广播室}}{{setvar::好感_千夏::10}}{{setvar::剩余天数::7}}'],
  character_book: book('夏末电台', [
    { title: '演出格式', content: '每段演出单独一行：\n[背景:地点] 切换背景\n[立绘:角色|表情] 显示立绘，表情可用 微笑、生气、害羞、哭\n[CG:编号] 全屏插画\n[BGM:曲名] 配乐\n[语音:角色|台词编号]\n对白写成 角色：「台词」' },
    { title: '变量规则', content: '千夏的好感现在是 {{getvar::好感_千夏}}。她高兴时在回复末尾写 {{addvar::好感_千夏::2}}，失望时写 {{addvar::好感_千夏::-3}}。\n每过一天写 {{addvar::剩余天数::-1}}。' },
    { title: '路线提示', content: '{{#if .路线 == 天台}}天台路线：她在等一场流星雨。{{else}}其他路线：她在准备最后一期节目。{{/if}}' },
    { title: '好感阶段', content: '<% if (getvar("好感_千夏") >= 60) { %>\n千夏会牵起{{user}}的手。\n<% } else if (getvar("好感_千夏") >= 30) { %>\n千夏开始叫{{user}}的名字。\n<% } else { %>\n千夏还在用敬语。\n<% } %>' },
    { title: '旧校舍', content: '旧校舍三楼的钢琴缺了一个键，雨夜会自己响。', keys: ['旧校舍', '钢琴'] },
  ]),
  extensions: { regex_scripts: [
    regex('开局面板', '\\[夏末开局\\]', openingPanel),
    regex('背景', '/\\[背景:([^\\]]+)\\]/g', `<div class="gal-bg" data-place="$1" style="height:180px;border-radius:12px;background:url('${backdrop}') center/cover"></div>`),
    regex('立绘', '/\\[立绘:([^|\\]]+)\\|([^\\]]+)\\]/g', `<div class="gal-sprite" data-who="$1" data-mood="$2"><img alt="$1 $2" width="120" src="${sprite}"></div>`),
    regex('立绘外链', '/\\[插画:([^\\]]+)\\]/g', '<img class="gal-art" src="https://art.example.org/summer/$1.webp">'),
    regex('CG', '/\\[CG:([^\\]]+)\\]/g', '<figure class="gal-cg"><video src="https://media.example.org/cg/$1.webm" muted loop></video></figure>'),
    regex('配乐', '/\\[BGM:([^\\]]+)\\]/g', '<audio class="gal-bgm" data-track="$1" controls preload="none" src="https://media.example.org/bgm/$1.ogg"></audio>'),
    regex('语音', '/\\[语音:([^|\\]]+)\\|([^\\]]+)\\]/g', '<audio class="gal-voice" preload="none" src="https://media.example.org/voice/$1/$2.mp3"></audio>'),
    regex('模型', '\\[Live2D\\]', '```html\n<!DOCTYPE html><html><head><script src="https://cdn.jsdelivr.net/npm/pixi.js@7/dist/pixi.min.js"></script></head><body><canvas id="stage"></canvas><script>fetch("https://live2d.example.org/chinatsu/model3.json").then((r) => r.json()).catch(() => {});</script></body></html>\n```'),
    regex('状态条', '/\\[状态条\\]/g', '<div class="gal-hud">好感 {{getvar::好感_千夏}} · 还剩 {{getvar::剩余天数}} 天</div>'),
    regex('对白框', '/^([^\\s：「\\[<]{1,8})：「([^」]+)」$/gm', '<div class="gal-line"><span class="gal-name">$1</span><q>$2</q></div>'),
    regex('旧楼层去演出', '/\\[(?:背景|立绘|CG|BGM|语音):[^\\]]+\\]\\n?/g', '', { markdownOnly: false, promptOnly: true, minDepth: 2 }),
  ] },
});

// -- 3. Variable framework with templates, a schema, switches and a background run ----------------------

export const atelier = (): Dict => card({
  name: '炼金工坊日志', character_version: '3.1', tags: ['经营', '奇幻'],
  description: '王都南街尽头的炼金工坊。老师傅退休前把铺子留给了{{user}}。\n学徒露米，十六岁，手巧，藏不住心事。',
  first_mes: '<opening id="spring" 地点="南街工坊" 日期="开春第一天" 事件="开张"/>\n铃铛响了一声。\n\n露米（抱着账本）：「{{user}}，第一位客人来了。」\n<UpdateVariable>\n<initvar>\n世界: { 日期: 1, 季节: 春, 天气: 晴 }\n工坊: { 等级: 1, 经验: 0, 声望: 5, 资金: 100 }\n库存: { 月光草: 3, 铜粉: 5 }\n露米: { 好感: 20, 心情: 平静, 阶段: 学徒 }\n订单: {}\n配方: [基础药剂]\n$内部: { 种子: 7 }\n</initvar>\n</UpdateVariable>',
  character_book: book('炼金工坊', [
    { title: '[InitVar]初始变量', enabled: false, content: '世界:\n  日期: 1\n  季节: 春\n  天气: 晴\n工坊:\n  等级: 1\n  经验: 0\n  声望: 5\n  资金: 100\n库存:\n  $meta:\n    extensible: true\n  月光草: 3\n  铜粉: 5\n露米:\n  好感: 20\n  心情: 平静\n  阶段: 学徒\n订单:\n  $meta:\n    extensible: true\n配方:\n  - 基础药剂\n$内部:\n  种子: 7' },
    { title: '[mvu_update]变量更新规则', content: '<status_current_variables>\n{{format_message_variable::stat_data}}\n</status_current_variables>\n\n变量更新规则:\n  工坊:\n    资金:\n      type: number\n      check:\n        - 卖出、买入、付工钱时更新\n    声望:\n      type: number\n      range: 0~100\n      check:\n        - 完成订单加 1 到 5\n  露米:\n    好感:\n      type: number\n      range: 0~100\n      check:\n        - 单次变化不超过 5\n  库存:\n    type: |-\n      { [材料名: string]: number }\n\n输出格式:\n  在回复末尾输出：\n  <UpdateVariable>\n  <Analyze>简短分析</Analyze>\n  <JSONPatch>\n  [{"op":"delta","path":"/工坊/资金","value":-10}]\n  </JSONPatch>\n  </UpdateVariable>' },
    { title: '工坊阶段', content: "@@if getvar('stat_data.工坊.等级') >= 1\n<%_ const level = getvar('stat_data.工坊.等级'); const names = ['', '街边小铺', '南街老店', '行会会员', '宫廷供货商', '传说工坊']; _%>\n工坊现在是「<%= names[level] ?? '无名' %>」。\n<%_ if (level >= 3) { _%>\n行会每月派人来查账。\n<%_ if (getvar('stat_data.工坊.声望') < 30) { _%>\n查账的人对你很不客气。\n<%_ } else { _%>\n查账的人会先喝一杯茶。\n<%_ } _%>\n<%_ } else { _%>\n还没有人在意这间铺子。\n<%_ } _%>" },
    { title: '库存一览', content: "库存：\n<%_ for (const [name, count] of Object.entries(getvar('stat_data.库存') ?? {})) { if (name.startsWith('$')) continue; _%>\n- <%= name %> × <%= count %><%= count <= 1 ? '（快用完了）' : '' %>\n<%_ } _%>\n<%_ const orders = Object.keys(getvar('stat_data.订单') ?? {}).filter((key) => !key.startsWith('$')); _%>\n未交订单 <%= orders.length %> 张<%= orders.length ? '：' + orders.join('、') : '' %>。" },
    { title: '季节事件', content: "<%_ switch (getvar('stat_data.世界.季节')) { case '春': _%>\n春天：野外的月光草长得最好。\n<%_ break; case '夏': _%>\n夏天：药剂容易变质，三天内要卖出。\n<%_ break; default: _%>\n秋冬：炉火要整夜看着。\n<%_ } _%>" },
    { title: '露米总述', content: "<%- await getwi(null, '露米细节-' + (getvar('stat_data.露米.好感') >= 60 ? '亲近' : '生疏')) %>\n露米今天看起来<%= mood_word %>。" },
    { title: '露米细节-亲近', content: '露米会把试坏的配方也拿给{{user}}看。', enabled: false },
    { title: '露米细节-生疏', content: '露米说话前总要先看一眼老师傅的旧椅子。', enabled: false },
    { title: '月光草', content: '月光草只在满月后三天内有药性，花瓣会发出很淡的蓝光。', keys: ['月光草'] },
    { title: '篇章-开张', content: '开张篇：客人多半是街坊，订单琐碎。' }, { title: '篇章-行会', content: '行会篇：行会考核，竞争对手出手压价。', enabled: false }, { title: '篇章-宫廷', content: '宫廷篇：一张没有署名的宫廷订单。', enabled: false },
  ]),
  extensions: {
    tavern_helper: { scripts: [
      script('变量框架', "import 'https://testingcf.jsdelivr.net/gh/MagicalAstrogy/MagVarUpdate/artifact/bundle.js'"),
      script('变量结构', "import { registerMvuSchema } from 'https://testingcf.jsdelivr.net/gh/StageDog/tavern_resource/dist/util/mvu_zod.js';\nexport const Schema = z.object({\n  世界: z.object({ 日期: z.coerce.number().int().min(1), 季节: z.enum(['春','夏','秋','冬']), 天气: z.string() }),\n  工坊: z.object({ 等级: z.coerce.number().int().transform((v) => _.clamp(v, 1, 5)), 经验: z.coerce.number().min(0), 声望: z.coerce.number().transform((v) => _.clamp(v, 0, 100)), 资金: z.coerce.number() }),\n  库存: z.record(z.string(), z.coerce.number().min(0)).transform((v) => _.pickBy(v, (n) => n > 0)),\n  露米: z.object({ 好感: z.coerce.number().transform((v) => _.clamp(v, 0, 100)), 心情: z.string(), 阶段: z.string() }),\n  订单: z.record(z.string(), z.any()),\n  配方: z.array(z.string()),\n}).passthrough();\n$(() => { registerMvuSchema(Schema); });"),
      script('升级与守护', "$(async () => {\n  await waitGlobalInitialized('Mvu');\n  const need = [0, 100, 250, 500, 900];\n  eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, (variables, before) => {\n    const data = variables.stat_data;\n    while (data.工坊.等级 < 5 && data.工坊.经验 >= need[data.工坊.等级]) { data.工坊.经验 -= need[data.工坊.等级]; data.工坊.等级 += 1; data.工坊.声望 += 3; toastr.success('工坊升到 ' + data.工坊.等级 + ' 级'); }\n    const old = _.get(before, 'stat_data.露米.好感', 0);\n    if (Math.abs(data.露米.好感 - old) > 5) data.露米.好感 = old + Math.sign(data.露米.好感 - old) * 5;\n    data.露米.阶段 = data.露米.好感 >= 80 ? '搭档' : data.露米.好感 >= 50 ? '助手' : '学徒';\n    if (data.世界.日期 > 90) { data.世界.季节 = ['春','夏','秋','冬'][Math.floor((data.世界.日期 - 1) / 90) % 4]; }\n  });\n  eventOn('prompt_template_prepare', (context) => { const mood = getVariables({ type: 'message' }).stat_data?.露米?.心情 ?? '平静'; context.mood_word = { 平静: '很平静', 低落: '有点没精神', 雀跃: '脚步很轻' }[mood] ?? mood; });\n});"),
      script('篇章开关', "const PLAN = { 1: '篇章-开张', 3: '篇章-行会', 4: '篇章-宫廷' };\nasync function sync() {\n  const { stat_data } = getVariables({ type: 'message' });\n  const level = stat_data?.工坊?.等级 ?? 1;\n  const open = PLAN[Object.keys(PLAN).map(Number).filter((key) => key <= level).pop()];\n  const book = getCharWorldbookNames('current').primary;\n  await updateWorldbookWith(book, (entries) => entries.map((entry) => (entry.name.startsWith('篇章-') ? { ...entry, enabled: entry.name === open } : entry)));\n}\neventOn(tavern_events.CHAT_CHANGED, sync);\neventOn(tavern_events.MESSAGE_RECEIVED, sync);\neventOn('mag_variable_update_ended', () => setTimeout(sync, 0));"),
      script('对手动向', "eventOn(tavern_events.MESSAGE_RECEIVED, async (id) => {\n  const { stat_data } = getVariables({ type: 'message', message_id: id });\n  if (!stat_data || stat_data.世界.日期 % 5 !== 0 || stat_data.$内部?.已推演 === stat_data.世界.日期) return;\n  const text = await generateRaw({ user_input: '用一句话写出对街铺子今天的动作。', should_stream: false, ordered_prompts: [{ role: 'system', content: '你只负责对街铺子的老板。当前第 ' + stat_data.世界.日期 + ' 天。' }, 'user_input'] });\n  await updateVariablesWith((variables) => { _.set(variables, 'stat_data.对街.动向', String(text).trim()); _.set(variables, 'stat_data.$内部.已推演', stat_data.世界.日期); return variables; }, { type: 'message', message_id: id });\n});"),
      script('自动总结', "// 每二十层总结一次，把摘要写进世界书\neventOn(tavern_events.MESSAGE_RECEIVED, async (id) => {\n  if (id % 20) return;\n  const 摘要 = await generate({ user_input: '请总结以上剧情，输出摘要。', should_silence: true });\n  injectPrompts([{ id: '摘要', content: '前情摘要：' + 摘要, position: 'in_chat', depth: 9999, role: 'system' }]);\n  toastr.info('总结完成，摘要已写入');\n});"),
    ], variables: {} },
    regex_scripts: [
      regex('隐藏更新块', '/<UpdateVariable>[\\s\\S]*?<\\/UpdateVariable>/g', ''),
      regex('开场标记', '/<opening [^>]*\\/>/g', ''),
      regex('状态栏', '<StatusPlaceHolderImpl/>', "```html\n<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>body{margin:0;font-family:serif;color:#f0e0bd}#hud{padding:14px 18px;border:1px solid #a9854b;border-radius:10px;background:linear-gradient(160deg,#2a2233,#171320)}#hud h2{margin:0 0 6px;color:#e8c27a}</style></head><body><div id=\"hud\"><h2>工坊</h2><b id=\"level\"></b> <span id=\"gold\"></span><ul id=\"bag\"></ul></div><script>\nfunction paint() { const { stat_data } = getVariables({ type: 'message', message_id: getCurrentMessageId() }); document.getElementById('level').textContent = '等级 ' + stat_data.工坊.等级; document.getElementById('gold').textContent = '资金 ' + stat_data.工坊.资金; document.getElementById('bag').innerHTML = Object.entries(stat_data.库存).map(([k, v]) => '<li>' + k + ' × ' + v + '</li>').join(''); }\nwaitGlobalInitialized('Mvu').then(() => { paint(); eventOn(Mvu.events.VARIABLE_UPDATE_ENDED, paint); });\n</script></body></html>\n```"),
    ],
  },
});

// -- 4. Plain prose card with a prompt preset ------------------------------------------------------------

export const letters = (): Dict => card({
  name: '旧书信', character_version: '1', tags: ['书信体'],
  description: '一九二七年，邮局的退信室。{{char}}负责拆开无法投递的信。', personality: '克制，细心，从不催促。', scenario: '{{user}}来找一封寄丢了十年的信。',
  first_mes: '炉子上的水刚开。\n\n「您要找的那封信，」他翻着登记簿，「是哪一年寄出的？」',
  alternate_greetings: ['门口的风铃没有响。\n\n「我们已经下班了。」他说，手里却还拿着一封没拆的信。'],
  mes_example: '<START>\n{{user}}: 信上写了什么？\n{{char}}: 「我只读地址，」他说，「读内容要您本人在场。」', system_prompt: '用书信体与短句写作，每次不超过四百字。{{// 作者注：不要剧透}}',
  post_history_instructions: '结尾停在一个未说完的动作上。',
  character_book: book('退信室', [
    { title: '退信室', content: '退信室在邮局地下，{{random::靠墙一排铁柜::墙角堆着麻袋}}，编号从一到四百。' },
    { title: '旧邮戳', content: '一九一七年的邮戳缺了右下角，是当年摔坏的。', keys: ['邮戳', '/一九一七|1917/'] },
    { title: '局长', content: '局长每周三来，走路没有声音。', keys: ['局长'] },
  ]),
});

export const preset = (): Dict => ({
  temperature: 1, prompts: [
    { identifier: 'main', name: '主提示', role: 'system', content: '以第三人称过去时叙述。{{setglobalvar::文风::留白}}' }, { identifier: 'taste', name: '文风', role: 'system', content: '文风偏向{{getglobalvar::文风}}，少用形容词。' }, { identifier: 'off', name: '停用的一条', role: 'system', content: '这一条没有启用。' },
    { identifier: 'chatHistory', name: 'Chat History', marker: true }, { identifier: 'tail', name: '收束', role: 'system', content: '每次结尾给出三个可选的行动。', injection_position: 1, injection_depth: 0 },
  ], prompt_order: [{ character_id: 100001, order: [{ identifier: 'main', enabled: true }, { identifier: 'taste', enabled: true }, { identifier: 'off', enabled: false }, { identifier: 'chatHistory', enabled: true }, { identifier: 'tail', enabled: true }] }],
});

// -- 5. A card that invented its own variable blocks --------------------------------------------------------

export const arena = (): Dict => card({
  name: '铁砂竞技场', character_version: '0.9', tags: ['机甲'], description: '沙海中央的地下竞技场，机甲靠砂晶驱动。', first_mes: '看台上的灯一盏盏亮起来。\n\n「下一场，」广播说，「是{{user}}。」\n\n<机甲数据>{"装甲":100,"砂晶":3,"连胜":0}</机甲数据>',
  character_book: book('竞技场', [
    { title: '数据格式', content: '每次回复最后输出一行变化，格式 <变化>{"装甲":-12,"砂晶":1}</变化>，只写有变化的项。装甲归零即落败。' },
    { title: '对手名册', content: '老兵「驼铃」，惯用左臂重锤。', keys: ['驼铃', '对手'] },
  ]),
  extensions: { tavern_helper: { scripts: [
    script('数据引擎', "const KEY = '机甲';\nconst read = () => _.get(getVariables({ type: 'chat' }), KEY);\neventOn(tavern_events.CHAT_CHANGED, async () => {\n  if (read()) return;\n  const first = getChatMessages(0)[0]?.message ?? '';\n  const found = /<机甲数据>([\\s\\S]*?)<\\/机甲数据>/.exec(first);\n  await updateVariablesWith((all) => _.set(all, KEY, found ? JSON.parse(found[1]) : { 装甲: 100, 砂晶: 3, 连胜: 0 }), { type: 'chat' });\n});\neventOn(tavern_events.MESSAGE_RECEIVED, async (id) => {\n  const text = getChatMessages(id)[0]?.message ?? '';\n  const found = /<变化>([\\s\\S]*?)<\\/变化>/.exec(text);\n  if (!found) return;\n  const delta = JSON.parse(found[1]);\n  await updateVariablesWith((all) => { const data = all[KEY]; for (const [name, value] of Object.entries(delta)) data[name] = (data[name] ?? 0) + Number(value); data.装甲 = _.clamp(data.装甲, 0, 100); if (data.装甲 === 0) { data.连胜 = 0; data.状态 = '落败'; } return all; }, { type: 'chat' });\n});"),
  ], variables: {} }, regex_scripts: [regex('藏起数据', '/<(机甲数据|变化)>[\\s\\S]*?<\\/\\1>/g', '')] },
});

/** Third-generation bundle: definition, schema, rules and actions as data. */
export const observatory = (): Dict => card({
  name: '山顶观测站', character_version: '1.0', description: '冬天只有两个人留守的观测站。', first_mes: '风把门吹开了一条缝。', character_book: book('观测站', [{ title: '值班', content: '每晚要记录三次读数。' }]),
  extensions: { 'lwb-state3': { definition: {
    format: 1, name: '观测站', initial: { 电量: 80, 燃料: 5, 读数: 0, 警报: false }, schema: { type: 'object', properties: { 电量: { type: 'number', minimum: 0, maximum: 100 }, 燃料: { type: 'integer', minimum: 0 }, 读数: { type: 'integer' }, 警报: { type: 'boolean' } } },
    rules: [{ id: 'alarm', description: '电量过低时警报', kind: 'derive', path: '警报', value: { op: 'lt', args: [{ get: '电量' }, { literal: 20 }] } }],
    constraints: [{ id: 'fuel', description: '燃料不能凭空增加', test: { op: 'lte', args: [{ get: '燃料' }, { before: '燃料' }] } }],
    actions: [{ id: 'refuel', description: '给发电机加燃料', parameters: { type: 'object', properties: { 桶数: { type: 'integer', description: '加几桶' } } }, requires: [{ test: { op: 'gte', args: [{ get: '燃料' }, { param: '桶数' }] }, message: '燃料不够' }], effects: [{ path: '燃料', value: { op: 'subtract', args: [{ get: '燃料' }, { param: '桶数' }] } }, { path: '电量', value: { op: 'min', args: [{ literal: 100 }, { op: 'add', args: [{ get: '电量' }, { op: 'multiply', args: [{ param: '桶数' }, { literal: 15 }] }] }] } }] }],
  } } },
});

/** A phone on the table: bubbles, photos the card asks for by prompt, neighbours who text back. */
export const phone = (): Dict => card({
  name: '潮汐公寓', character_version: '1.1', tags: ['日常'], description: '海边的旧公寓，住户都在同一个群聊里。', first_mes: '手机震了一下。\n<sms from="阿棠">你搬来了？</sms>\n<phone/>',
  character_book: book('公寓', [
    { title: '手机格式', content: '玩家用手机和住户聊天。每条短信写成 <sms from="名字">内容</sms>，群聊与私信都这样写；聊天记录留在手机里，联系人见通讯录。' },
    { title: '配图', content: '对方发照片时，写一行图片提示词 image###英文提示词###，再写 <photo>图片地址</photo>。' },
  ]),
  extensions: { regex_scripts: [
    regex('短信气泡', '/<sms from="([^"]+)">([\\s\\S]*?)<\\/sms>/g', '<div class="phone-bubble"><b>$1</b><p>$2</p></div>'), regex('相片', '/<photo>([^<]+)<\\/photo>/g', '<img class="phone-photo" alt="照片" src="$1" style="max-width:220px;border-radius:12px">'), regex('藏起提示词', '/image###[\\s\\S]*?###/g', ''),
    // The phone itself: a message line of the card's own, which knows nothing about files.
    regex('手机', '/<phone\\/>/g', "```html\n<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>body{margin:0;font-family:sans-serif;color:#dfe9ee}#phone{display:flex;gap:8px;padding:12px;border-radius:14px;background:#1d2a33}#line{flex:1;min-width:0;padding:8px 10px;border:0;border-radius:10px;background:#2b3c47;color:inherit}#go{width:40px;border:0;border-radius:10px;background:#5aa7a0;color:#fff}</style></head><body><div id=\"phone\"><i class=\"fa-solid fa-mobile-screen\"></i><input id=\"line\" placeholder=\"发给阿棠\"><button id=\"go\"><i class=\"fa-solid fa-paper-plane\"></i></button><button id=\"keep\">存下这段</button></div><script>document.getElementById('keep').addEventListener('click', () => { const link = document.createElement('a'); link.href = URL.createObjectURL(new Blob(['阿棠：明天见。'], { type: 'text/plain' })); link.download = '阿棠.txt'; link.click(); URL.revokeObjectURL(link.href); });document.getElementById('go').addEventListener('click', () => { const line = document.getElementById('line'); if (!line.value.trim()) return; triggerSlash('/send 我给阿棠发消息：' + line.value + '|/trigger'); line.value = ''; });</script></body></html>\n```"),
  ], tavern_helper: { scripts: [
    script('手机设置', "$(() => { let loud = true; const names = ['铃声', '夜间模式', '清空记录', '置顶联系人', '通讯录', '壁纸']; for (const name of names) eventOn(getButtonEvent(name), () => { if (name === '铃声') { loud = !loud; toastr.info(loud ? '铃声已打开' : '铃声已关闭'); } else toastr.info(name); }); });", { button: { enabled: true, buttons: ['铃声', '夜间模式', '清空记录', '置顶联系人', '通讯录', '壁纸'].map((name) => ({ name, visible: true })) } }),
  ], variables: {} } },
});

/** One reply cut into tagged pieces: a shell in a shell, headings, a check before the story, a scene after it, marks that are nothing but attributes. */
export const tram = (): Dict => card({
  name: '末班电车', character_version: '4.0', tags: ['都市', '怪谈'], description: '凌晨一点的末班电车，售票员只收记忆。',
  first_mes: '<seat_check>\n第三节车厢，两人。\n</seat_check>\n<content>\n<chapter>第一夜</chapter>\n<clock>01:10</clock>\n<main_text>\n车门合上，灯暗了一格。\n\n{售票员}「请出示一段您不要的记忆。」\n</main_text>\n</content>\n<backseat>\n后排的人把帽檐压低了。\n</backseat>\n<ticket no="0110" from="海岸" to="旧城"/>',
  mes_example: '<START>\n{{user}}: 我把那年夏天给他。\n{{char}}: <content>\n<chapter>第一夜</chapter>\n<clock>01:20</clock>\n<main_text>\n票夹咔哒一响。\n</main_text>\n</content>\n<END>',
  character_book: book('电车', [
    { title: '回复格式', content: "<tram_format>\n每次回复必须完整包裹在以下标签内，标签名、顺序和闭合方式不得改变：\n<content>\n<chapter><%= getvar('stat_data.章名') || '第一夜' %></chapter>\n<clock>当前时刻</clock>\n<main_text>\n剧情正文\n</main_text>\n</content>\n\n1. <chapter> 写当前章名。\n2. `<clock>` 写 24 小时制时刻。\n3. 对白写成 {角色}「对白」，直接写在 <main_text> 内。\n4. 在 <content> 之前先用 <seat_check> 核对在座的人，不得混进 <main_text>。\n5. 有人在后排议论时，在 </content> 之后另外输出：\n<backseat>\n后排的人说了什么\n</backseat>\n6. 玩家得到车票时，在 </content> 之后写一行 <ticket no=\"票号\" from=\"起点\" to=\"终点\"/>。\n7. 列车过隧道时，在正文中写 <tunnel>隧道里的一句话</tunnel>。\n8. 【与酒馆预设共存】若预设要求 <thinking> 等标签，照常输出，但不得改动本卡标签。\n</tram_format>" },
    { title: '线路', content: '<tram_line_notes>\n线路从海岸到旧城，共十一站，第七站不停。\n</tram_line_notes>' },
    { title: '乘客须知', content: '<乘客须知>\n不要坐靠门的位置。\n</乘客须知>' },
    { title: '售票员', content: '<conductor>\n售票员从不眨眼。\n</conductor>' }, { title: '夜里的规矩', content: '规矩见 <conductor>。' },
  ]),
  extensions: {
    tavern_helper: { scripts: [
      script('结构检查', "const FORMAT = /^<content>\\s*<chapter>[^<]+<\\/chapter>\\s*<clock>[^<]+<\\/clock>\\s*<main_text>[\\s\\S]+<\\/main_text>\\s*<\\/content>/m;\neventOn(tavern_events.MESSAGE_RECEIVED, async (id) => {\n  const text = getChatMessages(id)[0]?.message ?? '';\n  await updateVariablesWith((all) => _.set(all, '结构', FORMAT.test(text) ? '完整' : '残缺'), { type: 'chat' });\n});\neventOn(tavern_events.GENERATION_STARTED, () => {\n  injectPrompts([{ id: 'night_note', content: '本轮把 <main_text> 写在 <content> 内，并在 </content> 之后另外输出一个 <backseat> 块：后排的人此刻在议论什么，两三句即可。', position: 'in_chat', depth: 1, role: 'system' }]);\n});"),
    ], variables: {} },
    regex_scripts: [
      regex('外壳', '/<\\/?(?:content|main_text)>/g', ''), regex('章名牌', '/<chapter>([^<]*)<\\/chapter>/g', '<h2 class="chapter">$1</h2>'), regex('时刻牌', '/<clock>([^<]*)<\\/clock>/g', '<i class="clock">$1</i>'),
      regex('座位核对', '/<seat_check>([\\s\\S]*?)<\\/seat_check>/g', ''), regex('后排的闲话', '/<backseat>([\\s\\S]*?)<\\/backseat>/g', '<details class="backseat"><summary>后排的闲话</summary>$1</details>'),
      regex('车票', '/<ticket no="([^"]*)" from="([^"]*)" to="([^"]*)"\\/>/g', '<div class="ticket">$1　$2 → $3</div>'), regex('隧道', '/<tunnel>([\\s\\S]*?)<\\/tunnel>/g', '<em class="tunnel">$1</em>'),
    ],
  },
});

// -- Four ways of bringing pictures along --------------------------------------------------------------

const small = (hue: [number, number, number], seed: number) => `data:image/png;base64,${cover(hue, [255, 240, 200], seed, 24, 24).toString('base64')}`;

/** In the card's data: tables of names and addresses, some of the pictures written out whole, songs beside them. */
export const album = (): Dict => card({
  name: '檐下书屋', character_version: '1.0', tags: ['日常'], description: '雨季里不关门的旧书屋。阿棠看店，小满送报。', first_mes: '雨还没停。\n\n阿棠：「进来躲躲。」',
  character_book: book('书屋', [{ title: '阿棠', content: '阿棠，看店的，话少。', keys: ['阿棠'] }, { title: '小满', content: '小满，送报的，跑得快。', keys: ['小满'] }, { title: '老周', content: '老周，修钟表的邻居。', keys: ['老周'] }]),
  extensions: { reading_room: {
    media: { avatars: { 阿棠: 'https://album.example.org/faces/a1.png', 小满: small([90, 150, 120], 6) }, scenes: { 书屋: 'https://album.example.org/scene/shop.jpg' } },
    stickers: [{ id: 's-01', name: '猫探头', aliases: ['探头'], url: 'https://album.example.org/st/01.gif' }, { id: 's-02', name: '收到', url: small([170, 120, 70], 7) }],
    songs: [{ 名称: '檐雨', url: 'https://album.example.org/song/rain.mp3' }, { 名称: '夜航', url: 'https://album.example.org/song/night.mp3' }],
    // A program kept as text inside the data, the way large cards carry their own front end.
    front: "(function(){const cast=[{name:'老周',avatar:'https://album.example.org/faces/z9.png',moods:{平静:'zhou/calm.webp',开心:'zhou/happy.webp'}}];const files={'zhou/calm.webp':'https://album.example.org/m/1.webp','zhou/happy.webp':'https://album.example.org/m/2.webp'};window.readingRoom={cast,files};})();",
  } },
});

/** In a script: one base address, a long table of files with nothing but fingerprints, a few whole addresses, and style rules. */
export const town = (): Dict => card({
  name: '白桦镇', character_version: '1.0', tags: ['日常'], description: '镇子只有一条主街。苏禾开面包房，程野守邮局。', first_mes: '第一班邮车到了。\n\n苏禾：「你的信。」',
  character_book: book('白桦镇', [{ title: '苏禾', content: '苏禾，面包师。', keys: ['苏禾'] }, { title: '程野', content: '程野，邮差。', keys: ['程野'] }, { title: '梅', content: '梅，猫的主人。', keys: ['梅'] }]),
  extensions: { tavern_helper: { scripts: [script('镇上的样子', `
    const HOME = 'https://town.example.org/birch/assets/';
    const PRINTS = { ${['苏禾', '程野'].map((name, index) => `'人物头像/${name}头像.png': 'a${index}', '小图/人物头像/${name}头像.webp': 'b${index}', '动作条/${name}/站立.png': 'c${index}'`).join(', ')}, ${Array.from({ length: 40 }, (_item, index) => `'街景/第${index + 1}号.png': 'd${index}'`).join(', ')} };
    const at = (file) => HOME + file + '?v=' + PRINTS[file];
    const look = '[data-named="梅"]{--face:url("https://town.example.org/mei.png?v=1")}';
    const TILE = { 比心: \`\${HOME}表情包/比心.png\`, 打哈欠: \`\${HOME}表情包/打哈欠.png\` };
    $(() => { const style = document.createElement('style'); style.textContent = look; document.head.append(style); window.birch = { at, TILE }; });
  `)], variables: {} } },
});

/** In a gallery the player brings along: the writer names pictures in the prose, the card's own page asks a gallery plugin for faces. */
export const gallery = (): Dict => card({
  name: '夜航船', character_version: '1.0', tags: ['奇幻'], description: '只在夜里出航的渡船。船长叫林，水手叫阿柚。', first_mes: '船笛响了一声。\n\n${甲板}\n\n阿柚：「上船吗？」\n\n${阿柚_开心}\n<roll-call/>',
  character_book: book('夜航船', [{ title: '配图', content: '需要配图时单独写一行 \\${图片名}，图片名从图包里选：甲板、阿柚_开心、林_严肃。头像命名为 <角色名>_头像。' }, { title: '林', content: '林，船长。', keys: ['林'] }, { title: '阿柚', content: '阿柚，水手。', keys: ['阿柚'] }]),
  extensions: { regex_scripts: [regex('点名', '/<roll-call\\/>/g', "```html\n<!DOCTYPE html><html><head><meta charset=\"utf-8\"><style>body{margin:0;font-family:sans-serif;color:#eee;background:#223}.who{display:inline-flex;flex-direction:column;align-items:center;padding:8px}.who img{width:48px;height:48px;border-radius:50%}</style></head><body><div id=\"crew\"></div><script>$(async () => { let shelf = null; try { await Promise.race([waitGlobalInitialized('IllustrationGremlin'), new Promise((_, no) => setTimeout(() => no(new Error('等不到图库')), 5000))]); shelf = window.IllustrationGremlin ?? window.parent.IllustrationGremlin; } catch (error) { console.warn(String(error)); } for (const name of ['林', '阿柚', '无名氏']) { const box = document.createElement('div'); box.className = 'who'; box.dataset.who = name; const url = shelf ? await shelf.getImageUrlByName(name + '_头像') : null; if (url) { const face = document.createElement('img'); face.alt = name; face.src = url; box.append(face); } box.append(name); document.getElementById('crew').append(box); } document.body.dataset.ready = '1'; });</script></body></html>\n```")] },
});

/** In display rules: a word becomes a linked picture, faces are fixed in the interface that shows the talk. */
export const chatter = (): Dict => card({
  name: '合租屋', character_version: '1.0', tags: ['日常'], description: '四个人合租。小鹿管账，阿川做饭。', first_mes: '群里又吵起来了。\n\n小鹿：「谁动了我的酸奶？」\n[表情:叉腰]\n<room/>',
  character_book: book('合租屋', [{ title: '小鹿', content: '小鹿，管账的。', keys: ['小鹿'] }, { title: '阿川', content: '阿川，做饭的。', keys: ['阿川'] }]),
  extensions: { regex_scripts: [
    regex('叉腰', '/\\[表情[:：]叉腰\\]/g', '<img class="sticker" src="https://room.example.org/st/hands.png">'), regex('一组表情', '/\\[表情[:：](装死|鼓掌)\\]/g', '<img class="sticker" src="https://room.example.org/st/$1.png">'),
    regex('插画', '/\\[插画:([^\\]]+)\\]/g', '<img class="art" src="https://room.example.org/art/$1.webp">'),
    regex('群聊界面', '/<room\\/>/g', '<div class="room"><div class="line"><img class="avatar" src="https://room.example.org/lu.png"><b>小鹿</b></div><div class="line"><img class="avatar" alt="阿川" src="https://room.example.org/chuan.png"></div></div>'),
  ] },
});

/** Writes every card the way players keep them on disk. */
export function writeCards(dir: string): Record<'harbor' | 'radio' | 'atelier' | 'letters' | 'preset' | 'arena' | 'observatory' | 'phone' | 'tram' | 'album' | 'town' | 'gallery' | 'chatter', string> {
  mkdirSync(dir, { recursive: true });
  const save = (name: string, data: Buffer | string) => { const file = path.join(dir, name); writeFileSync(file, data); return file; };
  return {
    harbor: save('harbor.png', pngCard(harbor(), cover([70, 110, 140], [255, 210, 140], 1))), radio: save('radio.png', pngCard(radio(), cover([110, 90, 160], [255, 170, 150], 2))), atelier: save('atelier.png', pngCard(atelier(), cover([150, 110, 70], [255, 220, 130], 3))),
    letters: save('letters.png', pngCard(letters(), cover([120, 105, 90], [240, 225, 190], 4))), preset: save('preset.json', JSON.stringify(preset())), arena: save('arena.json', JSON.stringify(arena())), observatory: save('observatory.json', JSON.stringify(observatory())), phone: save('phone.json', JSON.stringify(phone())), tram: save('tram.json', JSON.stringify(tram())),
    album: save('album.json', JSON.stringify(album())), town: save('town.json', JSON.stringify(town())), gallery: save('gallery.json', JSON.stringify(gallery())), chatter: save('chatter.json', JSON.stringify(chatter())),
  };
}
