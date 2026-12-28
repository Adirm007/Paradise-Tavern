import type { Mod } from '../../core/mods';
import { adaptation } from './adapt';
import { brief, contract, land, recipient, scene, search, tool } from './bridge';
import { Log, TABLES } from './log';
import { panel, status } from './panel';

export const chat: Mod = {
  id: 'chat', title: '通讯', tables: TABLES,
  line: '好友、群聊、朋友圈与同城论坛。默认每幕由独立后台生成一批动态，聊天连发会合并，回复另计调用，不推进正文。',
  defaults: { life: 'normal', model: 'flash', state: true, rules: '', skin: '', skins: [] },
  mute: (at) => new Set(adaptation(at).rules),
  docs: contract, scene, land, tool, recall: search, panel, view: status,
  stamp: (at) => new Log(at.story, at.head).tick(),
  aide: { title: '通讯', model: (at) => String(at.settings.model), recipient, brief },
};
