import {
  isArrowFunction,
  isAwaitExpression,
  isBlock,
  isCallExpression,
  isExpressionStatement,
  isFunctionExpression,
  isFunctionLike,
  isIdentifier,
  isPropertyAccessExpression,
  isSourceFile,
  isStringLiteralLikeNode,
  isTaggedTemplateExpression,
} from "typescript/ast";
import type {
  ArrowFunction,
  CallExpression,
  FunctionExpression,
  Node,
  NodeArray,
  SourceFile,
  Statement,
} from "typescript/ast";

export type Statements = NodeArray<Statement>;
type TestPath = readonly (string | undefined)[];

export interface NamedTest {
  readonly path: TestPath;
  readonly isGroup: boolean;
}

interface Scope {
  readonly lists: readonly Statements[];
  readonly calls: readonly TestCall[];
}

export interface TestCall extends NamedTest {
  readonly node: CallExpression;
  readonly statement: Node | undefined;
  readonly scope: Scope;
}

export const GROUPS: ReadonlySet<string> = new Set(["describe", "suite", "xdescribe", "fdescribe"]);
export const TESTS: ReadonlySet<string> = new Set(["it", "test", "xit", "fit", "xtest"]);
const PARAMETRIZED: ReadonlySet<string> = new Set(["each", "for"]);
const MODIFIERS: ReadonlySet<string> = new Set([
  ...PARAMETRIZED,
  "skip",
  "only",
  "todo",
  "concurrent",
  "shuffle",
  "skipIf",
  "runIf",
  "fails",
  "failing",
]);
const PLACEHOLDER = /[%$]/u;
const EMPTY: Scope = { lists: [], calls: [] };

export function readTests(source: SourceFile): Scope {
  return readScope(source, [], []);
}

function readScope(root: Node, path: TestPath, contexts: readonly string[]): Scope {
  const lists: Statements[] = [];
  const calls: TestCall[] = [];
  const visit = (node: Node, at: TestPath) => {
    const call = isCallExpression(node) ? readCall(node, at, contexts) : undefined;
    if (call !== undefined) {
      calls.push(call);
      return;
    }
    if (isSourceFile(node) || isBlock(node)) lists.push(node.statements);
    const inner = isFunctionLike(node) ? [...at, undefined] : at;
    node.forEachChild((child) => {
      visit(child, inner);
    });
  };
  visit(root, path);
  return { lists, calls };
}

function readCall(node: CallExpression, at: TestPath, contexts: readonly string[]): TestCall | undefined {
  const names = readNames(node.expression);
  const isSubtest = names[1] === "test" && contexts.some((context) => context === names[0]);
  const [name, ...modifiers] = isSubtest ? names.slice(1) : names;
  const isGroup = GROUPS.has(name ?? "");
  if (name === undefined || (!isGroup && !TESTS.has(name))) return undefined;
  const path = [...at, readTitle(node, modifiers)];
  const parent = isAwaitExpression(node.parent) ? node.parent.parent : node.parent;
  const statement = isExpressionStatement(parent) ? parent : undefined;
  return { node, path, isGroup, statement, scope: readCallback(node, path, isGroup, contexts) };
}

function readNames(callee: Node): readonly (string | undefined)[] {
  if (isIdentifier(callee)) return [callee.text];
  if (isPropertyAccessExpression(callee)) return [...readNames(callee.expression), callee.name.text];
  if (isCallExpression(callee)) return readNames(callee.expression);
  if (isTaggedTemplateExpression(callee)) return readNames(callee.tag);
  return [undefined];
}

function readTitle({ arguments: [title] }: CallExpression, modifiers: readonly (string | undefined)[]) {
  if (title === undefined || !isStringLiteralLikeNode(title)) return undefined;
  if (!modifiers.every((name) => name !== undefined && MODIFIERS.has(name))) return undefined;
  const isParametrized = modifiers.some((name) => name !== undefined && PARAMETRIZED.has(name));
  return isParametrized && PLACEHOLDER.test(title.text) ? undefined : title.text;
}

function readCallback(node: CallExpression, path: TestPath, isGroup: boolean, contexts: readonly string[]): Scope {
  const rest = node.arguments.slice(1);
  const callback = rest.find((argument) => isArrowFunction(argument) || isFunctionExpression(argument));
  if (callback !== undefined) {
    return readScope(callback.body, path, isGroup ? contexts : [...contexts, ...readContext(callback)]);
  }
  if (!isGroup || rest.length === 0) return EMPTY;
  const unknown = { node, path: [...path, undefined], isGroup: false, statement: undefined, scope: EMPTY };
  return { lists: [], calls: [unknown] };
}

function readContext({ parameters: [context] }: ArrowFunction | FunctionExpression): readonly string[] {
  return context !== undefined && isIdentifier(context.name) ? [context.name.text] : [];
}
