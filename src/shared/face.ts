/** Stand-in faces, drawn the same on the panel and on a card's own page. */

/** A steady colour for a name without a portrait. */
export const hueOf = (name: string): number => { let hash = 7; for (const char of name) hash = (hash * 33 + char.codePointAt(0)!) >>> 0; return hash % 360; };

/** For someone without a picture: the first letter of the name on a colour that stays theirs. */
export function monogram(name: string): string {
  const hue = hueOf(name);
  const letter = ([...name.replace(/^[「『【（(\s]+/, '')][0] ?? '？').replace(/[<>&"]/g, '？');
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 120"><defs><linearGradient id="g" x2=".7" y2="1"><stop stop-color="hsl(${hue} 34% 46%)"/><stop offset="1" stop-color="hsl(${hue} 42% 21%)"/></linearGradient></defs><rect width="120" height="120" fill="url(#g)"/><text x="60" y="80" text-anchor="middle" font-size="58" font-family="'Noto Serif SC','Songti SC','SimSun',serif" font-weight="700" fill="#fff8ea">${letter}</text></svg>`)}`;
}

/** Whose picture hangs where. `people` holds the ones the player used to be in this story, by the id they are kept under. */
export interface Faces { user: string; char: string; people: Record<string, string> }
