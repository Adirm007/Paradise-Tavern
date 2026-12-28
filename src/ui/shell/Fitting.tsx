import { Button, Tap } from '../parts/basic';
import { Icon } from '../parts/Icon';
import { desk, useDesk } from '../store/desk';
import { dirty, keepAndWear, takeOff } from '../store/tailor';

/** Shown while a dress is tried on outside the workshop, so a trial never turns into a mystery. */
export function FittingBar() {
  const fitting = useDesk((state) => state.fitting);
  const shown = useDesk((state) => state.route.at !== 'workshop' && !state.safe && !state.trial);
  if (!fitting || !shown) return null;
  return <div className="pt-toast is-ask" role="status"><Icon name="palette" size={18} /><p>正在试穿「{fitting.name}」{dirty(fitting) ? '，还没存下' : ''}</p><Button small kind="main" onClick={() => void keepAndWear(fitting, 'all')}>就穿它</Button><Button small onClick={() => desk.go({ at: 'workshop' })}>回工坊</Button><Tap icon="close" tip="脱下" size={14} onClick={() => void takeOff()} /></div>;
}
