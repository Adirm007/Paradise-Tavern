/** The short lines the panel hands to a conversation. They name a piece of work and carry nothing of the story; the courier will not carry anything else. */
export type Errand = 'turn' | 'task' | 'relay' | 'digest' | 'compile' | 'aide';

export const turnPhrase = (turnNo: number, token: string): string => `继续 T${turnNo} · ${token}`;
export const taskPhrase = (id: number): string => `推演 #${id}`;
export const relayPhrase = (ticket: string): string => `续接 ${ticket}`;
export const digestPhrase = (story: string): string => `整理旧档 ${story}`;
/** Same courier route for every stage. Review commands only carry a job identity. */
export type CompileIntent = 'repair' | 'review' | 'diff' | 'resume' | 'install';
const COMPILE_LABEL = { repair: '补编译', review: '首编审读', diff: '差异复核', resume: '断点续审', install: '已有产物' } as const;
export function compilePhrase(target: string, intent: CompileIntent = 'repair'): string {
  return `${COMPILE_LABEL[intent]} ${target}`;
}
/** Calls the agent a plugin keeps for itself. The number is a new one for every order, so no two of these lines are alike. */
export const orderOf = (story: string, serial: number): string => `${story}#${serial}`;
export const aidePhrase = (mod: string, order: string): string => `后台 ${mod} · ${order}`;

/** Where the phrase turns up inside whatever the player typed around it. */
export const TOKEN = /\bTK-[0-9A-F]{8}\b/i;
export const RELAY = /\bRLY-[0-9A-F]{6}\b/i;
export const TASK = /^\s*推演\s*#?(\d+)/;
export const OLD_SAVE = /^\s*整理旧档(?:\s+(s_[\w-]+))?/;
/** Capture group 1 remains the entire legacy target, including spaces in local paths. */
export const COMPILE = /^\s*(?:补编译\s+|(?:首编审读|差异复核|断点续审|已有产物)[ \t]+(?=job:[\w-]+[ \t]*$))(\S.*)$/m;
export function compileOf(line: string): { target: string; intent: CompileIntent } | null {
  const found = COMPILE.exec(line);
  if (!found) return null;
  const intent = (Object.keys(COMPILE_LABEL) as CompileIntent[]).find(k => found[0].trimStart().startsWith(COMPILE_LABEL[k]));
  return intent ? { target: found[1]!.trimEnd(), intent } : null;
}
export const AIDE = /^\s*后台 ([a-z][\w-]{0,23}) · ([\p{L}\p{N}_-]{1,80})#(\d+)(?!\S)/u;

const WHOLE: [Errand, RegExp][] = [
  ['turn', /^继续 T\d+ · (TK-[0-9A-F]{8})$/], ['task', /^推演 #(\d+)$/], ['relay', /^续接 (RLY-[0-9A-F]{6})$/], ['digest', /^整理旧档 ([\p{L}\p{N}_-]{1,80})$/u], ['compile', /^补编译 ([^\u0000-\u001f\u007f]+)$/],
  ['compile', /^(?:首编审读|差异复核|断点续审|已有产物) (job:[\w-]+)$/],
  ['aide', /^后台 ([a-z][\w-]{0,23} · [\p{L}\p{N}_-]{1,80}#\d+)$/u],
];
/** What a line asks for, when it is one of ours from the first character to the last. */
export function errandOf(line: string): { errand: Errand; key: string } | null {
  for (const [errand, shape] of WHOLE) { const found = shape.exec(line); if (found) return { errand, key: found[1]! }; }
  return null;
}
/** Whose agent a line calls, and for which order. */
export function aideOf(line: string): { mod: string; story: string; serial: number } | null { const found = AIDE.exec(line); return found ? { mod: found[1]!, story: found[2]!, serial: Number(found[3]) } : null; }
/** `s_abc#12`: a story, and the order it is about. Without a number it is just the story. */
export function readOrder(text: string): { story: string; serial: number } { const [, story = '', serial] = /^\s*([^#\s]*)(?:#(\d+))?\s*$/.exec(text) ?? []; return { story, serial: Number(serial ?? 0) }; }
