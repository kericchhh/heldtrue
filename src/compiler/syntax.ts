import {
  canHaveModifiers,
  isAsExpression,
  isBindingElement,
  isCallExpression,
  isIdentifier,
  isNonNullExpression,
  isNumericLiteral,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSatisfiesExpression,
  isStringLiteralLikeNode,
  isTypeAssertion,
  isVariableStatement,
  SyntaxKind,
} from "typescript/ast";
import type { AccessExpression, BindingName, Node, SourceFile } from "typescript/ast";

export function descendants(root: Node): readonly Node[] {
  const nodes = [root];
  for (const node of nodes) {
    node.forEachChild((child) => {
      nodes.push(child);
    });
  }
  return nodes;
}

export function lineOf(source: SourceFile, node: Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

export function isNamed(node: Node, name: string): boolean {
  return isIdentifier(node) && node.text === name;
}

export function nameText(node: Node | undefined): string | undefined {
  return node && (isIdentifier(node) || isStringLiteralLikeNode(node)) ? node.text : undefined;
}

export function textsUnder(root: Node, keys: readonly string[]): readonly string[] {
  return descendants(root)
    .filter((node) => isPropertyAssignment(node))
    .filter(({ name }) => keys.includes(nameText(name) ?? ""))
    .flatMap(({ initializer }) => descendants(initializer))
    .flatMap((node) => (isStringLiteralLikeNode(node) ? [node.text] : []));
}

export function accessedName(node: AccessExpression): string | undefined {
  if (isPropertyAccessExpression(node)) return node.name.text;
  const { argumentExpression } = node;
  return isStringLiteralLikeNode(argumentExpression) || isNumericLiteral(argumentExpression)
    ? argumentExpression.text
    : undefined;
}

export function isWrapper(node: Node) {
  return (
    isParenthesizedExpression(node) ||
    isAsExpression(node) ||
    isNonNullExpression(node) ||
    isSatisfiesExpression(node) ||
    isTypeAssertion(node)
  );
}

export function strip(node: Node): Node {
  if (isWrapper(node)) return strip(node.expression);
  const [argument] = isCallExpression(node) && isFreeze(node.expression) ? node.arguments : [];
  return argument === undefined ? node : strip(argument);
}

function isFreeze(callee: Node): boolean {
  return isPropertyAccessExpression(callee) && isNamed(callee.expression, "Object") && callee.name.text === "freeze";
}

export function boundNames(name: BindingName): readonly string[] {
  if (isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) =>
    isBindingElement(element) && element.name !== undefined ? boundNames(element.name) : [],
  );
}

export function declaredExports(statement: Node): readonly string[] {
  if (!canHaveModifiers(statement)) return [];
  const has = (kind: SyntaxKind) => statement.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
  if (!has(SyntaxKind.ExportKeyword)) return [];
  if (has(SyntaxKind.DefaultKeyword)) return ["default"];
  if (isVariableStatement(statement))
    return statement.declarationList.declarations.flatMap(({ name }) => boundNames(name));
  return "name" in statement && isIdentifier(statement.name) ? [statement.name.text] : [];
}
