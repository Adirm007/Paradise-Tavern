/** What the application lets one of its own side processes do with conversations. Everything used here is handed to this process by the application itself. */
import { execFile } from 'node:child_process';
import type { ModelCatalog, ModelFamily } from '../shared/courier';
import { redact } from '../sandbox/diagnostics';

export interface Talk { id: string; title: string; project: string; environment: string; archived: boolean; busy: boolean; at: number }

/** A conversation id goes onto a command line: nothing that could be read as an option. */
export const isTalk = (id: unknown): id is string => typeof id === 'string' && /^[A-Za-z0-9][\w-]{7,79}$/.test(id);
/** Whether the process that left a note is still there. */
export const alive = (pid: number): boolean => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; } };
export const isModel = (name: unknown): name is string => typeof name === 'string' && /^(?:[A-Za-z0-9][\w.:-]{0,119})?$/.test(name);

type Raw = { id?: string; metadata?: { projectId?: string; environmentId?: string }; annotations?: { title?: string; archived?: boolean }; state?: { summary?: string; runState?: string; updateTime?: string } };
const read = (raw: Raw): Talk => ({ id: raw.id ?? '', title: (raw.annotations?.title || raw.state?.summary || '').replace(/\s+/g, ' ').trim(), project: raw.metadata?.projectId ?? '', environment: raw.metadata?.environmentId ?? '', archived: raw.annotations?.archived === true, busy: /RUNNING|CANCELLING/.test(raw.state?.runState ?? ''), at: Date.parse(raw.state?.updateTime ?? '') || 0 });
/** What the application answered instead of doing it. The code is for us, the words are for the player. */
class Refused extends Error { constructor(message: string, readonly code: string) { super(message); } }
const gone = (error: unknown) => /not[_ ]?found/i.test(`${(error as Refused).code ?? ''} ${(error as Error).message}`);
const brief = (text: string) => text.replace(/\s*\(error ID:[^)]*\)/gi, '').replace(/\s+/g, ' ').trim().slice(0, 300);

interface AvailableModels {
  defaultAgentModelId?: string;
  agentModelSorts?: { groups?: { modelIds?: string[] }[] }[];
  models?: Record<string, { displayName?: string; disabled?: boolean; isInternal?: boolean }>;
  groupedModels?: Record<string, { displayName?: string; defaultThinkingSuffix?: string; supportedThinkingLevels?: { thinkingSuffix: string; thinkingDisplayName: string }[] }>;
}

/** The full registry includes image, search and internal models. Only the agent picker defines
 * eligible IDs. Group metadata describes their labels and order, never grants extra variants. */
function catalog(data: AvailableModels | undefined): ModelCatalog {
  if (!data?.models || !Array.isArray(data.agentModelSorts)) throw new Error('宿主没有返回对话模型清单，请刷新或重启 Antigravity');
  const ids = new Set(data.agentModelSorts.flatMap(sort => sort.groups?.flatMap(group => group.modelIds ?? []) ?? []));
  for (const id of ids) {
    const item = data.models[id];
    if (!id || !isModel(id) || !item || item.disabled || item.isInternal) ids.delete(id);
  }
  const grouped = new Map<string, ModelFamily>();
  for (const [base, group] of Object.entries(data.groupedModels ?? {})) {
    const family: ModelFamily = { id: base, name: group.displayName || base, variants: [] };
    for (const { thinkingSuffix: effort, thinkingDisplayName: label } of group.supportedThinkingLevels ?? []) {
      const id = `${base}-${effort}`;
      if (!ids.has(id) || grouped.has(id)) continue;
      family.variants.push({ id, effort, label: label || effort });
      if (group.defaultThinkingSuffix === effort) family.defaultId = id;
      grouped.set(id, family);
    }
  }
  const families = new Set<ModelFamily>();
  for (const id of ids) {
    const family = grouped.get(id) ?? { id, name: data.models[id]!.displayName || id, variants: [{ id, effort: '', label: '' }] };
    family.defaultId ??= id;
    families.add(family);
  }
  if (!families.size) throw new Error('当前账号没有可用的对话模型，请检查 Antigravity 登录状态和模型权限');
  const defaultId = data.defaultAgentModelId && ids.has(data.defaultAgentModelId) ? data.defaultAgentModelId : '';
  return { defaultId, families: [...families] };
}

export class Host {
  private readonly address: string;
  private readonly key: string;
  private readonly program: string;
  constructor(env: NodeJS.ProcessEnv = process.env) { this.address = env.ANTIGRAVITY_LS_ADDRESS ?? ''; this.key = env.ANTIGRAVITY_CSRF_TOKEN ?? ''; this.program = env.ANTIGRAVITY_AGENTAPI_EXE ?? ''; }

  /** False when this was started by hand, or by an application too old to know side processes. */
  get able(): boolean { return Boolean(this.address && this.key); }

  private async service<T>(method: string, body: object): Promise<T> {
    const service = method === 'GetAvailableModels' ? 'exa.language_server_pb.LanguageServerService' : 'product.v1.ConversationService';
    const reply = await fetch(`http://${this.address}/${service}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json', 'connect-protocol-version': '1', 'x-antigravity-csrf-token': this.key }, body: JSON.stringify(body), signal: method === 'CreateConversation' ? undefined : AbortSignal.timeout(12_000) });
    const text = await reply.text();
    let data: unknown;
    try { data = JSON.parse(text); } catch { data = null; }
    if (reply.ok && data && !(data as { code?: string }).code) return data as T;
    const { code = '', message = text } = (data ?? {}) as { code?: string; message?: string };
    throw new Refused(brief(redact(message)) || code || `宿主答复 ${reply.status}`, code);
  }

  async models(refresh: boolean): Promise<ModelCatalog> {
    const { response } = await this.service<{ response?: AvailableModels }>('GetAvailableModels', refresh ? { forceRefresh: true } : {});
    return catalog(response);
  }

  /** Null when there is no such conversation any more. */
  async look(id: string): Promise<Talk | null> { try { const talk = read(await this.service<Raw>('GetConversation', { conversationId: id })); return talk.id ? talk : null; } catch (error) { if (gone(error)) return null; throw error; } }
  async recent(count: number): Promise<Talk[]> { const { conversations = [] } = await this.service<{ conversations?: Raw[] }>('ListConversations', { pageSize: count, includeArchived: false }); return conversations.map(read).filter((item) => isTalk(item.id)); }

  /** Starts a conversation with the phrase as its first message. It stays among the player's own conversations. */
  async open(input: { phrase: string; title: string; model: string; project: string; environment: string }): Promise<Talk> {
    const { conversation } = await this.service<{ conversation?: Raw }>('CreateConversation', { title: input.title, prompt: [{ text: input.phrase }], ...(input.model ? { model: input.model } : {}), ...(input.project ? { projectId: input.project, ...(input.environment ? { environmentId: input.environment } : {}) } : {}) });
    const talk = read(conversation ?? {});
    if (!isTalk(talk.id)) throw new Error('宿主没有交回新对话的编号');
    return { ...talk, title: talk.title || input.title };
  }

  /** Says the phrase in the player's name, the way it would be typed there. */
  send(input: { to: string; phrase: string; model: string }): Promise<void> {
    const args = [...(this.program ? ['agentapi'] : []), 'send-message', '--as-user', ...(input.model ? [`--model=${input.model}`] : []), input.to, input.phrase];
    return new Promise((resolve, reject) => {
      execFile(this.program || 'agentapi', args, { encoding: 'utf8', windowsHide: true }, (error, stdout, stderr) => {
        let told = '';
        try { told = String((JSON.parse(stdout) as { error?: unknown }).error ?? ''); } catch { /* not every failure is told in JSON */ }
        if (told || error) reject(new Error(brief(told || stderr || stdout || error!.message) || '宿主没有收下这句话')); else resolve();
      });
    });
  }
}
