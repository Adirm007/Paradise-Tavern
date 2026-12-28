/**
 * JavaScript → Paradise Logic.
 *
 * Card templates are complete JavaScript programs: branches span tags, helpers are closures, loops build
 * text. So this front-end parses the reconstructed program with a real parser and lowers it node by node.
 * Anything it cannot express is reported as a precise issue (never dropped, never guessed); the caller
 * decides whether the entry becomes a pending item.
 */
import * as acorn from 'acorn';
import {
  BINARY_OPS, CLASS_NAMES, KNOWN_METHODS, STD_CONSTANTS, STD_NAMES, isRiskyRegex, parsePath,
  type Json, type LogicNode,
} from '../shared/logic';

type Node = acorn.Node & { [key: string]: any };

export type IssueCode =
  | 'syntax' | 'external-symbol' | 'host-api' | 'unsupported' | 'missing-entry' | 'dynamic-template' | 'risky-regex' | 'unbound-variable';

export interface CompileIssue {
  code: IssueCode;
  message: string;
  /** 1-based position in the original source text. */
  line: number;
  column: number;
  snippet: string;
  symbol?: string;
}

export type SymbolBinding =
  | { kind: 'logic'; node: LogicNode }
  | { kind: 'const'; value: Json };

export interface VariableMapping {
  /** Resolves a literal getvar() key to a state path, or null when it lives outside the state tree. */
  resolve(key: string | string[], scope: string): string[] | null;
}

export interface FrontendOptions {
  variables: VariableMapping;
  symbols?: Record<string, SymbolBinding>;
  /** Returns the entry id a literal getwi() title refers to, or null when no such entry exists. */
  resolveEntry?: (title: string, book: string | null) => string | null;
  /** Names created by define() anywhere in the card. */
  shared?: ReadonlySet<string>;
  /** Parameters / free names that are plain locals of the snippet being compiled. */
  locals?: readonly string[];
}

export interface FrontendOutcome {
  body: LogicNode[];
  issues: CompileIssue[];
  externals: Set<string>;
  includes: Set<string>;
  definitions: Set<string>;
  usesHost: Set<string>;
}

/** Maps generated-program offsets back to the author's text. */
export interface SourceMapSpan {
  from: number;
  to: number;
  origin: number;
}

const NOTHING: LogicNode = { undef: 1 };
const isUndef = (node: LogicNode): boolean => node !== null && typeof node === 'object' && !Array.isArray(node) && 'undef' in node;

/** Engine functions templates may call, by every spelling the wild uses. Values are canonical host names. */
const HOST_FUNCTIONS: Record<string, string> = {
  getvar: 'getvar', getLocalVar: 'getvar:local', getGlobalVar: 'getvar:global', getMessageVar: 'getvar:message',
  setvar: 'setvar', setLocalVar: 'setvar:local', setGlobalVar: 'setvar:global', setMessageVar: 'setvar:message',
  incvar: 'incvar', incLocalVar: 'incvar:local', incGlobalVar: 'incvar:global', incMessageVar: 'incvar:message',
  decvar: 'decvar', decLocalVar: 'decvar:local', decGlobalVar: 'decvar:global', decMessageVar: 'decvar:message',
  delvar: 'delvar', delLocalVar: 'delvar:local', delGlobalVar: 'delvar:global', delMessageVar: 'delvar:message',
  insvar: 'insvar', insertLocalVar: 'insvar:local', insertGlobalVar: 'insvar:global', insertMessageVar: 'insvar:message',
  patchVariables: 'patchvars', findVariables: 'findvars',
  getwi: 'include', getWorldInfo: 'include',
  getchr: 'card', getchar: 'card', getChara: 'card',
  getChatMessage: 'message', getChatMessages: 'messages', matchChatMessages: 'matchmessages',
  activewi: 'activate', activateWorldInfo: 'activate', activateWorldInfoByKeywords: 'activatekeys', getWorldInfoData: 'entries',
  injectPrompt: 'inject', getPromptsInjected: 'injected', hasPromptsInjected: 'hasinjected',
  define: 'define', selectActivatedEntries: 'entries',
  parseJSON: 'parsejson', jsonPatch: 'jsonpatch', getQuickReply: 'quickreply', getqr: 'quickreply',
  getprp: 'preset', getpreset: 'preset', getPresetPrompt: 'preset',
};

/** Values that describe one text generation in the original host; in an agent turn they are constants. */
const HOST_CONSTANTS: Record<string, Json> = {
  runType: 'generate', isDryRun: false, generateType: 'normal', is_user: false, is_system: false, is_last: true,
};
const HOST_CONTEXT: Record<string, string> = {
  userName: 'user', charName: 'char', assistantName: 'char', lastUserMessage: 'lastUserMessage', lastCharMessage: 'lastCharMessage',
  lastUserMessageId: 'lastUserMessageId', lastCharMessageId: 'lastCharMessageId', lastMessageId: 'lastMessageId', message_id: 'lastMessageId',
  chatId: 'chatId', characterId: 'characterId', runID: 'turn', charLoreBook: 'loreBook', userLoreBook: 'none', chatLoreBook: 'none',
  charAvatar: 'charAvatar', userAvatar: 'userAvatar', groupId: 'none', groups: 'emptyList', swipe_id: 'swipeId', model: 'model', name: 'char',
};
const HOST_APIS = new Set([
  'window', 'document', 'globalThis', 'self', 'top', 'parent', 'fetch', 'XMLHttpRequest', 'localStorage', 'sessionStorage', 'indexedDB',
  'navigator', 'location', 'setTimeout', 'setInterval', 'clearTimeout', 'clearInterval', 'requestAnimationFrame', '$', 'jQuery', 'toastr',
  'SillyTavern', 'TavernHelper', 'eventOn', 'eventOnce', 'eventEmit', 'execute', 'triggerSlash', 'faker', 'z', 'YAML', 'alert',
  'eval', 'Function', 'require', 'process', 'import', 'Worker', 'WebSocket', 'evalTemplate', 'applyVarYamlAnnotate', 'BroadcastChannel',
]);
const PAGE_OBJECTS = new Set(['window', 'globalThis', 'self', 'parent', 'top']);
const NAMESPACES = new Set(['Math', 'JSON', 'Object', 'Array', 'Number', 'String', 'Date', 'Promise', '_', '__cond']);
const CALLABLE_GLOBALS = new Set(['Number', 'String', 'Boolean', 'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'Array', 'Object', 'structuredClone', 'encodeURIComponent', 'decodeURIComponent']);
const BINARY_NAMES: Record<string, string> = {
  '+': 'add', '-': 'sub', '*': 'mul', '/': 'div', '%': 'mod', '**': 'pow', '|': 'bitor', '&': 'bitand', '^': 'bitxor', '<<': 'shl', '>>': 'shr', '>>>': 'ushr',
};
const COMPARISONS = new Set(['==', '===', '!=', '!==', '<', '<=', '>', '>=']);

class Lexical {
  readonly names = new Set<string>();
  readonly parent: Lexical | null;
  readonly isFunction: boolean;
  constructor(parent: Lexical | null, isFunction = false) {
    this.parent = parent;
    this.isFunction = isFunction;
  }
  has(name: string): boolean {
    return this.names.has(name) || (this.parent?.has(name) ?? false);
  }
  fn(): Lexical {
    let scope: Lexical = this;
    while (!scope.isFunction && scope.parent) scope = scope.parent;
    return scope;
  }
}

export class JsFrontend {
  private readonly source: string;
  private readonly original: string;
  private readonly spans: SourceMapSpan[];
  private readonly options: FrontendOptions;
  readonly issues: CompileIssue[] = [];
  readonly externals = new Set<string>();
  readonly includes = new Set<string>();
  readonly definitions = new Set<string>();
  readonly usesHost = new Set<string>();
  /** Text chunks referenced by the synthetic __t(n) calls. */
  private readonly texts: readonly string[];

  constructor(source: string, options: FrontendOptions, template?: { original: string; spans: SourceMapSpan[]; texts: string[] }) {
    this.source = source;
    this.options = options;
    this.original = template?.original ?? source;
    this.spans = template?.spans ?? [{ from: 0, to: source.length, origin: 0 }];
    this.texts = template?.texts ?? [];
  }

  // -- Entry points ---------------------------------------------------------------------------

  program(): FrontendOutcome {
    const ast = this.parse(() => acorn.parse(this.source, PARSE_OPTIONS) as Node);
    if (!ast) return this.outcome([]);
    return this.outcome(this.body(ast.body as Node[], this.rootScope()));
  }

  expression(): FrontendOutcome {
    const ast = this.parse(() => acorn.parse(`(${this.source}\n)`, PARSE_OPTIONS) as Node, 1);
    if (!ast) return this.outcome([]);
    const statement = ast.body[0] as Node | undefined;
    if (!statement || statement.type !== 'ExpressionStatement') return this.outcome([]);
    this.shift = 1;
    return this.outcome([this.expr(statement.expression as Node, this.rootScope())]);
  }

  private shift = 0;

  private rootScope(): Lexical {
    const scope = new Lexical(null, true);
    for (const name of this.options.locals ?? []) scope.names.add(name);
    return scope;
  }

  private outcome(body: LogicNode[]): FrontendOutcome {
    return {
      body, issues: this.issues, externals: this.externals, includes: this.includes, definitions: this.definitions, usesHost: this.usesHost,
    };
  }

  private parse(work: () => Node, shift = 0): Node | null {
    try {
      return work();
    } catch (error) {
      const position = Math.max(0, Number((error as { pos?: number }).pos ?? 0) - shift);
      this.report('syntax', `脚本语法无法解析：${(error as Error).message.replace(/\s*\(\d+:\d+\)$/, '')}`, position, position + 60);
      return null;
    }
  }

  // -- Diagnostics ----------------------------------------------------------------------------

  private toOriginal(offset: number): number {
    for (const span of this.spans) if (offset >= span.from && offset <= span.to) return span.origin + (offset - span.from);
    let best = 0;
    for (const span of this.spans) if (span.from <= offset) best = span.origin;
    return best;
  }

  private report(code: IssueCode, message: string, start: number, end: number, symbol?: string): LogicNode {
    const origin = this.toOriginal(start - this.shift);
    const before = this.original.slice(0, origin);
    const line = before.split('\n').length;
    const snippet = this.source.slice(Math.max(0, start - this.shift), Math.min(end - this.shift, start - this.shift + 400)).trim();
    this.issues.push({ code, message, line, column: origin - before.lastIndexOf('\n'), snippet, ...(symbol ? { symbol } : {}) });
    return NOTHING;
  }

  private fail(node: Node, code: IssueCode, message: string, symbol?: string): LogicNode {
    return this.report(code, message, node.start, node.end, symbol);
  }

  // -- Statements -----------------------------------------------------------------------------

  private body(nodes: Node[], scope: Lexical): LogicNode[] {
    const out: LogicNode[] = [];
    if (scope.isFunction) {
      const hoisted = new Set<string>();
      for (const node of nodes) collectVarNames(node, hoisted);
      for (const name of hoisted) {
        scope.names.add(name);
        out.push({ let: ['var', name] });
      }
    }
    for (const node of nodes) {
      if (node.type === 'FunctionDeclaration') scope.names.add(node.id.name);
      if (node.type === 'VariableDeclaration' && node.kind !== 'var') for (const item of node.declarations) collectPatternNames(item.id, scope.names);
    }
    for (const node of nodes) {
      if (node.type === 'FunctionDeclaration') out.push({ let: ['let', node.id.name, this.fn(node, scope)] });
    }
    for (const node of nodes) {
      if (node.type === 'FunctionDeclaration') continue;
      out.push(...this.stmt(node, scope));
    }
    return mergeText(out);
  }

  private nested(node: Node | null | undefined, scope: Lexical): LogicNode[] {
    if (!node) return [];
    const inner = new Lexical(scope);
    return this.body(node.type === 'BlockStatement' ? node.body : [node], inner);
  }

  private stmt(node: Node, scope: Lexical): LogicNode[] {
    switch (node.type) {
      case 'EmptyStatement':
      case 'DebuggerStatement':
        return [];
      case 'ExpressionStatement': {
        const text = this.textCall(node.expression);
        if (text !== null) return text === '' ? [] : [text];
        const output = this.outputCall(node.expression, scope);
        if (output) return output;
        const value = this.expr(node.expression, scope);
        return value === null || typeof value !== 'object' || Array.isArray(value) || isUndef(value) ? [] : [{ expr: value }];
      }
      case 'BlockStatement': {
        const body = this.nested(node, scope);
        return body.length === 0 ? [] : [{ block: body }];
      }
      case 'VariableDeclaration':
        return node.declarations.map((item: Node) => {
          const value = item.init ? this.expr(item.init, scope) : undefined;
          const pattern = this.pattern(item.id, scope, true, node.kind === 'var');
          const kind = node.kind === 'var' ? 'var' : 'let';
          return { let: value === undefined ? [kind, pattern] : [kind, pattern, value] } as LogicNode;
        });
      case 'IfStatement': {
        const branches: [LogicNode, LogicNode[]][] = [];
        let current: Node | null = node;
        while (current && current.type === 'IfStatement') {
          const condition = this.condition(current.test, scope);
          const branch: Node = current;
          const constant = staticTruth(condition);
          if (constant === false) {
            // Statically impossible branch: still compiled for diagnostics-free removal, never emitted.
            current = branch.alternate ?? null;
            continue;
          }
          branches.push([constant === true ? null : condition, this.nested(branch.consequent, scope)]);
          if (constant === true) {
            current = null;
            break;
          }
          current = branch.alternate ?? null;
        }
        if (current) branches.push([null, this.nested(current, scope)]);
        if (branches.length === 0) return [];
        if (branches.length === 1 && branches[0]![0] === null) return branches[0]![1].length ? [{ block: branches[0]![1] }] : [];
        if (branches.every(([, body]) => body.length === 0) && branches.every(([test]) => test === null || isPure(test))) return [];
        return [{ when: branches }];
      }
      case 'ForOfStatement':
      case 'ForInStatement': {
        const source = this.expr(node.right, scope);
        const inner = new Lexical(scope);
        let kind: string | null = null;
        let pattern: LogicNode;
        if (node.left.type === 'VariableDeclaration') {
          kind = node.left.kind === 'var' ? 'var' : 'let';
          pattern = this.pattern(node.left.declarations[0].id, inner, true, kind === 'var');
        } else pattern = this.pattern(node.left, scope, false);
        return [{ each: [node.type === 'ForInStatement' ? 'in' : 'of', kind, pattern, source, this.nested(node.body, inner)] }];
      }
      case 'ForStatement': {
        const outer = new Lexical(scope);
        const init = !node.init ? [] : node.init.type === 'VariableDeclaration' ? this.body([node.init], outer) : [{ expr: this.expr(node.init, outer) }];
        const loop: Record<string, LogicNode> = { body: [] };
        if (init.length) loop.init = init;
        if (node.test) loop.test = this.condition(node.test, outer);
        if (node.update) loop.step = this.expr(node.update, outer);
        loop.body = this.nested(node.body, outer);
        return [{ loop }];
      }
      case 'WhileStatement':
        return [{ loop: { test: this.condition(node.test, scope), body: this.nested(node.body, scope) } }];
      case 'DoWhileStatement':
        return [{ loop: { test: this.condition(node.test, scope), body: this.nested(node.body, scope), post: true } }];
      case 'SwitchStatement': {
        const inner = new Lexical(scope);
        const cases = node.cases.map((item: Node) => [
          item.test ? this.expr(item.test, scope) : null, this.body(item.consequent, inner), item.test === null,
        ]) as LogicNode[];
        return [{ switch: [this.expr(node.discriminant, scope), cases] }];
      }
      case 'BreakStatement':
      case 'ContinueStatement':
        if (node.label) this.fail(node, 'unsupported', '带标签的跳转无法转换');
        return [node.type === 'BreakStatement' ? { break: 1 } : { continue: 1 }];
      case 'ReturnStatement':
        return [{ return: node.argument ? this.expr(node.argument, scope) : null }];
      case 'ThrowStatement':
        return [{ throw: this.expr(node.argument, scope) }];
      case 'TryStatement': {
        const handlerScope = new Lexical(scope);
        const param = node.handler?.param ? this.pattern(node.handler.param, handlerScope, true) : null;
        return [{
          try: [
            this.nested(node.block, scope), param, node.handler ? this.nested(node.handler.body, handlerScope) : null,
            node.finalizer ? this.nested(node.finalizer, scope) : null,
          ],
        }];
      }
      case 'FunctionDeclaration':
        scope.names.add(node.id.name);
        return [{ let: ['let', node.id.name, this.fn(node, scope)] }];
      case 'LabeledStatement':
        this.fail(node, 'unsupported', '带标签的语句无法转换');
        return [];
      default:
        this.fail(node, 'unsupported', `不支持的语句：${node.type}`);
        return [];
    }
  }

  private textCall(node: Node): string | null {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== '__t') return null;
    return this.texts[Number(node.arguments[0]?.value)] ?? '';
  }

  private outputCall(node: Node, scope: Lexical): LogicNode[] | null {
    if (node.type !== 'CallExpression' || node.callee.type !== 'Identifier' || node.callee.name !== '__o') return null;
    const argument = node.arguments[0] as Node | undefined;
    if (!argument) return [];
    const value = this.expr(argument, scope);
    if (typeof value === 'string') return value === '' ? [] : [value];
    if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
    if (value === null || isUndef(value)) return [];
    return [{ out: value }];
  }

  // -- Patterns -------------------------------------------------------------------------------

  private pattern(node: Node, scope: Lexical, declare: boolean, hoist = false): LogicNode {
    switch (node.type) {
      case 'Identifier':
        if (declare) (hoist ? scope.fn() : scope).names.add(node.name);
        else if (!scope.has(node.name)) {
          // Sloppy-mode implicit global: keep it local to this program.
          scope.fn().names.add(node.name);
          this.implicit.add(node.name);
        }
        return declare ? node.name : { local: node.name };
      case 'AssignmentPattern':
        return { '=': [this.pattern(node.left, scope, declare, hoist), this.expr(node.right, scope)] };
      case 'ArrayPattern':
        return {
          '[]': node.elements.map((item: Node | null) => {
            if (!item) return null;
            return item.type === 'RestElement' ? { '...': this.pattern(item.argument, scope, declare, hoist) } : this.pattern(item, scope, declare, hoist);
          }),
        };
      case 'ObjectPattern':
        return {
          '{}': node.properties.map((item: Node) => {
            if (item.type === 'RestElement') return { '...': this.pattern(item.argument, scope, declare, hoist) };
            const key: LogicNode = item.computed ? this.expr(item.key, scope) : item.key.type === 'Identifier' ? item.key.name : String(item.key.value);
            return [key, this.pattern(item.value, scope, declare, hoist)];
          }),
        };
      case 'MemberExpression': {
        const target = this.expr(node.object, scope);
        return { get: [target, this.key(node, scope)] };
      }
      default:
        this.fail(node, 'unsupported', `不支持的赋值目标：${node.type}`);
        return '__invalid';
    }
  }

  readonly implicit = new Set<string>();

  private key(node: Node, scope: Lexical): LogicNode {
    if (!node.computed) return node.property.name as string;
    return this.expr(node.property, scope);
  }

  // -- Expressions ----------------------------------------------------------------------------

  private condition(node: Node, scope: Lexical): LogicNode {
    return simplifyTruth(this.expr(node, scope));
  }

  private fn(node: Node, scope: Lexical): LogicNode {
    if (node.generator) return this.fail(node, 'unsupported', '生成器函数无法转换');
    const inner = new Lexical(scope, true);
    if (node.type === 'FunctionExpression' && node.id) inner.names.add(node.id.name);
    const params = node.params.map((item: Node) => (item.type === 'RestElement'
      ? { '...': this.pattern(item.argument, inner, true) }
      : this.pattern(item, inner, true))) as LogicNode[];
    if (node.body.type !== 'BlockStatement') return { fn: [params, this.expr(node.body, inner)] };
    const body = this.body(node.body.body, inner);
    if (node.type === 'FunctionExpression' && node.id) return { fn: [params, { do: [{ let: ['let', node.id.name, { fn: [params, { do: body }] }] }, ...body] }] };
    return { fn: [params, { do: body }] };
  }

  private args(nodes: Node[], scope: Lexical): LogicNode[] {
    return nodes.map((item) => (item.type === 'SpreadElement' ? { spread: this.expr(item.argument, scope) } : this.expr(item, scope)));
  }

  private isGlobal(node: Node, name: string, scope: Lexical): boolean {
    return node.type === 'Identifier' && node.name === name && !scope.has(name);
  }

  private identifier(node: Node, scope: Lexical): LogicNode {
    const name = node.name as string;
    if (scope.has(name)) return { local: name };
    const bound = this.options.symbols?.[name];
    if (bound) return bound.kind === 'const' ? toLiteral(bound.value) : bound.node;
    if (name === 'undefined') return NOTHING;
    if (name === 'NaN') return { nan: 1 };
    if (name === 'Infinity') return { inf: 1 };
    if (Object.prototype.hasOwnProperty.call(HOST_CONSTANTS, name)) return HOST_CONSTANTS[name]!;
    if (Object.prototype.hasOwnProperty.call(HOST_CONTEXT, name)) return { ctx: HOST_CONTEXT[name]! };
    if (name === 'variables') return { host: ['variables'] };
    if (name === 'Mvu') return { host: ['framework'] };
    if (Object.prototype.hasOwnProperty.call(HOST_FUNCTIONS, name)) {
      this.usesHost.add(HOST_FUNCTIONS[name]!);
      return { hostref: HOST_FUNCTIONS[name]! };
    }
    if (CALLABLE_GLOBALS.has(name) && STD_NAMES.has(name)) return { stdref: name };
    if (this.options.shared?.has(name)) return { host: ['shared', name] };
    if (name === 'print') return { hostref: 'print' };
    if (HOST_APIS.has(name)) return this.fail(node, 'host-api', `依赖宿主环境接口 ${name}，无法静态编译`, name);
    this.externals.add(name);
    return this.fail(node, 'external-symbol', `符号 ${name} 由卡外脚本注入，需要提供它的计算方式`, name);
  }

  /** `window.foo` is just another spelling of the global `foo`; the page object itself stays out of reach. */
  private pageName(node: Node, scope: Lexical): Node | null {
    if (node.type !== 'MemberExpression' || node.computed || node.object.type !== 'Identifier' || scope.has(node.object.name)) return null;
    if (!PAGE_OBJECTS.has(node.object.name) || this.options.symbols?.[node.object.name]) return null;
    return PAGE_OBJECTS.has(node.property.name) ? null : ({ type: 'Identifier', name: node.property.name, start: node.start, end: node.end } as unknown as Node);
  }

  private memberName(node: Node): string | null {
    return node.type === 'MemberExpression' && !node.computed && node.property.type === 'Identifier' ? node.property.name : null;
  }

  private expr(node: Node, scope: Lexical): LogicNode {
    switch (node.type) {
      case 'Literal':
        if (node.regex) {
          if (isRiskyRegex(node.regex.pattern)) return this.fail(node, 'risky-regex', '正则含嵌套的无界重复，可能卡死引擎');
          return { re: node.regex.flags ? [node.regex.pattern, node.regex.flags] : [node.regex.pattern] };
        }
        if (typeof node.value === 'bigint') return this.fail(node, 'unsupported', 'BigInt 无法转换');
        return node.value as LogicNode;
      case 'Identifier':
        return this.identifier(node, scope);
      case 'TemplateLiteral': {
        const parts: LogicNode[] = [];
        node.quasis.forEach((quasi: Node, index: number) => {
          if (quasi.value.cooked) parts.push(quasi.value.cooked);
          if (node.expressions[index]) parts.push(this.expr(node.expressions[index], scope));
        });
        if (parts.length === 0) return '';
        return parts.every((part) => typeof part === 'string') ? parts.join('') : { cat: parts };
      }
      case 'ArrayExpression': {
        const items = node.elements.map((item: Node | null) => {
          if (!item) return NOTHING;
          return item.type === 'SpreadElement' ? { spread: this.expr(item.argument, scope) } : this.expr(item, scope);
        }) as LogicNode[];
        return items.length > 0 && items.every(isLiteral) ? { quote: items.map(unquote) } : { arr: items };
      }
      case 'ObjectExpression': {
        const entries: LogicNode[] = [];
        for (const item of node.properties as Node[]) {
          if (item.type === 'SpreadElement') {
            entries.push({ spread: this.expr(item.argument, scope) });
            continue;
          }
          if (item.kind !== 'init') {
            this.fail(item, 'unsupported', '对象字面量里的 getter/setter 无法转换');
            continue;
          }
          const key: LogicNode = item.computed ? this.expr(item.key, scope) : item.key.type === 'Identifier' ? item.key.name : String(item.key.value);
          entries.push([key, this.expr(item.value, scope)]);
        }
        const constant = entries.every((entry) => Array.isArray(entry) && typeof entry[0] === 'string' && isLiteral(entry[1]!));
        if (constant && entries.length > 0) return { quote: Object.fromEntries((entries as [string, LogicNode][]).map(([key, value]) => [key, unquote(value)])) };
        return { obj: entries };
      }
      case 'ArrowFunctionExpression':
      case 'FunctionExpression':
        return this.fn(node, scope);
      case 'AwaitExpression':
        return this.expr(node.argument, scope);
      case 'ParenthesizedExpression':
        return this.expr(node.expression, scope);
      case 'SequenceExpression':
        return { seq: node.expressions.map((item: Node) => this.expr(item, scope)) };
      case 'UnaryExpression':
        return this.unary(node, scope);
      case 'BinaryExpression':
        return this.binary(node, scope);
      case 'LogicalExpression':
        return this.logical(node, scope);
      case 'ConditionalExpression': {
        const condition = this.condition(node.test, scope);
        const constant = staticTruth(condition);
        if (constant !== null) return this.expr(constant ? node.consequent : node.alternate, scope);
        return { if: [condition, this.expr(node.consequent, scope), this.expr(node.alternate, scope)] };
      }
      case 'AssignmentExpression': {
        const value = this.expr(node.right, scope);
        const target = this.pattern(node.left, scope, false);
        if (node.operator === '=') return { set: [target, value] };
        const operator = node.operator.slice(0, -1);
        if (operator === '&&' || operator === '||' || operator === '??') return { upd: [operator, target, value] };
        const name = BINARY_NAMES[operator];
        if (!name || !BINARY_OPS.has(name)) return this.fail(node, 'unsupported', `不支持的赋值运算 ${node.operator}`);
        return { upd: [name, target, value] };
      }
      case 'UpdateExpression': {
        const target = this.pattern(node.argument, scope, false);
        const delta = node.operator === '++' ? 1 : -1;
        return { inc: node.prefix ? [target, delta, true] : [target, delta] };
      }
      case 'ChainExpression':
        return { chain: this.expr(node.expression, scope) };
      case 'MemberExpression': {
        const page = this.pageName(node, scope);
        return page ? this.identifier(page, scope) : this.member(node, scope);
      }
      case 'CallExpression':
        return this.callExpr(node, scope);
      case 'NewExpression': {
        if (node.callee.type === 'Identifier' && !scope.has(node.callee.name)) {
          const name = `new ${node.callee.name}`;
          if (STD_NAMES.has(name)) return { std: [name, ...this.args(node.arguments, scope)] };
          if (/Error$/.test(node.callee.name)) return { std: ['new Error', ...this.args(node.arguments, scope)] };
        }
        return this.fail(node, 'unsupported', `无法构造 ${this.source.slice(node.callee.start - this.shift, node.callee.end - this.shift)}`);
      }
      case 'TaggedTemplateExpression':
        return this.fail(node, 'unsupported', '带标签的模板字符串无法转换');
      case 'ThisExpression':
        return this.fail(node, 'host-api', '依赖模板运行环境的 this，无法静态编译', 'this');
      default:
        return this.fail(node, 'unsupported', `不支持的表达式：${node.type}`);
    }
  }

  private unary(node: Node, scope: Lexical): LogicNode {
    if (node.operator === 'typeof') {
      const target = node.argument as Node;
      if (target.type === 'Identifier' && !scope.has(target.name)) {
        const name = target.name as string;
        if (this.options.symbols?.[name]) {
          const bound = this.options.symbols[name]!;
          return bound.kind === 'const' ? typeof bound.value : { typeof: bound.node };
        }
        if (name === 'print' || Object.prototype.hasOwnProperty.call(HOST_FUNCTIONS, name) || CALLABLE_GLOBALS.has(name)) return 'function';
        if (name === 'Mvu') return 'object';
        if (NAMESPACES.has(name) || name === 'variables') return name === '_' ? 'function' : 'object';
        if (Object.prototype.hasOwnProperty.call(HOST_CONSTANTS, name)) return typeof HOST_CONSTANTS[name];
        if (Object.prototype.hasOwnProperty.call(HOST_CONTEXT, name)) return { typeof: { ctx: HOST_CONTEXT[name]! } };
        if (name === 'undefined') return 'undefined';
        if (this.options.shared?.has(name)) return { typeof: { host: ['shared', name] } };
        // A guard on a host API the agent runtime does not have is simply false.
        if (HOST_APIS.has(name)) return 'undefined';
      }
      const page = this.pageName(target, scope);
      if (page) return this.unary({ ...node, argument: page } as Node, scope);
      return { typeof: this.expr(target, scope) };
    }
    if (node.operator === 'delete') {
      if (node.argument.type !== 'MemberExpression') return true;
      return { del: [this.expr(node.argument.object, scope), this.key(node.argument, scope)] };
    }
    if (node.operator === 'void') return NOTHING;
    const value = this.expr(node.argument, scope);
    if (node.operator === '!') {
      const constant = staticTruth(value);
      if (constant !== null) return !constant;
      return value !== null && typeof value === 'object' && !Array.isArray(value) && '!' in value ? { '!!': value['!']! } : { '!': value };
    }
    if (node.operator === '-') return typeof value === 'number' ? -value : { neg: value };
    if (node.operator === '+') return typeof value === 'number' ? value : { num: value };
    if (node.operator === '~') return { bitnot: value };
    return this.fail(node, 'unsupported', `不支持的一元运算 ${node.operator}`);
  }

  private binary(node: Node, scope: Lexical): LogicNode {
    const operator = node.operator as string;
    if (operator === 'instanceof') {
      if (node.right.type === 'Identifier' && !scope.has(node.right.name) && CLASS_NAMES.has(node.right.name)) {
        return { isa: [this.expr(node.left, scope), node.right.name] };
      }
      return this.fail(node, 'unsupported', 'instanceof 的右侧不是内置类型');
    }
    if (operator === 'in') return { haskey: [this.expr(node.left, scope), this.expr(node.right, scope)] };
    const left = this.expr(node.left, scope);
    const right = this.expr(node.right, scope);
    if (COMPARISONS.has(operator)) {
      if (isScalar(left) && isScalar(right)) return foldCompare(operator, left, right);
      return { [operator]: [left, right] };
    }
    const name = BINARY_NAMES[operator];
    if (!name) return this.fail(node, 'unsupported', `不支持的运算 ${operator}`);
    if (typeof left === 'string' && typeof right === 'string' && name === 'add') return left + right;
    if (typeof left === 'number' && typeof right === 'number') {
      const folded = foldNumber(name, left, right);
      if (folded !== null) return folded;
    }
    return { [name]: [left, right] };
  }

  private logical(node: Node, scope: Lexical): LogicNode {
    const left = this.expr(node.left, scope);
    const constant = isLiteral(left) || isUndef(left) ? staticTruth(left) : null;
    if (node.operator === '&&') {
      if (constant === false) return left;
      const right = this.expr(node.right, scope);
      return constant === true ? right : { and: flattenOp('and', left, right) };
    }
    if (node.operator === '||') {
      if (constant === true) return left;
      const right = this.expr(node.right, scope);
      return constant === false ? right : { or: flattenOp('or', left, right) };
    }
    const right = this.expr(node.right, scope);
    if (left === null || isUndef(left)) return right;
    return isLiteral(left) ? left : { '??': flattenOp('??', left, right) };
  }

  private member(node: Node, scope: Lexical): LogicNode {
    const object = node.object as Node;
    const name = this.memberName(node);
    if (object.type === 'Identifier' && !scope.has(object.name) && !this.options.symbols?.[object.name]) {
      if (name && NAMESPACES.has(object.name)) {
        const full = `${object.name}.${name}`;
        if (Object.prototype.hasOwnProperty.call(STD_CONSTANTS, full)) return STD_CONSTANTS[full]!;
        if (STD_NAMES.has(full)) return { stdref: full };
        return this.fail(node, 'unsupported', `未提供的标准函数 ${full}`);
      }
      if (object.name === 'locals' && name) return this.identifier({ ...node.property, type: 'Identifier', name } as Node, scope);
      if ((object.name === 'globalThis' || object.name === 'window') && name && (NAMESPACES.has(name) || CALLABLE_GLOBALS.has(name))) {
        return this.identifier({ ...node.property, type: 'Identifier', name } as Node, scope);
      }
    }
    const target = this.expr(object, scope);
    const key = this.key(node, scope);
    return joinMember(target, key, Boolean(node.optional), this.options.variables);
  }

  private callExpr(node: Node, scope: Lexical): LogicNode {
    const callee = node.callee as Node;
    if (callee.type === 'Identifier' && !scope.has(callee.name) && !this.options.symbols?.[callee.name]) {
      const name = callee.name as string;
      if (name === '__t') return { print: [this.texts[Number(node.arguments[0]?.value)] ?? ''] };
      if (name === '__o' || name === 'print') return { print: this.args(node.arguments, scope) };
      if (Object.prototype.hasOwnProperty.call(HOST_FUNCTIONS, name)) return this.hostCall(node, HOST_FUNCTIONS[name]!, scope);
      if (CALLABLE_GLOBALS.has(name)) return { std: [name, ...this.args(node.arguments, scope)] };
      if (name === 'Date') return { std: ['String', { std: ['new Date'] }] };
      if (HOST_APIS.has(name)) {
        return this.fail(node, name === 'evalTemplate' ? 'dynamic-template' : 'host-api', name === 'evalTemplate' ? '运行时拼接的模板无法预编译' : `调用宿主接口 ${name}()，无法静态编译`, name);
      }
    }
    if (callee.type === 'MemberExpression') {
      const special = this.specialMethod(node, callee, scope);
      if (special !== null) return special;
      const receiver = this.expr(callee.object, scope);
      const method = this.key(callee, scope);
      const flags = `${callee.optional ? 'o' : ''}${node.optional ? 'f' : ''}`;
      const args = this.args(node.arguments, scope);
      if (typeof method === 'string' && !KNOWN_METHODS.has(method) && !mayOwnFunctions(receiver)) {
        return this.fail(node, 'unsupported', `未提供的方法 .${method}()`);
      }
      return { call: flags ? [receiver, method, args, flags] : args.length ? [receiver, method, args] : [receiver, method] };
    }
    const fn = this.expr(callee, scope);
    if (isUndef(fn)) return NOTHING;
    const args = this.args(node.arguments, scope);
    return { apply: node.optional ? [fn, args, 'f'] : args.length ? [fn, args] : [fn] };
  }

  private specialMethod(node: Node, callee: Node, scope: Lexical): LogicNode | null {
    const object = callee.object as Node;
    const name = this.memberName(callee);
    if (!name) return null;
    if (object.type === 'Identifier' && !scope.has(object.name) && !this.options.symbols?.[object.name]) {
      if (object.name === 'console') return NOTHING;
      if (NAMESPACES.has(object.name)) {
        const full = `${object.name}.${name}`;
        if (full === 'String.raw' && node.arguments.length === 0) return '';
        if (STD_NAMES.has(full)) return { std: [full, ...this.args(node.arguments, scope)] };
        return this.fail(node, 'unsupported', `未提供的标准函数 ${full}()`);
      }
      if (object.name === 'z') return this.fail(node, 'host-api', '模板内使用 zod 校验，需要改写为状态 Schema', 'z');
    }
    // X.prototype.method.call(receiver, ...args)
    if ((name === 'call' || name === 'apply') && object.type === 'MemberExpression' && object.object.type === 'MemberExpression') {
      const proto = object.object as Node;
      if (this.memberName(proto) === 'prototype' && proto.object.type === 'Identifier' && !scope.has(proto.object.name)) {
        const method = this.memberName(object);
        const [receiver, ...rest] = node.arguments as Node[];
        if (!method || !receiver) return this.fail(node, 'unsupported', '无法识别的原型调用');
        if (method === 'hasOwnProperty') return { std: ['Object.hasOwn', this.expr(receiver, scope), ...this.args(rest, scope)] };
        if (method === 'toString' && proto.object.name === 'Object') return { std: ['Object.tag', this.expr(receiver, scope)] };
        const args = name === 'apply' ? [{ spread: rest[0] ? this.expr(rest[0], scope) : { arr: [] } }] : this.args(rest, scope);
        return { call: [this.expr(receiver, scope), method, args] };
      }
    }
    return null;
  }

  private hostCall(node: Node, host: string, scope: Lexical): LogicNode {
    const argumentsList = node.arguments as Node[];
    const args = this.args(argumentsList, scope);
    const [name, fixedScope] = host.split(':') as [string, string | undefined];
    this.usesHost.add(name);
    if (name === 'define' && typeof args[0] === 'string') this.definitions.add(args[0].split('.')[0]!);
    if (name === 'getvar') {
      const options = args[1];
      const plain = options === undefined ? {} : options !== null && typeof options === 'object' && !Array.isArray(options)
        ? ('quote' in options ? (options.quote as Record<string, Json>) : 'obj' in options && Array.isArray(options.obj) && options.obj.length === 0 ? {} : null)
        : null;
      const variableScope = fixedScope ?? (plain && typeof plain.scope === 'string' ? plain.scope : typeof options === 'string' ? options : 'cache');
      const simple = plain !== null && Object.keys(plain).every((key) => key === 'defaults' || key === 'scope' || key === 'clone' || key === 'noCache');
      const defaults = this.defaultsOf(argumentsList[1], scope);
      if (typeof args[0] === 'string' && (simple || defaults.only) && (!plain || !('system' in plain))) {
        const path = this.options.variables.resolve(args[0], variableScope);
        if (path) return withDefault(statePath(path), defaults.node);
      }
      return { host: ['getvar', args[0] ?? '', options ?? { obj: [] }, fixedScope ?? null] };
    }
    if (name === 'include') {
      const literal = typeof args[0] === 'string' || args[0] === null ? args[0] : undefined;
      const second = argumentsList[1];
      const secondIsData = !second || second.type === 'ObjectExpression';
      const titleNode = secondIsData ? args[0] : args[1];
      const book = secondIsData ? null : typeof literal === 'string' ? literal : null;
      const data = (secondIsData ? args[1] : args[2]) ?? null;
      if (typeof titleNode === 'string' && this.options.resolveEntry) {
        const id = this.options.resolveEntry(titleNode, book);
        if (id === null) return this.fail(node, 'missing-entry', `引用的条目不存在：${titleNode}`, titleNode);
        this.includes.add(id);
        return { host: data === null ? ['include', { quote: { id } }] : ['include', { quote: { id } }, data] };
      }
      return { host: ['include', titleNode ?? '', data] };
    }
    if (name === 'preset') return this.fail(node, 'host-api', '引用了酒馆预设里的提示词，卡包中没有该来源', 'getpreset');
    if (name === 'quickreply') return this.fail(node, 'host-api', '引用了酒馆快速回复，卡包中没有该来源', 'getqr');
    return { host: fixedScope ? [name, ...args, { quote: { __scope: fixedScope } }] : [name, ...args] };
  }

  /** Reads `{defaults: expr}` even when the default itself is not a constant. */
  private defaultsOf(node: Node | undefined, scope: Lexical): { node: LogicNode | undefined; only: boolean } {
    if (!node || node.type !== 'ObjectExpression') return { node: undefined, only: node === undefined };
    let value: LogicNode | undefined;
    let only = true;
    for (const item of node.properties as Node[]) {
      const key = item.type === 'Property' && !item.computed ? (item.key.name ?? item.key.value) : null;
      if (key === 'defaults') value = this.expr(item.value, scope);
      else if (key !== 'clone' && key !== 'noCache' && !(key === 'scope' && item.value.type === 'Literal')) only = false;
    }
    return { node: value, only };
  }
}

const PARSE_OPTIONS: acorn.Options = {
  ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, allowHashBang: false,
};

// ---------------------------------------------------------------------------------------------
// Helpers shared by the lowering above

function collectPatternNames(node: Node | null, out: Set<string>): void {
  if (!node) return;
  if (node.type === 'Identifier') out.add(node.name);
  else if (node.type === 'AssignmentPattern') collectPatternNames(node.left, out);
  else if (node.type === 'RestElement') collectPatternNames(node.argument, out);
  else if (node.type === 'ArrayPattern') node.elements.forEach((item: Node | null) => collectPatternNames(item, out));
  else if (node.type === 'ObjectPattern') node.properties.forEach((item: Node) => collectPatternNames(item.type === 'RestElement' ? item.argument : item.value, out));
}

function collectVarNames(node: Node | null | undefined, out: Set<string>): void {
  if (!node || typeof node.type !== 'string') return;
  if (/Function/.test(node.type)) return;
  if (node.type === 'VariableDeclaration' && node.kind === 'var') node.declarations.forEach((item: Node) => collectPatternNames(item.id, out));
  for (const key of ['body', 'consequent', 'alternate', 'init', 'left', 'block', 'handler', 'finalizer', 'cases']) {
    const child = node[key];
    if (Array.isArray(child)) child.forEach((item) => collectVarNames(item, out));
    else if (child && typeof child === 'object') collectVarNames(child, out);
  }
}

export function isScalar(node: LogicNode): node is null | boolean | number | string {
  return node === null || typeof node !== 'object';
}

export function isLiteral(node: LogicNode): boolean {
  return isScalar(node) || (!Array.isArray(node) && 'quote' in node);
}

function unquote(node: LogicNode): Json {
  return isScalar(node) ? node : (node as { quote: Json }).quote;
}

export function toLiteral(value: Json): LogicNode {
  return isScalar(value) ? value : { quote: value };
}

export function staticTruth(node: LogicNode): boolean | null {
  if (isScalar(node)) return Boolean(node);
  if (isUndef(node)) return false;
  if (!Array.isArray(node) && ('quote' in node || 'fn' in node)) return true;
  return null;
}

function flattenOp(op: string, left: LogicNode, right: LogicNode): LogicNode[] {
  const spread = (node: LogicNode): LogicNode[] => (node !== null && typeof node === 'object' && !Array.isArray(node) && Array.isArray(node[op]) ? (node[op] as LogicNode[]) : [node]);
  return [...spread(left), right];
}

/** In a boolean position, constants inside and/or can be dropped without changing the outcome. */
export function simplifyTruth(node: LogicNode): LogicNode {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return node;
  if ('!!' in node) return simplifyTruth(node['!!']!);
  if ('and' in node || 'or' in node) {
    const op = 'and' in node ? 'and' : 'or';
    const absorbing = op === 'or';
    const kept: LogicNode[] = [];
    for (const item of node[op] as LogicNode[]) {
      const value = simplifyTruth(item);
      const constant = staticTruth(value);
      if (constant === absorbing) return kept.length === 0 || kept.every(isPure) ? absorbing : { [op]: [...kept, absorbing] };
      if (constant === !absorbing) continue;
      kept.push(value);
    }
    if (kept.length === 0) return !absorbing;
    return kept.length === 1 ? kept[0]! : { [op]: kept };
  }
  if ('!' in node) {
    const inner = simplifyTruth(node['!']!);
    const constant = staticTruth(inner);
    return constant === null ? { '!': inner } : !constant;
  }
  return node;
}

const PURE_OPS = new Set(['var', 'path', 'derived', 'ctx', 'local', '!', '!!', 'and', 'or', '==', '===', '!=', '!==', '<', '<=', '>', '>=', 'quote', 'undef', 'typeof', 'cat', '??', 'if', 're']);
export function isPure(node: LogicNode): boolean {
  if (node === null || typeof node !== 'object') return true;
  if (Array.isArray(node)) return node.every(isPure);
  return Object.entries(node).every(([op, arg]) => PURE_OPS.has(op) && (op === 'quote' || op === 're' || isPure(arg)));
}

function foldCompare(operator: string, a: any, b: any): boolean {
  /* eslint-disable eqeqeq */
  switch (operator) {
    case '==': return a == b;
    case '!=': return a != b;
    case '===': return a === b;
    case '!==': return a !== b;
    case '<': return a < b;
    case '<=': return a <= b;
    case '>': return a > b;
    default: return a >= b;
  }
  /* eslint-enable eqeqeq */
}

function foldNumber(name: string, a: number, b: number): number | null {
  const value = name === 'add' ? a + b : name === 'sub' ? a - b : name === 'mul' ? a * b : name === 'div' ? a / b : name === 'mod' ? a % b : NaN;
  return Number.isFinite(value) ? value : null;
}

/** Simple dotted paths read better as JsonLogic `var`; anything with odd characters keeps segments. */
export function statePath(segments: readonly LogicNode[]): LogicNode {
  if (segments.every((part) => typeof part === 'string' && /^[^.[\]\s"'\\/]+$/u.test(part) && !/^-?\d+$/.test(part))) return { var: segments.join('.') };
  return { path: [...segments] };
}

function withDefault(node: LogicNode, fallback: LogicNode | undefined): LogicNode {
  if (fallback === undefined || isUndef(fallback)) return node;
  if (node !== null && typeof node === 'object' && !Array.isArray(node) && 'var' in node) return { var: [node.var!, fallback] };
  return { if: [{ '===': [node, NOTHING] }, fallback, node] };
}

function pathOf(node: LogicNode): LogicNode[] | null {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return null;
  if ('var' in node && typeof node.var === 'string') return parsePath(node.var);
  if ('path' in node && Array.isArray(node.path)) return node.path;
  return null;
}

function joinMember(target: LogicNode, key: LogicNode, optional: boolean, variables: VariableMapping): LogicNode {
  const staticKey = typeof key === 'string' || typeof key === 'number';
  if (staticKey || isPure(key)) {
    const base = pathOf(target);
    if (base) return statePath([...base, key]);
    if (target !== null && typeof target === 'object' && !Array.isArray(target)) {
      if ('derived' in target) {
        const list = Array.isArray(target.derived) ? target.derived : [target.derived!];
        return { derived: [...list, key] };
      }
      if ('ctx' in target) {
        const list = Array.isArray(target.ctx) ? target.ctx : [target.ctx!];
        return { ctx: [...list, key] };
      }
      if ('host' in target && Array.isArray(target.host) && target.host[0] === 'variables' && target.host.length === 1 && typeof key === 'string') {
        const path = variables.resolve([key], 'cache');
        return path ? statePath(path) : { host: ['getvar', { quote: [key] }, { obj: [] }, null] };
      }
      if ('var' in target && Array.isArray(target.var) && typeof target.var[0] === 'string') {
        // getvar(root, {defaults}).key — keep the default semantics, then read.
        return { [optional ? 'get?' : 'get']: [target, key] };
      }
    }
  }
  return { [optional ? 'get?' : 'get']: [target, key] };
}

/** Receivers that can legitimately carry their own function-valued properties. */
function mayOwnFunctions(node: LogicNode): boolean {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) return false;
  return 'local' in node || 'get' in node || 'get?' in node || 'derived' in node || 'host' in node || 'chain' in node || 'if' in node || 'or' in node || 'apply' in node;
}

export function mergeText(nodes: LogicNode[]): LogicNode[] {
  const out: LogicNode[] = [];
  for (const node of nodes) {
    const last = out[out.length - 1];
    if (typeof node === 'string' && typeof last === 'string') out[out.length - 1] = last + node;
    else if (node !== '') out.push(node);
  }
  return out;
}
