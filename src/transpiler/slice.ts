/**
 * Cuts a host script down to the part that decides state, prompts and lore.
 *
 * Statements directly executed when the script loads (including those inside immediately invoked functions and
 * one-shot setup functions) become units. Units start from what the engine actually calls — handlers of engine
 * phases, host writes, anything whose effect cannot be named — and pull in what they reference. Page code,
 * listeners of repaint-only events and definitions nobody reaches fall away. When an effect is unclear the unit
 * stays, so the result can only be too large, never too small; the caller additionally compares runs.
 */
import { MVU_EVENTS, IFRAME_EVENTS, TAVERN_EVENTS, phaseOf } from '../shared/host-events';
import { applyEdits, parseScript } from '../sandbox/module-transform';
import { analyzeScopes, childNodes, isFunction, patternNames, type Binding, type Node, type Scope, type ScopeInfo } from './js-scope';

export interface SliceEvent { name: string; kept: boolean; line: number }
export interface ScriptFragment {
  start: number; end: number; line: number; layer: 'page' | 'rule' | 'shared';
  event?: string; effects: string[];
}
export interface ScriptLayers {
  /** Unoptimized executable layer, used for validation and conservative recovery. */
  ruleCode: string;
  pageCode: string;
  fragments: ScriptFragment[];
  native: { start: number; end: number; via: 'framework' | 'memory' }[];
}
export interface SliceResult {
  code: string;
  before: number;
  after: number;
  events: SliceEvent[];
  /** Global names the remaining code defines. */
  provides: string[];
  /** Host functions the remaining code calls. */
  hosts: string[];
  removed: { statements: number; characters: number };
}

type Atom =
  | { k: 'bind'; b: Binding }
  | { k: 'glob'; name: string }
  | { k: 'page' }
  | { k: 'event'; name: string | null }
  | { k: 'keep'; why: string };

interface Unit {
  node: Node;
  frame: Unit | null;
  declares: Binding[];
  atoms: Atom[];
  /** Statement-level parts that share one statement (declarators, comma expressions). */
  part: boolean;
  isReturn: boolean;
  live: boolean;
}
interface Container { statements: { node: Node; units: Unit[] }[] }

const PAGE_OBJECTS = new Set(['document', 'location', 'HTMLElement', 'Element', 'Node', 'customElements', 'history', 'screen', 'visualViewport', 'CSS', 'navigator', 'speechSynthesis', 'getComputedStyle', 'matchMedia', 'Swal']);
const PAGE_CALLS = new Set(['alert', 'confirm', 'prompt', 'getComputedStyle', 'matchMedia', 'scrollTo', 'scrollBy', 'scroll', 'open', 'close', 'focus', 'blur', 'print', 'addEventListener', 'removeEventListener', 'dispatchEvent', 'postMessage', 'getSelection', 'reloadIframe', 'refreshOneMessage', 'retrieveDisplayedMessage', 'playAudio', 'pauseAudio']);
const PAGE_CLASSES = new Set(['EventTarget', 'MediaRecorder', 'MediaStream', 'MediaSource', 'HTMLAudioElement', 'HTMLVideoElement', 'HTMLMediaElement', 'MutationObserver', 'ResizeObserver', 'IntersectionObserver', 'PerformanceObserver', 'Image', 'Audio', 'AudioContext', 'webkitAudioContext', 'Event', 'CustomEvent', 'KeyboardEvent', 'MouseEvent', 'DOMParser', 'BroadcastChannel', 'CSSStyleSheet', 'FontFace', 'Option']);
const PURE_CLASSES = new Set(['Map', 'Set', 'WeakMap', 'WeakSet', 'WeakRef', 'Date', 'RegExp', 'Error', 'TypeError', 'RangeError', 'URL', 'URLSearchParams', 'AbortController', 'TextEncoder', 'TextDecoder', 'Blob', 'Array', 'Object', 'Uint8Array', 'Uint16Array', 'Uint32Array', 'Int32Array', 'Float32Array', 'Float64Array', 'ArrayBuffer', 'DataView', 'Proxy', 'Intl', 'FinalizationRegistry']);
const PURE_CALLS = new Set([
  'String', 'Number', 'Boolean', 'Array', 'Object', 'Symbol', 'BigInt', 'RegExp', 'Date', 'Error', 'TypeError', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI', 'escape', 'unescape',
  'structuredClone', 'atob', 'btoa', 'clearTimeout', 'clearInterval', 'cancelAnimationFrame', 'cancelIdleCallback', 'getVariables', 'getAllVariables', 'getChatMessages', 'getLastMessageId', 'getCurrentMessageId', 'getScriptId', 'getScriptName', 'getButtonEvent',
  'getWorldbookNames', 'getCharWorldbookNames', 'getChatWorldbookName', 'getGlobalWorldbookNames', 'getCurrentCharPrimaryLorebook', 'getCharLorebooks', 'getLorebooks', 'getIframeName', 'getTavernHelperVersion', 'getFrontendVersion', 'getTavernVersion', 'getScriptButtons',
  'getCurrentCharacterName', 'getCharData', 'getCharAvatarPath', 'getTavernRegexes', 'substitudeMacros', 'errorCatched',
]);
const PURE_SPACES = new Set(['Object', 'Array', 'Math', 'JSON', 'Number', 'String', 'Reflect', 'Symbol', 'Date', 'Promise', 'Intl', 'console', 'BigInt', 'URL', 'performance', 'RegExp', 'crypto', 'AbortSignal']);
const TARGET_FIRST = new Set(['assign', 'defineProperty', 'defineProperties', 'setPrototypeOf', 'freeze', 'seal', 'preventExtensions', 'set', 'deleteProperty']);
const TIMERS = new Set(['setTimeout', 'setInterval', 'requestAnimationFrame', 'requestIdleCallback', 'queueMicrotask', 'setImmediate']);
const REGISTER = new Set(['eventOn', 'eventOnce', 'eventMakeLast', 'eventMakeFirst', 'eventOnButton']);
const REGISTER_METHODS = new Set(['on', 'once', 'makeLast', 'makeFirst', 'addListener']);
const PURE_METHODS = new Set([
  'map', 'filter', 'slice', 'get', 'has', 'includes', 'join', 'split', 'trim', 'trimStart', 'trimEnd', 'replace', 'replaceAll', 'test', 'exec', 'match', 'matchAll', 'toString', 'toFixed', 'concat', 'flat', 'flatMap', 'find', 'findIndex', 'findLast', 'findLastIndex',
  'indexOf', 'lastIndexOf', 'some', 'every', 'reduce', 'reduceRight', 'forEach', 'keys', 'values', 'entries', 'at', 'charAt', 'charCodeAt', 'codePointAt', 'startsWith', 'endsWith', 'padStart', 'padEnd', 'repeat', 'substring', 'substr', 'toLowerCase', 'toUpperCase',
  'normalize', 'localeCompare', 'getTime', 'toISOString', 'valueOf', 'hasOwnProperty', 'isPrototypeOf', 'propertyIsEnumerable', 'then', 'catch', 'finally', 'toSorted', 'toReversed', 'with', 'search', 'getContext', 'toJSON', 'toLocaleString', 'description', 'next',
]);
const MUTATING = new Set(['push', 'pop', 'shift', 'unshift', 'splice', 'sort', 'reverse', 'fill', 'set', 'add', 'delete', 'clear', 'copyWithin']);
const GLOBAL_NAMES = new Set(['window', 'globalThis', 'self', 'top', 'parent', 'frames', 'global']);
/** Value libraries: everything chained off them builds new values, except the listed in-place helpers. */
const VALUE_LIBRARIES = new Set(['z', '_', 'lodash', 'YAML', 'JSON5', 'math']);
const IN_PLACE = new Set(['set', 'setWith', 'unset', 'assign', 'assignIn', 'extend', 'merge', 'mergeWith', 'defaults', 'defaultsDeep', 'pull', 'pullAll', 'pullAt', 'remove', 'update', 'updateWith', 'fill', 'reverse', 'bindAll']);
const HOST_OBJECTS = new Set(['Mvu', 'TavernHelper', 'SillyTavern', 'EjsTemplate', 'localStorage', 'sessionStorage', 'indexedDB']);

class Slicer {
  private readonly info: ScopeInfo;
  private readonly ast: Node;
  private readonly aliases = new Set<Binding>();
  private readonly owner = new Map<Node, Unit>();
  private readonly containers: Container[] = [];
  private readonly setup = new Map<Node, Unit>();
  private readonly declared = new Map<Binding, Unit[]>();
  private readonly mutators = new Map<Binding, Unit[]>();
  private readonly globWriters = new Map<string, Unit[]>();
  private readonly summaries = new Map<Node, { atoms: Atom[]; calls: Set<Node> }>();
  private readonly closures = new Map<Node, Atom[]>();
  private readonly events: { name: string | null; node: Node; unit: Unit | null }[] = [];
  private readonly mentioned = new Set<string>();
  private readonly queue: Unit[] = [];
  private readonly valueUsed = new Set<Unit>();

  constructor(private readonly source: string, private readonly keepEvent: (name: string) => boolean, private readonly wanted: ReadonlySet<string>) {
    this.ast = parseScript(source);
    this.info = analyzeScopes(this.ast);
  }

  // -- Resolution helpers -------------------------------------------------------------------------

  private binding(node: Node): Binding | null {
    return this.info.target.get(node) ?? null;
  }

  private strip(node: Node): Node {
    let current = node;
    while (/^(?:ChainExpression|ParenthesizedExpression)$/.test(current.type)) current = current.expression as Node;
    return current;
  }

  private propertyName(node: Node): string | null {
    if (!node.computed) return node.property.name ?? null;
    const value = this.constant(node.property);
    return typeof value === 'string' ? value : null;
  }

  /** The single initializer of a binding that is never written again. */
  private initOf(binding: Binding): Node | null {
    if (binding.writes.length || binding.decls.length !== 1) return null;
    const decl = binding.decls[0]!;
    return decl.type === 'VariableDeclarator' && decl.id.type === 'Identifier' ? (decl.init as Node | null) : null;
  }

  private constant(raw: Node, depth = 0): string | number | null {
    const node = this.strip(raw);
    if (depth > 6) return null;
    if (node.type === 'Literal' && (typeof node.value === 'string' || typeof node.value === 'number')) return node.value;
    if (node.type === 'TemplateLiteral' && node.expressions.length === 0) return node.quasis[0].value.cooked;
    if (node.type === 'BinaryExpression' && node.operator === '+') {
      const [a, b] = [this.constant(node.left, depth + 1), this.constant(node.right, depth + 1)];
      return a === null || b === null ? null : typeof a === 'number' && typeof b === 'number' ? a + b : `${a}${b}`;
    }
    if (node.type === 'Identifier') {
      const binding = this.binding(node);
      const init = binding && this.initOf(binding);
      return init ? this.constant(init, depth + 1) : null;
    }
    return null;
  }

  private eventName(raw: Node, depth = 0): string | null {
    const node = this.strip(raw);
    if (depth > 8) return null;
    const literal = this.constant(node);
    if (typeof literal === 'string') return literal;
    if (node.type === 'MemberExpression') {
      const name = this.propertyName(node);
      if (!name) return null;
      const holder = this.source.slice(node.object.start, node.object.end);
      if (/iframe/i.test(holder) && IFRAME_EVENTS[name]) return IFRAME_EVENTS[name]!;
      return (MVU_EVENTS as Record<string, string>)[name] ?? TAVERN_EVENTS[name] ?? IFRAME_EVENTS[name] ?? null;
    }
    if (node.type === 'LogicalExpression') {
      if (node.operator === '&&') return this.eventName(node.right, depth + 1);
      return this.eventName(node.left, depth + 1) ?? this.eventName(node.right, depth + 1);
    }
    if (node.type === 'ConditionalExpression') return this.eventName(node.consequent, depth + 1) ?? this.eventName(node.alternate, depth + 1);
    if (node.type === 'Identifier') {
      const binding = this.binding(node);
      const init = binding && this.initOf(binding);
      return init ? this.eventName(init, depth + 1) : null;
    }
    if (node.type === 'CallExpression' && /getButtonEvent$/.test(this.source.slice(node.callee.start, node.callee.end))) return `button:${node.arguments[0] ? this.constant(node.arguments[0]) ?? '*' : '*'}`;
    return null;
  }

  private isGlobalObject(raw: Node | null, depth = 0): boolean {
    if (!raw || depth > 6) return false;
    const node = this.strip(raw);
    if (node.type === 'Identifier') {
      const binding = this.binding(node);
      if (!binding) return GLOBAL_NAMES.has(node.name);
      if (this.aliases.has(binding)) return true;
      const init = this.initOf(binding);
      return Boolean(init) && this.isGlobalObject(init, depth + 1);
    }
    if (node.type === 'MemberExpression') {
      const name = this.propertyName(node);
      return Boolean(name) && GLOBAL_NAMES.has(name!) && this.isGlobalObject(node.object, depth + 1);
    }
    if (node.type === 'ConditionalExpression') return this.isGlobalObject(node.consequent, depth + 1) && this.isGlobalObject(node.alternate, depth + 1);
    if (node.type === 'LogicalExpression') return this.isGlobalObject(node.left, depth + 1) || this.isGlobalObject(node.right, depth + 1);
    return false;
  }

  /** Name of the global a node refers to directly: `foo` or `window.foo`. */
  private globalName(raw: Node): string | null {
    const node = this.strip(raw);
    if (node.type === 'Identifier') return this.binding(node) ? null : node.name;
    if (node.type === 'MemberExpression' && this.isGlobalObject(node.object)) return this.propertyName(node);
    return null;
  }

  private isPage(raw: Node | null, seen = new Set<Binding>()): boolean {
    if (!raw) return false;
    const node = this.strip(raw);
    const global = this.globalName(node);
    if (global !== null) return PAGE_OBJECTS.has(global);
    if (node.type === 'Identifier') {
      const binding = this.binding(node)!;
      if (seen.has(binding)) return false;
      seen.add(binding);
      const init = this.initOf(binding);
      return this.isPage(init, seen);
    }
    if (node.type === 'NewExpression') return PAGE_CLASSES.has(this.globalName(node.callee) ?? '');
    if (node.type === 'MemberExpression') return this.isPage(node.object, seen);
    if (node.type === 'CallExpression') {
      const callee = this.strip(node.callee);
      const name = this.globalName(callee);
      if (name === '$' || name === 'jQuery') return !(node.arguments[0] && isFunction(this.strip(node.arguments[0])));
      return callee.type === 'MemberExpression' && this.isPage(callee.object, seen);
    }
    if (node.type === 'AwaitExpression') return this.isPage(node.argument, seen);
    if (node.type === 'LogicalExpression') return this.isPage(node.left, seen) || this.isPage(node.right, seen);
    return false;
  }

  /** Function bodies an expression may evaluate to; null when some of them are unknown. */
  private functionsOf(raw: Node, seen = new Set<Binding>()): Node[] | null {
    const node = this.strip(raw);
    if (isFunction(node)) return [node];
    if (/^Class/.test(node.type)) return [node];
    if (node.type === 'Identifier') {
      const binding = this.binding(node);
      if (!binding || seen.has(binding)) return binding ? [] : null;
      seen.add(binding);
      const found: Node[] = [];
      for (const decl of binding.decls) {
        if (isFunction(decl) && binding.kind === 'function') found.push(decl);
        else if (/^Class/.test(decl.type)) found.push(decl);
        else if (decl.type === 'VariableDeclarator' && decl.id.type === 'Identifier') {
          if (!decl.init) continue;
          const inner = this.functionsOf(decl.init, seen);
          if (!inner) return null;
          found.push(...inner);
        } else return null;
      }
      for (const write of binding.writes) {
        if (write.type !== 'AssignmentExpression' || write.left.type !== 'Identifier') return null;
        if (write.right.type === 'Literal') continue;
        const inner = this.functionsOf(write.right, seen);
        if (!inner) return null;
        found.push(...inner);
      }
      return found;
    }
    if (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression') {
      const [a, b] = node.type === 'LogicalExpression' ? [this.functionsOf(node.left, seen), this.functionsOf(node.right, seen)] : [this.functionsOf(node.consequent, seen), this.functionsOf(node.alternate, seen)];
      return a && b ? [...a, ...b] : null;
    }
    if (node.type === 'MemberExpression') {
      const object = this.strip(node.object);
      const name = this.propertyName(node);
      if (object.type === 'Identifier' && name) {
        const binding = this.binding(object);
        const init = binding && this.initOf(binding);
        const literal = init && this.objectLiteral(init);
        const property = literal?.properties.find((item: Node) => item.type === 'Property' && !item.computed && (item.key.name ?? item.key.value) === name);
        if (property && this.untouchedMember(binding!, name)) return this.functionsOf(property.value, seen);
      }
      return null;
    }
    if (node.type === 'CallExpression') {
      const callee = this.strip(node.callee);
      // `fn.bind(x)`, `debounce(fn)` and similar wrappers run the wrapped function.
      if (callee.type === 'MemberExpression' && this.propertyName(callee) === 'bind') return this.functionsOf(callee.object, seen);
    }
    return null;
  }

  private objectLiteral(raw: Node): Node | null {
    const node = this.strip(raw);
    if (node.type === 'ObjectExpression') return node;
    if (node.type === 'CallExpression' && node.arguments[0] && /^Object\.(?:freeze|seal|assign)$/.test(this.source.slice(node.callee.start, node.callee.end))) return this.objectLiteral(node.arguments[0]);
    return null;
  }

  private untouchedMember(binding: Binding, name: string): boolean {
    void name;
    return binding.writes.length === 0;
  }

  // -- Effects --------------------------------------------------------------------------------------

  private target(raw: Node, sink: Atom[]): void {
    const node = this.strip(raw);
    if (node.type === 'Identifier') {
      const binding = this.binding(node);
      sink.push(binding ? { k: 'bind', b: binding } : { k: 'glob', name: node.name });
      return;
    }
    if (node.type !== 'MemberExpression') {
      patternNames(node).forEach((id) => this.target(id, sink));
      if (!/Pattern$/.test(node.type)) sink.push({ k: 'keep', why: '赋值目标不明' });
      return;
    }
    if (this.isPage(node)) { sink.push({ k: 'page' }); return; }
    let base = node;
    while (true) {
      if (this.isGlobalObject(base.object)) {
        const name = this.propertyName(base);
        sink.push(name ? { k: 'glob', name } : { k: 'keep', why: '写入动态全局名' });
        return;
      }
      const next = this.strip(base.object);
      if (next.type === 'MemberExpression') { base = next; continue; }
      if (next.type === 'Identifier') {
        const binding = this.binding(next);
        if (!binding) sink.push(PAGE_OBJECTS.has(next.name) ? { k: 'page' } : HOST_OBJECTS.has(next.name) ? { k: 'keep', why: next.name } : { k: 'glob', name: next.name });
        else if (this.isPage(next)) sink.push({ k: 'page' }, { k: 'bind', b: binding });
        else sink.push(this.isFresh(binding) ? { k: 'bind', b: binding } : { k: 'keep', why: `改写外部对象 ${binding.name}` });
        return;
      }
      if (next.type === 'ThisExpression') return;
      if (next.type === 'CallExpression' || next.type === 'NewExpression' || next.type === 'ObjectExpression' || next.type === 'ArrayExpression') {
        if (this.isPage(next)) sink.push({ k: 'page' });
        else if (next.type === 'CallExpression') sink.push({ k: 'keep', why: '改写调用结果' });
        return;
      }
      sink.push({ k: 'keep', why: '赋值目标不明' });
      return;
    }
  }

  /** Values created here: mutating them matters only to code that reads the binding. */
  private isFresh(binding: Binding, seen = new Set<Binding>()): boolean {
    if (seen.has(binding)) return true;
    seen.add(binding);
    if (binding.kind === 'function' || binding.kind === 'class') return true;
    if (this.aliases.has(binding)) return false;
    const values = [...binding.decls.map((decl) => (decl.type === 'VariableDeclarator' && decl.id.type === 'Identifier' ? decl.init ?? 'none' : null)), ...binding.writes.map((write) => (write.type === 'AssignmentExpression' && write.left.type === 'Identifier' ? write.right : write.type === 'UpdateExpression' ? 'none' : null))];
    return values.every((value) => value !== null && (value === 'none' || this.freshExpression(value as Node, seen)));
  }

  private freshExpression(raw: Node, seen: Set<Binding>): boolean {
    const node = this.strip(raw);
    if (/^(?:ObjectExpression|ArrayExpression|Literal|TemplateLiteral|FunctionExpression|ArrowFunctionExpression|ClassExpression|UnaryExpression|BinaryExpression|UpdateExpression)$/.test(node.type)) return true;
    if (node.type === 'NewExpression') return true;
    if (node.type === 'ConditionalExpression') return this.freshExpression(node.consequent, seen) && this.freshExpression(node.alternate, seen);
    if (node.type === 'LogicalExpression') return this.freshExpression(node.left, seen) && this.freshExpression(node.right, seen);
    if (node.type === 'Identifier') { const binding = this.binding(node); return Boolean(binding) && this.isFresh(binding!, seen); }
    if (node.type === 'CallExpression') {
      const text = this.source.slice(node.callee.start, node.callee.end);
      return /^(?:Object\.(?:create|fromEntries|entries|keys|values)|Array\.(?:from|of)|JSON\.parse|structuredClone|String|Number|Boolean|Symbol|Math\.\w+)$/.test(text) || (/^Object\.(?:freeze|assign|seal)$/.test(text) && Boolean(node.arguments[0]) && this.freshExpression(node.arguments[0], seen)) || this.isPage(node);
    }
    return this.isPage(node);
  }

  private invoke(raw: Node, sink: Atom[], calls: Set<Node>, why: string): void {
    const functions = this.functionsOf(raw);
    if (functions) functions.forEach((fn) => calls.add(fn));
    else sink.push({ k: 'keep', why });
  }

  private callbacks(args: Node[], sink: Atom[], calls: Set<Node>): void {
    for (const raw of args) {
      const arg = this.strip(raw);
      if (isFunction(arg)) calls.add(arg);
      else if (arg.type === 'Identifier') this.functionsOf(arg)?.forEach((fn) => calls.add(fn));
      void sink;
    }
  }

  private effect(raw: Node | null, sink: Atom[], calls: Set<Node>, inFunction: boolean): void {
    if (!raw) return;
    const node = raw;
    switch (node.type) {
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': case 'Identifier': case 'Literal': case 'ThisExpression': case 'Super': case 'MetaProperty': case 'TemplateElement': case 'ImportDeclaration': case 'EmptyStatement': return;
      case 'ClassDeclaration': case 'ClassExpression':
        this.effect(node.superClass, sink, calls, inFunction);
        node.body.body.forEach((item: Node) => {
          if (item.type === 'StaticBlock') item.body.forEach((child: Node) => this.effect(child, sink, calls, inFunction));
          else {
            if (item.computed) this.effect(item.key, sink, calls, inFunction);
            if (item.type === 'PropertyDefinition' && item.static) this.effect(item.value, sink, calls, inFunction);
          }
        });
        return;
      case 'AssignmentExpression':
        this.effect(node.right, sink, calls, inFunction);
        if (node.left.type === 'MemberExpression') { this.effect(node.left.object, sink, calls, inFunction); if (node.left.computed) this.effect(node.left.property, sink, calls, inFunction); }
        this.target(node.left, sink);
        return;
      case 'UpdateExpression': this.target(node.argument, sink); return;
      case 'UnaryExpression':
        if (node.operator === 'delete') this.target(node.argument, sink);
        else this.effect(node.argument, sink, calls, inFunction);
        return;
      case 'AwaitExpression':
        this.effect(node.argument, sink, calls, inFunction);
        if (!inFunction && !this.isPage(node.argument)) sink.push({ k: 'keep', why: 'await' });
        return;
      case 'YieldExpression': case 'ReturnStatement': case 'ThrowStatement': case 'BreakStatement': case 'ContinueStatement':
        this.effect(node.argument ?? null, sink, calls, inFunction);
        if (!inFunction) sink.push({ k: 'keep', why: '控制流' });
        return;
      case 'ImportExpression': case 'DebuggerStatement': sink.push({ k: 'keep', why: '动态导入' }); return;
      case 'TaggedTemplateExpression':
        this.effect(node.quasi, sink, calls, inFunction);
        if (this.source.slice(node.tag.start, node.tag.end) !== 'String.raw') this.invoke(node.tag, sink, calls, '标签模板');
        return;
      case 'CallExpression': this.call(node, sink, calls, inFunction); return;
      case 'NewExpression': this.construct(node, sink, calls, inFunction); return;
      default: childNodes(node).forEach((child) => this.effect(child, sink, calls, inFunction));
    }
  }

  private construct(node: Node, sink: Atom[], calls: Set<Node>, inFunction: boolean): void {
    node.arguments.forEach((arg: Node) => this.effect(arg, sink, calls, inFunction));
    const name = this.globalName(node.callee);
    if (name !== null) {
      if (name === 'Promise') this.callbacks(node.arguments, sink, calls);
      else if (PAGE_CLASSES.has(name)) sink.push({ k: 'page' });
      else if (!PURE_CLASSES.has(name) && !/Error$/.test(name)) sink.push({ k: 'keep', why: `new ${name}` });
      return;
    }
    const callee = this.strip(node.callee);
    if (callee.type === 'MemberExpression' && /^Intl$/.test(this.globalName(callee.object) ?? '')) return;
    this.invoke(callee, sink, calls, 'new 未知构造器');
  }

  private register(eventNode: Node | undefined, node: Node, sink: Atom[]): void {
    const name = !eventNode ? null : this.globalName(node.callee) === 'eventOnButton' ? 'button:' + (this.constant(eventNode) ?? '*') : this.eventName(eventNode);
    if (!this.events.some((item) => item.node === node)) this.events.push({ name, node, unit: null });
    sink.push({ k: 'event', name });
  }

  private call(node: Node, sink: Atom[], calls: Set<Node>, inFunction: boolean): void {
    const args = node.arguments as Node[];
    args.forEach((arg) => this.effect(arg, sink, calls, inFunction));
    const callee = this.strip(node.callee);
    if (isFunction(callee)) { calls.add(callee); this.callbacks(args, sink, calls); return; }
    const imported = callee.type === 'Identifier' && this.binding(callee)?.decls.find(d => d.type === 'ImportSpecifier')?.imported;
    const global = this.globalName(callee) ?? (imported && (imported.name ?? imported.value) || null);
    if (global !== null) {
      if (REGISTER.has(global)) { this.register(args[0], node, sink); return; }
      if (PURE_CALLS.has(global)) { if (global === 'errorCatched') this.callbacks(args, sink, calls); return; }
      if (PAGE_CALLS.has(global)) { sink.push({ k: 'page' }); return; }
      if (TIMERS.has(global)) { if (args[0]) this.invoke(args[0], sink, calls, '定时器回调不明'); return; }
      if (global === '$' || global === 'jQuery') {
        if (args[0] && isFunction(this.strip(args[0]))) this.callbacks([args[0]], sink, calls);
        else if (args[0] && this.strip(args[0]).type === 'Identifier' && this.functionsOf(args[0])?.length) this.callbacks([args[0]], sink, calls);
        else sink.push({ k: 'page' });
        return;
      }
      sink.push({ k: 'keep', why: global });
      return;
    }
    if (callee.type === 'MemberExpression') {
      this.effect(callee.object, sink, calls, inFunction);
      if (callee.computed) this.effect(callee.property, sink, calls, inFunction);
      const method = this.propertyName(callee);
      const holder = this.globalName(callee.object);
      if (method && REGISTER_METHODS.has(method) && /event(?:Source|s|Bus)?$/i.test(this.source.slice(callee.object.start, callee.object.end))) { this.register(args[0], node, sink); return; }
      if (this.isPage(callee.object)) {
        // `$(document).ready(fn)` and page listeners: ready callbacks run at load, listeners never do here.
        if (method === 'ready') this.callbacks(args, sink, calls);
        else sink.push({ k: 'page' });
        return;
      }
      if (method === 'ready' && args[0]) { this.callbacks(args, sink, calls); return; }
      if (holder !== null && PURE_SPACES.has(holder)) {
        if (method && TARGET_FIRST.has(method) && args[0] && /^(?:Object|Reflect)$/.test(holder)) {
          const first = this.strip(args[0]);
          if (this.isGlobalObject(first)) {
            const name = args[1] ? this.constant(args[1]) : null;
            if (/^(?:freeze|seal|preventExtensions)$/.test(method)) return;
            if (method === 'assign') args.slice(1).forEach((arg) => { const literal = this.objectLiteral(arg); if (literal) literal.properties.forEach((item: Node) => sink.push(item.type === 'Property' && !item.computed ? { k: 'glob', name: String(item.key.name ?? item.key.value) } : { k: 'keep', why: '合并到全局' })); else sink.push({ k: 'keep', why: '合并到全局' }); });
            else sink.push(typeof name === 'string' ? { k: 'glob', name } : { k: 'keep', why: '定义动态全局名' });
          } else if (first.type === 'Identifier' || first.type === 'MemberExpression') {
            if (method === 'freeze' && first.type === 'Identifier' && this.binding(first) && this.isFresh(this.binding(first)!)) sink.push({ k: 'bind', b: this.binding(first)! });
            else if (first.type === 'Identifier') { const binding = this.binding(first); sink.push(binding && this.isFresh(binding) ? { k: 'bind', b: binding } : { k: 'keep', why: `Object.${method}` }); } else this.target(first, sink);
          }
          return;
        }
        this.callbacks(args, sink, calls);
        return;
      }
      const library = this.libraryRoot(callee.object);
      if (library) {
        this.callbacks(args, sink, calls);
        if (method && IN_PLACE.has(method) && args[0] && this.strip(callee.object).type === 'Identifier') this.mutate(args[0], sink);
        return;
      }
      if (method === 'call' || method === 'apply') { this.invoke(callee.object, sink, calls, '间接调用'); this.callbacks(args, sink, calls); return; }
      const known = this.functionsOf(callee);
      if (known?.length) {
        known.forEach((fn) => calls.add(fn));
        const base = this.strip(callee.object);
        if (base.type === 'Identifier' && this.binding(base)) sink.push({ k: 'bind', b: this.binding(base)! });
        return;
      }
      if (method && PURE_METHODS.has(method)) { this.callbacks(args, sink, calls); return; }
      if (method && MUTATING.has(method)) { this.callbacks(args, sink, calls); this.mutate(callee.object, sink); return; }
      sink.push({ k: 'keep', why: `.${method ?? '?'}()` });
      return;
    }
    this.invoke(callee, sink, calls, '未知调用');
    this.callbacks(args, sink, calls);
  }

  /** True when a call chain starts at a value library, directly or through a binding holding such a value. */
  private libraryRoot(raw: Node, seen = new Set<Binding>()): boolean {
    let node = this.strip(raw);
    while (node.type === 'MemberExpression' || node.type === 'CallExpression') node = this.strip(node.type === 'MemberExpression' ? node.object : node.callee);
    if (node.type !== 'Identifier') return false;
    const binding = this.binding(node);
    if (!binding) return VALUE_LIBRARIES.has(node.name);
    if (seen.has(binding)) return false;
    seen.add(binding);
    if (binding.kind === 'import') return VALUE_LIBRARIES.has(binding.name);
    const init = this.initOf(binding);
    return Boolean(init) && this.strip(init!).type === 'CallExpression' && this.libraryRoot(init!, seen);
  }

  private mutate(raw: Node, sink: Atom[]): void {
    const node = this.strip(raw);
    if (node.type === 'Identifier') {
      const binding = this.binding(node);
      sink.push(!binding ? (HOST_OBJECTS.has(node.name) ? { k: 'keep', why: node.name } : { k: 'glob', name: node.name }) : this.isFresh(binding) ? { k: 'bind', b: binding } : { k: 'keep', why: `改写外部对象 ${binding.name}` });
    } else if (node.type === 'MemberExpression') this.target(node, sink);
    else if (node.type === 'CallExpression' && !this.isPage(node)) sink.push({ k: 'keep', why: '改写调用结果' });
  }

  private summary(fn: Node): { atoms: Atom[]; calls: Set<Node> } {
    const cached = this.summaries.get(fn);
    if (cached) return cached;
    const record = { atoms: [] as Atom[], calls: new Set<Node>() };
    this.summaries.set(fn, record);
    const sink: Atom[] = [];
    if (isFunction(fn)) {
      fn.params.forEach((param: Node) => this.effect(param, sink, record.calls, true));
      if (fn.body.type === 'BlockStatement') fn.body.body.forEach((item: Node) => this.effect(item, sink, record.calls, true));
      else this.effect(fn.body, sink, record.calls, true);
    } else {
      // Class used as constructor: field initializers and the constructor body.
      if (fn.superClass) this.invoke(fn.superClass, sink, record.calls, '未知父类');
      fn.body.body.forEach((item: Node) => {
        if (item.type === 'PropertyDefinition' && !item.static) this.effect(item.value, sink, record.calls, true);
        if (item.type === 'MethodDefinition' && item.kind === 'constructor') record.calls.add(item.value);
      });
    }
    const own = this.info.scopes.get(fn);
    record.atoms = sink.filter((atom) => atom.k !== 'bind' || !own || !this.within(atom.b.scope, own));
    return record;
  }

  private within(scope: Scope | null, outer: Scope): boolean {
    for (let current = scope; current; current = current.parent) if (current === outer) return true;
    return false;
  }

  private closure(fn: Node): Atom[] {
    const cached = this.closures.get(fn);
    if (cached) return cached;
    const seen = new Set<Node>();
    const atoms: Atom[] = [];
    const stack = [fn];
    while (stack.length) {
      const current = stack.pop()!;
      if (seen.has(current)) continue;
      seen.add(current);
      const record = this.summary(current);
      atoms.push(...record.atoms);
      record.calls.forEach((next) => stack.push(next));
    }
    const unique = new Map<string, Atom>();
    atoms.forEach((atom) => unique.set(atom.k === 'bind' ? `b${atom.b.id}` : atom.k === 'glob' ? `g${atom.name}` : atom.k === 'event' ? `e${atom.name}` : atom.k, atom));
    const result = [...unique.values()];
    this.closures.set(fn, result);
    return result;
  }

  private atomsOf(node: Node, skip: ReadonlySet<Node>): Atom[] {
    const sink: Atom[] = [];
    const calls = new Set<Node>();
    this.effect(node, sink, calls, false);
    for (const fn of calls) if (!skip.has(fn)) sink.push(...this.closure(fn));
    return sink;
  }

  // -- Units --------------------------------------------------------------------------------------------

  private container(body: Node[], frame: Unit | null): void {
    const container: Container = { statements: [] };
    this.containers.push(container);
    for (const statement of body) {
      const record = { node: statement, units: [] as Unit[] };
      container.statements.push(record);
      const add = (node: Node, declares: Binding[], part: boolean, isReturn = false): Unit => {
        const unit: Unit = { node, frame, declares, atoms: [], part, isReturn, live: false };
        record.units.push(unit);
        this.owner.set(node, unit);
        declares.forEach((binding) => this.push(this.declared, binding, unit));
        return unit;
      };
      const inner = /^Export(?:Named|Default)Declaration$/.test(statement.type) && statement.declaration ? (statement.declaration as Node) : statement;
      if (inner.type === 'FunctionDeclaration' || inner.type === 'ClassDeclaration') {
        const unit = add(statement, inner.id ? [this.binding(inner.id)!] : [], false);
        if (inner.type === 'ClassDeclaration') this.classify(unit, inner, new Set());
      } else if (inner.type === 'VariableDeclaration') {
        const parts = inner === statement && inner.declarations.length > 1;
        for (const item of inner.declarations as Node[]) {
          const unit = add(parts ? item : statement, patternNames(item.id).map((id) => this.binding(id)!).filter(Boolean), parts);
          if (item.init) this.expression(item.init, unit);
        }
      } else if (inner.type === 'ExpressionStatement') {
        const expression = this.strip(inner.expression);
        if (inner.directive) add(statement, [], false).live = true;
        else if (expression.type === 'SequenceExpression') for (const item of expression.expressions as Node[]) this.expression(item, add(item, [], true));
        else this.expression(expression, add(statement, [], false));
      } else if (inner.type === 'ReturnStatement') {
        const unit = add(statement, [], false, true);
        if (inner.argument) {
          const sink: Atom[] = [];
          const calls = new Set<Node>();
          this.effect(inner.argument, sink, calls, true);
          for (const fn of calls) sink.push(...this.closure(fn));
          unit.atoms = sink;
        }
      } else if (inner.type === 'ImportDeclaration') {
        const unit = add(statement, inner.specifiers.map((item: Node) => this.binding(item.local)!).filter(Boolean), false);
        if (!inner.specifiers.length) unit.atoms = [{ k: 'keep', why: '导入副作用' }];
      } else if (inner.type === 'TryStatement') {
        const unit = add(statement, [], false);
        this.container(inner.block.body, unit);
        const skip = new Set<Node>();
        const sink: Atom[] = [];
        const calls = new Set<Node>();
        this.effect(inner.handler, sink, calls, false);
        this.effect(inner.finalizer, sink, calls, false);
        for (const fn of calls) if (!skip.has(fn)) sink.push(...this.closure(fn));
        unit.atoms = sink;
      } else if (inner.type === 'BlockStatement') this.container(inner.body, add(statement, [], false));
      else if (inner.type === 'IfStatement' && inner.consequent.type === 'BlockStatement' && (!inner.alternate || inner.alternate.type === 'BlockStatement')) {
        const unit = add(statement, [], false);
        const sink: Atom[] = [];
        const calls = new Set<Node>();
        this.effect(inner.test, sink, calls, false);
        for (const fn of calls) sink.push(...this.closure(fn));
        unit.atoms = sink;
        this.container(inner.consequent.body, unit);
        if (inner.alternate) this.container(inner.alternate.body, unit);
      } else if (/^Export/.test(inner.type)) add(statement, [], false);
      else this.classify(add(statement, [], false), statement, new Set());
    }
  }

  private push<K>(map: Map<K, Unit[]>, key: K, unit: Unit): void {
    const list = map.get(key);
    if (list) list.push(unit);
    else map.set(key, [unit]);
  }

  private classify(unit: Unit, node: Node, skip: ReadonlySet<Node>): void {
    unit.atoms = this.atomsOf(node, skip);
  }

  /** Expression executed at load. Immediately invoked and one-shot setup functions open nested containers. */
  private expression(raw: Node, unit: Unit): void {
    let node = this.strip(raw);
    while (node.type === 'UnaryExpression' && node.operator !== 'delete') node = this.strip(node.argument);
    if (node.type === 'AwaitExpression') node = this.strip(node.argument);
    let chained = node;
    // `(async () => { … })().catch(report)`
    while (chained.type === 'CallExpression' && this.strip(chained.callee).type === 'MemberExpression' && /^(?:then|catch|finally)$/.test(this.propertyName(this.strip(chained.callee)) ?? '')) chained = this.strip(this.strip(chained.callee).object);
    const body = chained.type === 'CallExpression' ? this.loadTimeBody(chained) : null;
    if (!body) { this.classify(unit, raw, new Set()); return; }
    if (this.setup.has(body.fn)) { this.classify(unit, raw, new Set()); return; }
    this.setup.set(body.fn, unit);
    if (body.direct) (body.fn.params as Node[]).forEach((param, index) => {
      if (param.type === 'Identifier' && chained.arguments[index] && this.isGlobalObject(chained.arguments[index])) this.aliases.add(this.binding(param)!);
    });
    this.classify(unit, raw, new Set([body.fn]));
    this.container(body.fn.body.body, unit);
  }

  private loadTimeBody(node: Node): { fn: Node; direct: boolean } | null {
    const usable = (fn: Node | null): boolean => Boolean(fn) && isFunction(fn!) && fn!.body.type === 'BlockStatement' && !fn!.generator;
    const callee = this.strip(node.callee);
    if (usable(callee)) return { fn: callee, direct: true };
    if (callee.type === 'CallExpression' && this.globalName(callee.callee) === 'errorCatched' && callee.arguments[0] && usable(this.strip(callee.arguments[0]))) return { fn: this.strip(callee.arguments[0]), direct: true };
    const name = this.globalName(callee);
    if ((name === '$' || name === 'jQuery') && node.arguments[0] && usable(this.strip(node.arguments[0]))) return { fn: this.strip(node.arguments[0]), direct: false };
    if (callee.type === 'MemberExpression' && this.propertyName(callee) === 'ready' && node.arguments[0] && usable(this.strip(node.arguments[0]))) return { fn: this.strip(node.arguments[0]), direct: false };
    if (callee.type === 'Identifier') {
      const binding = this.binding(callee);
      if (!binding || binding.refs.length !== 1 || binding.writes.length || binding.decls.length !== 1) return null;
      const decl = binding.decls[0]!;
      const fn = binding.kind === 'function' && isFunction(decl) ? decl : decl.type === 'VariableDeclarator' && decl.init && isFunction(this.strip(decl.init)) ? this.strip(decl.init) : null;
      if (usable(fn)) return { fn: fn!, direct: true };
    }
    return null;
  }

  /** A self-contained periodic, silent generation whose only consumer is a history
   * injection. Any other control flow, write, dynamic option or escaping value keeps
   * the handler intact. The story's memory briefing supplies the history slot. */
  private historyInjection(call: Node): boolean {
    if (call.type !== 'CallExpression' || !REGISTER.has(this.globalName(call.callee) ?? '') ||
      call.arguments.length !== 2 || this.eventName(call.arguments[0]) !== TAVERN_EVENTS.MESSAGE_RECEIVED) return false;
    const fn = call.arguments[1];
    if (!isFunction(fn) || fn.params.length !== 1 || fn.params[0].type !== 'Identifier' || fn.body.type !== 'BlockStatement') return false;
    const [guard, declaration, deliver, ...notices] = fn.body.body as Node[];
    if (guard?.type !== 'IfStatement' || guard.alternate || guard.consequent.type !== 'ReturnStatement' || guard.consequent.argument ||
      guard.test.operator !== '%' || guard.test.left.type !== 'Identifier' || this.binding(guard.test.left) !== this.binding(fn.params[0]) ||
      guard.test.right.type !== 'Literal' || !Number.isInteger(guard.test.right.value) || guard.test.right.value <= 0) return false;
    if (declaration?.type !== 'VariableDeclaration' || declaration.declarations.length !== 1) return false;
    const item = declaration.declarations[0], request = item.init?.argument;
    if (item.id.type !== 'Identifier' || item.init?.type !== 'AwaitExpression' || request.type !== 'CallExpression' ||
      this.globalName(request.callee) !== 'generate' || request.arguments.length !== 1) return false;
    const fields = (object: Node) => object?.type === 'ObjectExpression' && object.properties.every((p: Node) => p.type === 'Property' && !p.computed && p.kind === 'init')
      ? Object.fromEntries(object.properties.map((p: Node) => [p.key.name ?? p.key.value, p.value])) as Record<string, Node> : null;
    const options = fields(request.arguments[0]);
    if (!options || options.should_silence?.value !== true || typeof options.user_input?.value !== 'string' ||
      Object.keys(options).some(k => k !== 'user_input' && k !== 'should_silence')) return false;
    // The shape alone can also describe a private character turn. Require evidence
    // that the request itself is for a recap before handing it off to memory.
    if (!/(?:总结|摘要|梗概|回顾|概括|summari[sz]|summary|recap|synopsis)/i.test(options.user_input.value)) return false;
    const send = deliver?.expression;
    if (send?.type !== 'CallExpression' || this.globalName(send.callee) !== 'injectPrompts' || send.arguments.length !== 1 ||
      send.arguments[0]?.type !== 'ArrayExpression' || send.arguments[0].elements.length !== 1) return false;
    const note = fields(send.arguments[0].elements[0]);
    if (!note || note.position?.value !== 'in_chat' || note.role?.value !== 'system' || !Number.isInteger(note.depth?.value) ||
      Object.entries(note).some(([name, value]) => name !== 'content' && value.type !== 'Literal')) return false;
    const binding = this.binding(item.id);
    const consumes = (node: Node): boolean => node?.type === 'Literal' || (node?.type === 'Identifier' && this.binding(node) === binding) ||
      (node?.type === 'BinaryExpression' && node.operator === '+' && consumes(node.left) && consumes(node.right));
    if (!binding || binding.refs.length !== 1 || !consumes(note.content!)) return false;
    return notices.every(n => n.type === 'ExpressionStatement' && n.expression.type === 'CallExpression' &&
      n.expression.callee.type === 'MemberExpression' && this.globalName(n.expression.callee.object) === 'toastr' &&
      this.propertyName(n.expression.callee) === 'info' && n.expression.arguments.every((v: Node) => v.type === 'Literal'));
  }

  /** Split the bodies themselves, including nested listeners and local helpers. A consumer
   * controlled by the DOM must stay on the page, including its writes through the page bridge.
   * Replay pure setup in both closures. Never copy a detached host write to the second realm.
   */
  layers(keepPageSetup = false, nativeHandoff = true): ScriptLayers {
    const RULE = 1, PAGE = 2;
    const fragments: ScriptFragment[] = [];
    const native: ScriptLayers['native'] = [];
    const cuts = { rule: [] as Node[], page: [] as Node[] };
    const owned = new Map<Binding, number>();
    const functionKinds = new Map<Node, number>();
    const writes = new Set(['insertVariables','insertOrAssignVariables','replaceVariables','updateVariablesWith',
      'deleteVariable','setMvuVariable','replaceMvuData','replaceCurrentMvuData','registerMvuSchema','registerVariableSchema',
      'updateWorldbookWith','replaceWorldbook','createWorldbookEntries','deleteWorldbookEntries','setLorebookEntries',
      'replaceLorebookEntries','updateLorebookEntriesWith','createLorebookEntries','injectPrompts','uninjectPrompts',
      'setExtensionPrompt','setChatMessages','setChatMessage','createChatMessages','eventEmit','eventEmitAndWait',
      'generate','generateRaw','generateQuietPrompt','triggerSlash','executeSlashCommandsWithOptions','setItem','removeItem']);
    const nameOf = (raw: Node) => {
      const node = this.strip(raw);
      return this.globalName(node) ?? (node.type === 'MemberExpression' ? this.propertyName(node) : null);
    };
    const browser = (node: Node): boolean => {
      const name = this.globalName(node);
      if (node.type === 'MemberExpression' && this.isGlobalObject(node.object) && /^on(?:load|unload|beforeunload|message|error|resize|scroll|focus|blur|click|pointer|mouse|key|touch|animation|transition)/.test(name ?? '')) return true;
      if (node.type === 'Identifier' && !this.info.target.has(node)) return false;
      if (name && (PAGE_CLASSES.has(name) || PAGE_OBJECTS.has(name) || PAGE_CALLS.has(name))) return true;
      if (node.type === 'Identifier') {
        const b = this.binding(node);
        return !!b && owned.get(b) === PAGE;
      }
      if (node.type === 'CallExpression' && ['$', 'jQuery'].includes(nameOf(node.callee) ?? ''))
        return !node.arguments[0] || !(isFunction(node.arguments[0]) || this.functionsOf(node.arguments[0])?.length);
      return false;
    };
    const pageValue = (node: Node): boolean => !isFunction(node) && (browser(node) ||
      childNodes(node).some(pageValue));
    const mark = (node: Node, kind: number, event: string | undefined, effects: Set<string>) => {
      if (kind === PAGE) cuts.rule.push(node);
      if (kind === RULE) cuts.page.push(node);
      if (kind) fragments.push({ start: node.start, end: node.end, line: this.line(node.start),
        layer: kind === PAGE ? 'page' : kind === RULE ? 'rule' : 'shared', event, effects: [...effects] });
      return kind;
    };
    const classifyFunction = (fn: Node, event?: string): number => {
      if (functionKinds.has(fn)) return functionKinds.get(fn)!;
      functionKinds.set(fn, 0); // recursive SCC: follow each body once
      const kind = fn.body.type === 'BlockStatement' ? block(fn.body.body, event) : expression(fn.body, event, new Set());
      functionKinds.set(fn, kind);
      return kind;
    };
    const expression = (raw: Node, event: string | undefined, effects: Set<string>): number => {
      const node = this.strip(raw);
      if (isFunction(node)) return classifyFunction(node, event);
      if (node.type === 'SequenceExpression') {
        const parts: Node[] = node.expressions;
        let mask = 0;
        for (const part of parts) mask |= mark(part, expression(part, event, effects), event, effects);
        return mask;
      }
      if (node.type === 'AwaitExpression') return expression(node.argument, event, effects);
      if (node.type === 'CallExpression') {
        const callee = this.strip(node.callee);
        const name = nameOf(callee);
        if (name) effects.add(name);
        const isEvent = name && (REGISTER.has(name) || REGISTER_METHODS.has(name) && !this.isPage(callee.object) &&
          /event(?:Source|s|Bus)?$/i.test(this.source.slice(callee.object.start, callee.object.end)));
        const ready = name === 'ready' || name === '$' || name === 'jQuery';
        if (isEvent || ready || name && TIMERS.has(name) || isFunction(callee)) {
          const at = isEvent && node.arguments[0] ? this.eventName(node.arguments[0]) ?? undefined : event;
          if (at && !this.keepEvent(at)) return PAGE;
          const callback = isFunction(callee) ? callee : node.arguments[isEvent ? 1 : 0];
          const functions = callback && (isFunction(callback) ? [callback] : this.functionsOf(callback));
          if (functions?.length) {
            let kind = 0;
            for (const fn of functions) kind |= classifyFunction(fn, at);
            return kind || RULE;
          }
        }
        if (pageValue(node)) return PAGE;
        const functions = this.functionsOf(callee);
        if (functions?.length) {
          let kind = 0;
          for (const fn of functions) kind |= classifyFunction(fn, event);
          return kind;
        }
        if (name && writes.has(name)) return RULE;
      }
      if (pageValue(node)) { effects.add('browser'); return PAGE; }
      if (node.type === 'ConditionalExpression' || node.type === 'LogicalExpression') {
        const children = node.type === 'ConditionalExpression' ? [node.consequent,node.alternate] : [node.right];
        let kind = 0;
        for (const child of children) kind |= mark(child, expression(child, event, effects), event, effects);
        return kind;
      }
      const atoms = this.atomsOf(node, new Set());
      for (const atom of atoms) if (atom.k === 'keep') effects.add(atom.why);
      if (atoms.some(a => a.k === 'page')) return PAGE;
      if (atoms.some(a => a.k === 'keep' || a.k === 'event')) return RULE;
      if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression') {
        const target = node.left ?? node.argument;
        if (target.type === 'MemberExpression' && !this.isGlobalObject(target.object)) return RULE;
      }
      return 0;
    };
    const statement = (node: Node, event?: string): number => {
      const effects = new Set<string>();
      let mask = 0;
      if (nativeHandoff && (node.type === 'ImportDeclaration' && !node.specifiers.length && /(?:^|\/)MagVarUpdate(?:@[^/]+)?\/artifact\/bundle\.js(?:[?#].*)?$/i.test(node.source.value) ||
        node.type === 'ExpressionStatement' && this.historyInjection(node.expression))) {
        native.push({ start: node.start, end: node.end, via: node.type === 'ImportDeclaration' ? 'framework' : 'memory' });
        cuts.rule.push(node); cuts.page.push(node);
        return 0;
      }
      if (node.type === 'VariableDeclaration') {
        const parts: Node[] = node.declarations;
        let sharedSetup = false;
        for (const part of parts) {
          if (!part.init) { sharedSetup = true; continue; }
          const kind = expression(part.init, event, effects);
          if (!kind) sharedSetup = true;
          for (const id of patternNames(part.id)) {
            const binding = this.binding(id);
            if (binding && kind) owned.set(binding, kind);
          }
          if (parts.length > 1 && kind) mark(part, kind, event, effects);
          mask |= kind;
        }
        // Preserve unrelated pure declarators in both realms.
        if (parts.length > 1 && sharedSetup) return mask;
      } else if (node.type === 'FunctionDeclaration') {
        mask = classifyFunction(node, event);
        const binding = node.id && this.binding(node.id);
        if (binding && mask) owned.set(binding, mask);
      } else if (node.type === 'BlockStatement') mask = block(node.body, event);
      else if (node.type === 'IfStatement') {
        if (pageValue(node.test)) mask = PAGE;
        else {
          mask = statement(node.consequent, event);
          if (node.alternate) mask |= statement(node.alternate, event);
        }
      } else if (node.type === 'TryStatement') {
        mask = block(node.block.body, event);
        if (node.handler) mask |= block(node.handler.body.body, event);
        if (node.finalizer) mask |= block(node.finalizer.body, event);
      } else if (/^(?:For|While|DoWhile)/.test(node.type)) {
        if (childNodes(node).some(v => v !== node.body && pageValue(v))) mask = PAGE;
        else mask = statement(node.body, event);
      } else if (node.type === 'SwitchStatement') {
        if (pageValue(node.discriminant) || node.cases.some((v: Node) => v.test && pageValue(v.test))) mask = PAGE;
        else for (const item of node.cases) mask |= block(item.consequent, event);
      } else if (node.type === 'ExpressionStatement') mask = expression(node.expression, event, effects);
      else if (node.type === 'ThrowStatement') mask = RULE;
      else if (node.type === 'ReturnStatement' && node.argument) mask = expression(node.argument, event, effects);
      else if (node.type === 'ClassDeclaration' && pageValue(node)) mask = PAGE;
      return mark(node, mask, event, effects);
    };
    const block = (nodes: Node[], event?: string) => {
      let mask = 0;
      for (const node of nodes) mask |= statement(node, event);
      return mask;
    };
    const mask = block(this.ast.body);
    const emit = (removed: Node[], page: boolean) => {
      const edits = removed.map(node => {
        // Keep source offsets for stacks and generation identities. Declarators are replaced by
        // pure declarations so other declarators in the same statement retain scope and order.
        let text = node.type === 'VariableDeclarator' ? this.source.slice(node.id.start, node.id.end) + (node.id.type === 'ObjectPattern' ? '={}' : node.id.type === 'ArrayPattern' ? '=[]' : '=void 0')
          : /Statement$|Declaration$/.test(node.type) ? ';' : 'void 0';
        const source = this.source.slice(node.start,node.end);
        if (text.length < source.length) text += source.slice(text.length).replace(/[^\n\r]/g,' ');
        return { start: node.start, end: node.end, text };
      });
      const code = applyEdits(this.source, edits);
      parseScript(code);
      return page && !(mask & PAGE) && !keepPageSetup ? '' : code;
    };
    return { native, fragments, ruleCode: emit(cuts.rule, false), pageCode: emit(cuts.page, true) };
  }

  // -- Liveness ----------------------------------------------------------------------------------------------

  private revive(unit: Unit): void {
    if (unit.live) return;
    unit.live = true;
    this.queue.push(unit);
  }

  private reviveBinding(binding: Binding): void {
    this.declared.get(binding)?.forEach((unit) => { this.valueUsed.add(unit); this.revive(unit); this.reviveReturns(unit); });
    this.mutators.get(binding)?.forEach((unit) => this.revive(unit));
  }

  private reviveReturns(frame: Unit): void {
    for (const container of this.containers) for (const { units } of container.statements) for (const unit of units) if (unit.isReturn && unit.frame === frame) this.revive(unit);
  }

  private mention(name: string): void {
    if (this.mentioned.has(name)) return;
    this.mentioned.add(name);
    this.globWriters.get(name)?.forEach((unit) => this.revive(unit));
  }

  private scan(node: Node, unit: Unit): void {
    const other = this.owner.get(node);
    if (other && other !== unit) return;
    if (node.type === 'Identifier') {
      const binding = this.info.target.get(node);
      if (binding) this.reviveBinding(binding);
      else if (binding === null) this.mention(node.name);
      return;
    }
    if (node.type === 'MemberExpression' && !node.computed && node.property.name) this.mention(node.property.name);
    if (node.type === 'Literal' && typeof node.value === 'string') this.mention(node.value);
    if (node.type === 'ObjectPattern') node.properties.forEach((item: Node) => { if (item.type === 'Property' && !item.computed) this.mention(String(item.key.name ?? item.key.value)); });
    childNodes(node).forEach((child) => this.scan(child, unit));
  }

  run(register = false): SliceResult {
    this.container(this.ast.body, null);
    const units = this.containers.flatMap((container) => container.statements.flatMap((item) => item.units));
    for (const unit of units) {
      for (const atom of unit.atoms) {
        if (atom.k === 'bind') this.push(this.mutators, atom.b, unit);
        else if (atom.k === 'glob') this.push(this.globWriters, atom.name, unit);
      }
    }
    for (const name of this.wanted) this.mention(name);
    for (const unit of units) {
      if (unit.live) { this.queue.push(unit); continue; }
      if (unit.atoms.some((atom) => atom.k === 'keep' && (!register || /^(?:registerMvuSchema|registerVariableSchema|\.registerMvuSchema\(\)|\.registerVariableSchema\(\)|initializeGlobal)$/.test(atom.why)) || (atom.k === 'event' && (atom.name === null || this.keepEvent(atom.name))))) this.revive(unit);
    }
    while (this.queue.length) {
      const unit = this.queue.pop()!;
      if (unit.frame) this.revive(unit.frame);
      this.scan(unit.node, unit);
      // A setup function's statements belong to the call that runs it; the definition must survive with them.
      for (const [fn, caller] of this.setup) if (caller === unit) this.reviveSetup(fn);
    }
    return this.emit(units);
  }

  private reviveSetup(fn: Node): void {
    for (const [binding, units] of this.declared) {
      if (binding.kind !== 'function' && !(binding.decls[0]?.type === 'VariableDeclarator' && binding.decls[0].init === fn)) continue;
      if (binding.decls[0] === fn || binding.decls[0]?.init === fn) units.forEach((unit) => this.revive(unit));
    }
  }

  private emit(units: Unit[]): SliceResult {
    const edits: { start: number; end: number; text: string }[] = [];
    let statements = 0;
    const cut = (start: number, end: number, text = '') => { edits.push({ start, end, text }); };
    for (const container of this.containers) {
      for (const { node, units: parts } of container.statements) {
        const live = parts.filter((unit) => unit.live);
        if (!parts.length || live.length === parts.length) continue;
        statements += parts.length - live.length;
        if (!live.length) { cut(node.start, node.end, ';'); continue; }
        parts.forEach((unit, index) => {
          if (unit.live) return;
          const following = parts.slice(index + 1).find((item) => item.live);
          if (following) cut(unit.node.start, parts[index + 1]!.node.start);
          else cut(parts[index - 1]!.node.end, unit.node.end);
        });
      }
    }
    const code = applyEdits(this.source, edits.sort((a, b) => a.start - b.start || b.end - a.end));
    const check = parseScript(code);
    const after = analyzeScopes(check);
    const strayed = [...after.globals].filter((name) => !this.info.globals.has(name));
    if (strayed.length) throw new Error(`切片后出现悬空名称：${strayed.join('、')}`);
    const provides = new Set<string>();
    for (const unit of units) if (unit.live) for (const atom of unit.atoms) if (atom.k === 'glob') provides.add(atom.name);
    const events = this.events.map((item) => ({ name: item.name ?? '（运行时决定）', kept: item.name === null || this.keepEvent(item.name), line: this.line(item.node.start) }));
    return {
      code, before: this.source.length, after: code.length, events, provides: [...provides].filter((name) => /^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(name)),
      hosts: [...after.globals].filter((name) => !PURE_CALLS.has(name) || /^get|^errorCatched/.test(name)).filter((name) => !PURE_SPACES.has(name) && !PURE_CLASSES.has(name) && !GLOBAL_NAMES.has(name) && !TIMERS.has(name)),
      removed: { statements, characters: this.source.length - code.length },
    };
  }

  private breaks?: number[];
  private line(offset: number): number {
    if (!this.breaks) {
      this.breaks = [];
      for (let i = this.source.indexOf('\n'); i !== -1; i = this.source.indexOf('\n', i + 1)) this.breaks.push(i);
    }
    let low = 0, high = this.breaks.length;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      if (this.breaks[mid]! < offset) low = mid + 1;
      else high = mid;
    }
    return low + 1;
  }
}

export function partitionScript(source: string, keepPageSetup = false, nativeHandoff = true): ScriptLayers {
  return new Slicer(source, keepAgentEvent, new Set()).layers(keepPageSetup, nativeHandoff);
}

/** Reconstruct the closure environment and validators without re-running stage bodies. */
export function registrationCode(source: string) {
  const analysis = new Slicer(source, keepAgentEvent, new Set());
  return analysis.run(true).code;
}

/** Default policy: engine phases stay, repaint and host-settings events go, private signals stay. */
export const keepAgentEvent = (name: string): boolean => phaseOf(name) !== 'page';

export function sliceScript(source: string, options: { keepEvent?: (name: string) => boolean; wanted?: Iterable<string> } = {}): SliceResult {
  return new Slicer(source, options.keepEvent ?? keepAgentEvent, new Set(options.wanted ?? [])).run();
}
