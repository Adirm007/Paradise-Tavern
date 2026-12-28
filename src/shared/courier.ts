/** How the panel's server finds the courier, and how the panel is told about it. */

/** Left in the data folder while the courier is there. */
export const COURIER_FILE = 'courier.json';
export interface CourierCard { address: string; key: string; pid: number; version: string }

/** Only variants listed by the host can be sent. Their IDs already include the thinking level. */
export interface ModelVariant { id: string; effort: string; label: string }
export interface ModelFamily { id: string; name: string; variants: ModelVariant[]; defaultId?: string }
export interface ModelCatalog { defaultId: string; families: ModelFamily[] }
export const familyOf = (catalog: ModelCatalog, id: string) => catalog.families.find(family => family.variants.some(variant => variant.id === id));

/** How a new story finds its writer. Kept as `ui.writer`. */
export interface WriterHabit { /** `new` opens a conversation without asking. */ way: 'ask' | 'new'; /** What such a conversation is written with. */ model: string }
export const readHabit = (value: unknown): WriterHabit => { const { way, model } = (value ?? {}) as Partial<WriterHabit>; return { way: way === 'new' ? 'new' : 'ask', model: typeof model === 'string' ? model : '' }; };

/** What the host calls its classes of models; it picks the present one of each. */
export const TIERS = [{ id: 'pro', name: 'Pro 档', line: '想得最细，费额度' }, { id: 'flash', name: 'Flash 档', line: '写得快，省额度' }, { id: 'flash_lite', name: 'Flash Lite 档', line: '最省，写点日常' }] as const;
/** A model as a person would write it: `gemini-3.6-flash-medium` → `Gemini 3.6 Flash Medium`. */
export const modelName = (id: string): string => TIERS.find((item) => item.id === id)?.name ?? id.replace(/(\d)-(?=\d(?!\d))/g, '$1.').split(/[-_]+/).map((part) => (/^(?:gpt|oss|glm)$/i.test(part) ? part.toUpperCase() : part.charAt(0).toUpperCase() + part.slice(1))).join(' ');

/** What the player lists among the allowed tools of the application so that a scene needs no click: the tools of this plugin and no others. */
export const TRUST_RULE = 'paradise-tavern_paradise-tavern/*';
