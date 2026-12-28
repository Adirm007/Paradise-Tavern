/** The hour a story speaks of, read out of whatever words it uses, so that a phone in it can tell the time. */
export interface Hour { /** What is left of the words once the hour is taken out: a date, a weekday, 「第三天」. */ day: string; /** Minutes since midnight. */ minute: number | null }

const DAY = 1440;
const DIGITS: Record<string, number> = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
/** Up to 59, written with figures or in characters. */
function count(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const [tens, ones] = text.includes('十') ? text.split('十') : ['', text];
  return (text.includes('十') ? (tens ? DIGITS[tens] ?? 0 : 1) * 10 : 0) + (ones ? DIGITS[ones.replace(/^[零〇]/, '')] ?? 0 : 0);
}

/** Longer words first: 「夜」 is in half of them. */
const PARTS: [RegExp, number][] = [
  [/午夜|子夜|零点|midnight/i, 0], [/凌晨|后半夜/, 180], [/拂晓|破晓|黎明|天[刚蒙]*亮|dawn/i, 330], [/清晨|清早|早晨|大早|晨间|早间|early morning/i, 420], [/早上|早饭/, 450], [/上午|(?<!good )morning/i, 600], [/正午|中午|晌午|noon\b/i, 720], [/午后|下午|afternoon/i, 900],
  [/傍晚|黄昏|日落|日暮|薄暮|dusk|sunset/i, 1080], [/深夜|半夜|夜深|夜半|late (?:at )?night/i, 1410], [/晚上|夜晚|入夜|夜里|夜间|当晚|今晚|evening|tonight/i, 1230], [/早(?=$|[\s，,·.)）])/, 450], [/[晚夜](?=$|[\s，,·.)）])|\bnight\b/i, 1230],
];
const WATCHES = '子丑寅卯辰巳午未申酉戌亥';
const LATE = /下午|午后|傍晚|黄昏|晚上|夜晚|入夜|夜里|今晚|当晚|深夜|半夜|晚|夜|p\.?m/i;
const NOON = /中午|正午|晌午/;

/** An hour that says no more than 「八点」 is in the half of the day the words beside it are in. */
function half(hour: number, near: string, whole: string): number {
  if (hour === 12) return /午夜|半夜|子夜|深夜|a\.?m/i.test(near) || (LATE.test(near) && !/下午|午后|p\.?m/i.test(near)) ? 0 : 12;
  if (hour > 12) return hour % 24;
  if (LATE.test(near) || (NOON.test(near) && hour < 4)) return hour < 5 && /深夜|半夜|夜里/.test(near) ? hour : hour + 12;
  return LATE.test(whole) && !/早|晨|凌|上午/.test(whole) && hour >= 5 ? hour + 12 : hour;
}

const CLOCK = /(上午|下午|早上|早晨|清晨|凌晨|中午|正午|午后|傍晚|晚上|夜里|深夜|半夜|晚|夜)?\s*(\d{1,2})\s*[:：]\s*([0-5]\d)(?:\s*[:：]\s*[0-5]\d)?\s*([ap]\.?m\.?)?/i;
const SPOKEN = /(上午|下午|早上|早晨|清晨|凌晨|中午|正午|午后|傍晚|晚上|夜里|深夜|半夜|晚|夜)?\s*(\d{1,2}|[一二两三四五六七八九]?十[一二三四五六七八九]?|[零一二两三四五六七八九])\s*[点點]\s*(?:(半)|([一三])刻|(?:过|零)?\s*(\d{1,2}|[一二三四五]?十[一二三四五六七八九]?|[零〇]?[一二三四五六七八九])\s*分?|整|钟)?(?=$|[\s，,。.·・;；/|)）\]】]|左右|前后|许|多|过|之?[前后]|的)/;
const WATCH = new RegExp(`([${WATCHES}])时(?:([初正末])|([一二三四])刻)?`);

/** Never fails: words without an hour in them are all day. */
export function readHour(text: string): Hour {
  const source = text.replace(/\s+/g, ' ').trim();
  const cut = (match: RegExpExecArray, minute: number): Hour => ({ day: (source.slice(0, match.index) + source.slice(match.index + match[0].length)).replace(/[（(]\s*[)）]/g, '').replace(/\s*[·・,，、|/]\s*(?=$|[·・,，、|/])/g, '').replace(/^[\s·・,，、|/\-—约]+|[\s·・,，、|/\-—约]+$/g, ''), minute: ((minute % DAY) + DAY) % DAY });
  const clock = CLOCK.exec(source);
  if (clock && Number(clock[2]) <= 24) return cut(clock, half(Number(clock[2]) % 24, `${clock[1] ?? ''}${clock[4] ?? ''}`, clock[1] || clock[4] ? '' : Number(clock[2]) < 12 && clock[2]!.length < 2 ? source : '') * 60 + Number(clock[3]));
  const spoken = SPOKEN.exec(source);
  if (spoken && count(spoken[2]!) <= 24) return cut(spoken, half(count(spoken[2]!) % 24, spoken[1] ?? '', source) * 60 + (spoken[3] ? 30 : spoken[4] ? count(spoken[4]) * 15 : spoken[5] ? count(spoken[5]) : 0));
  const watch = WATCH.exec(source);
  if (watch) return cut(watch, WATCHES.indexOf(watch[1]!) * 120 - 60 + (watch[2] === '正' ? 60 : watch[2] === '末' ? 105 : watch[3] ? count(watch[3]) * 15 : 0));
  for (const [find, minute] of PARTS) { const match = find.exec(source); if (match) return cut(match, minute); }
  return { day: source, minute: null };
}

/** `21:14`, the way a phone writes it. */
export const clockText = (minute: number): string => { const at = ((Math.round(minute) % DAY) + DAY) % DAY; return `${String(Math.floor(at / 60)).padStart(2, '0')}:${String(at % 60).padStart(2, '0')}`; };
export const clockOf = (text: string): number | null => { const match = /^(\d{1,2}):(\d{2})$/.exec(text); return match ? Number(match[1]) * 60 + Number(match[2]) : null; };

/** How much of the story's own time lies between two of its hours, in minutes. Another date counts as at least a day; `null` when nobody can tell. */
export function between(from: Hour, to: Hour): number | null {
  const moved = Boolean(from.day && to.day && from.day !== to.day);
  if (from.minute === null || to.minute === null) return moved ? DAY : null;
  return moved ? DAY : (to.minute - from.minute + DAY) % DAY;
}
