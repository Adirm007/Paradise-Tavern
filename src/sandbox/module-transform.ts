/** Rewrites one card script (ES module syntax allowed) into a self-contained async function body. */
import * as acorn from 'acorn';

type Node = acorn.Node & { [key: string]: any };

export interface TransformedModule {
  code: string;
  /** The same text without handing its exports back, for a module element that runs on its own. */
  body: string;
  imports: string[];
  exports: string[];
}

export function walk(node: unknown, visit: (node: Node, parents: Node[]) => boolean | void, parents: Node[] = []): void {
  if (!node || typeof node !== 'object') return;
  if (Array.isArray(node)) {
    for (const item of node) walk(item, visit, parents);
    return;
  }
  const current = node as Node;
  if (typeof current.type !== 'string') return;
  if (visit(current, parents) === false) return;
  const next = [...parents, current];
  for (const key in current) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    const child = current[key];
    if (child && typeof child === 'object') walk(child, visit, next);
  }
}

export function parseScript(source: string): Node {
  const options: acorn.Options = { ecmaVersion: 'latest', allowAwaitOutsideFunction: true, allowReturnOutsideFunction: true, allowHashBang: true };
  try {
    return acorn.parse(source, { ...options, sourceType: 'module' }) as Node;
  } catch (error) {
    try {
      return acorn.parse(source, { ...options, sourceType: 'script' }) as Node;
    } catch {
      throw error;
    }
  }
}

export function applyEdits(source: string, edits: { start: number; end: number; text: string }[]): string {
  let out = '';
  let cursor = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start || a.end - b.end)) {
    if (edit.start < cursor) continue;
    out += source.slice(cursor, edit.start) + edit.text;
    cursor = edit.end;
  }
  return out + source.slice(cursor);
}

/** Instrument only the isolated execution copy. Never reject a loop merely for running a long time. */
function observeLoop(node: Node, parents: Node[], edits: { start: number; end: number; text: string }[]): void {
  const insert = (at: number, text: string) => edits.push({ start: at, end: at, text });
  if (['WhileStatement', 'DoWhileStatement', 'ForStatement', 'ForOfStatement', 'ForInStatement'].includes(node.type)) {
    const body = node.body;
    const unconditional = (node.type === 'ForStatement' && !node.test || node.test?.type === 'Literal' && node.test.value) && !node.update;
    const empty = (n: Node): boolean => n.type === 'EmptyStatement' || (n.type === 'ContinueStatement' && !n.label) || (n.type === 'BlockStatement' && n.body.every(empty));
    const step = unconditional && empty(body) ? `__sandboxCycle(${node.start});` : '__sandboxStep();';
    if (body.type === 'BlockStatement') insert(body.start + 1, step);
    else { insert(body.start, '{' + step); insert(body.end, '}'); }
  }
  // An immutable, argument-free function whose sole operation is to enqueue itself.
  if (node.type !== 'VariableDeclarator' || parents.at(-1)?.kind !== 'const' || node.id.type !== 'Identifier') return;
  const fn = node.init;
  if (!fn || !['ArrowFunctionExpression', 'FunctionExpression'].includes(fn.type) || fn.params.length || fn.generator || fn.id) return;
  let body = fn.body;
  if (body.type === 'BlockStatement') {
    if (body.body.length !== 1) return;
    const statement = body.body[0];
    body = statement.type === 'ReturnStatement' ? statement.argument : statement.expression;
    if (!body) return;
  }
  const call = body.callee?.object;
  if (body.type !== 'CallExpression' || body.callee.computed || body.callee.property?.name !== 'then' ||
      body.arguments.length !== 1 || body.arguments[0].name !== node.id.name ||
      call?.type !== 'CallExpression' || call.arguments.length || call.callee.computed ||
      call.callee.object?.name !== 'Promise' || call.callee.property?.name !== 'resolve') return;
  insert(body.start, `(__sandboxCycle(${node.start},Promise),`);
  insert(body.end, ')');
}

export function transformModule(source: string, observe = false): TransformedModule {
  const ast = parseScript(source);
  const edits: { start: number; end: number; text: string }[] = [];
  const imports: string[] = [];
  const exports: [string, string][] = [];
  let hoisted = '';
  for (const node of ast.body as Node[]) {
    if (node.type === 'ImportDeclaration') {
      const specifier = JSON.stringify(node.source.value);
      imports.push(String(node.source.value));
      const named: string[] = [];
      let namespace = '';
      for (const item of node.specifiers as Node[]) {
        if (item.type === 'ImportNamespaceSpecifier') namespace = item.local.name;
        else if (item.type === 'ImportDefaultSpecifier') named.push(`default: ${item.local.name}`);
        else named.push(`${JSON.stringify(item.imported.name ?? item.imported.value)}: ${item.local.name}`);
      }
      // Imports are hoisted: bind them before any statement runs.
      hoisted += namespace ? `const ${namespace} = await __import(${specifier});` : '';
      hoisted += named.length ? `const { ${named.join(', ')} } = ${namespace || `await __import(${specifier})`};` : namespace ? '' : `await __import(${specifier});`;
      edits.push({ start: node.start, end: node.end, text: '' });
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.declaration) {
        edits.push({ start: node.start, end: node.declaration.start, text: '' });
        const names = node.declaration.type === 'VariableDeclaration' ? node.declaration.declarations.map((item: Node) => item.id.name).filter(Boolean) : [node.declaration.id.name];
        names.forEach((name: string) => exports.push([name, name]));
      } else {
        if (node.source) {
          imports.push(String(node.source.value));
          const bound = `__re${exports.length}`;
          hoisted += `const ${bound} = await __import(${JSON.stringify(node.source.value)});`;
          node.specifiers.forEach((item: Node) => exports.push([item.exported.name ?? item.exported.value, `${bound}[${JSON.stringify(item.local.name ?? item.local.value)}]`]));
        } else node.specifiers.forEach((item: Node) => exports.push([item.exported.name ?? item.exported.value, item.local.name]));
        edits.push({ start: node.start, end: node.end, text: '' });
      }
    } else if (node.type === 'ExportDefaultDeclaration') {
      const named = /Function|Class/.test(node.declaration.type) && node.declaration.id;
      edits.push({ start: node.start, end: node.declaration.start, text: named ? '' : 'const __default = ' });
      exports.push(['default', named ? node.declaration.id.name : '__default']);
    } else if (node.type === 'ExportAllDeclaration') {
      imports.push(String(node.source.value));
      hoisted += `await __import(${JSON.stringify(node.source.value)});`;
      edits.push({ start: node.start, end: node.end, text: '' });
    }
  }
  walk(ast, (node) => {
    if (node.type === 'ImportExpression') {
      edits.push({ start: node.start, end: node.start + 6, text: '__import' });
      if (node.source.type === 'Literal') imports.push(String(node.source.value));
    } else if (node.type === 'MetaProperty' && node.meta.name === 'import') edits.push({ start: node.start, end: node.end, text: '({url:"about:module"})' });
    return undefined;
  });
  if (observe && !/\b__sandbox(?:Cycle|Step)\b/.test(source)) walk(ast, (node, parents) => observeLoop(node, parents, edits));
  const body = applyEdits(source, edits);
  const tail = exports.length ? `\n;return {${exports.map(([name, value]) => `${JSON.stringify(name)}: ${value}`).join(', ')}};` : '';
  return { code: `${hoisted}${body}${tail}`, body: `${hoisted}${body}`, imports: [...new Set(imports)], exports: exports.map(([name]) => name) };
}
