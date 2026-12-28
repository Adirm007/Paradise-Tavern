/** Keeps what tells of things to come out of sight until the player really wants it. The sentence and the way of asking are the author's own, from `reader-II`. */
import { useState, type ReactNode } from 'react';
import { desk, useDesk } from '../store/desk';
import { Button, Field } from './basic';
import { Icon } from './Icon';
import { Modal } from './Modal';

export const OATH = '我确认要查看，哪怕被剧透，为我揭示吧';
const keyOf = (of: string): string => `${of}:${desk.get().story?.id}`;
export const useUnveiled = (of: string): boolean => useDesk((state) => state.unveiled.includes(`${of}:${state.story?.id}`));
const lift = (of: string) => desk.set({ unveiled: [...desk.get().unveiled, keyOf(of)] });

function Asking({ of, onClose }: { of: string; onClose: () => void }) {
  const [text, setText] = useState('');
  const sure = text.trim() === OATH;
  const go = () => { if (sure) { lift(of); onClose(); } };
  return <Modal title="真的要翻开？" onClose={onClose} foot={<><Button kind="quiet" onClick={onClose}>先不看</Button><Button kind="main" disabled={!sure} onClick={go}>翻开</Button></>}>
    <p>后面会发生什么都写在里面。看过之后，故事里的意外就没有了。</p>
    <p className="pt-dim">真要看，就把下面这句话照着打一遍。这段故事在关掉面板之前都不会再问。</p>
    <p className="pt-oath">{OATH}</p>
    <Field label="照着打一遍" value={text} onChange={setText} onEnter={go} autoFocus />
  </Modal>;
}

/** What is under it is only made once it may be seen, so nothing of it lies about in the page before. */
export function Veil({ of, on, line, children }: { of: string; on: boolean; line: string; children: () => ReactNode }) {
  const seen = useUnveiled(of);
  const [asking, setAsking] = useState(false);
  if (!on || seen) return <>{children()}</>;
  return <><button type="button" className="pt-masked" onClick={() => setAsking(true)}><Icon name="mask" size={26} /><span><b>翻开看（会剧透）</b><small>{line}</small></span></button>{asking ? <Asking of={of} onClose={() => setAsking(false)} /> : null}</>;
}
/** Covers again what was opened. */
export const Cover = ({ of }: { of: string }) => (useUnveiled(of) ? <Button small kind="quiet" icon="mask" onClick={() => desk.set({ unveiled: desk.get().unveiled.filter((item) => item !== keyOf(of)) })}>重新遮上</Button> : null);
