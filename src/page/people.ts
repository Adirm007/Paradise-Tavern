/** The player's saved people, answered in the shapes card scripts ask for them in. */
import { monogram } from '../shared/face';
import type { Persona } from '../shared/persona';
import type { CardPage } from './main';

type Dict = Record<string, any>;
const file = (id: string): string => `${id || 'user'}.png`;

export class People {
  private readonly held: Dict = {};
  constructor(private readonly page: CardPage) {}

  /** Everyone on the shelf. The one being played is as this story has them, and is there even when nobody saved them. */
  list(): (Dict & { id: string })[] {
    const { list, now, usual, faces } = this.page.port.people();
    const { user, persona } = this.page.model.story;
    const { avatars } = this.page.port;
    const shown = (item: Persona) => ({ id: item.id, avatar_id: file(item.id), avatar: item.id === now ? avatars.user : faces[item.id] || monogram(item.name), name: item.name, title: item.note, description: item.text, position: 0, depth: 2, role: 0, lorebook: '', connections: [], is_default: Boolean(item.id) && item.id === usual });
    const mine: Persona = { id: '', name: user, note: '', text: persona, face: '' };
    const tied = list.some((item) => item.id === now);
    return [...(tied ? [] : [{ ...shown(mine), avatar: avatars.user }]), ...list.map((item) => shown(item.id === now ? { ...item, name: user, text: persona } : item))];
  }
  get now(): Dict & { id: string } { const { now } = this.page.port.people(); const all = this.list(); return all.find((item) => item.id === now) ?? all[0]!; }
  /** By file name or by name; nothing in particular means the one being played. */
  find(key?: unknown): (Dict & { id: string }) | undefined { if (key === undefined || key === null || key === 'current') return this.now; const all = this.list(); return all.find((item) => item.avatar_id === key) ?? all.find((item) => item.name === key); }
  face(key?: unknown): string { return this.find(key)?.avatar ?? this.page.port.avatars.user; }

  /** Plays on as a saved person of that name; a name nobody has is simply what this story calls the player from now on. */
  async become(name: string, keep = true): Promise<void> {
    const found = keep ? this.list().find((item) => item.id && (item.name === name || item.avatar_id === name)) : undefined;
    if (!found) { await this.page.flow.cast({ name }); return; }
    if (found.id !== this.now.id && (await this.page.port.playAs(found.id))) await this.page.flow.pull();
  }
  /** A card may word the one being played; the player's other people are not its business. */
  async write(key: unknown, value: Dict): Promise<void> { const at = this.find(key); if (at && at.avatar_id !== this.now.avatar_id) { this.page.note('replacePersona'); return; } await this.page.flow.cast(value); }

  settings(): Dict {
    const all = this.list();
    const { now } = this;
    return Object.assign(this.held, { user_avatar: now.avatar_id, default_persona: all.find((item) => item.is_default)?.avatar_id ?? null, persona_description: now.description, personas: Object.fromEntries(all.map((item) => [item.avatar_id, item.name])), persona_descriptions: Object.fromEntries(all.map((item) => [item.avatar_id, { description: item.description, title: item.title, position: 0, depth: 2, role: 0, lorebook: '' }])) });
  }
}
