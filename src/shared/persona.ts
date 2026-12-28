/** The people a player plays as: kept on the shelf, put on in one tap, each with a face of their own. */
export interface Persona { id: string; name: string; /** Tells apart two of the same name; nobody but the player sees it. */ note: string; text: string; /** Asset id of the picture, or empty. */ face: string }

type Dict = Record<string, any>;
export const newPersona = (patch: Partial<Persona> = {}): Persona => ({ id: `me-${Math.random().toString(36).slice(2, 10)}`, name: '', note: '', text: '', face: '', ...patch });

export interface PersonaImport { people: { name: string; note: string; text: string; /** File name of the picture, when the source names one. */ picture: string; /** The picture itself, when it travels inside. */ image?: string }[]; /** Which of them was the usual one. */ usual: number; notes: string[] }

/** Reads a persona backup from a single-reply host, its whole settings file, or our own export. */
export function readPersonas(text: string): PersonaImport {
  let raw: Dict;
  try { raw = JSON.parse(text.replace(/^\uFEFF/, '')) as Dict; } catch { throw new Error('这份 JSON 没有读通，可能不完整'); }
  const clean = (value: unknown, size: number) => String(value ?? '').trim().slice(0, size);
  if (raw?.spec === 'paradise-people' && Array.isArray(raw.people)) return { people: (raw.people as Dict[]).map((item) => ({ name: clean(item.name, 80), note: clean(item.note, 200), text: clean(item.text, 20_000), picture: clean(item.picture, 200), ...(/^data:image\/[\w.+-]+;base64,/.test(String(item.image ?? '')) ? { image: String(item.image) } : {}) })).filter((item) => item.name), usual: Number(raw.usual ?? -1), notes: [] };
  const from = raw?.personas && typeof raw.personas === 'object' ? raw : raw?.power_user as Dict | undefined;
  if (!from?.personas || typeof from.personas !== 'object') throw new Error('这份文件里没有认得出的用户角色');
  const told = (from.persona_descriptions ?? {}) as Dict;
  const names = Object.keys(from.personas as Dict);
  const people = names.map((picture) => { const more = typeof told[picture] === 'string' ? { description: told[picture] } : (told[picture] ?? {}) as Dict; return { name: clean((from.personas as Dict)[picture], 80), note: clean(more.title, 200), text: clean(more.description, 20_000), picture }; }).filter((item) => item.name);
  if (!people.length) throw new Error('这份文件里没有用户角色');
  const books = names.filter((name) => (told[name] as Dict | undefined)?.lorebook).length;
  return { people, usual: people.findIndex((item) => item.picture === from.default_persona), notes: books ? [`${books} 个角色在原处各绑着一本世界书，这份备份里只有书名，没有内容`] : [] };
}

/** Everyone in one file, pictures inside, for another machine or for safe keeping. */
export const personasFile = (people: { name: string; note: string; text: string; image?: string }[], usual: number): string => JSON.stringify({ spec: 'paradise-people', people, usual }, null, 1);
/** `阿岚.png` is a picture of 阿岚; a host's own numbered files say nothing. */
export const nameOfPicture = (file: string): string => { const name = file.replace(/\.[^.]+$/, '').trim(); return /^[\d_-]+$|^(?:user-default|user|avatar|image|img|photo|picture|download|dsc|pxl)[\s_\-()\d]*$/i.test(name) ? '' : name.slice(0, 80); };
