/**
 * A way back that no style sheet can take away: it lives in a closed shadow tree outside the body, in the browser's top
 * layer, pinned by inline rules marked important, which outrank anything a theme can write. In the top layer nothing done
 * to the page around it (scaled away, clipped, faded out) reaches it. Ctrl+Alt+0 works even when nothing is visible.
 */
import { desk } from '../store/desk';

const PIN = { all: 'initial', position: 'fixed', 'z-index': '2147483647', display: 'block', visibility: 'visible', opacity: '1', transform: 'none', filter: 'none', 'clip-path': 'none', 'pointer-events': 'auto', width: 'auto', height: 'auto' };
/** The three things the root element could still do to its whole content, top layer included. */
const ROOT = { display: 'block', zoom: '1', 'content-visibility': 'visible' };
/** Beside a wide panel's rail there is room in the corner. A narrow one has buttons everywhere but on its edge. */
const SEATS = { corner: { left: '10px', top: 'auto', bottom: '10px' }, above: { left: '10px', top: 'auto', bottom: '70px' }, edge: { left: '0px', top: '42%', bottom: 'auto' } };
const LOOK = `
:host{all:initial}
*{box-sizing:border-box;font:13px/1.5 "Microsoft YaHei UI","PingFang SC",sans-serif}
button{cursor:pointer;border:1px solid #d9b36c;border-radius:6px;padding:7px 13px;color:#f6ead0;background:#1d2338}
button:hover,button:focus-visible{background:#2d3656;outline:2px solid #d9b36c55}
.shield{display:flex;align-items:center;justify-content:center;gap:6px;min-width:30px;height:30px;padding:0 7px;border-radius:15px;opacity:.5}
.shield:hover,.shield:focus-visible,.shield.is-safe{opacity:1}
.shield span{display:none}.shield.is-safe{padding-right:12px;color:#22180a;background:#d9b36c}.shield.is-safe span{display:inline}
.shield.is-edge{width:16px;min-width:0;height:44px;padding:0;border-left:0;border-radius:0 9px 9px 0}.shield.is-edge span{display:none}.shield.is-edge svg{width:12px}
.bar{display:flex;flex-wrap:wrap;gap:9px;align-items:center;max-width:min(600px,calc(100vw - 20px));padding:12px 14px;color:#f6ead0;background:#121727;border:1px solid #d9b36c;border-radius:9px;box-shadow:0 12px 40px #000a}
.bar b{font-weight:600}.bar span{flex:1 1 170px}.main,.main:hover{background:#d9b36c;color:#22180a}
[hidden]{display:none!important}`;

export function startGuard(): void {
  const host = document.createElement('div');
  host.popover = 'manual';
  const firm = (node: HTMLElement, rules: Record<string, string>) => { for (const [key, value] of Object.entries(rules)) if (node.style.getPropertyValue(key) !== value || node.style.getPropertyPriority(key) !== 'important') node.style.setProperty(key, value, 'important'); };
  const root = host.attachShadow({ mode: 'closed' });
  root.innerHTML = `<style>${LOOK}</style><button class="shield"><svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M12 3l7.5 2.800V12c0 4.5-3 7.5-7.5 9-4.5-1.500-7.5-4.5-7.5-9V5.800z"/></svg><span>安全模式</span></button><div class="bar" hidden><span></span><button class="main"></button><button class="other"></button><button class="fold">收起</button></div>`;
  const [shield, bar] = [root.querySelector<HTMLElement>('.shield')!, root.querySelector<HTMLElement>('.bar')!];
  const [words, yes, no, fold] = [bar.querySelector('span')!, bar.querySelector<HTMLButtonElement>('.main')!, bar.querySelector<HTMLButtonElement>('.other')!, bar.querySelector<HTMLButtonElement>('.fold')!];
  // Entering safe mode says so for a while, then steps aside: the panel has to stay usable in it.
  let [safe, unfolded] = [false, 0];
  const pin = (seat: keyof typeof SEATS) => {
    firm(document.documentElement, ROOT);
    firm(host, { ...PIN, ...SEATS[seat] });
    if (host.parentNode !== document.documentElement) document.documentElement.append(host);
    if (host.showPopover && !host.matches(':popover-open')) host.showPopover();
  };
  const draw = () => {
    const state = desk.get();
    const { trial } = state;
    if (state.safe !== safe) { safe = state.safe; unfolded = safe && state.phase === 'ready' && started ? Date.now() + 12_000 : 0; }
    const narrow = innerWidth < 980;
    // The workshop says the same in its own words, with the code to repair right below.
    const open = Boolean(trial) || (safe && Date.now() < unfolded && state.route.at !== 'workshop');
    pin(open ? (narrow ? 'above' : 'corner') : narrow ? 'edge' : 'corner');
    shield.hidden = open || !(safe || desk.dress?.css.trim() || desk.dress?.cardCss.trim());
    shield.className = `shield${safe ? ' is-safe' : ''}${narrow ? ' is-edge' : ''}`;
    shield.title = safe ? '安全模式：自定义样式都停着' : '停用自定义样式（Ctrl+Alt+0）';
    shield.setAttribute('aria-label', shield.title);
    bar.hidden = !open;
    fold.hidden = Boolean(trial);
    if (trial) { const left = Math.max(0, Math.ceil((trial.until - Date.now()) / 1000)); words.innerHTML = '<b>新样式看得清吗？</b> '; words.append(`${left} 秒后没有确认就换回原来的。`); yes.textContent = '就用它'; no.textContent = '换回去'; if (!left) desk.settleTrial(false); }
    else if (open) { words.innerHTML = '<b>安全模式</b> '; words.append('自定义样式已停用，去主题工坊改好后再恢复。'); yes.textContent = '恢复样式'; no.textContent = '去工坊'; }
    started ||= state.phase === 'ready';
  };
  let started = false;
  shield.addEventListener('click', () => { if (desk.get().safe) { unfolded = Date.now() + 60_000; draw(); } else void desk.safety(true); });
  yes.addEventListener('click', () => { if (desk.get().trial) desk.settleTrial(true); else void desk.safety(false); });
  no.addEventListener('click', () => { if (desk.get().trial) desk.settleTrial(false); else { unfolded = 0; desk.go({ at: 'workshop' }); draw(); } });
  fold.addEventListener('click', () => { unfolded = 0; draw(); });
  addEventListener('keydown', (event) => { if (event.ctrlKey && event.altKey && event.code === 'Digit0') { event.preventDefault(); void desk.safety(!desk.get().safe); } }, true);
  addEventListener('resize', draw);
  desk.subscribe(draw);
  setInterval(() => { if (desk.get().trial || document.hidden === false) draw(); }, 1000);
  draw();
}
