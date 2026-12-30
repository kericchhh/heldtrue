import {
  isAccessExpression,
  isArrayLiteralExpression,
  isAssignmentOperator,
  isBinaryExpression,
  isCallExpression,
  isDeleteExpression,
  isForInStatement,
  isForOfStatement,
  isIdentifier,
  isObjectLiteralExpression,
  isPostfixUnaryExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSpreadAssignment,
  isSpreadElement,
  SyntaxKind,
} from "typescript/ast";
import type { AccessExpression, Node } from "typescript/ast";
import { accessedName, isWrapper } from "./syntax.ts";

const MUTATING_FUNCTIONS: ReadonlyMap<string, readonly string[]> = new Map([
  ["Object", ["assign", "defineProperty", "defineProperties", "setPrototypeOf"]],
  ["Reflect", ["set", "defineProperty", "deleteProperty"]],
]);
export const MUTATING_METHODS: ReadonlySet<string> = new Set([
  "push",
  "set",
  "add",
  "delete",
  "clear",
  "fill",
  "pop",
  "shift",
  "unshift",
  "splice",
  "sort",
  "reverse",
  "copyWithin",
  "getOrInsert",
  "getOrInsertComputed",
]);

const REORDERING: ReadonlySet<string> = new Set(["sort", "reverse"]);

export function changedObjects(node: Node): readonly Node[] {
  const isReorder =
    isCallExpression(node) && isPropertyAccessExpression(node.expression) && REORDERING.has(node.expression.name.text);
  return isReorder ? [] : touchedObjects(node);
}

export function touchedObjects(node: Node): readonly Node[] {
  if (!isCallExpression(node)) return changedTargets(node).map(({ expression }) => expression);
  if (!isAccessExpression(node.expression)) return [];
  const { expression } = node.expression;
  const method = accessedName(node.expression);
  if (
    method !== undefined &&
    isIdentifier(expression) &&
    MUTATING_FUNCTIONS.get(expression.text)?.includes(method) === true
  ) {
    return node.arguments.slice(0, 1);
  }
  return method === undefined || MUTATING_METHODS.has(method) ? [expression] : [];
}

export function changedTargets(node: Node): readonly AccessExpression[] {
  if (isBinaryExpression(node)) return isAssignmentOperator(node.operatorToken.kind) ? assignedAccesses(node.left) : [];
  if (isForOfStatement(node) || isForInStatement(node)) return assignedAccesses(node.initializer);
  if (isDeleteExpression(node)) return assignedAccesses(node.expression);
  const isUpdate =
    isPostfixUnaryExpression(node) ||
    (isPrefixUnaryExpression(node) &&
      (node.operator === SyntaxKind.PlusPlusToken || node.operator === SyntaxKind.MinusMinusToken));
  return isUpdate ? assignedAccesses(node.operand) : [];
}

function assignedAccesses(target: Node): readonly AccessExpression[] {
  if (isAccessExpression(target)) return [target];
  if (isWrapper(target) || isSpreadElement(target) || isSpreadAssignment(target))
    return assignedAccesses(target.expression);
  if (isPropertyAssignment(target)) return assignedAccesses(target.initializer);
  if (isArrayLiteralExpression(target)) return target.elements.flatMap(assignedAccesses);
  return isObjectLiteralExpression(target) ? target.properties.flatMap(assignedAccesses) : [];
}

export function rootOf(node: Node): Node {
  let root = node;
  while (isAccessExpression(root) || isCallExpression(root) || isWrapper(root)) root = root.expression;
  return root;
}
