import * as ast from "typescript/ast";
import type { BinaryExpression, Node, PrefixUnaryExpression, SourceFile, Statement } from "typescript/ast";
import { boundNames, declaredExports, isNamed, isWrapper, nameText } from "../compiler/syntax.ts";
import { runtimeNodes, withConstants } from "./constants.ts";
import { replaced, throwingEdits } from "./throwing.ts";
import type { Declaration, Edit } from "./throwing.ts";

export interface Mutant {
  readonly line: number;
  readonly before: string;
  readonly after: string;
  readonly text: string;
}

export interface Mutations {
  readonly throwing: string;
  readonly mutants: readonly Mutant[];
}

type Change = Edit & { readonly group: number };

const OPERATORS = new Map<string, readonly [precedence: number, group: number, ...replacements: string[]]>([
  ["||", [1, 3, "&&"]],
  ["&&", [2, 3, "||"]],
  ["===", [3, 2, "!=="]],
  ["!==", [3, 2, "==="]],
  ["==", [3, 2, "!="]],
  ["!=", [3, 2, "=="]],
  ["<", [4, 2, "<=", "==="]],
  ["<=", [4, 2, "<", "==="]],
  [">", [4, 2, ">=", "==="]],
  [">=", [4, 2, ">", "==="]],
  ["in", [4, 0]],
  ["instanceof", [4, 0]],
]);

export function findMutations(source: SourceFile, name: string): Mutations | undefined {
  const statements = source.statements.filter(({ flags }) => (flags & ast.NodeFlags.Ambient) === 0);
  const declaration = findDeclaration(statements, localName(statements, name));
  if (declaration === undefined) return undefined;
  const nodes = new Set(withConstants(statements, declaration).flatMap(runtimeNodes));
  const mutants = [...nodes]
    .flatMap((node) => readChanges(source, node))
    .toSorted((a, b) => a.group - b.group || a.start - b.start || a.end - b.end)
    .map((change) => ({
      line: source.getLineAndCharacterOfPosition(change.start).line + 1,
      before: onOneLine(source.text.slice(change.start, change.end)),
      after: onOneLine(change.text),
      text: applyEdits(source.text, [change]),
    }));
  return { throwing: applyEdits(source.text, throwingEdits(source, declaration)), mutants };
}

function applyEdits(text: string, edits: readonly Edit[]): string {
  return edits
    .toSorted((a, b) => b.start - a.start)
    .reduce((edited, edit) => edited.slice(0, edit.start) + edit.text + edited.slice(edit.end), text);
}

function onOneLine(text: string): string {
  return text.replaceAll(/\s+/gu, " ");
}

function localName(statements: readonly Statement[], name: string): string {
  const renamed = statements
    .flatMap((statement) =>
      ast.isExportDeclaration(statement) && !statement.moduleSpecifier && !statement.isTypeOnly
        ? [statement.exportClause]
        : [],
    )
    .flatMap((clause) => (clause && ast.isNamedExports(clause) ? clause.elements : []))
    .find((element) => !element.isTypeOnly && nameText(element.name) === name);
  return nameText(renamed?.propertyName) ?? name;
}

function findDeclaration(statements: readonly Statement[], name: string): Declaration | undefined {
  const declarations = statements.flatMap((statement): readonly Declaration[] => {
    if (ast.isVariableStatement(statement)) {
      return statement.declarationList.declarations.filter((node) => boundNames(node.name).includes(name));
    }
    if (!ast.isClassDeclaration(statement) && !(ast.isFunctionDeclaration(statement) && statement.body)) return [];
    return nameText(statement.name) === name || declaredExports(statement).includes(name) ? [statement] : [];
  });
  return declarations[0];
}

function readChanges(source: SourceFile, node: Node): readonly Change[] {
  const change = (group: number, target: Node, ...texts: readonly string[]) =>
    texts.map((text) => ({ ...replaced(source, target, text), group }));
  if (ast.isBinaryExpression(node)) {
    const [, group = 0, ...operators] = OPERATORS.get(node.operatorToken.getText(source)) ?? [];
    return change(group, node, ...operators.map((operator) => withOperator(source, node, operator)));
  }
  if (node.kind === ast.SyntaxKind.TrueKeyword) return change(4, node, "false");
  if (node.kind === ast.SyntaxKind.FalseKeyword) return change(4, node, "true");
  const condition = ast.isIfStatement(node)
    ? node.expression
    : ast.isConditionalExpression(node)
      ? node.condition
      : undefined;
  if (condition) return change(5, condition, `!(${condition.getText(source)})`);
  return [...change(1, node, ...shiftedNumbers(source, node)), ...readResult(source, node)];
}

function readResult(source: SourceFile, node: Node): readonly Change[] {
  const result = ast.isReturnStatement(node) ? node.expression : ast.isArrowFunction(node) ? node.body : undefined;
  if (result === undefined || ast.isBlock(result) || isUndefined(result)) return [];
  if (ast.isArrowFunction(node)) return [{ ...replaced(source, result, "undefined"), group: 6 }];
  return [{ group: 6, start: node.getStart(source), end: result.end, text: "return undefined" }];
}

function isUndefined(node: Node): boolean {
  return isWrapper(node) ? isUndefined(node.expression) : isNamed(node, "undefined") || ast.isVoidExpression(node);
}

function isMinus(node: Node): node is PrefixUnaryExpression {
  return ast.isPrefixUnaryExpression(node) && node.operator === ast.SyntaxKind.MinusToken;
}

function shiftedNumbers(source: SourceFile, node: Node): readonly string[] {
  const literal = isMinus(node) ? node.operand : node;
  const isBig = ast.isBigIntLiteral(literal);
  if (!(isBig || ast.isNumericLiteral(literal)) || (literal === node && isMinus(node.parent))) return [];
  const sign = literal === node ? 1 : -1;
  const digits = literal.getText(source).replaceAll("_", "");
  return [1, -1].flatMap((step) => {
    const shifted = isBig
      ? `${BigInt(digits.slice(0, -1)) * BigInt(sign) + BigInt(step)}n`
      : shiftNumber(Number(digits) * sign, step);
    return shifted === undefined ? [] : [placeNumber(source, node, shifted)];
  });
}

function shiftNumber(value: number, step: number): string | undefined {
  const sum = value + step;
  if (sum === value) return undefined;
  return String(Number.isInteger(value) ? sum : Number(sum.toPrecision(15)));
}

function placeNumber(source: SourceFile, node: Node, text: string): string {
  const { parent } = node;
  const isNegative = text.startsWith("-");
  if (["name", "propertyName"].some((key) => Reflect.get(parent, key) === node)) return isNegative ? `[${text}]` : text;
  const isJoined = (isNegative ? /-/u : /[\w$]/u).test(source.text.charAt(node.getStart(source) - 1));
  return isJoined || isOperand(node, isNegative) ? `(${text})` : text;
}

function isOperand(node: Node, isNegative: boolean): boolean {
  const { parent } = node;
  if (ast.isAccessExpression(parent) || ast.isNonNullExpression(parent)) return parent.expression === node;
  if (!isNegative || !ast.isBinaryExpression(parent)) return false;
  return parent.left === node && parent.operatorToken.kind === ast.SyntaxKind.AsteriskAsteriskToken;
}

function withOperator(source: SourceFile, node: BinaryExpression, operator: string): string {
  const { left, operatorToken, right, parent } = node;
  const enclose = (text: string) => (isLeading(source, node) ? `!!(${text})` : `(${text})`);
  const precedence = OPERATORS.get(operator)?.[0] ?? 0;
  const inner = precedenceOf(source, left);
  const outer = precedenceOf(source, parent);
  const leftText = left.getText(source);
  const text =
    (inner > 0 && inner < precedence ? enclose(leftText) : leftText) +
    source.text.slice(left.end, operatorToken.getStart(source)) +
    operator +
    source.text.slice(operatorToken.end, right.end);
  const isRight = ast.isBinaryExpression(parent) && parent.right === node;
  return outer > precedence || (outer === precedence && isRight) ? enclose(text) : text;
}

function precedenceOf(source: SourceFile, node: Node): number {
  return ast.isBinaryExpression(node) ? (OPERATORS.get(node.operatorToken.getText(source))?.[0] ?? 0) : 0;
}

function isLeading(source: SourceFile, node: Node): boolean {
  const { parent } = node;
  if (parent.getStart(source) !== node.getStart(source)) return false;
  return ast.isExpressionStatement(parent) || isLeading(source, parent);
}
