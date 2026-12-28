/** Lexical scope analysis over an ESTree program: which declaration every identifier refers to. */
import type * as acorn from 'acorn';

export type Node = acorn.Node & { [key: string]: any };

export interface Binding {
  id: number;
  name: string;
  scope: Scope;
  /** Identifier nodes that read or call the binding. */
  refs: Node[];
  /** Assignment / update expressions targeting the binding after its declaration. */
  writes: Node[];
  /** Declaring nodes: function, class, declarator, parameter, import specifier. */
  decls: Node[];
  kind: 'var' | 'lexical' | 'function' | 'class' | 'param' | 'import' | 'catch';
}

export class Scope {
  readonly names = new Map<string, Binding>();
  constructor(readonly parent: Scope | null, readonly fn: boolean, readonly node: Node) {}
  lookup(name: string): Binding | null {
    for (let scope: Scope | null = this; scope; scope = scope.parent) {
      const found = scope.names.get(name);
      if (found) return found;
    }
    return null;
  }
}

export interface ScopeInfo {
  root: Scope;
  /** Identifier node → binding, or null for an undeclared (global) name. */
  target: Map<Node, Binding | null>;
  /** Function / class / program / block node → its scope. */
  scopes: Map<Node, Scope>;
  globals: Set<string>;
}

export const isFunction = (node: Node | null | undefined): boolean => Boolean(node) && /^(?:FunctionDeclaration|FunctionExpression|ArrowFunctionExpression)$/.test(node!.type);

export function patternNames(pattern: Node | null, out: Node[] = []): Node[] {
  if (!pattern) return out;
  if (pattern.type === 'Identifier') out.push(pattern);
  else if (pattern.type === 'ObjectPattern') pattern.properties.forEach((item: Node) => patternNames(item.type === 'RestElement' ? item.argument : item.value, out));
  else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((item: Node | null) => patternNames(item, out));
  else if (pattern.type === 'AssignmentPattern') patternNames(pattern.left, out);
  else if (pattern.type === 'RestElement') patternNames(pattern.argument, out);
  return out;
}

export function childNodes(node: Node): Node[] {
  const out: Node[] = [];
  for (const key in node) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    const child = node[key];
    if (Array.isArray(child)) child.forEach((item) => { if (item && typeof item.type === 'string') out.push(item); });
    else if (child && typeof child === 'object' && typeof child.type === 'string') out.push(child as Node);
  }
  return out;
}

export function analyzeScopes(program: Node): ScopeInfo {
  let ids = 0;
  const target = new Map<Node, Binding | null>();
  const scopes = new Map<Node, Scope>();
  const globals = new Set<string>();
  const root = new Scope(null, true, program);

  const declare = (scope: Scope, name: string, node: Node, kind: Binding['kind']): Binding => {
    let binding = scope.names.get(name);
    if (!binding) {
      binding = { id: ++ids, name, scope, refs: [], writes: [], decls: [], kind };
      scope.names.set(name, binding);
    }
    binding.decls.push(node);
    return binding;
  };
  const declarePattern = (scope: Scope, pattern: Node, owner: Node, kind: Binding['kind']) => {
    patternNames(pattern).forEach((id) => { target.set(id, declare(scope, id.name, owner, kind)); });
  };
  /** `var` and nested function-level hoisting. */
  const hoistVars = (node: Node, scope: Scope) => {
    if (isFunction(node) || /^Class/.test(node.type)) return;
    if (node.type === 'VariableDeclaration' && node.kind === 'var') node.declarations.forEach((item: Node) => declarePattern(scope, item.id, item, 'var'));
    childNodes(node).forEach((child) => hoistVars(child, scope));
  };
  /** Block-level declarations visible across the whole block. */
  const hoistBlock = (body: Node[], scope: Scope) => {
    for (const statement of body) {
      const node = /^Export(?:Named|Default)Declaration$/.test(statement.type) && statement.declaration ? (statement.declaration as Node) : statement;
      if (node.type === 'FunctionDeclaration' && node.id) target.set(node.id, declare(scope, node.id.name, node, 'function'));
      else if (node.type === 'ClassDeclaration' && node.id) target.set(node.id, declare(scope, node.id.name, node, 'class'));
      else if (node.type === 'VariableDeclaration' && node.kind !== 'var') node.declarations.forEach((item: Node) => declarePattern(scope, item.id, item, 'lexical'));
      else if (node.type === 'ImportDeclaration') node.specifiers.forEach((item: Node) => target.set(item.local, declare(scope, item.local.name, item, 'import')));
    }
  };
  const reference = (node: Node, scope: Scope, write: Node | null) => {
    const binding = scope.lookup(node.name);
    target.set(node, binding);
    if (!binding) globals.add(node.name);
    else if (write) binding.writes.push(write);
    else binding.refs.push(node);
  };
  /** Assignment targets: plain identifiers are writes, everything else is a normal read. */
  const visitTarget = (pattern: Node, scope: Scope, owner: Node) => {
    if (pattern.type === 'Identifier') reference(pattern, scope, owner);
    else if (pattern.type === 'MemberExpression') visit(pattern, scope);
    else if (pattern.type === 'ObjectPattern') pattern.properties.forEach((item: Node) => {
      if (item.type === 'RestElement') visitTarget(item.argument, scope, owner);
      else {
        if (item.computed) visit(item.key, scope);
        visitTarget(item.value, scope, owner);
      }
    });
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((item: Node | null) => item && visitTarget(item, scope, owner));
    else if (pattern.type === 'AssignmentPattern') {
      visitTarget(pattern.left, scope, owner);
      visit(pattern.right, scope);
    } else if (pattern.type === 'RestElement') visitTarget(pattern.argument, scope, owner);
    else visit(pattern, scope);
  };
  /** Declaration patterns: names were hoisted; defaults and computed keys still need visiting. */
  const visitPattern = (pattern: Node | null, scope: Scope) => {
    if (!pattern || pattern.type === 'Identifier') return;
    if (pattern.type === 'ObjectPattern') pattern.properties.forEach((item: Node) => {
      if (item.type === 'RestElement') visitPattern(item.argument, scope);
      else {
        if (item.computed) visit(item.key, scope);
        visitPattern(item.value, scope);
      }
    });
    else if (pattern.type === 'ArrayPattern') pattern.elements.forEach((item: Node | null) => visitPattern(item, scope));
    else if (pattern.type === 'AssignmentPattern') {
      visitPattern(pattern.left, scope);
      visit(pattern.right, scope);
    } else if (pattern.type === 'RestElement') visitPattern(pattern.argument, scope);
  };
  const visitFunction = (node: Node, scope: Scope) => {
    let outer = scope;
    if (node.type === 'FunctionExpression' && node.id) {
      outer = new Scope(scope, false, node);
      target.set(node.id, declare(outer, node.id.name, node, 'function'));
    }
    const inner = new Scope(outer, true, node);
    scopes.set(node, inner);
    node.params.forEach((param: Node) => declarePattern(inner, param, node, 'param'));
    node.params.forEach((param: Node) => visitPattern(param, inner));
    if (node.body.type === 'BlockStatement') {
      node.body.body.forEach((item: Node) => hoistVars(item, inner));
      hoistBlock(node.body.body, inner);
      node.body.body.forEach((item: Node) => visit(item, inner));
    } else visit(node.body, inner);
  };
  const visitBlock = (node: Node, body: Node[], scope: Scope) => {
    const inner = new Scope(scope, false, node);
    scopes.set(node, inner);
    hoistBlock(body, inner);
    body.forEach((item) => visit(item, inner));
  };
  const visit = (node: Node | null, scope: Scope): void => {
    if (!node) return;
    switch (node.type) {
      case 'Identifier': reference(node, scope, null); return;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': visitFunction(node, scope); return;
      case 'ClassDeclaration': case 'ClassExpression': {
        visit(node.superClass, scope);
        let inner = scope;
        if (node.type === 'ClassExpression' && node.id) {
          inner = new Scope(scope, false, node);
          target.set(node.id, declare(inner, node.id.name, node, 'class'));
        }
        node.body.body.forEach((item: Node) => {
          if (item.type === 'StaticBlock') { visitBlock(item, item.body, inner); return; }
          if (item.computed) visit(item.key, inner);
          visit(item.value, inner);
        });
        return;
      }
      case 'BlockStatement': case 'StaticBlock': visitBlock(node, node.body, scope); return;
      case 'SwitchStatement': {
        visit(node.discriminant, scope);
        const inner = new Scope(scope, false, node);
        scopes.set(node, inner);
        hoistBlock(node.cases.flatMap((item: Node) => item.consequent), inner);
        node.cases.forEach((item: Node) => { visit(item.test, inner); item.consequent.forEach((child: Node) => visit(child, inner)); });
        return;
      }
      case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': {
        const inner = new Scope(scope, false, node);
        scopes.set(node, inner);
        const head = node.type === 'ForStatement' ? node.init : node.left;
        if (head?.type === 'VariableDeclaration') {
          if (head.kind !== 'var') head.declarations.forEach((item: Node) => declarePattern(inner, item.id, item, 'lexical'));
          visit(head, inner);
        } else if (head) {
          if (node.type === 'ForStatement') visit(head, inner);
          else visitTarget(head, inner, node);
        }
        if (node.type === 'ForStatement') { visit(node.test, inner); visit(node.update, inner); } else visit(node.right, inner);
        visit(node.body, inner);
        return;
      }
      case 'CatchClause': {
        const inner = new Scope(scope, false, node);
        scopes.set(node, inner);
        if (node.param) { declarePattern(inner, node.param, node, 'catch'); visitPattern(node.param, inner); }
        visit(node.body, inner);
        return;
      }
      case 'VariableDeclaration': node.declarations.forEach((item: Node) => { visitPattern(item.id, scope); visit(item.init, scope); }); return;
      case 'AssignmentExpression':
        visitTarget(node.left, scope, node);
        if (node.operator !== '=' && node.left.type === 'Identifier') target.get(node.left)?.refs.push(node.left);
        visit(node.right, scope);
        return;
      case 'UpdateExpression':
        visitTarget(node.argument, scope, node);
        if (node.argument.type === 'Identifier') target.get(node.argument)?.refs.push(node.argument);
        return;
      case 'MemberExpression': visit(node.object, scope); if (node.computed) visit(node.property, scope); return;
      case 'Property': if (node.computed) visit(node.key, scope); visit(node.value, scope); return;
      case 'LabeledStatement': visit(node.body, scope); return;
      case 'BreakStatement': case 'ContinueStatement': case 'MetaProperty': case 'ImportDeclaration': return;
      case 'ExportNamedDeclaration':
        if (node.declaration) visit(node.declaration, scope);
        else if (!node.source) node.specifiers.forEach((item: Node) => item.local.type === 'Identifier' && reference(item.local, scope, null));
        return;
      case 'ExportDefaultDeclaration': visit(node.declaration, scope); return;
      default: childNodes(node).forEach((child) => visit(child, scope));
    }
  };

  scopes.set(program, root);
  program.body.forEach((item: Node) => hoistVars(item, root));
  hoistBlock(program.body, root);
  program.body.forEach((item: Node) => visit(item, root));
  return { root, target, scopes, globals };
}
