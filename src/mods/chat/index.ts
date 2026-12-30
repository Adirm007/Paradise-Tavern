import type { Mod } from '../../core/mods';
import { PUBLIC } from '../../core/perspective';
import { adaptation } from './adapt';
import { brief, contract, land, recipient, scene, search, tool } from './bridge';
import { Log, TABLES } from './log';
import { panel, status } from './panel';

export const chat: Mod = {
  id: 'chat', title: '通讯', tables: TABLES,
  line: '好友、群聊、朋友圈与同城论坛。支持独立精确模型选择、连发防抖合并、邀请制一起听、独立生活线与跨卡好感联动，不推进正文。',
  defaults: { life: 'normal', model: '', worldModel: '', delay: 8, state: true, affinity: 'smart', affinityCap: 0, affinityPath: '', listenAudio: true, listenCheckMin: 5, rules: '', skin: '', skins: [] },
  mute: (at) => new Set(adaptation(at).rules),
  docs: contract, scene, land, tool, recall: search, panel, view: status,
  stamp: (at) => new Log(at.story, at.head).tick(),
  aide: {
    title: '通讯',
    model: (at) => {
      const worldModel = typeof at.settings.worldModel === 'string' ? at.settings.worldModel.trim() : '';
      if (worldModel && recipient(at) === PUBLIC) return worldModel;
      return String(at.settings.model);
    },
    recipient,
    brief,
  },
};
