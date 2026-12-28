/** Every plugin there is, one line each. What a plugin can be is said in `core/mods.ts`; what it shows is listed in `ui.ts` beside this. */
import type { Mod } from '../core/mods';
import { director } from './director';

import { chat } from './chat';

export const MODS: readonly Mod[] = [director, chat];
