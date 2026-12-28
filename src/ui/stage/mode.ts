/** How the built-in stage reads: line by line like a visual novel, or as pages to scroll. */
import { desk, useDesk } from '../store/desk';

export type Mode = 'theatre' | 'book';
export function useMode(wide: boolean): Mode { const kept = useDesk((state) => state.library?.prefs['ui.mode']); return kept === 'theatre' || kept === 'book' ? kept : wide ? 'theatre' : 'book'; }
export const setMode = (mode: Mode): void => { void desk.pref('ui.mode', mode); };
