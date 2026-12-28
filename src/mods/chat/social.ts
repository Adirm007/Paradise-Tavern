import { z } from 'zod';
import type { At } from '../../core/mods';
import { Refusal } from '../../core/refusal';
import { ME, readPart, type Part, canHear, canSee, canSeeLike, scopeText, type Bodies, type Kind, type Phone, type Post } from './world';

export const fail = (message: string): never => { throw new Refusal(message); };
export function keepPart(at: At, raw: unknown): Part {
  const part = readPart(raw) ?? fail('消息没有内容或链接无效');
  if ('file' in part && part.file) {
    const gift = at.story.exchange.get(part.file) ?? fail('附件不存在');
    if (part.t === 'song' && gift.kind !== 'audio') fail('请选择音频文件');
    if (part.t === 'picture' && gift.kind !== 'image') fail('请选择图片');
    if (!gift.token && !gift.turn) at.story.exchange.keep([part.file], 'chat');
    else if (gift.token !== 'mod:chat' && !at.story.db.chain(at.head).includes(gift.turn)) fail('附件不在当前分支');
  }
  return part;
}

export type Put = <K extends Kind>(kind: K, body: Bodies[K], who?: string, id?: string, ref?: number, vis?: string) => number;

/** Privacy is evaluated here, before serialization. A hidden reply never enters the panel's search or notification list. */
export function feed(phone: Phone, seen: number) {
  const people = new Set<string>();
  const posts: Post[] = [];
  let count = 0;
  for (const source of phone.posts.values()) {
    if (!canSee(phone, ME, source)) continue;
    const likes = (names: string[]) => names.filter((n) => canSeeLike(phone, ME, source, n));
    const comments = source.comments.filter((c) => canHear(phone, ME, source, c)).map((c) => ({
      ...c, who: c.alias && c.who !== ME ? '' : c.who, likes: likes(c.likes),
    }));
    for (const c of comments) {
      if (c.who) people.add(c.who);
      if (c.who !== ME && c.at > seen && (source.who === ME || comments.some((p) => p.id === c.to && p.who === ME))) count++;
      if (c.to && !comments.some((p) => p.id === c.to)) c.to = 0;
    }
    for (const like of phone.likes.values()) {
      if (like.at > seen && like.who !== ME && canSeeLike(phone, ME, source, like.who) &&
          (like.id === source.id && source.who === ME || comments.some((c) => c.id === like.id && c.who === ME))) count++;
    }
    const who = source.alias && source.who !== ME ? '' : source.who;
    if (who) people.add(who);
    posts.push({ ...source, who, comments, likes: likes(source.likes), vis: source.who === ME ? source.vis : '' });
  }
  return { posts: posts.reverse(), count, people: [...people] };
}

const ref = z.number().int().positive();
const postSchema = z.object({
  text: z.string().trim(), parts: z.array(z.unknown()).default([]),
  scope: z.object({ how: z.enum(['all', 'only', 'not', 'self']), names: z.array(z.string()) }).optional(),
  place: z.string().optional(), board: z.string().trim().optional(), title: z.string().trim().optional(), anon: z.boolean().optional(),
});

export function social(at: At, phone: Phone, op: string, input: unknown, put: Put) {
  if (op === 'moment' || op === 'thread') {
    const draft = postSchema.parse(input);
    if (!draft.text && !draft.parts.length) throw new Refusal('写点什么或选一张图');
    const parts = draft.parts.map((item) => keepPart(at, item));
    if (draft.place) parts.push({ t: 'place', text: draft.place });
    const body = { text: draft.text, parts };
    if (op === 'moment') {
      if (draft.scope?.how === 'only' && !draft.scope.names.length) throw new Refusal('先选择谁能看见');
      put('moment', body, ME, '', 0, draft.scope ? scopeText(draft.scope) : '');
    } else {
      if (!draft.title) throw new Refusal('帖子需要标题');
      put('thread', { ...body, title: draft.title, ...(draft.anon ? { alias: '匿名' } : {}) }, ME, draft.board || '广场');
    }
    return;
  }
  if (!['like', 'comment', 'remove'].includes(op)) throw new Refusal('没有这项通讯操作 ' + op);
  const { id, text, sticker, anon } = z.object({ id: ref, text: z.string().trim().optional(), sticker: z.string().optional(), anon: z.boolean().optional() }).parse(input);
  const reply = phone.comments.get(id);
  const post = reply?.post ?? phone.posts.get(id);
  if (!post || !canSee(phone, ME, post) || (reply && (!post.comments.includes(reply.comment) || !canHear(phone, ME, post, reply.comment)))) throw new Refusal('内容已删除或不可见');
  const target = reply?.comment ?? post;
  if (op === 'like') put('like', { on: !target.likes.includes(ME) }, ME, '', id);
  else if (op === 'comment') {
    if (!text && !sticker) throw new Refusal('评论不能为空');
    put('comment', { text: text || '', ...(reply ? { to: id } : {}), ...(sticker ? { sticker } : {}), ...(post.kind === 'thread' && anon ? { alias: '匿名' } : {}) }, ME, '', post.id);
  } else {
    if (target.who !== ME && !(reply && post.kind === 'moment' && post.who === ME)) throw new Refusal('不能删除其他人的内容');
    put('remove', {}, ME, '', id);
  }
}
