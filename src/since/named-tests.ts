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
import type { ArrowFunction, CallExpression, FunctionExpression, Node, SourceFile } from "typescript/ast";
import { isNamed } from "../linked-tests/names.ts";
import { joinKept } from "./kept-text.ts";
import type { Statements } from "./kept-text.ts";

type TestPath = readonly (string | undefined)[];

export interface NamedTest {
  readonly path: TestPath;
  readonly isGroup: boolean;
}

export interface Selection {
  readonly text: string | undefined;
  readonly linked: readonly NamedTest[];
  readonly others: readonly NamedTest[];
}

interface Scope {
  readonly lists: readonly Statements[];
  readonly calls: readonly TestCall[];
}

interface TestCall extends NamedTest {
  readonly statement: Node | undefined;
  readonly scope: Scope;
}

const GROUPS: ReadonlySet<string> = new Set(["describe", "suite", "xdescribe", "fdescribe"]);
const TESTS: ReadonlySet<string> = new Set(["it", "test", "xit", "fit", "xtest"]);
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
const ENVIRONMENT = /@(?:vitest|jest)-environment.*/gu;
export const NOTHING_SELECTED: Selection = { text: undefined, linked: [], others: [] };
const EMPTY: Scope = { lists: [], calls: [] };

export function selectTests(source: SourceFile, fragment: string): Selection | undefined {
  const lists: Statements[] = [];
  const linked: TestCall[] = [];
  const others: TestCall[] = [];
  const pending = [readScope(source, [], [])];
  for (const scope of pending) {
    lists.push(...scope.lists);
    for (const call of scope.calls) {
      if (isNamed(call.path, fragment)) linked.push(call);
      else if (isOther(call, fragment)) others.push(call);
      else pending.push(call.scope);
    }
  }
  const cut = new Set(others.flatMap(({ statement }) => statement ?? []));
  const environment = source.text.match(ENVIRONMENT) ?? [];
  const text = [...environment, joinKept(source, lists, cut)].join("\n");
  return linked.length === 0 ? undefined : { text, linked, others: others.flatMap(flatten) };
}

function isOther({ path, scope }: TestCall, fragment: string): boolean {
  return (
    !path.includes(undefined) && !isNamed(path, fragment) && scope.calls.every((inner) => isOther(inner, fragment))
  );
}

function flatten(call: TestCall): readonly NamedTest[] {
  return call.isGroup ? call.scope.calls.flatMap(flatten) : [call];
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
  return { path, isGroup, statement, scope: readCallback(node, path, isGroup, contexts) };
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

function readCallback(
  { arguments: [, ...rest] }: CallExpression,
  path: TestPath,
  isGroup: boolean,
  contexts: readonly string[],
): Scope {
  const callback = rest.find((argument) => isArrowFunction(argument) || isFunctionExpression(argument));
  if (callback !== undefined) {
    return readScope(callback.body, path, isGroup ? contexts : [...contexts, ...readContext(callback)]);
  }
  if (!isGroup || rest.length === 0) return EMPTY;
  const unknown = { path: [...path, undefined], isGroup: false, statement: undefined, scope: EMPTY };
  return { lists: [], calls: [unknown] };
}

function readContext({ parameters: [context] }: ArrowFunction | FunctionExpression): readonly string[] {
  return context !== undefined && isIdentifier(context.name) ? [context.name.text] : [];
}
