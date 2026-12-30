/** What each plugin shows in the panel, beside its line in `index.ts`. One without an entry still has its card and its switch. */
import type { ComponentType } from 'react';
import type { ModSettings, StoryModView } from '../shared/mods';
import type { IconName } from '../ui/parts/Icon';
import { ChatDrawer, ChatSettings, ChatWatch, badge } from './chat/ui';
import { DirectorDrawer, DirectorSettings, DirectorWatch, waitingOf } from './director/ui';

export interface ModPanel {
  icon: IconName;
  /** Choices of its own, on its card while it is on. */
  Settings?: ComponentType<{ settings: ModSettings; set: (next: ModSettings) => void }>;
  /** A drawer beside the stage of a story it is on in, and how many things in it wait for the player. */
  drawer?: { label: string; title: string; Body: ComponentType; badge?(here: StoryModView): number };
  /** Sits on the stage as long as the plugin is on there, whatever else is open: for what the player should hear of at once. */
  Watch?: ComponentType;
}

export const MOD_PANELS: Readonly<Record<string, ModPanel>> = {
  chat: { icon: 'chat', Settings: ChatSettings, drawer: { label: '通讯', title: '通讯', Body: ChatDrawer, badge }, Watch: ChatWatch },
  director: { icon: 'film', Settings: DirectorSettings, drawer: { label: '分卷', title: '分卷导演', Body: DirectorDrawer, badge: waitingOf }, Watch: DirectorWatch },
};
