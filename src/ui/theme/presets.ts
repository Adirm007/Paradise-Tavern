/** Six complete dresses. A theme of the player's own starts from one of them and changes what it likes. */
import { LOOKS, type LookId } from '../../shared/looks';
import { ornaments } from './ornaments';

export interface Preset { id: LookId; name: string; line: string; tone: 'dark' | 'light'; vars: Record<string, string>; swatch: string[] }

const SERIF = '"Paradise Serif", "Source Han Serif SC", "Noto Serif SC", "Songti SC", STSong, SimSun, serif';
const SANS = '"Microsoft YaHei UI", "PingFang SC", "HarmonyOS Sans SC", "Noto Sans SC", "Segoe UI", system-ui, sans-serif';

const shared = {
  '--pt-accent-text': 'var(--pt-accent)', '--pt-font-ui': SANS, '--pt-size': '17px', '--pt-leading': '1.95', '--pt-measure': '760px', '--pt-tracking': '.02em', '--pt-blur': '14px', '--pt-speed': '1', '--pt-ease': 'cubic-bezier(.2,.8,.2,1)', '--pt-type': '26', '--pt-label-weight': '400', '--pt-scroll-width': '9px', '--pt-portrait': '52px', '--pt-frame-width': '40px',
};
const preset = (id: LookId, tone: 'dark' | 'light', swatch: string[], vars: Record<string, string>): Preset => ({ id, name: LOOKS[id].name, line: LOOKS[id].line, tone, swatch, vars: { ...shared, ...ornaments(id), ...Object.fromEntries(Object.entries(vars).map(([key, value]) => [`--pt-${key}`, value])) } });

export const PRESETS: Record<LookId, Preset> = {
  library: preset('library', 'dark', ['#0b1222', '#1c2946', '#d8a657', '#f2e6cb'], {
    bg: '#090e1b', 'bg-2': '#16213c', surface: 'rgba(15, 22, 40, .9)', 'surface-2': 'rgba(6, 10, 21, .62)', raised: 'rgba(39, 53, 86, .82)', ink: '#f1e8d4', 'ink-2': '#bdb6a5', 'ink-3': '#9398ae',
    accent: '#d8a657', 'accent-ink': '#20160a', 'accent-2': '#7fa6c9', line: 'rgba(216, 166, 87, .42)', 'line-2': 'rgba(216, 190, 140, .16)', glow: 'rgba(255, 196, 104, .5)', good: '#86c99f', warn: '#e9b95f', bad: '#e67a6f',
    narr: '#e4dac5', say: '#ffe7b8', think: '#a8c1e6', scene: '#d8a657', user: '#9fd2d6',
    'font-display': `"Paradise Cinzel", "Paradise Serif Bold", ${SERIF}`, 'font-label': `"Paradise Cinzel", "Paradise Serif Bold", ${SERIF}`, 'font-body': SERIF, 'font-num': '"Paradise Cinzel", Georgia, serif', radius: '6px', 'radius-s': '3px',
    'btn-clip': 'polygon(10px 0, calc(100% - 10px) 0, 100% 10px, 100% calc(100% - 10px), calc(100% - 10px) 100%, 10px 100%, 0 calc(100% - 10px), 0 10px)', 'plate-clip': 'polygon(12px 0, calc(100% - 12px) 0, 100% 50%, calc(100% - 12px) 100%, 12px 100%, 0 50%)', 'card-clip': 'none',
    'frame-paint': 'linear-gradient(150deg, #f6d99a, #a87936 26%, #edc981 48%, #8a5f28 72%, #e2b667)', 'texture-mix': 'soft-light', 'texture-opacity': '.34', shadow: '0 24px 60px -18px rgba(0, 0, 0, .75), 0 2px 0 rgba(255, 226, 160, .05) inset', inset: 'inset 0 0 60px rgba(255, 190, 96, .05), inset 0 1px 0 rgba(255, 230, 180, .12)',
    'box-bg': 'linear-gradient(180deg, rgba(20, 29, 52, .9), rgba(8, 12, 24, .97))', 'box-ink': '#f4ebd8', 'plate-bg': 'linear-gradient(180deg, #f0cb84, #b3823c)', 'plate-ink': '#231707', bubble: 'linear-gradient(160deg, rgba(42, 56, 90, .78), rgba(20, 28, 50, .78))', 'bubble-user': 'linear-gradient(160deg, rgba(34, 74, 80, .7), rgba(16, 38, 48, .7))', 'choice-bg': 'linear-gradient(90deg, rgba(216, 166, 87, .05), rgba(216, 166, 87, .2) 50%, rgba(216, 166, 87, .05))',
    scroll: 'rgba(216, 166, 87, .55)', 'scroll-track': 'rgba(0, 0, 0, .25)',
  }),
  theatre: preset('theatre', 'dark', ['#0c090b', '#c31f35', '#f3e9d8', '#5a0d18'], {
    bg: '#0b080a', 'bg-2': '#2a0a10', surface: 'rgba(17, 12, 14, .94)', 'surface-2': 'rgba(0, 0, 0, .5)', raised: 'color-mix(in srgb, var(--pt-accent) 24%, rgba(20, 14, 16, .92))', ink: '#f7eee0', 'ink-2': '#cdbfb2', 'ink-3': '#9b8a84',
    accent: '#d6263c', 'accent-text': 'color-mix(in srgb, var(--pt-accent) 62%, var(--pt-ink))', 'accent-ink': '#fff6ea', 'accent-2': '#f3e2bd', line: 'rgba(243, 233, 216, .72)', 'line-2': 'rgba(243, 233, 216, .16)', glow: 'rgba(255, 60, 84, .5)', good: '#8fcf9a', warn: '#f0bd57', bad: '#ff5d6b',
    narr: '#ece1d3', say: '#fff6e6', think: '#e3a9a5', scene: '#f3e2bd', user: '#ff9aa3',
    'font-display': `"Paradise Poster", ${SANS}`, 'font-label': SANS, 'label-weight': '700', 'font-body': SERIF, 'font-num': '"Paradise Rajdhani", "Paradise Poster", sans-serif', radius: '0px', 'radius-s': '0px',
    'btn-clip': 'polygon(9px 0, 100% 0, calc(100% - 9px) 100%, 0 100%)', 'plate-clip': 'polygon(14px 0, 100% 0, calc(100% - 14px) 100%, 0 100%)', 'card-clip': 'polygon(0 0, 100% 0, 100% calc(100% - 18px), calc(100% - 18px) 100%, 0 100%)',
    'frame-paint': 'linear-gradient(180deg, #f7eddc, #d8c7b0)', 'frame-width': '34px', 'texture-mix': 'overlay', 'texture-opacity': '.1', shadow: '10px 12px 0 color-mix(in srgb, var(--pt-accent) 52%, transparent), 0 30px 60px -20px #000', inset: 'inset 0 0 0 1px rgba(255, 255, 255, .03)',
    'box-bg': 'linear-gradient(100deg, rgba(10, 7, 8, .97) 62%, color-mix(in srgb, var(--pt-accent) 48%, #0b080a))', 'box-ink': '#fbf3e6', 'plate-bg': 'var(--pt-accent)', 'plate-ink': '#fff6ea', bubble: 'rgba(28, 19, 22, .92)', 'bubble-user': 'linear-gradient(100deg, color-mix(in srgb, var(--pt-accent) 56%, #0b080a), color-mix(in srgb, var(--pt-accent) 30%, #0b080a))', 'choice-bg': 'linear-gradient(90deg, #f3e9d8, #e2d2ba)',
    scroll: 'var(--pt-accent)', 'scroll-track': 'rgba(243, 233, 216, .1)',
  }),
  greenhouse: preset('greenhouse', 'light', ['#f4eedd', '#c7d6b2', '#4c7a45', '#c9744b'], {
    bg: '#efe9d8', 'bg-2': '#cddcc0', surface: 'rgba(253, 250, 240, .93)', 'surface-2': 'rgba(228, 226, 203, .62)', raised: 'rgba(255, 255, 250, .96)', ink: '#2c3627', 'ink-2': '#4d5843', 'ink-3': '#626a53',
    accent: '#4c7a45', 'accent-text': 'color-mix(in srgb, var(--pt-accent) 70%, var(--pt-ink))', 'accent-ink': '#fbfaf0', 'accent-2': '#c9744b', line: 'rgba(76, 122, 69, .5)', 'line-2': 'rgba(76, 100, 60, .18)', glow: 'rgba(255, 214, 120, .7)', good: '#277443', warn: '#8b5b0f', bad: '#af4031',
    narr: '#39442f', say: '#2f5a34', think: '#855a78', scene: '#9a5330', user: '#2f6d74',
    'font-display': `"Paradise Cormorant", "Paradise Xiaowei", ${SERIF}`, 'font-label': `"Paradise Cormorant", "Paradise Xiaowei", ${SERIF}`, 'font-body': SERIF, 'font-num': '"Paradise Cormorant", Georgia, serif', radius: '18px', 'radius-s': '10px',
    'btn-clip': 'none', 'plate-clip': 'none', 'card-clip': 'none',
    'frame-paint': 'linear-gradient(140deg, #6d9a5c, #3f6b3b 45%, #86a765 80%, #4c7a45)', 'texture-mix': 'multiply', 'texture-opacity': '.32', shadow: '0 22px 46px -22px rgba(63, 82, 40, .55), 0 3px 10px rgba(90, 104, 60, .12)', inset: 'inset 0 1px 0 #fff, inset 0 0 40px rgba(255, 236, 180, .35)',
    'box-bg': 'linear-gradient(180deg, rgba(255, 253, 244, .95), rgba(243, 240, 222, .97))', 'box-ink': '#2c3627', 'plate-bg': 'linear-gradient(180deg, #4f7e44, #3f6b39)', 'plate-ink': '#fdfcf2', bubble: 'linear-gradient(160deg, #fffef6, #f0efdb)', 'bubble-user': 'linear-gradient(160deg, #e2eee6, #cfe2da)', 'choice-bg': 'linear-gradient(180deg, #fffef7, #eef0db)',
    scroll: 'rgba(76, 122, 69, .55)', 'scroll-track': 'rgba(76, 122, 69, .1)',
  }),
  neon: preset('neon', 'dark', ['#060916', '#132347', '#2fe3ff', '#ff3d9a'], {
    bg: '#050812', 'bg-2': '#141a45', surface: 'rgba(8, 14, 32, .86)', 'surface-2': 'rgba(3, 7, 18, .66)', raised: 'rgba(20, 42, 78, .84)', ink: '#e2f6ff', 'ink-2': '#9dbad2', 'ink-3': '#7592b3',
    accent: '#2fe3ff', 'accent-ink': '#04121c', 'accent-2': '#ff3d9a', line: 'rgba(47, 227, 255, .5)', 'line-2': 'rgba(110, 190, 255, .16)', glow: 'rgba(47, 227, 255, .55)', good: '#5df0a8', warn: '#ffc857', bad: '#ff5a7a',
    narr: '#cfe3f2', say: '#a9f3ff', think: '#ff9fd0', scene: '#ffd36b', user: '#c6ff7a',
    'font-display': `"Paradise Rajdhani", "Paradise Poster", ${SANS}`, 'font-label': `"Paradise Rajdhani", ${SANS}`, 'label-weight': '600', 'font-body': SANS, 'font-num': '"Paradise Rajdhani", Consolas, monospace', radius: '2px', 'radius-s': '0px', leading: '1.85',
    'btn-clip': 'polygon(0 0, calc(100% - 12px) 0, 100% 12px, 100% 100%, 12px 100%, 0 calc(100% - 12px))', 'plate-clip': 'polygon(0 0, calc(100% - 14px) 0, 100% 100%, 0 100%)', 'card-clip': 'polygon(0 0, calc(100% - 16px) 0, 100% 16px, 100% 100%, 16px 100%, 0 calc(100% - 16px))',
    'frame-paint': 'linear-gradient(120deg, #2fe3ff, #3d7bff 45%, #ff3d9a)', 'frame-width': '34px', 'texture-mix': 'overlay', 'texture-opacity': '.13', shadow: '0 0 0 1px rgba(47, 227, 255, .06), 0 0 44px -8px rgba(47, 160, 255, .35), 0 30px 60px -20px #000', inset: 'inset 0 0 50px rgba(47, 150, 255, .09)',
    'box-bg': 'linear-gradient(180deg, rgba(9, 18, 42, .88), rgba(4, 8, 22, .96))', 'box-ink': '#e6f8ff', 'plate-bg': 'linear-gradient(90deg, #2fe3ff, #3d8bff)', 'plate-ink': '#03101a', bubble: 'linear-gradient(160deg, rgba(18, 40, 78, .8), rgba(8, 18, 42, .8))', 'bubble-user': 'linear-gradient(160deg, rgba(90, 16, 66, .72), rgba(36, 10, 44, .78))', 'choice-bg': 'linear-gradient(90deg, rgba(47, 227, 255, .22), rgba(255, 61, 154, .12))',
    scroll: '#2fe3ff', 'scroll-track': 'rgba(47, 227, 255, .08)',
  }),
  ink: preset('ink', 'light', ['#efe9db', '#8b9a94', '#1f2220', '#b23a2c'], {
    bg: '#ece5d5', 'bg-2': '#d5d3c6', surface: 'rgba(250, 246, 235, .94)', 'surface-2': 'rgba(222, 215, 198, .55)', raised: 'rgba(255, 252, 243, .97)', ink: '#1f2220', 'ink-2': '#4e524c', 'ink-3': '#646457',
    accent: '#b23a2c', 'accent-text': 'color-mix(in srgb, var(--pt-accent) 82%, var(--pt-ink))', 'accent-ink': '#fdf6ea', 'accent-2': '#48665f', line: 'rgba(31, 34, 32, .55)', 'line-2': 'rgba(31, 34, 32, .16)', glow: 'rgba(178, 58, 44, .32)', good: '#3f6b4c', warn: '#875900', bad: '#ab3427',
    narr: '#2b2e2b', say: '#1f2220', think: '#526476', scene: '#b23a2c', user: '#48665f',
    'font-display': `"Paradise Brush", STXingkai, ${SERIF}`, 'font-label': `"Paradise Serif Bold", ${SERIF}`, 'font-body': SERIF, 'font-num': '"Paradise Cormorant", "Paradise Serif", serif', radius: '3px', 'radius-s': '2px', leading: '2.05',
    'btn-clip': 'polygon(1% 6%, 34% 0, 71% 4%, 100% 1%, 99% 52%, 100% 96%, 62% 100%, 28% 96%, 0 100%, 1% 47%)', 'plate-clip': 'polygon(2% 8%, 48% 0, 99% 6%, 98% 55%, 100% 95%, 52% 100%, 0 93%, 1% 46%)', 'card-clip': 'none',
    'frame-paint': 'linear-gradient(170deg, #1f2220, #555b56 50%, #26292a)', 'texture-mix': 'multiply', 'texture-opacity': '.42', shadow: '0 20px 44px -24px rgba(40, 36, 24, .6)', inset: 'inset 0 0 70px rgba(150, 128, 82, .14)',
    'box-bg': 'linear-gradient(180deg, rgba(251, 248, 238, .95), rgba(236, 229, 211, .97))', 'box-ink': '#1f2220', 'plate-bg': '#26292a', 'plate-ink': '#f8f1e1', bubble: 'rgba(252, 249, 240, .96)', 'bubble-user': 'rgba(219, 226, 217, .96)', 'choice-bg': 'linear-gradient(90deg, rgba(31, 34, 32, .03), rgba(31, 34, 32, .13) 50%, rgba(31, 34, 32, .03))',
    scroll: 'rgba(31, 34, 32, .5)', 'scroll-track': 'rgba(31, 34, 32, .07)',
  }),
  atlas: preset('atlas', 'dark', ['#0c0e2a', '#262b66', '#e6c169', '#a596ff'], {
    bg: '#080a22', 'bg-2': '#232763', surface: 'rgba(16, 19, 52, .9)', 'surface-2': 'rgba(6, 8, 28, .6)', raised: 'rgba(46, 50, 112, .84)', ink: '#f2eeff', 'ink-2': '#b9b8df', 'ink-3': '#989bcd',
    accent: '#e6c169', 'accent-ink': '#1d1602', 'accent-2': '#a596ff', line: 'rgba(230, 193, 105, .46)', 'line-2': 'rgba(180, 176, 255, .17)', glow: 'rgba(240, 210, 130, .5)', good: '#84d6b4', warn: '#f0b968', bad: '#ee7a92',
    narr: '#dfdcf6', say: '#fff0c6', think: '#bcb0ff', scene: '#e6c169', user: '#8fd8ff',
    'font-display': `"Paradise Cormorant", "Paradise Serif Bold", ${SERIF}`, 'font-label': `"Paradise Cormorant", "Paradise Serif Bold", ${SERIF}`, 'font-body': SERIF, 'font-num': '"Paradise Cormorant", Georgia, serif', radius: '14px', 'radius-s': '8px',
    'btn-clip': 'none', 'plate-clip': 'polygon(14px 0, calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%, 14px 100%, 0 50%)', 'card-clip': 'none',
    'frame-paint': 'conic-gradient(from 210deg, #f6dc92, #9a7930, #f0cf7f, #7d6ad0, #e6c169, #a7843a, #f6dc92)', 'texture-mix': 'screen', 'texture-opacity': '.16', shadow: '0 26px 60px -20px rgba(2, 3, 20, .9), 0 0 36px -14px rgba(165, 150, 255, .5)', inset: 'inset 0 0 60px rgba(150, 140, 255, .08), inset 0 1px 0 rgba(255, 240, 200, .12)',
    'box-bg': 'linear-gradient(180deg, rgba(26, 30, 78, .9), rgba(9, 11, 36, .97))', 'box-ink': '#f5f1ff', 'plate-bg': 'linear-gradient(180deg, #f2d58c, #b98f3f)', 'plate-ink': '#1d1602', bubble: 'linear-gradient(160deg, rgba(48, 52, 118, .78), rgba(22, 25, 66, .8))', 'bubble-user': 'linear-gradient(160deg, rgba(30, 72, 110, .74), rgba(16, 34, 72, .78))', 'choice-bg': 'linear-gradient(90deg, rgba(165, 150, 255, .06), rgba(230, 193, 105, .2) 50%, rgba(165, 150, 255, .06))',
    scroll: 'rgba(230, 193, 105, .55)', 'scroll-track': 'rgba(165, 150, 255, .1)',
  }),
};
export const PRESET_LIST = Object.values(PRESETS);
