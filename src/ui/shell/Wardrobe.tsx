/** Works out what to wear right now and puts it on the document. */
import { useEffect, useLayoutEffect, useMemo } from 'react';
import { desk, kitKey, storyKitKey, useDesk } from '../store/desk';
import { wearFonts } from '../theme/fonts';
import { dressFor, hostVars, varsCss, type Dress } from '../theme/model';
import { PRESETS } from '../theme/presets';

const sheet = (id: string): HTMLStyleElement => { const found = document.getElementById(id); if (found instanceof HTMLStyleElement) return found; const made = document.createElement('style'); made.id = id; document.head.append(made); return made; };

export function useDress(): Dress {
  const route = useDesk((state) => state.route);
  const card = useDesk((state) => state.story?.card);
  const packs = useDesk((state) => state.library?.packs);
  const prefs = useDesk((state) => state.library?.prefs);
  const themes = useDesk((state) => state.library?.themes);
  const fitting = useDesk((state) => state.trial?.theme ?? state.fitting);
  const safe = useDesk((state) => state.safe);
  const covers = useDesk((state) => state.covers);
  const kits = useDesk((state) => state.kits);
  // The hall keeps the house style; a card's own dress goes on once the player is with that card.
  const near = route.at === 'pack' || route.at === 'start' ? packs?.find((item) => item.id === route.id) : route.at === 'library' || route.at === 'intake' || route.at === 'import' ? null : card;
  const key = near ? kitKey(near.id, ('version' in route && route.version) || near.version) : '';
  const binding = useDesk((state) => near && near === state.story?.card ? storyKitKey(state.story) : key);
  return useMemo(() => {
    if (safe) return { ...dressFor(null, null, null), css: '', cardCss: '' };
    const own = near ? prefs?.[`ui.theme:${near.id}`] : undefined;
    const theme = fitting ?? desk.findTheme(typeof own === 'string' ? own : typeof prefs?.['ui.theme'] === 'string' ? prefs['ui.theme'] as string : 'auto');
    const dress = dressFor(theme, near ? kits[binding]?.look ?? null : null, near ? covers[key]?.palette ?? null : null);
    const size = Number(prefs?.['ui.size']);
    return size >= 12 && size <= 30 ? { ...dress, vars: { ...dress.vars, '--pt-size': `${size}px` } } : dress;
  }, [safe, fitting, near?.id, key, prefs, themes, covers[key], kits[binding]]);
}

export function Wardrobe({ dress }: { dress: Dress }) {
  const card = useDesk((state) => state.story?.card?.id ?? '');
  const covers = useDesk((state) => state.covers);
  useLayoutEffect(() => {
    const root = document.documentElement;
    Object.assign(root.dataset, { look: dress.base, tone: dress.tone, dialogue: dress.dialogue, card });
    root.style.colorScheme = dress.tone;
    sheet('pt-vars').textContent = `:root {\n${varsCss(dress.vars)}\n${varsCss(hostVars(dress.vars))}\n}`;
    sheet('pt-card-css').textContent = dress.cardCss;
    // Always last, so what the player writes has the final word.
    const own = sheet('pt-user-css');
    own.textContent = dress.css;
    if (own !== document.head.lastElementChild) document.head.append(own);
    desk.dress = dress;
    desk.host.style(desk.theme());
  }, [dress, card]);
  useEffect(() => { if (!Object.keys(covers).length) return; desk.host.style(desk.theme()); desk.host.faces(desk.avatars(desk.get().story?.card ?? null)); }, [covers]);
  useEffect(() => { void wearFonts(desk.media, { ...PRESETS[dress.base].vars, ...dress.vars }, dress.fonts, (name) => desk.toast('warning', `字体「${name}」没有载入，先用系统字体代替`)); }, [dress.base, dress.vars, dress.fonts]);
  return null;
}
