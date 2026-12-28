import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  isCallExpression,
  isImportClause,
  isImportDeclaration,
  isImportSpecifier,
  isPropertyAccessExpression,
  isRegularExpressionLiteral,
  isStringLiteralLikeNode,
} from "typescript/ast";
import type { CallExpression, Node, SourceFile } from "typescript/ast";
import { openParser } from "../compiler/parser.ts";
import { descendants, nameText } from "../compiler/syntax.ts";
import type { Names } from "./call.ts";
import type { LinkedTest } from "./evidence.ts";
import { groupNames, isNamed, PATH_SEPARATOR } from "./names.ts";
import { GROUPS, readTests, TESTS } from "./test-calls.ts";
import type { TestCall } from "./test-calls.ts";

export function findNames(root: string, tests: readonly LinkedTest[]): Names {
  const parser = openParser(root);
  const needsWholeFile = ({ link: { file, fragment } }: LinkedTest) => {
    if (fragment === undefined) return true;
    const source = parser.parse(file, readFileSync(join(root, file), "utf8"));
    return source === undefined || !canRunAlone(source, fragment);
  };
  try {
    return groupNames(tests, needsWholeFile);
  } finally {
    parser.close();
  }
}

function canRunAlone(source: SourceFile, fragment: string): boolean {
  const calls = findReachable(source);
  const linked = calls.filter(({ path }) => isNamed(path, fragment));
  const nodes = descendants(source);
  const starters = new Set([...GROUPS, ...TESTS, ...nodes.flatMap(readAliases)]);
  const safe = new Set([
    ...calls.flatMap(({ node }) => [node, ...node.arguments.slice(0, 1)]),
    ...linked.flatMap(({ node }) => descendants(node)),
  ]);
  const mayBeSubtest = (node: Node) =>
    isStringLiteralLikeNode(node)
      ? `${PATH_SEPARATOR}${fragment}`.endsWith(`${PATH_SEPARATOR}${node.text}`)
      : isCallExpression(node) && hasComputedTitle(node, starters);
  return linked.length > 0 && !nodes.some((node) => !safe.has(node) && mayBeSubtest(node));
}

function findReachable(source: SourceFile): readonly TestCall[] {
  const found: TestCall[] = [];
  const pending = [...readTests(source).calls];
  for (const call of pending) {
    if (call.path.slice(0, -1).includes(undefined)) continue;
    found.push(call);
    if (call.isGroup) pending.push(...call.scope.calls);
  }
  return found;
}

function hasComputedTitle({ expression, arguments: [title] }: CallExpression, starters: ReadonlySet<string>): boolean {
  if (title === undefined || isStringLiteralLikeNode(title)) return false;
  if (isPropertyAccessExpression(expression) && isRegularExpressionLiteral(expression.expression)) return false;
  return descendants(expression).some((node) => starters.has(nameText(node) ?? ""));
}

function readAliases(node: Node): readonly string[] {
  if (!isImportDeclaration(node) || nameText(node.moduleSpecifier) !== "node:test") return [];
  return descendants(node).flatMap((inner) => {
    const isRenamed = isImportClause(inner) || (isImportSpecifier(inner) && inner.propertyName !== undefined);
    return isRenamed ? (nameText(inner.name) ?? []) : [];
  });
}
