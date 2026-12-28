/** Gives the lines of a scene the pictures and sounds the card's library has for them, wherever a line only names one or gives an address that opens nowhere by itself. */
import { hasPlace, isMood, kindOf, type ArtAsk, type ArtUse } from '../shared/art';
import type { ArtFound, ArtStore } from './art';
import { roleNamed } from './cues';
import type { LoadedPack } from './packs';
import type { Block } from './prose';

/** What a direction is asked for as. A word like 表情 may mean a sticker or the look on somebody's face; whoever has the name decides. */
const USES: [RegExp, ArtUse][] = [[/^(?:sprite|portrait|立绘|差分)$/i, 'figure'], [/^表情$/, 'sticker'], [/^头像$/, 'face'], [/^(?:bgm|bgs|背景音乐|音乐|配乐|歌曲?|环境音|music|se|sfx|音效|voice|语音|audio|sound)$/i, 'sound']];
const useFor = (kind: string): ArtUse => USES.find(([pattern]) => pattern.test(kind))?.[1] ?? 'picture';

/** What stands in a block for something found: the likeliest address first, the others to fall back on. A guess is asked about again once it has been tried. */
const placed = ({ src: [first, ...more], who, guessed }: ArtFound, ask: ArtAsk, role: NonNullable<Block['role']>): Partial<Block> => ({ src: first!, role, ...(role === 'figure' && (who || ask.who) ? { who: who || ask.who! } : {}), ...(more.length ? { more } : {}), ...(guessed ? { ask } : {}), ...(kindOf(first!) === 'video' ? { film: true } : {}) });

function roleOf(kind: string, said: Block['role'], found: ArtFound): NonNullable<Block['role']> {
  if (found.use === 'sticker' || (kind === '表情' && !found.who)) return 'sticker';
  // What was called a picture is shown where it stands, whoever is on it.
  return said ?? roleNamed(kind) ?? (found.use === 'sound' ? 'sound' : 'picture');
}
/** Shown as something else for want of a better word. 表情 with the name of a look stays the look on a face. */
const mayStick = ({ role, kind, text }: Block): boolean => role === 'picture' || (role === 'figure' && kind === '表情' && !isMood(text));
const says = (block: Block | undefined): string => (block?.t === 'say' || block?.t === 'think' ? block.who ?? '' : '');

export function illustrated(art: ArtStore, pack: LoadedPack | null, blocks: Block[]): Block[] {
  let speaker = '';
  return blocks.map((block, index): Block => {
    /** Whose a look without a name is: of whoever has the line beside it, else of the last one who spoke. */
    const look = (name: string): { who?: string } => { const who = isMood(name) ? says(blocks[index - 1]) || says(blocks[index + 1]) || speaker : ''; return who ? { who } : {}; };
    if (block.t === 'say' || block.t === 'think') {
      speaker = block.who ?? '';
      const { face } = block;
      if (!face || hasPlace(face)) return block;
      const { face: _bare, ...line } = block;
      const found = pack && art.ready(pack) && art.find(pack, { name: face, use: 'figure' });
      return found ? { ...line, face: found.src[0]! } : line;
    }
    if (block.t !== 'media' || block.kind === 'gift') return block;
    if (block.src && hasPlace(block.src)) {
      if (mayStick(block) && pack && art.ready(pack) && art.index(pack).at(block.src)?.use === 'sticker') return { ...block, role: 'sticker' };
      return block.role === 'figure' && !block.who ? { ...block, ...look(block.text) } : block;
    }
    const { src: path, role: said, ...line } = block;
    const kind = block.kind ?? '';
    const use = said === 'music' || said === 'sound' ? 'sound' : said === 'figure' ? 'figure' : useFor(kind);
    if (!pack || !art.ready(pack)) return line;
    const asks = [path, block.text].flatMap((name): ArtAsk[] => (name ? [{ name, use, ...(use === 'sticker' && speaker ? { who: speaker } : use === 'figure' ? look(name) : {}) }] : []));
    let guess: Partial<Block> | null = null;
    for (const ask of asks) {
      const found = art.find(pack, ask);
      if (!found) continue;
      const own = placed(found, ask, roleOf(kind, said, found));
      if (!found.guessed) return { ...line, ...own };
      guess ??= own;
    }
    if (guess) return { ...line, ...guess };
    if (asks[0]) art.want(pack, asks[0]);
    return line;
  });
}
