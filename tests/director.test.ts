/** The director: how a volume is planned, watched over scene by scene, turned round when the story breaks it, and put away. */
import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { BRIEF_CHARS, clampBrief, cleanBrief, hiddenTruth, nameUser, objectIn, removeLeaks, rulesOf } from '../src/mods/director/clean';
import { edit, entriesIn, judge, openItems, overview, phasesIn, phaseText, readPlan, sayVerdict, slotNamed, stitch, write, type Draft } from '../src/mods/director/draft';
import { apply, ARCHIVE_CHARS, BEGIN, mergeWishes, readArchive, readJudgement, readStanding, roughArchive, type Judgement, type Standing } from '../src/mods/director/keep';
import patrol from '../src/mods/director/patrol.md';
import planner from '../src/mods/director/planner.md';
import { brief, CHECK, CLOCK, COLUMNS, delivery, ENTRIES, INDEX, OUTLINE, said, TRUTH } from './director-script';

const plan = readPlan(INDEX, OUTLINE);
const verdict = (more: Record<string, unknown> = {}): Judgement => { const { value, error } = readJudgement(said(more)); assert.equal(error, ''); return value!; };
const midLine = (text: string, at: number): number => { let cut = at; while (/\s/.test(text[cut - 1]!) || /\s/.test(text[cut]!)) cut += 1; return cut; };

describe('导演：一幕的判定与卷的去留', () => {
  test('判定写成代码块、写成对象、简报单独放在标签里都认；缺了要紧的说得出缺什么', () => {
    const fenced = readJudgement(`好的，判定如下：\n\`\`\`json\n${JSON.stringify(said({ drift_level: 'L1', phase_cursor: '2', local_patch: '阿舟改从后门送他上塔' }))}\n\`\`\``).value!;
    assert.deepEqual([fenced.drift, fenced.phase, fenced.over, fenced.patch], [1, 2, false, '阿舟改从后门送他上塔']);
    const tagged = readJudgement(`<thinking>{"drift_level":2}</thinking>{"drift_level":0,"phase_cursor":1,}\n<next_brief>\n${brief('带"引号"')}\n</next_brief>`).value!;
    assert.deepEqual([tagged.drift, tagged.brief.includes('带"引号"')], [0, true]);
    assert.match(readJudgement('我觉得没问题').error, /不是 JSON/);
    assert.match(readJudgement('{"drift_level":0}').error, /next_brief/);
    assert.match(readJudgement('{"next_brief":"x"}').error, /drift_level/);
    assert.equal(readJudgement('{"drift_level":2,"reason":"掀桌"}').error, '', '马上要重写了，可以没有简报');
  });

  test('顺轨只推进，绕道留补丁，破局交给重写；刚重写过又喊破局按绕道接住', () => {
    const start: Standing = { ...BEGIN, turn: 3 };
    const smooth = apply(start, verdict({ facts_add: ['新看守进了门'] }), plan, { turn: 4, rest: 2 });
    assert.deepEqual([smooth.drift, smooth.state.phase, smooth.state.patches.length, smooth.state.facts], [0, 1, 0, ['新看守进了门']]);
    assert.equal(start.facts.length, 0, '不改传进来的状态');
    const round = apply(smooth.state, verdict({ drift_level: 1, phase_cursor: 2, facts_add: ['林越没接缆绳'], local_patch: '改从后门上塔' }), plan, { turn: 5, rest: 2 });
    assert.deepEqual([round.drift, round.state.phase, round.state.patches, round.state.facts], [1, 2, [{ phase: 2, turn: 5, text: '改从后门上塔' }], ['新看守进了门', '林越没接缆绳']]);
    const back = apply(round.state, verdict({ phase_cursor: 1 }), plan, { turn: 6, rest: 2 });
    assert.deepEqual([back.state.phase, back.state.patches.length], [2, 1], '阶段只进不退');
    const far = apply({ ...round.state, patches: [{ phase: 1, turn: 2, text: '旧补丁' }] }, verdict({ phase_cursor: 9 }), plan, { turn: 7, rest: 2 });
    assert.deepEqual([far.state.phase, far.state.patches.length], [3, 0], '不超过阶段数，走过两个阶段的补丁清掉');
    const broken = verdict({ drift_level: 2, reason: '林越连夜离开了港口' });
    const turned = apply(round.state, broken, plan, { turn: 6, rest: 2 });
    assert.deepEqual([turned.drift, turned.cooled, turned.state.broke], [2, false, 6]);
    const cooled = apply(turned.state, broken, plan, { turn: 7, rest: 2 });
    assert.deepEqual([cooled.drift, cooled.cooled, cooled.state.broke], [1, true, 6]);
    assert.match(cooled.state.patches.at(-1)!.text, /冷却期内的结构偏移/);
    assert.equal(apply(turned.state, broken, plan, { turn: 7, rest: 2, asked: true }).drift, 2, '玩家自己要求的不受冷却限制');
    assert.equal(apply(turned.state, broken, plan, { turn: 8, rest: 2 }).drift, 2, '过了冷却期');
    assert.deepEqual(readStanding(JSON.parse(JSON.stringify(cooled.state))), cooled.state, '存下去再读回来是同一份');
  });

  test('落幕：没到最后一个阶段不算，到了也要连着两幕都这么说', () => {
    const done = (phase: number) => verdict({ phase_cursor: phase, volume_completed: true });
    const early = apply(BEGIN, done(2), plan, { turn: 1, rest: 2 });
    assert.deepEqual([early.over, early.state.over], [false, 0]);
    const landing = apply(early.state, done(3), plan, { turn: 2, rest: 2 });
    assert.deepEqual([landing.over, landing.state.over], [false, 1]);
    assert.deepEqual([apply(landing.state, done(3), plan, { turn: 3, rest: 2 }).over], [true]);
    const broken = apply(landing.state, verdict({ phase_cursor: 3 }), plan, { turn: 3, rest: 2 });
    assert.deepEqual([broken.over, broken.state.over, apply(broken.state, done(3), plan, { turn: 4, rest: 2 }).over], [false, 0, false], '中间断了就重新数');
    assert.equal(apply({ ...BEGIN, over: 1 }, done(1), { phases: [] }, { turn: 2, rest: 2 }).over, true, '大纲里读不出阶段时只看两次确认');
  });

  test('档案：读得懂就照写的存，读不懂用一路记下的事实拼', () => {
    const { value } = readArchive(`\`\`\`json\n${JSON.stringify({ title: '《退潮账》', summary: '沈砚走出了地窖。', hooks: ['蒙着的左眼', '', '船钥匙'] })}\n\`\`\``);
    assert.deepEqual(value, { title: '退潮账', summary: '沈砚走出了地窖。', hooks: ['蒙着的左眼', '船钥匙'] });
    assert.equal(readArchive(JSON.stringify({ summary: '长'.repeat(900) })).value!.summary.length, ARCHIVE_CHARS);
    assert.match(readArchive('归档完成').error, /不是 JSON/);
    assert.deepEqual(roughArchive(plan, { ...BEGIN, progress: '灯又亮了', facts: ['船钥匙给了林越'] }), { title: '退潮账', summary: '灯又亮了；船钥匙给了林越', hooks: [] });
    assert.equal(mergeWishes('', ''), '');
    assert.match(mergeWishes('少虐', '多写码头'), /全局偏好】\n少虐[\s\S]*与全局冲突时以这里为准）】\n多写码头/);
  });
});

describe('导演：写下来的东西怎样洗干净', () => {
  test('简报：主角换成实名，别的占位记号不再起作用，思考块与代码去掉，真相照留', () => {
    assert.equal(nameUser('{{user}}、{{ User }}、<user>、<USER> 与 {{char}}', '林越'), '林越、林越、林越、林越 与 {{char}}');
    assert.equal(nameUser('{{user}}', '$1'), '$1', '名字里的 $ 不当替换记号');
    const clean = cleanBrief(`<thinking>先想想</thinking>\`\`\`\n${brief('Phase 1')}\n\`\`\`\n{{setvar::gold::999}}{{char}}说：<% fetch("/x") %> <char> <UpdateVariable>金币+1</UpdateVariable><b>加粗</b><script>alert(1)</script>`, '林越');
    assert.ok(clean.startsWith('【当前阶段与承接】Phase 1。林越还站在棚子底下'));
    for (const bad of ['{{', '}}', '<%', '%>', '<user>', '<char>', '先想想', '金币+1', '<b>', 'alert(1)', '```']) assert.ok(!clean.includes(bad), bad);
    assert.ok(clean.includes('｛｛setvar::gold::999｝｝') && clean.includes('＜% fetch("/x") %＞'), '写了什么还看得出来');
    assert.ok(cleanBrief(`【在场角色状态与情绪动因】${TRUTH}（只供理解，不要说破）。`, '林越').includes(TRUTH), '人物的情绪要靠它，不删');
    const long = COLUMNS.map((column, index) => `${column}${'细节'.repeat(index === 1 ? 700 : 80)}。`).join('\n');
    const short = clampBrief(long);
    assert.ok(short.length <= BRIEF_CHARS, String(short.length));
    for (const column of COLUMNS) assert.ok(short.includes(column), column);
  });

  test('照抄后台实情的句子从世界书条目里删掉，公开的时钟与短的重合不算', () => {
    assert.ok(hiddenTruth(OUTLINE).includes(TRUTH) && !hiddenTruth(OUTLINE).includes('海关的小艇'));
    const text = `姜婶守着汤锅。${TRUTH}，她谁也没告诉。她的手一直按着围裙。${CLOCK}。`;
    const { text: kept, leaks } = removeLeaks(text, OUTLINE);
    assert.equal(leaks, 1);
    assert.equal(kept, `姜婶守着汤锅。她的手一直按着围裙。${CLOCK}。`);
    assert.equal(removeLeaks('沈砚把灯熄了。', OUTLINE).leaks, 0);
  });

  test('对象夹在话里、多一个逗号、字符串里真换行都读得出来', () => {
    assert.deepEqual(objectIn('先说一句 {不是} 然后\n{"a":"第一行\n第二行","b":[1,2,],}').value, { a: '第一行\n第二行', b: [1, 2] });
    assert.equal(objectIn('没有').value, null);
    const whole = JSON.stringify(INDEX);
    assert.deepEqual(objectIn(whole.slice(0, -1)), { value: null, error: '最外层的 { 没有合上' }, '不拿里面的小对象顶替');
    assert.equal(objectIn(whole.replace(',"phases"', '"phases"')).value, null, '漏一个逗号也一样');
  });
});

describe('导演：一卷的草稿', () => {
  test('阶段按标题认，写成粗体也认；索引没给的从大纲里读', () => {
    assert.deepEqual(plan, { title: '退潮账', phases: [{ n: 1, title: '熄灯之后' }, { n: 2, title: '反锁的第三层' }, { n: 3, title: '退潮' }], people: [{ name: '姜婶', kind: 'npc', line: '卖姜汤的，嗓门大，记账从不用纸', keys: ['姜婶', '姜汤'] }, { name: '验货书记', kind: 'extra', line: '跟着海关小艇来的年轻人', keys: ['书记'] }] });
    assert.deepEqual(readPlan(null, OUTLINE).phases, plan.phases);
    assert.deepEqual(phasesIn('**Phase 1：雨夜**\n写\n**Phase 2 · 天亮**'), [{ n: 1, title: '雨夜' }, { n: 2, title: '天亮' }]);
    const second = phaseText(OUTLINE, 2);
    assert.ok(second.startsWith('#### Phase 2') && second.includes('撬门') && !second.includes('Phase 3'));
    assert.ok(!phaseText(OUTLINE, 3).includes('板块 E'));
    assert.equal(phaseText(OUTLINE, 4), '');
  });

  test('分段写、接着写、整份交进来各归各位；认不出来的一个字都不记', () => {
    const split = OUTLINE.indexOf('### 板块 C');
    let step = write({}, `<volume_outline>\n${OUTLINE.slice(0, split).trim()}\n</volume_outline>`, 'plan');
    assert.deepEqual([step.error, step.done], ['', ['volume_outline']]);
    assert.match(overview(step.draft, 'plan'), /板块 A–B/);
    step = write(step.draft, `<volume_outline>\n${OUTLINE.slice(split)}\n</volume_outline>`, 'plan', 'append');
    assert.equal(step.draft.volume_outline!.text, OUTLINE);
    assert.match(overview(step.draft, 'plan'), /板块 A–E · Phase 1–3/);
    const all = write({}, delivery(), 'plan');
    assert.deepEqual([...all.done].sort(), ['first_brief', 'new_entries', 'self_check', 'volume_index', 'volume_outline']);
    assert.equal(all.draft.volume_outline!.text, OUTLINE);
    assert.equal(write({}, OUTLINE, 'plan').draft.volume_outline!.text, OUTLINE, '忘了标签、认得出是大纲');
    const none = write(all.draft, '都写好了，交付。', 'plan');
    assert.deepEqual([none.done.length, none.draft === all.draft], [0, true]);
    assert.match(none.error, /没有认出要写的段落/);
    const huge = write(all.draft, `<first_brief>${'字'.repeat(9000)}</first_brief>`, 'plan');
    assert.match(huge.error, /上限/);
    assert.equal(huge.draft, all.draft);
    assert.deepEqual([slotNamed('restructure_note', 'plan'), slotNamed('<volume_index>', 'plan'), slotNamed('../x', 'plan')], [null, 'volume_index', null]);
    assert.deepEqual(write({}, '<restructure_note>改了后半卷</restructure_note>', 'rework').done, ['restructure_note']);
  });

  test('断在半句里的大纲接得回来，没写完之前不能交', () => {
    const cut = midLine(OUTLINE, OUTLINE.indexOf('#### Phase 2') + 6);
    const cut2 = midLine(OUTLINE, cut + 40);
    let step = write(write({}, delivery(), 'plan').draft, '<notes>x</notes>', 'plan');
    step = write({ ...step.draft, volume_outline: undefined }, `<volume_outline>\n${OUTLINE.slice(0, cut)}`, 'plan');
    assert.equal(step.draft.volume_outline!.partial, true);
    assert.match(judge(step.draft, 'plan', '林越', true).hard[0]!, /volume_outline 没有写完就断了/);
    step = write(step.draft, `<volume_outline>\n${OUTLINE.slice(cut, cut2)}`, 'plan', 'append');
    assert.deepEqual([step.draft.volume_outline!.text, step.draft.volume_outline!.partial], [OUTLINE.slice(0, cut2), true]);
    step = write(step.draft, `${OUTLINE.slice(cut2)}\n</volume_outline>`, 'plan');
    assert.deepEqual([step.draft.volume_outline!.text, step.draft.volume_outline!.partial], [OUTLINE, undefined], '只带着收尾标签的续文');
    assert.equal(stitch('第一行\n第二行写到一', '第二行写到一半就断了'), '第一行\n第二行写到一半就断了', '从那一行重写的只算一次');
    assert.equal(stitch('码头上的灯一盏一盏亮了起来', '灯一盏一盏亮了起来，又灭了'), '码头上的灯一盏一盏亮了起来，又灭了', '重复了一截的只算一次');
  });

  test('只改一句：原文要对得上且只对上一处，否则什么都不动', () => {
    const { draft } = write({}, delivery(), 'plan');
    const change = (old: string, fresh: string, id = 'volume_outline') => edit(draft, `<${id}><old>${old}</old><new>${fresh}</new></${id}>`, 'plan');
    const done = change('嗓门大，记账', '嗓门大，爱哼小调，记账');
    assert.deepEqual([done.error, done.done], ['', ['volume_outline']]);
    assert.ok(done.draft.volume_outline!.text.includes('爱哼小调') && !draft.volume_outline!.text.includes('爱哼小调'));
    assert.match(change('### 板块', '### 板').error, /有 5 处/);
    assert.match(change('没有这一句', '').error, /没有找到/);
    assert.match(edit({}, '<first_brief><old>a</old><new>b</new></first_brief>', 'plan').error, /还是空的/);
    assert.match(edit(draft, '<first_brief>整段</first_brief>', 'plan').error, /<old>/);
    assert.match(edit(draft, '改好了', 'plan').error, /没有写要改哪一段/);
  });

  test('能不能交：缺板块、索引坏了、简报没写都要改；自检里自己说没改好的先退回去', () => {
    const { draft } = write({}, delivery(), 'plan');
    const good = judge(draft, 'plan', '林越', true);
    assert.deepEqual([good.hard, good.soft, good.hints], [[], [], []]);
    assert.equal(good.finished!.outline, OUTLINE);
    assert.ok(good.finished!.brief.startsWith('【当前阶段与承接】Phase 1 · 熄灯之后。林越'));
    assert.deepEqual([...good.finished!.entries.keys()], ['姜婶', '验货书记']);
    const empty = judge({}, 'plan', '林越', true);
    assert.equal(empty.finished, null);
    assert.equal(empty.hard.length, 3);
    const worse = (given: string): string => sayVerdict(judge(write(draft, given, 'plan').draft, 'plan', '林越', true));
    assert.match(worse('<volume_index>{"title":</volume_index>'), /不是合法的 JSON/);
    assert.match(worse(`<volume_outline>${OUTLINE.replace(/#### Phase \d/g, '第几段')}</volume_outline>`), /连续编号/);
    assert.match(worse(`<volume_index>${JSON.stringify({ ...INDEX, phases: INDEX.phases.slice(0, 2) })}</volume_index>`), /提醒（不挡交稿）[\s\S]*列了 2 个阶段，大纲里有 3 个/);
    assert.match(worse('<new_entries>#### 姜婶\n卖姜汤的。</new_entries>'), /验货书记还没有写世界书条目/);
    assert.match(worse('<self_check>1. 通过\n2. 命名嗅探：未通过，有罐头名</self_check>'), /命名嗅探：未通过/);
    assert.deepEqual(openItems(CHECK), []);
    assert.deepEqual(openItems('1. 反说教：没有问题\n2. 转场：存在问题，已修正\n3. 主角站位：不存在漏洞\n4. 关系：通过，但仍有一处透风没改\n5. 检验失败'), ['4. 关系：通过，但仍有一处透风没改', '5. 检验失败']);
    assert.deepEqual([...entriesIn(ENTRIES).values()].map((text) => text.slice(0, 4)), ['码头东头', '跟着海关']);
  });

  test('两份方法论是正文，不带外部的文件头', () => {
    for (const text of [planner, patrol].map(rulesOf)) { assert.ok(text.startsWith('# 单卷群像导演') && text.length > 3000); assert.doesNotMatch(text, /^name:|reader-II/im); }
    const long: Draft = write({}, `<notes>${'记'.repeat(50)}</notes>`, 'plan').draft;
    assert.match(overview(long, 'plan'), /notes（勘察笔记与构思草纸）：50 字/);
  });
});
