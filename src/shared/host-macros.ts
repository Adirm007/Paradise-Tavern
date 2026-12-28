/** Macros that depend only on names, messages and chance. Variable macros are answered by the caller. */

export interface MacroWorld { user: string; char: string; messages(): { role: string; text: string }[]; random(): number }

export function fillMessageMacros(text: string, world: MacroWorld, extra: (name: string, args: string[]) => string | undefined): string {
  const source = String(text ?? '');
  if (!source.includes('{{')) return source;
  const lastOf = (role: string) => [...world.messages()].reverse().find((item) => item.role === role)?.text ?? '';
  // Innermost first, so arguments may hold macros of their own.
  let current = source;
  for (let round = 0; round < 6; round += 1) {
    const next = current.replace(/\{\{([^{}]*)\}\}/g, (all, body: string) => {
      const [head = '', ...args] = body.includes('::') ? body.split('::') : [/^[\w-]+/.exec(body.trim())?.[0] ?? body, ...(/^[\w-]+[\s:]+([\s\S]+)$/.exec(body.trim())?.slice(1) ?? [])];
      const name = head.trim().toLowerCase();
      const [path = ''] = args.map((item) => item.trim());
      switch (name) {
        case 'user': return world.user;
        case 'char': return world.char;
        case 'newline': return '\n';
        case 'noop': case 'trim': return '';
        case 'lastmessageid': return String(world.messages().length - 1);
        case 'lastmessage': return world.messages().at(-1)?.text ?? '';
        case 'lastusermessage': return lastOf('user');
        case 'lastcharmessage': return lastOf('assistant');
        case 'random': case 'pick': { const list = args.length > 1 ? args : path.split(','); return (list[Math.floor(world.random() * list.length)] ?? '').trim(); }
        case 'roll': { const dice = /^(\d*)d(\d+)([+-]\d+)?$/i.exec(path) ?? (/^\d+$/.test(path) ? ['', '1', path] : null); return dice ? String(Array.from({ length: Math.min(100, Number(dice[1] || 1)) }, () => 1 + Math.floor(world.random() * Number(dice[2]))).reduce((sum, item) => sum + item, 0) + Number(dice[3] ?? 0)) : all; }
        default: return extra(name, args.map((item) => item.trim())) ?? all;
      }
    });
    if (next === current) return next;
    current = next;
  }
  return current;
}
