/** Library text a card's frames load into their own realm. Icon fonts travel as bytes: the panel's host turns away any address a page makes for itself. */
import faCss from '@fortawesome/fontawesome-free/css/all.min.css?raw';
import brands from '@fortawesome/fontawesome-free/webfonts/fa-brands-400.woff2?inline';
import regular from '@fortawesome/fontawesome-free/webfonts/fa-regular-400.woff2?inline';
import legacy from '@fortawesome/fontawesome-free/webfonts/fa-v4compatibility.woff2?inline';
import solid from '@fortawesome/fontawesome-free/webfonts/fa-solid-900.woff2?inline';
import jquery from 'jquery/dist/jquery.min.js?raw';
import jqueryUi from 'jquery-ui/dist/jquery-ui.min.js?raw';
import jqueryUiCss from 'jquery-ui/dist/themes/base/jquery-ui.min.css?raw';
import touch from 'jquery-ui-touch-punch/jquery.ui.touch-punch.min.js?raw';
import vueRouter from 'vue-router/dist/vue-router.global.prod.js?raw';
import vue from 'vue/dist/vue.global.prod.js?raw';
import type { IconFace, PageLibs } from '../../page/port';

const bytes = (data: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(data.slice(data.indexOf(',') + 1)), (char) => char.charCodeAt(0));
const FACE = /@font-face\{([^}]*)\}/g;
/** Every family name the library answers to, and the one before it that most cards were written with. */
function faces(): IconFace[] {
  const data: Record<string, Uint8Array<ArrayBuffer>> = { 'brands-400': bytes(brands), 'regular-400': bytes(regular), 'solid-900': bytes(solid), v4compatibility: bytes(legacy) };
  const own = [...faCss.matchAll(FACE)].flatMap(([, rule]): IconFace[] => { const file = /fa-([\w-]+)\.woff2/.exec(rule!)?.[1] ?? ''; return data[file] ? [{ family: /font-family:"([^"]+)"/.exec(rule!)![1]!, weight: /font-weight:(\d+)/.exec(rule!)?.[1] ?? '400', range: /unicode-range:([^;}]+)/.exec(rule!)?.[1] ?? '', file, data: data[file] }] : []; });
  return [...own, ...own.filter((face) => face.family.startsWith('Font Awesome 7')).map((face) => ({ ...face, family: face.family.replace('7', '6') }))];
}

let made: PageLibs | null = null;
export function pageLibs(): PageLibs {
  if (made) return made;
  return made = { jquery, jqueryUi, jqueryUiCss, touch, vue, vueRouter, faCss: faCss.replace(FACE, ''), icons: faces() };
}
