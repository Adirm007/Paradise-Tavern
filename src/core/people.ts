/**
 * Who appears in a whole log, and under which names. Some logs mark every speaker, others are plain novels; the card
 * knows full names, the text mostly uses short ones. Everything here is counted from the text itself.
 */

export interface People {
  /** Everyone worth remembering, by the fullest name known, the player first. */
  names: string[];
  /** Shorter or other ways to say one of them. */
  forms: Map<string, string>;
}
export interface PeopleRequest {
  turns: { text: string; speakers: string[] }[];
  user: string;
  char: string;
  /** Names someone already filed as people: columns of old tables, participants of old recaps. */
  told?: Iterable<string>;
  /** Words of the card that may be a name: titles and keys of its entries, keys of its state. */
  hints?: Iterable<string>;
}

const NOBODY = /^(?:你|我|他|她|它|祂|咱|您|谁|大家|众人|所有人|全员|两人|二人|三人|旁白|叙述|系统|提示|广播|声音|画外音|路人|某人|未知|不明|玩家|用户|主角|角色|人物|无|暂无|[?？]+|user|char|system|narrator|unknown|none|you|me|he|she|they)[们]?$/i;
/** Kinds of people. A label that ends in one describes somebody whose name is not known yet. */
const KIND = /(?:\p{Script=Han}{1,2}[者主]|少女|少年|女孩|男孩|女生|男生|女人|男人|女子|男子|女性|男性|妇人|老人|青年|孩子|小孩|修女|神父|主人|老师|教师|学生|同学|老板|店员|士兵|骑士|侍女|女仆|管家|医生|护士|警察|司机|敌人|来人|客人|旅人|村民|守卫|卫兵|队长|会长|王子|国王|女王|皇帝|身影|人影|声音?)$/u;
/** Predicates an active human subject performs; excludes "adjective + 的 + body part" so words like 白皙 never score as people. */
const VERB_ACTS = '(?:说|道|问|答|喊|叫|笑|哭|看|望|盯|瞥|瞪|听|想|点了?点?头|摇|抬|低|垂|转|走|跑|站|坐|躺|跪|蹲|伸|握|抓|拿|推|拉|递|皱|眯|睁|眨|咬|叹|沉默|开口|轻声|小声|低声|微微|愣|怔)';
/** What people do and places do not. */
const ACTS = `(?:${VERB_ACTS}|的(?:声音|手|目光|脸|眼|肩|嘴|唇|视线|表情|语气|指尖))`;
/** What may follow a name of one character without making another word of it. */
const FOLLOWS = /^(?:$|[^\p{L}\p{N}]|[的在和与说道问答笑看望把将对向被也却则便就又还没不从跟给让是点抬低转走站坐伸握同先正已想听拿摇])/u;
const SURNAME = '赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕施张孔曹严华金魏陶姜戚谢邹喻苏潘葛范彭郎鲁韦昌马苗凤方俞任袁柳史唐费薛雷贺倪汤罗毕郝邬安常乐于傅齐康伍余元顾孟黄穆萧尹姚邵汪祁毛米贝戴宋庞熊纪舒屈项祝董梁杜阮蓝季贾江颜郭梅林钟徐邱骆高夏蔡田胡霍虞万柯管卢莫房裘缪解应宗丁宣邓洪包左石崔吉龚程陆荀惠封靳松段侯宁甘厉祖武刘景龙叶幸司黎白蒲卓蔺屠蒙池乔闻党翟谭贡姬申冉桑桂牛寿尚温庄晏柴瞿阎慕连习容向古易廖耿寇广沃关隆师聂晁敖冷简饶曾沙丰关荆游权盖益桓岳商墨裴凌楚';
/** Function characters that never end a guessed 2-character Chinese personal name (e.g. 许是, 若是, 方才). */
const FUNCTION_END = /[是的着了过在把将被让给向往从与和及或但若如不没无非未莫别么吗呢吧啊]$/;
/** Common adjectives, sensory nouns, adverbs and scene words that start with a surname character. */
const NOT_A_NAME = new Set([
  '白皙', '白嫩', '白净', '白昼', '白天', '白日', '白色', '白发', '白光', '白雾', '白纸', '白衣', '苍白', '雪白', '洁白',
  '金色', '金发', '金光', '金黄', '金属', '蓝色', '蓝发', '蓝光', '蓝天', '黄色', '黄发', '黄昏', '乌黑', '墨黑', '墨绿',
  '余光', '余温', '余韵', '余晖', '余波', '余悸', '余地', '余力', '余生', '余角', '其余',
  '许是', '许多', '许久', '或许', '也许', '不许', '方才', '刚才', '方向', '方式', '方法', '方面', '方便',
  '高大', '高挑', '高亮', '高处', '高空', '高温', '高声', '高度', '常客', '常人', '常常', '常规', '常温', '常年', '平常', '寻常', '日常', '正常', '异常',
  '安稳', '安静', '安心', '安全', '安排', '安慰', '安然', '平静', '冷静', '冷漠', '冷淡', '冷笑', '冷声', '冷风', '冷气', '冷清',
  '温和', '温柔', '温暖', '温度', '温热', '温润', '明显', '明白', '明亮', '明日', '明天', '明早', '昨晚', '昨夜', '今晚', '今夜',
  '万一', '万分', '万元', '千万', '周围', '周遭', '周边', '四周', '周末', '周一', '周二', '周三', '周四', '周五', '周六', '周日',
  '视线', '目光', '眼神', '神色', '脸色', '表情', '语气', '声音', '身影', '背影', '脚步', '气息', '空气', '气氛', '氛围', '天气',
  '片刻', '半晌', '良久', '须臾', '瞬间', '刹那', '顿时', '立刻', '马上', '忽然', '突然', '随即', '旋即', '随后', '接着', '然后',
  '微微', '轻轻', '缓缓', '慢慢', '悄悄', '默默', '淡淡', '静静', '暗自', '连忙', '急忙', '赶紧', '赶忙', '仔细', '认真',
  '其实', '本来', '原本', '原来', '当然', '自然', '果然', '显然', '居然', '竟然', '似乎', '仿佛', '好像', '大概', '大约',
  '眼前', '面前', '身旁', '身边', '身后', '身前', '耳畔', '耳边', '指尖', '掌心', '脸颊', '眉眼', '眉头', '嘴角', '唇角', '眼角', '眼底', '眼中', '眼里',
  '心里', '心中', '心想', '心头', '心底', '脑海', '手里', '手中', '脚下', '脚边', '桌上', '桌边', '窗外', '窗边', '门外', '门内', '墙角', '角落',
  '上方', '下方', '前方', '后方', '左侧', '右侧', '附近', '顺便', '顺手', '顺势', '趁机', '故意', '刻意', '偏偏', '刚好', '正好', '恰好',
  '依然', '依旧', '仍然', '已经', '曾经', '一直', '一向', '从来', '从未', '必须', '务必', '应该', '应当', '可能', '紧张', '慌张', '惊讶', '诧异', '疑惑', '困惑', '无奈',
  '众人', '大家', '旁人', '路人', '某人', '有人', '无人', '人人', '双方', '彼此', '各自', '另外', '此外',
]);
/** Preceding modifiers/instruments typical of nouns or adjectives ("用余光", "眼角余光", "一丝白皙") rather than a named person. */
const MODIFIED_BEFORE = /(?:[的用着了]|眼角|一丝|一抹|几分|一片|显得|露出|泛起|透着|带着|借着?|顺着?|略显|稍显|十分|极为|颇为|细腻|微红)$/;

/** Whether a card's top-level name looks like a work title rather than a character name. */
export const looksLikeTitle = (name: string): boolean => !name || name.length > 14 || /[！!？?～~：《》「」『』【】\n]/.test(name);

/** "That soldier", "the one maid": a word that keeps being pointed at names a kind of person rather than a person. */
function generic(text: string, word: string): boolean {
  // A full name is mostly used to introduce somebody: "the quiet John Smith".
  const signs = word.length > 2 ? /[个名位这那该此其各每另些]/ : /[的个名位这那该此其各每另些]/;
  let [all, pointed] = [0, 0];
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) { all += 1; if (signs.test(text[at - 1] ?? '')) pointed += 1; }
  return all >= 4 && pointed / all >= 0.2;
}
function modifiedOften(text: string, word: string): boolean {
  let [all, mod] = [0, 0];
  for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) {
    all += 1;
    if (MODIFIED_BEFORE.test(text.slice(Math.max(0, at - 3), at))) mod += 1;
  }
  return all >= 3 && mod / all >= 0.35;
}
const count = (text: string, word: string): number => { let found = 0; for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + word.length)) found += 1; return found; };
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const plain = (name: string) => name.replace(/\s+/g, ' ').trim();
const bare = (name: string) => name.replace(/[（(][^）)]*[）)]$/, '').trim();
const named = (name: string): boolean => name.length > 0 && name.length <= 16 && !NOBODY.test(name) && !/[。，、！？!?：:；;“”「」『』<>{}|｜/\\]/.test(name) && /\p{L}/u.test(name);

/** Names a plain novel gives away: a surname at the start of a sentence, again and again followed by what people do. */
function fromNovel(text: string): string[] {
  const starts = new RegExp(`(?:^|[。！？!?…\\n」』”’，、；：])\\s*((?:[${SURNAME}])[\\p{Script=Han}]{1,2})`, 'gu');
  const seen = new Map<string, number>();
  for (const [, three] of text.matchAll(starts)) for (const name of new Set([three!, three!.slice(0, 2)])) seen.set(name, (seen.get(name) ?? 0) + 1);
  const out: string[] = [];
  for (const [name, times] of [...seen].sort((a, b) => b[0].length - a[0].length || b[1] - a[1])) {
    if (times < 3 || out.some((other) => other.startsWith(name))) continue;
    if (NOT_A_NAME.has(name) || (name.length === 2 && FUNCTION_END.test(name)) || modifiedOften(text, name)) continue;
    const all = count(text, name);
    const verbMatches = [...text.matchAll(new RegExp(`${escape(name)}(?:${VERB_ACTS})`, 'gu'))];
    // A real character performs active verbs as a subject, never just "adjective + 的 + body part".
    if (all < 5 || verbMatches.length < 2 || verbMatches.length / all < 0.12 || (name.length === 3 && all < count(text, name.slice(0, 2)) * 0.7)) continue;
    out.push(name);
  }
  return out;
}

export function peopleOf({ turns, user, char, told = [], hints = [] }: PeopleRequest): People {
  const text = turns.map((turn) => turn.text).join('\n');
  const heard = new Map<string, number>();
  for (const turn of turns) for (const name of new Set(turn.speakers.map(plain))) if (named(name)) heard.set(name, (heard.get(name) ?? 0) + 1);
  // "The voice behind the door" speaks now and then without being anyone's name.
  const speakers = [...heard].filter(([name, times]) => times >= (/的|着|里|上$|声$/.test(name) && name.length > 3 ? 4 : turns.length < 6 ? 1 : 2)).map(([name]) => name);
  const filed = [...new Set([...told].map(plain))].filter((name) => named(name) && name.length > 1);
  const acting = (name: string, all = count(text, name), share = 0.08, ways = 2): boolean => { if (all < 2) return false; const acts = [...text.matchAll(new RegExp(`${escape(name)}${ACTS}`, 'gu'))].map((match) => match[0]); return acts.length / all >= share && new Set(acts).size >= ways; };
  /** The card's full name for somebody the text calls by half of it. */
  const extending = (name: string): boolean => speakers.some((short) => name.length > short.length && (name.endsWith(short) || name.startsWith(short)));
  const card = [...new Set([char, ...hints].map(plain))].filter((name) => named(name) && name.length > 1 && text.includes(name) && !(KIND.exec(name)?.index === 0) && (heard.has(name) || acting(name, count(text, name), 0.08, extending(name) ? 1 : 2)));
  const quiet = turns.filter((turn) => turn.speakers.length).length < turns.length * 0.3;
  const known = new Set([...(user && !NOBODY.test(user) ? [user] : []), ...[...speakers, ...filed, ...card, ...(quiet ? fromNovel(text) : [])].filter((name) => name === user || !generic(text, name))]);
  // Labels tend to give full names while the sentences around them use half of one.
  for (const full of [...known]) {
    const letters = bare(full);
    if (KIND.test(letters)) continue;
    const cuts = /[·・\s]/.test(letters) ? letters.split(/[·・\s]+/) : /^\p{Script=Han}{3,}$/u.test(letters) ? Array.from({ length: letters.length - 2 }, (_item, index) => [letters.slice(index + 1), letters.slice(0, letters.length - 1 - index)]).flat() : [];
    for (const half of cuts) {
      if (half.length < 2 || half === letters || known.has(half)) continue;
      const alone = count(text, half) - count(text, letters) * count(letters, half);
      // In the same name spelled another way, one and the same character always stands before the half.
      if (alone >= 5 && !KIND.test(half) && !generic(text, half) && acting(half, alone, 0.04) && new Set([...text.matchAll(new RegExp(`(.|\\n)${escape(half)}`, 'gu'))].map((match) => match[1]).filter((sign) => !letters.includes(sign!))).size > 2) known.add(half);
    }
  }

  // A short name belongs to the one full name it begins or ends.
  const forms = new Map<string, string>();
  for (const short of known) {
    if (short === user) continue;
    if (bare(short) !== short && known.has(bare(short))) { forms.set(short, bare(short)); continue; }
    const full = [...new Set([...known].filter((name) => name !== short && bare(name).length > short.length && (bare(name).startsWith(short) || bare(name).endsWith(short))).map(bare))];
    const longest = full.filter((name) => !full.some((other) => other !== name && (other.startsWith(name) || other.endsWith(name))));
    if (longest.length === 1 && known.has(longest[0]!)) forms.set(short, longest[0]!);
  }
  const top = (name: string): string => { let at = name; for (let step = 0; forms.has(at) && step < 6; step += 1) at = forms.get(at)!; return at; };
  for (const short of [...forms.keys()]) forms.set(short, top(short));
  const weight = (name: string) => count(text, name);
  const names = [...known].filter((name) => !forms.has(name)).map((name) => ({ name, uses: weight(name) + [...forms].filter(([, full]) => full === name).reduce((sum, [short]) => sum + weight(short), 0) })).filter((item) => item.uses > 0 || item.name === user || filed.includes(item.name));
  return { names: names.sort((a, b) => Number(b.name === user) - Number(a.name === user) || b.uses - a.uses).map((item) => item.name), forms };
}

/** Whether a name of a single character is meant as one here rather than being part of another word. */
export const standsAlone = (text: string, at: number, size: number): boolean => size > 1 || !/\p{Script=Han}/u.test(text[at] ?? '') || FOLLOWS.test(text.slice(at + size, at + size + 1));

/** Everyone a text speaks of, by full name, in the order they come up. */
export function whoIn(text: string, people: People): string[] {
  const taken = new Uint8Array(text.length);
  const found = new Map<string, number>();
  const all = [...people.names.map((name) => [name, name] as const), ...people.forms].sort((a, b) => b[0].length - a[0].length);
  for (const [form, name] of all) for (let at = text.indexOf(form); at >= 0; at = text.indexOf(form, at + form.length)) {
    if (taken[at] || !standsAlone(text, at, form.length)) continue;
    taken.fill(1, at, at + form.length);
    found.set(name, Math.min(found.get(name) ?? Infinity, at));
  }
  return [...found].sort((a, b) => a[1] - b[1]).map(([name]) => name);
}
