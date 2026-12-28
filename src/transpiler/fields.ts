/** Turns every way an author can describe a field into one rule list, and matches paths against it. */
import { isPlainObject, type Json } from '../shared/logic';
import { stateAddressKey, type FieldRule } from '../shared/pack';

type Dict = Record<string, any>;

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);

/** JSON Schema → flat field rules. `*` stands for any member of an open object or list. */
export function fieldsFromSchema(schema: Json | null, origin: FieldRule['origin'] = 'schema'): { fields: FieldRule[]; open: string[] } {
  const fields: FieldRule[] = [];
  const open: string[] = [];
  const root = isPlainObject(schema) ? (schema as Dict) : null;
  if (!root) return { fields, open };
  const follow = (input: Dict): Dict => {
    const chain = new Set<Dict>();
    let node = input;
    while (typeof node.$ref === 'string' && !chain.has(node)) {
      chain.add(node);
      if (node.$ref === '#') return root;
      if (!node.$ref.startsWith('#/')) break;
      const target = (node.$ref as string).slice(2).split('/').reduce<any>((current, key) => current?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], root);
      if (!isPlainObject(target)) break;
      node = target as Dict;
    }
    return node;
  };
  // Only cut a recursive schema on its own ancestor chain. A shared definition is visited at every path.
  const active = new Set<Dict>();
  type Visit = { raw: unknown; path: string[] } | { leave: Dict };
  const stack: Visit[] = [{ raw: root, path: [] }];
  const visit = (raw: unknown, path: string[]) => stack.push({ raw, path });
  while (stack.length) {
    const frame = stack.pop()!;
    if ('leave' in frame) { active.delete(frame.leave); continue; }
    const { raw, path } = frame;
    if (!isPlainObject(raw)) continue;
    const node = follow(raw as Dict);
    const branches: Dict[] = [];
    const seen = new Set([node]);
    const queue = [node];
    for (const parent of queue) {
      for (const item of [...list(parent.anyOf), ...list(parent.oneOf), ...list(parent.allOf)]) {
        if (!isPlainObject(item)) continue;
        const next = follow(item as Dict);
        if (!seen.has(next)) { seen.add(next); branches.push(next); queue.push(next); }
      }
    }
    const types = new Set<string>([...(Array.isArray(node.type) ? node.type : node.type ? [node.type] : []), ...branches.flatMap((item) => (Array.isArray(item.type) ? item.type : item.type ? [item.type] : []))]);
    const nullable = types.delete('null');
    const text = typeof node.description === 'string' ? node.description : undefined;
    const constants = [...list(node.enum), ...('const' in node ? [node.const] : []), ...branches.flatMap((item) => [...list(item.enum), ...('const' in item ? [item.const] : [])])].filter((item) => item !== null) as Json[];
    const freeText = branches.some((item) => item.type === 'string' && !item.enum && !('const' in item) && !item.pattern);
    const pick = [...types];
    const type = (pick.length === 1 ? pick[0] : pick.length === 0 ? (constants.length ? typeof constants[0] : 'any') : 'any') as FieldRule['type'];
    const numbers = [node, ...branches];
    const min = numbers.map((item) => item.minimum ?? item.exclusiveMinimum).find((item) => typeof item === 'number');
    const max = numbers.map((item) => item.maximum ?? item.exclusiveMaximum).find((item) => typeof item === 'number');
    if (path.length) {
      const bounded = (value: unknown) => typeof value === 'number' && Number.isFinite(value);
      fields.push({
        path, type, origin, ...(bounded(min) ? { min: min as number } : {}), ...(bounded(max) ? { max: max as number } : {}), ...(constants.length && !freeText ? { values: [...new Set(constants)] } : {}),
        ...(nullable ? { nullable: true } : {}), ...(text ? { note: text } : {}), ...(path[path.length - 1]!.startsWith('_') ? { readonly: true } : {}),
      });
    }
    if (active.has(node)) continue;
    active.add(node);
    stack.push({ leave: node });
    const objects = [node, ...branches].filter((item) => item.properties || item.additionalProperties || item.type === 'object');
    for (const item of objects) {
      for (const [key, child] of Object.entries((item.properties ?? {}) as Dict)) visit(child, [...path, key]);
      if (item.additionalProperties !== false && (item.additionalProperties !== undefined || !item.properties)) {
        const key = path.join('.');
        if (!open.includes(key)) open.push(key);
        if (isPlainObject(item.additionalProperties) && Object.keys(item.additionalProperties).length) visit(item.additionalProperties, [...path, '*']);
      }
      for (const child of Object.values((item.patternProperties ?? {}) as Dict)) visit(child, [...path, '*']);
    }
    for (const item of [node, ...branches]) if (isPlainObject(item.items)) visit(item.items, [...path, '*']);
  }
  return { fields, open };
}

/** Value types seen in the initial tree; they only stop obviously wrong writes such as text in a counter. */
export function fieldsFromSample(tree: Record<string, Json>): FieldRule[] {
  const fields: FieldRule[] = [];
  const visit = (node: Json, path: string[]): void => {
    if (path.length && path[path.length - 1]!.startsWith('$')) return;
    if (Array.isArray(node)) { fields.push({ path, type: 'array', origin: 'inferred' }); return; }
    if (isPlainObject(node)) {
      if (path.length) fields.push({ path, type: 'object', origin: 'inferred' });
      Object.entries(node).forEach(([key, value]) => visit(value as Json, [...path, key]));
      return;
    }
    if (node === null) return;
    fields.push({ path, type: typeof node === 'number' ? 'number' : typeof node === 'boolean' ? 'boolean' : 'string', origin: 'inferred', ...(path[path.length - 1]!.startsWith('_') ? { readonly: true } : {}) });
  };
  visit(tree, []);
  return fields;
}

export const pathKey = (path: readonly string[]): string => path.map((segment) => segment.replace(/[\\.]/g, '\\$&')).join('.');

export const fieldKey = (rule: Pick<FieldRule, 'system' | 'scope' | 'path'>): string =>
  stateAddressKey({ system: rule.system ?? '', scope: rule.scope ?? '', path: rule.path });

const RANK: Record<FieldRule['origin'], number> = { schema: 4, meta: 3, directive: 3, guide: 2, inferred: 1 };

/** Later facts refine earlier ones; explicit declarations win over what the sample tree suggests. */
export function mergeFields(...groups: FieldRule[][]): FieldRule[] {
  const out = new Map<string, FieldRule>();
  for (const rule of groups.flat()) {
    const key = fieldKey(rule);
    const old = out.get(key);
    if (!old) { out.set(key, { ...rule }); continue; }
    const [strong, weak] = RANK[rule.origin] >= RANK[old.origin] ? [rule, old] : [old, rule];
    const merged: FieldRule = { ...weak, ...strong };
    if (strong.origin === 'inferred' && weak.origin === 'inferred' && weak.type !== strong.type) merged.type = 'any';
    else if (strong.type === 'any' && weak.type !== 'any') merged.type = weak.type;
    if (weak.note && strong.note && weak.note !== strong.note && !strong.note.includes(weak.note)) merged.note = `${strong.note}；${weak.note}`;
    if (old.readonly || rule.readonly) merged.readonly = true;
    out.set(key, merged);
  }
  return [...out.values()];
}

/** `{ type, range, format, check }`-style documentation trees (one leaf object per field). */
export function fieldsFromGuide(tree: Json, root: string[] = []): FieldRule[] {
  const fields: FieldRule[] = [];
  const describe = (value: Json | undefined): string => (Array.isArray(value) ? value.map((item) => (typeof item === 'string' ? item : JSON.stringify(item))).join('；') : value === undefined || value === null ? '' : typeof value === 'string' ? value : JSON.stringify(value));
  const visit = (node: Json, path: string[]): void => {
    if (!isPlainObject(node)) return;
    const dict = node as Record<string, Json>;
    const isLeaf = ['type', 'range', 'check', 'format', '类型', '范围', '规则', '更新条件'].some((key) => key in dict);
    if (isLeaf && path.length) {
      const type = describe(dict.type ?? dict['类型']);
      const range = describe(dict.range ?? dict['范围']);
      const rule: FieldRule = { path, type: /^(?:number|数值|数字|float)/i.test(type) ? 'number' : /^(?:int|integer|整数)/i.test(type) ? 'integer' : /^(?:bool|布尔)/i.test(type) ? 'boolean' : /^(?:string|文本|字符串)/i.test(type) ? 'string' : /^(?:array|list|列表|数组)|\[\]$/i.test(type) ? 'array' : 'any', origin: 'guide' };
      const span = /^\s*(-?\d+(?:\.\d+)?)\s*(?:~|～|-|—|–|至|到|\.\.)\s*(-?\d+(?:\.\d+)?)\s*$/.exec(range);
      if (span && Number(span[1]) < Number(span[2])) Object.assign(rule, { min: Number(span[1]), max: Number(span[2]) }, rule.type === 'any' ? { type: 'number' } : {});
      const options = range.split(/\s*[|｜]\s*/).map((item) => item.trim()).filter(Boolean);
      if (!span && options.length >= 2 && options.every((item) => !/[。；;，,]/.test(item))) rule.values = options;
      const note = [describe(dict.format), describe(dict.check ?? dict['规则'] ?? dict['更新条件'])].filter(Boolean).join('；');
      if (note) rule.note = note;
      fields.push(rule);
    }
    for (const [key, value] of Object.entries(dict)) {
      if (['type', 'range', 'check', 'format', '类型', '范围', '规则', '更新条件', 'rule', 'rules'].includes(key)) continue;
      if (isPlainObject(value)) visit(value as Json, [...path, ...(/^\$\{.*\}$|^<.*>$|^\[.*\]$|^某|名$/.test(key) && !/^[\w\u4e00-\u9fff]{1,6}$/.test(key) ? ['*'] : [key])]);
    }
  };
  visit(tree, root);
  return fields;
}

/** Guard tokens of the log dialects: `$ro $range=[0,100] $enum={a;b} $step=5`. */
export function fieldFromDirective(path: string[], tokens: string[]): FieldRule | null {
  const rule: FieldRule = { path, type: 'any', origin: 'directive' };
  let useful = false;
  for (const token of tokens) {
    const match = /^\$(\w+)\s*=?\s*(.*)$/.exec(token.trim());
    if (!match) continue;
    const [, name, rest = ''] = match;
    const numbers = [...rest.matchAll(/-?\d+(?:\.\d+)?/g)].map((item) => Number(item[0]));
    if (/^(?:ro|readonly)$/i.test(name!)) rule.readonly = true;
    else if (/^range$/i.test(name!) && numbers.length >= 2) Object.assign(rule, { min: numbers[0], max: numbers[1], type: 'number' });
    else if (/^min$/i.test(name!) && numbers.length) Object.assign(rule, { min: numbers[0], type: 'number' });
    else if (/^max$/i.test(name!) && numbers.length) Object.assign(rule, { max: numbers[0], type: 'number' });
    else if (/^step$/i.test(name!) && numbers.length) Object.assign(rule, { step: Math.abs(numbers[0]!), type: 'number' });
    else if (/^enum$/i.test(name!)) rule.values = rest.replace(/^[[{(]|[\]})]$/g, '').split(/[;；,，|｜]/).map((item) => item.trim().replace(/^["']|["']$/g, '')).filter(Boolean);
    else if (/^list$/i.test(name!)) rule.type = 'array';
    else if (/^struct$/i.test(name!)) rule.type = 'object';
    else continue;
    useful = true;
  }
  return useful ? rule : null;
}

const escapes = (value: string) => value.replace(/[~/]/g, (ch) => (ch === '~' ? '~0' : '~1'));

/** Minimal JSON Schema for packs whose cards never declared one. */
export function schemaFromFields(fields: FieldRule[]): Json {
  const root: Dict = { type: 'object', properties: {} };
  for (const rule of [...fields].sort((a, b) => a.path.length - b.path.length)) {
    let node = root;
    for (const segment of rule.path.slice(0, -1)) {
      if (segment === '*') node = node.additionalProperties = isPlainObject(node.additionalProperties) ? node.additionalProperties : { type: 'object' };
      else node = (node.properties ??= {})[segment] ??= { type: 'object' };
    }
    const own: Dict = { ...(rule.type === 'any' ? {} : { type: rule.nullable ? [rule.type, 'null'] : rule.type }), ...(typeof rule.min === 'number' ? { minimum: rule.min } : {}), ...(typeof rule.max === 'number' ? { maximum: rule.max } : {}), ...(rule.values ? { enum: rule.values } : {}), ...(rule.note ? { description: rule.note } : {}), ...(rule.readonly ? { readOnly: true } : {}) };
    const last = rule.path[rule.path.length - 1]!;
    if (last === '*') node.additionalProperties = { ...(isPlainObject(node.additionalProperties) ? node.additionalProperties : {}), ...own };
    else (node.properties ??= {})[last] = { ...((node.properties ?? {})[last] ?? {}), ...own };
  }
  void escapes;
  return root as Json;
}
