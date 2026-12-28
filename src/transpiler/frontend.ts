/**
 * Prepares a card's own front end (pages, replacement markup, page scripts, data bundles) for the app frame.
 *
 * Three edits, all positional so untouched code stays byte for byte:
 * - panels whose only job is telling a host user which extensions to install are taken out;
 * - `top` becomes `parent` (the card page is the frame's parent, the real top window belongs to someone else);
 * - `import(...)` goes through the page's loader, which serves native replacements for variable frameworks.
 */
import { gunzipSync, gzipSync } from 'node:zlib';
import { parse, parseFragment, type DefaultTreeAdapterMap } from 'parse5';
import { applyEdits, parseScript } from '../sandbox/module-transform';
import { isPlainObject, type Json } from '../shared/logic';
import type { PackCsp, UiFile } from '../shared/pack';
import { analyzeScopes, childNodes, isFunction, type Node, type ScopeInfo } from './js-scope';

type Edit = { start: number; end: number; text: string };
type Tree = DefaultTreeAdapterMap['node'];
type Element = DefaultTreeAdapterMap['element'];

export interface FrontNote { where: string; what: 'host-panel' | 'host-function' | 'host-menu' | 'top-window' | 'dynamic-import' | 'dynamic-code'; snippet: string; count: number }
export interface FrontIssue { code: string; where: string; line: number; message: string; snippet: string }
export interface FrontResult { text: string; notes: FrontNote[]; issues: FrontIssue[] }

const HOST = /酒馆助手|JS-?Slash-?Runner|Tavern\s?Helper|提示词模板|ST-?Prompt-?Template|EjsTemplate|\bMVU\b|MagVarUpdate|小白\s?X|LittleWhiteBox|SillyTavern|酒馆/i;
const CHECK = /(?:未|没)(?:有)?(?:安装|装|检测到|就绪|启用|加载|找到)|检测不到|请(?:先)?(?:安装|更新|启用|开启|刷新)|安装并启用|刷新(?:酒馆|页面|网页|浏览器)|(?:偏|过)[旧低]|自检|环境检[查测]|运行环境|检查运行|正在等待|加载失败|已就绪|检查通过|脚本库|扩展市场|扩展(?:面板|列表|设置)|not (?:installed|found|detected|enabled)|missing (?:extension|plugin)|please (?:install|enable|update)/i;
const CHECK_NAME = /(?:^|[-_\s"'])(?:env|pre|self|host|sys|runtime|environment|plugin|dep(?:endency)?)[-_]?(?:check|test|diag\w*|probe)|precheck|envcheck|(?:环境|依赖|插件|扩展)(?:自检|检查|检测)|自检/i;
const HOST_WRITES = /\b(?:replaceMvuData|setMvuVariable|updateVariablesWith|insertOrAssignVariables|replaceVariables|insertVariables|deleteVariable|createChatMessages|setChatMessages?|updateWorldbookWith|replaceWorldbook|createWorldbook\w*|setLorebookEntries|generate|generateRaw|triggerSlash|saveChat)\s*\(/;
const BUILDS_PAGE = /createElement|innerHTML|insertAdjacent|\.append(?:Child)?\(|\.prepend\(|textContent|\.html\(|toastr|alert\(/;

const clip = (text: string, size = 200) => text.replace(/\s+/g, ' ').trim().slice(0, size);
const wordy = (text: string) => (text.match(/[\u4e00-\u9fff]/g)?.length ?? 0) >= 2 || /[A-Za-z]{3,}\s+[A-Za-z]{2,}/.test(text);
const lineAt = (source: string, index: number) => source.slice(0, index).split('\n').length;

/** Share of human-readable text that is about host dependencies, plus how many distinct findings it names. */
function density(texts: string[]): { share: number; hosts: number; checks: number; total: number } {
  let hit = 0;
  let total = 0;
  let hosts = 0;
  let checks = 0;
  for (const raw of texts) {
    const text = raw.replace(/<[^>]*>/g, ' ').trim();
    if (!wordy(text)) continue;
    total += text.length;
    const host = HOST.test(text);
    const check = CHECK.test(text);
    if (host) hosts += 1;
    if (check) checks += 1;
    if (host || check) hit += text.length;
  }
  return { share: total ? hit / total : 0, hosts, checks, total };
}

// ---------------------------------------------------------------- scripts

function stringsIn(node: Node, out: { text: string; node: Node }[] = []): { text: string; node: Node }[] {
  if (node.type === 'Literal' && typeof node.value === 'string') out.push({ text: node.value, node });
  else if (node.type === 'TemplateElement') out.push({ text: node.value.cooked ?? node.value.raw, node });
  for (const child of childNodes(node)) stringsIn(child, out);
  return out;
}

const WINDOWS = new Set(['window', 'self', 'globalThis', 'parent']);

function rewriteTop(program: Node, scopes: ScopeInfo, edits: Edit[]): number {
  let count = 0;
  const isGlobal = (node: Node) => node.type === 'Identifier' && !scopes.target.get(node);
  const windowLike = (node: Node, depth = 0): boolean => {
    if (depth > 4) return false;
    if (node.type === 'Identifier') {
      const binding = scopes.target.get(node);
      if (!binding) return WINDOWS.has(node.name);
      if (binding.writes.length || binding.decls.length !== 1) return false;
      const declarator = binding.decls[0]!;
      return declarator.type === 'VariableDeclarator' && declarator.init ? windowLike(declarator.init, depth + 1) : false;
    }
    if (node.type === 'MemberExpression' && !node.computed) return ['parent', 'window', 'self', 'top'].includes(node.property.name) && windowLike(node.object, depth + 1);
    if (node.type === 'LogicalExpression') return windowLike(node.left, depth + 1) && windowLike(node.right, depth + 1);
    if (node.type === 'ParenthesizedExpression') return windowLike(node.expression, depth + 1);
    return false;
  };
  const visit = (node: Node, parent: Node | null) => {
    if (node.type === 'MemberExpression' && !node.computed && node.property.name === 'top' && windowLike(node.object)) {
      edits.push({ start: node.property.start, end: node.property.end, text: 'parent' });
      count += 1;
    } else if (node.type === 'Identifier' && node.name === 'top' && scopes.target.has(node) && isGlobal(node)) {
      const shorthand = parent?.type === 'Property' && parent.shorthand;
      edits.push({ start: node.start, end: node.end, text: shorthand ? 'top: parent' : 'parent' });
      count += 1;
    }
    for (const child of childNodes(node)) visit(child, node);
  };
  visit(program, null);
  return count;
}

function rewriteImports(program: Node, edits: Edit[]): number {
  let count = 0;
  const visit = (node: Node) => {
    if (node.type === 'ImportExpression') { edits.push({ start: node.start, end: node.start + 6, text: '__import' }); count += 1; }
    childNodes(node).forEach(visit);
  };
  visit(program);
  return count;
}

/** Functions that build a dependency report. The innermost function holding the findings is emptied, its callers keep working. */
function findHostFunctions(source: string, program: Node): Node[] {
  const found: Node[] = [];
  const visit = (node: Node): number => {
    let below = 0;
    for (const child of childNodes(node)) below += visit(child);
    if (!isFunction(node) || node.body.type !== 'BlockStatement') return below;
    const code = source.slice(node.start, node.end);
    if (code.length > 60_000 || !HOST.test(code)) return below;
    const texts = stringsIn(node).map((item) => item.text);
    const facts = density(texts);
    if (facts.share < 0.5 || facts.hosts < 1 || facts.checks < 2 || HOST_WRITES.test(code) || !BUILDS_PAGE.test(code)) return below;
    const own = facts.hosts + facts.checks;
    if (below >= own * 0.6) return below;
    for (let index = found.length - 1; index >= 0; index -= 1) if (found[index]!.start >= node.start && found[index]!.end <= node.end) found.splice(index, 1);
    found.push(node);
    return own;
  };
  visit(program);
  return found;
}

/** Whether every use of the function ignores what it returns. */
function returnIgnored(fn: Node, scopes: ScopeInfo, parents: Map<Node, Node>): boolean {
  const ignores = (node: Node): boolean => {
    const parent = parents.get(node);
    if (!parent) return true;
    switch (parent.type) {
      case 'ExpressionStatement': return true;
      case 'AwaitExpression': case 'UnaryExpression': case 'ChainExpression': case 'ParenthesizedExpression': return ignores(parent);
      case 'SequenceExpression': return parent.expressions.at(-1) !== node || ignores(parent);
      case 'LogicalExpression': case 'ConditionalExpression': return parent.test !== node && parent.left !== node && ignores(parent);
      case 'MemberExpression': return parent.object === node && ['catch', 'then', 'finally'].includes(parent.property.name) && ignores(parents.get(parent)!);
      case 'CallExpression': return parent.callee !== node || ignores(parent);
      case 'ArrowFunctionExpression': return parent.body === node;
      case 'ReturnStatement': return true;
      default: return false;
    }
  };
  const uses: Node[] = [];
  const parent = parents.get(fn);
  const name = fn.id ?? (parent?.type === 'VariableDeclarator' && parent.id.type === 'Identifier' ? parent.id : null);
  if (!name) return parent?.type === 'CallExpression' ? ignores(parent.callee === fn ? parent : fn) : ['Property', 'AssignmentExpression', 'ExpressionStatement'].includes(parent?.type ?? '');
  for (const [node, binding] of scopes.target) if (binding && binding.name === name.name && (binding.decls.includes(fn) || (parent && binding.decls.includes(parent))) && node !== name) uses.push(node);
  return uses.every((use) => {
    const call = parents.get(use);
    if (call?.type === 'CallExpression' && call.callee === use) return ignores(call);
    // Passed along as a callback: nobody looks at its result.
    return call?.type === 'CallExpression' || call?.type === 'Property' || call?.type === 'AssignmentExpression';
  });
}

/** What an emptied function should hand back so that callers appending or awaiting it stay happy. */
function neutralReturn(fn: Node, source: string): string {
  const returns: Node[] = [];
  const visit = (node: Node) => {
    if (node !== fn && isFunction(node)) return;
    if (node.type === 'ReturnStatement' && node.argument) returns.push(node.argument);
    childNodes(node).forEach(visit);
  };
  visit(fn);
  if (!returns.length) return '{}';
  const texts = returns.map((node) => source.slice(node.start, node.end));
  if (returns.every((node) => node.type === 'TemplateLiteral' || (node.type === 'Literal' && typeof node.value === 'string') || (node.type === 'BinaryExpression' && /['"`]/.test(source.slice(node.start, node.end))) || /\.join\(/.test(source.slice(node.start, node.end)))) return "{ return ''; }";
  if (texts.every((text) => /^(?:!0|!1|true|false)$/.test(text))) return '{ return true; }';
  if (/createElement/.test(source.slice(fn.start, fn.end)) && returns.every((node) => node.type === 'Identifier')) return '{ return document.createDocumentFragment(); }';
  return '';
}

/** Entries of a menu / tab list that only open a dependency report. */
function findHostMenus(source: string, program: Node): { array: Node; index: number }[] {
  const out: { array: Node; index: number }[] = [];
  const visit = (node: Node) => {
    if (node.type === 'ArrayExpression' && node.elements.length >= 3) {
      const items = node.elements as (Node | null)[];
      const shapes = items.map((item) => (item?.type === 'ObjectExpression' ? item.properties.filter((prop: Node) => prop.type === 'Property' && !prop.computed).map((prop: Node) => prop.key.name ?? prop.key.value).sort().join(',') : null));
      items.forEach((item, index) => {
        if (!item || item.type !== 'ObjectExpression') return;
        const alike = shapes.filter((shape, other) => other !== index && shape !== null && shape.split(',').filter((key: string) => shapes[index]!.split(',').includes(key)).length >= 2).length;
        if (alike < 2) return;
        const texts = item.properties.filter((prop: Node) => prop.type === 'Property' && prop.value.type === 'Literal' && typeof prop.value.value === 'string').map((prop: Node) => prop.value.value as string);
        const label = texts.filter(wordy).join(' ');
        if (label.length < 80 && CHECK_NAME.test(label) && (HOST.test(label) || /环境|依赖|扩展|插件/.test(label)) && !HOST_WRITES.test(source.slice(item.start, item.end))) out.push({ array: node, index });
      });
    }
    childNodes(node).forEach(visit);
  };
  visit(program);
  return out;
}

const parentsOf = (program: Node): Map<Node, Node> => {
  const map = new Map<Node, Node>();
  const visit = (node: Node) => childNodes(node).forEach((child) => { map.set(child, node); visit(child); });
  visit(program);
  return map;
};

function scriptEdits(source: string, where: string, notes: FrontNote[], issues: FrontIssue[]): Edit[] {
  const edits: Edit[] = [];
  const touchesTop = /\btop\b/.test(source);
  const imports = /\bimport\s*\(/.test(source);
  const checks = HOST.test(source) && CHECK.test(source);
  if (/\bnew\s+Function\s*\(|(?<![\w$.])eval\s*\(/.test(source)) notes.push({ where, what: 'dynamic-code', snippet: clip(/.{0,60}(?:new\s+Function\s*\(|(?<![\w$.])eval\s*\().{0,80}/.exec(source)?.[0] ?? ''), count: 1 });
  if (!touchesTop && !imports && !checks) return edits;
  let program: Node;
  try {
    program = parseScript(source);
  } catch (error) {
    // Replacement slots or macros can make a snippet unparsable on its own; window access is still recognisable.
    for (const match of source.matchAll(/\b(window|self|globalThis)\.top\b|(?<![\w$.])top(?=\.(?:document|window|jQuery|\$|SillyTavern|TavernHelper|Mvu|location|eventSource)\b)/g)) edits.push({ start: match.index, end: match.index + match[0].length, text: match[1] ? `${match[1]}.parent` : 'parent' });
    for (const match of source.matchAll(/(?<![\w$.])import(?=\s*\()/g)) edits.push({ start: match.index, end: match.index + 6, text: '__import' });
    if (checks && density([...source.matchAll(/'([^'\n]{4,400})'|"([^"\n]{4,400})"|`([^`]{4,400})`/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? '')).share > 0.5) issues.push({ code: 'front-unparsed', where, line: 1, message: `含宿主依赖提示的脚本无法解析：${(error as Error).message}`, snippet: clip(source) });
    return edits;
  }
  const scopes = analyzeScopes(program);
  if (touchesTop) { const count = rewriteTop(program, scopes, edits); if (count) notes.push({ where, what: 'top-window', snippet: '', count }); }
  if (imports) { const count = rewriteImports(program, edits); if (count) notes.push({ where, what: 'dynamic-import', snippet: '', count }); }
  if (checks) {
    const parents = parentsOf(program);
    for (const fn of findHostFunctions(source, program)) {
      const ignored = returnIgnored(fn, scopes, parents);
      const body = ignored ? '{}' : neutralReturn(fn, source);
      const snippet = clip(source.slice(fn.start, fn.end), 260);
      if (!body) { issues.push({ code: 'host-panel-entangled', where, line: lineAt(source, fn.start), message: '宿主依赖自检面板的返回值被别处使用，无法自动摘除', snippet }); continue; }
      edits.push({ start: fn.body.start, end: fn.body.end, text: body });
      notes.push({ where, what: 'host-function', snippet, count: 1 });
    }
    for (const { array, index } of findHostMenus(source, program)) {
      const items = array.elements as Node[];
      const item = items[index]!;
      const start = index > 0 ? items[index - 1]!.end : item.start;
      const end = index > 0 ? item.end : (items[index + 1]?.start ?? item.end);
      edits.push({ start, end, text: '' });
      notes.push({ where, what: 'host-menu', snippet: clip(source.slice(item.start, item.end)), count: 1 });
    }
  }
  return edits;
}

function settleEdits(source: string, edits: Edit[]): string {
  const sorted = [...edits].sort((a, b) => a.start - b.start || b.end - a.end);
  const kept: Edit[] = [];
  let reach = -1;
  for (const edit of sorted) {
    if (edit.start < reach) continue;
    kept.push(edit);
    reach = Math.max(reach, edit.end);
  }
  return kept.length ? applyEdits(source, kept) : source;
}

export function prepareScript(source: string, where: string): FrontResult {
  const notes: FrontNote[] = [];
  const issues: FrontIssue[] = [];
  return { text: settleEdits(source, scriptEdits(source, where, notes, issues)), notes, issues };
}

// ---------------------------------------------------------------- markup

const childrenOf = (node: Tree): Tree[] => ('content' in node ? (node.content as DefaultTreeAdapterMap['documentFragment']).childNodes : 'childNodes' in node ? node.childNodes : []) as Tree[];
const isElement = (node: Tree): node is Element => 'tagName' in node;
const attr = (node: Element, name: string) => node.attrs.find((item) => item.name === name)?.value ?? null;
const SILENT = new Set(['script', 'style', 'template', 'noscript']);

function textOf(node: Tree): string {
  if (node.nodeName === '#text') return (node as DefaultTreeAdapterMap['textNode']).value;
  if (isElement(node) && SILENT.has(node.tagName)) return '';
  return childrenOf(node).map(textOf).join(' ');
}

const LIVE = new Set(['iframe', 'canvas', 'textarea', 'input', 'select', 'video', 'audio', 'form', 'script']);
const hasLive = (node: Tree): boolean => childrenOf(node).some((child) => (isElement(child) && LIVE.has(child.tagName)) || hasLive(child));

function panelScore(node: Element): boolean {
  const text = textOf(node).replace(/\s+/g, ' ').trim();
  const names = node.attrs.filter((item) => item.name === 'id' || item.name === 'class' || item.name.startsWith('data-') || item.name === 'aria-label' || item.name === 'title').map((item) => `${item.name} ${item.value}`).join(' ');
  const parts = text.split(/[。！？!?；;\n]|\s{2,}/).filter(Boolean);
  const facts = density(parts.length > 1 ? parts : [text]);
  if (CHECK_NAME.test(names)) return text === '' || facts.hosts > 0 || facts.checks > 0;
  return text.length >= 12 && facts.hosts >= 1 && facts.checks >= 1 && facts.share >= 0.7 && !hasLive(node);
}

function findPanels(node: Tree, out: Element[]): void {
  for (const child of childrenOf(node)) {
    if (!isElement(child) || SILENT.has(child.tagName)) continue;
    if (['html', 'head', 'body'].includes(child.tagName) || !panelScore(child)) { findPanels(child, out); continue; }
    // Descend to the smallest element that still holds the whole report.
    let target = child;
    for (;;) {
      const inner = childrenOf(target).filter(isElement).filter((item) => !SILENT.has(item.tagName));
      const heir = inner.find((item) => panelScore(item) && textOf(item).replace(/\s+/g, '').length >= textOf(target).replace(/\s+/g, '').length * 0.95);
      if (!heir || CHECK_NAME.test(target.attrs.map((item) => `${item.name} ${item.value}`).join(' '))) break;
      target = heir;
    }
    out.push(target);
  }
}

const SCRIPT_TYPES = /^(?:|module|text\/javascript|application\/javascript|text\/babel)$/i;

/** Markup of any size: a whole document, a fragment, or a message with fenced page code in it. */
export function prepareMarkup(source: string, where: string): FrontResult {
  const notes: FrontNote[] = [];
  const issues: FrontIssue[] = [];
  if (!/<[a-z!/]/i.test(source)) return { text: source, notes, issues };
  const whole = /<(?:!doctype|html|head|body)\b/i.test(source);
  const tree: Tree = whole ? parse(source, { sourceCodeLocationInfo: true }) : parseFragment(source, { sourceCodeLocationInfo: true });
  const edits: Edit[] = [];
  let index = 0;
  const visit = (node: Tree) => {
    for (const child of childrenOf(node)) {
      if (isElement(child)) {
        for (const item of child.attrs) {
          if (!/^on[a-z]+$/.test(item.name) || !/\btop\b|\bimport\s*\(/.test(item.value)) continue;
          const at = child.sourceCodeLocation?.attrs?.[item.name];
          if (!at) continue;
          const raw = source.slice(at.startOffset, at.endOffset);
          const changed = raw.replace(/\b(window|self|globalThis)\.top\b/g, '$1.parent').replace(/(?<![\w$.-])top(?=\.(?:document|window|jQuery|\$|SillyTavern|TavernHelper|Mvu|location)\b)/g, 'parent').replace(/(?<![\w$.])import(?=\s*\()/g, '__import');
          if (changed !== raw) edits.push({ start: at.startOffset, end: at.endOffset, text: changed });
        }
        if (child.tagName === 'script') {
          index += 1;
          const place = child.sourceCodeLocation;
          if (!place?.startTag || !place.endTag || attr(child, 'src') || !SCRIPT_TYPES.test(attr(child, 'type') ?? '')) continue;
          const start = place.startTag.endOffset;
          const code = source.slice(start, place.endTag.startOffset);
          for (const edit of scriptEdits(code, `${where}#script${index}`, notes, issues)) edits.push({ start: start + edit.start, end: start + edit.end, text: edit.text });
          continue;
        }
      }
      visit(child);
    }
  };
  visit(tree);
  if (HOST.test(source) || CHECK_NAME.test(source)) {
    const panels: Element[] = [];
    findPanels(tree, panels);
    for (const panel of panels) {
      const place = panel.sourceCodeLocation;
      if (!place) continue;
      const hooks = panel.attrs.filter((item) => item.name === 'id' || item.name === 'class' || item.name.startsWith('data-')).flatMap((item) => (item.name.startsWith('data-') ? [item.name] : item.value.split(/\s+/))).filter((item) => item.length > 2);
      const outside = source.slice(0, place.startOffset) + source.slice(place.endOffset);
      const used = hooks.some((hook) => new RegExp(`(?:querySelector(?:All)?|getElementById|closest|\\$)\\([^)]*${hook.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(outside));
      // Scripts that look the element up keep an inert anchor, otherwise nothing remains.
      const open = place.startTag ? source.slice(place.startTag.startOffset, place.startTag.endOffset) : '';
      const stub = used && open ? `${open.replace(/\s(?:style|hidden|open)(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+))?/gi, '').replace(/\/?>$/, ' hidden style="display:none!important">')}</${panel.tagName}>` : '';
      edits.push({ start: place.startOffset, end: place.endOffset, text: stub });
      notes.push({ where, what: 'host-panel', snippet: clip(textOf(panel)), count: 1 });
    }
  }
  return { text: settleEdits(source, edits), notes, issues };
}

const MARKUP = /<(?:!doctype|html|body|script|style|div|section|template|details|main)\b/i;
const CODE = /\b(?:function|=>|const|let|var|import)\b/;

/** Walks extension data; markup, code and compressed payloads inside it get the same treatment. */
export function prepareBundle(value: unknown, where: string): { value: Json; notes: FrontNote[]; issues: FrontIssue[]; texts: string[] } {
  const notes: FrontNote[] = [];
  const issues: FrontIssue[] = [];
  const texts: string[] = [];
  const text = (source: string, path: string): string => {
    if (source.length > 60 && /^H4sI[\w+/=\s]+$/.test(source.slice(0, 4000))) {
      try {
        const plain = gunzipSync(Buffer.from(source, 'base64')).toString('utf8');
        const next = text(plain, path);
        return next === plain ? source : gzipSync(Buffer.from(next, 'utf8'), { level: 9 }).toString('base64');
      } catch { return source; }
    }
    if (source.length < 40) return source;
    const result = MARKUP.test(source) ? prepareMarkup(source, path) : CODE.test(source) && /[;{}]/.test(source) && source.length > 200 ? prepareScript(source, path) : null;
    texts.push(result?.text ?? source);
    if (!result) return source;
    notes.push(...result.notes);
    issues.push(...result.issues);
    return result.text;
  };
  const walk = (node: unknown, path: string): Json => {
    if (typeof node === 'string') return text(node, path);
    if (Array.isArray(node)) return node.map((item, index) => walk(item, `${path}[${index}]`));
    if (isPlainObject(node)) return Object.fromEntries(Object.entries(node).map(([key, item]) => [key, walk(item, `${path}.${key}`)]));
    return (node ?? null) as Json;
  };
  return { value: walk(value, where), notes, issues, texts };
}

// ---------------------------------------------------------------- external origins

type MediaKind = UiFile['media'][number]['kind'];
const KIND_BY_EXT: [RegExp, MediaKind][] = [
  [/\.(?:png|jpe?g|webp|gif|avif|bmp|svg|ico|apng)$/i, 'image'], [/\.(?:mp3|ogg|wav|m4a|flac|aac|opus|weba)$/i, 'audio'], [/\.(?:mp4|webm|mov|m4v|ogv)$/i, 'video'],
  [/\.(?:woff2?|ttf|otf|eot)$/i, 'font'], [/\.(?:m?js|cjs)$|\/\+esm$/i, 'script'], [/\.css$/i, 'style'], [/\.(?:json|jsonl|txt|moc3?|skel|atlas|bin|glb|gltf|wasm|yaml|csv)$/i, 'data'], [/\.html?$/i, 'frame'],
];
const NAMESPACES = /^(?:www\.w3\.org|schema\.org|ns\.adobe\.com|purl\.org|www\.inkscape\.org|sodipodi\.sourceforge\.net|xmlns\.com|example\.(?:com|org)|localhost|127\.0\.0\.1|reactjs\.org|react\.dev|vuejs\.org|json-schema\.org|developer\.mozilla\.org|tailwindcss\.com|creativecommons\.org)$/i;
const URL_PATTERN = /(?<![\w])(https?|wss?):\/\/([a-z0-9](?:[a-z0-9.-]*[a-z0-9])?)(:\d{2,5})?(\/[^\s"'`<>\\)\]}，。；、）】]*)?/gi;

/** Origins that answer with redirects or references to a second host. */
const COMPANIONS: [string, string[]][] = [
  ['https://fonts.googleapis.com', ['https://fonts.gstatic.com']], ['https://github.com', ['https://raw.githubusercontent.com', 'https://objects.githubusercontent.com', 'https://release-assets.githubusercontent.com']],
  ['https://fonts.googleapis.cn', ['https://fonts.gstatic.cn']], ['https://fontsapi.zeoseven.com', ['https://static.zeoseven.com']],
];

export interface OriginScan { csp: PackCsp; media: UiFile['media']; dynamic: string[] }

export function scanOrigins(texts: Iterable<string>): OriginScan {
  const resource = new Set<string>();
  const connect = new Set<string>();
  const frame = new Set<string>();
  const media = new Map<string, UiFile['media'][number]>();
  const dynamic = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/https?:\/\/(?:\$\{[^}]{1,60}\}|['"`]\s*\+\s*[\w$.]+)[^\s'"`]{0,60}/g)) dynamic.add(clip(match[0], 120));
    for (const match of text.matchAll(URL_PATTERN)) {
      const [raw, scheme, host, port] = match as unknown as [string, string, string, string | undefined];
      if (!host.includes('.') || NAMESPACES.test(host)) continue;
      const before = text.slice(Math.max(0, match.index - 90), match.index);
      const lineStart = before.slice(before.lastIndexOf('\n') + 1);
      if (/(?:^|\s)\/\/[^'"`]*$|\/\*[^*]*$|^\s*\*\s/.test(lineStart) && !/['"`(=]\s*$/.test(before)) continue;
      if (/<a\b[^>]*\bhref\s*=\s*["']?$/i.test(before) || /\b(?:xmlns(?::\w+)?|sourceMappingURL)\s*=\s*["']?$/i.test(before)) continue;
      const origin = `${scheme.toLowerCase()}://${host.toLowerCase()}${port ?? ''}`;
      const clean = raw.replace(/[?#].*$/, '').replace(/[.,;:]+$/, '');
      const byExt = KIND_BY_EXT.find(([pattern]) => pattern.test(clean))?.[1] ?? null;
      const socket = /^wss?$/i.test(scheme);
      const fetched = /(?:fetch|axios(?:\.\w+)?|XMLHttpRequest|\.open|EventSource|WebSocket|\$\.(?:get|post|getJSON|ajax)|loadJSON|\.load)\s*\(\s*(?:['"]\w+['"]\s*,\s*)?["'`]?$/i.test(before);
      const framed = byExt === 'frame' || /<iframe\b[^>]*\bsrc\s*=\s*["']?$|\biframe\w*\.src\s*=\s*["'`]?$/i.test(before);
      const kind: MediaKind = framed ? 'frame' : byExt ?? 'other';
      if (socket || fetched) connect.add(origin);
      if (framed) frame.add(origin);
      if (!socket && !framed) {
        resource.add(origin);
        // Base addresses are joined with file names at run time and may be fetched as well as displayed.
        if (kind === 'data' || (kind === 'other' && (/\/$/.test(clean) || /^api\.|\/api(?:\/|$)|\/v\d(?:\/|$)/i.test(`${host}${clean.slice(clean.indexOf(host) + host.length)}`)))) connect.add(origin);
      }
      const url = clean.length > 300 ? clean.slice(0, 300) : clean;
      const known = media.get(url);
      if (known) known.uses += 1;
      else if (media.size < 6000) media.set(url, { url, kind, uses: 1 });
    }
  }
  for (const [from, extra] of COMPANIONS) if (resource.has(from)) extra.forEach((origin) => resource.add(origin));
  const sorted = (set: Set<string>) => [...set].sort();
  return { csp: { resourceDomains: sorted(resource), connectDomains: sorted(connect), frameDomains: sorted(frame), baseUriDomains: [] }, media: [...media.values()], dynamic: [...dynamic].slice(0, 60) };
}

/** Libraries every message frame of the original host carries; injected only when page code relies on them. */
export function detectLibraries(texts: string[]): string[] {
  const has = (pattern: RegExp) => texts.some((text) => pattern.test(text));
  const out = ['jquery', 'lodash', 'yaml', 'zod', 'toastr'];
  if (has(/\bVue\b(?:Router)?\s*[.,;)]|\bfrom\s*['"]vue['"]|=\s*Vue\b/)) out.push('vue');
  if (has(/\bVueRouter\b/)) out.push('vue-router');
  if (has(/\bfa-(?:solid|regular|brands|\w+)\b|\bfa[srb]?\s+fa-/)) out.push('font-awesome');
  if (has(/\.(?:draggable|resizable|sortable|droppable|dialog)\(\s*[{)'"]/)) out.push('jquery-ui');
  if (has(/class(?:Name)?=["'][^"']*\b(?:flex|grid|px-\d|py-\d|text-(?:sm|lg|xs)|bg-\w+-\d{2,3})\b[^"']*\b(?:items-center|justify-\w+|gap-\d|rounded(?:-\w+)?|p-\d|m-\d)\b/)) out.push('tailwind');
  return out;
}
