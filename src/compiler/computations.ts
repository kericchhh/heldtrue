import {
  isAccessExpression,
  isAssignmentOperator,
  isBinaryExpression,
  isBindingElement,
  isBlock,
  isCallExpression,
  isExportAssignment,
  isExportDeclaration,
  isFunctionDeclaration,
  isExpressionStatement,
  isGetAccessorDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isNamedExports,
  isObjectBindingPattern,
  isObjectLiteralExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isPropertyDeclaration,
  isQualifiedName,
  isShorthandPropertyAssignment,
  isSourceFile,
  isSpreadAssignment,
  isVariableDeclaration,
  isVariableStatement,
  SyntaxKind,
} from "typescript/ast";
import type {
  AccessExpression,
  BindingElement,
  Node,
  PropertyAssignment,
  PropertyDeclaration,
  SourceFile,
  VariableDeclaration,
} from "typescript/ast";
import { readBinding, readLocals } from "./facts.ts";
import type { Binding } from "./facts.ts";
import {
  accessedName,
  boundNames,
  declaredExports,
  descendants,
  isNamed,
  isWrapper,
  lineOf,
  nameText,
} from "./syntax.ts";

export interface Computation {
  readonly line: number;
  readonly reads: readonly string[];
  readonly uses: readonly Binding[];
}

export interface Exported {
  readonly ownName: string;
  readonly names: readonly string[];
  readonly reads: readonly string[];
  readonly declarations: readonly Node[];
}

type ExportedValue = readonly [name: string, value: Node];

const MEASURES: ReadonlySet<string> = new Set(["length", "size"]);

export function readComputations(source: SourceFile, name: string): readonly Computation[] {
  const locals = readLocals(source.statements);
  return descendants(source).flatMap((node) => {
    const nodes = computedParts(node, name).flatMap(descendants);
    if (nodes.length === 0) return [];
    return [{ line: lineOf(source, node), reads: nodes.flatMap(readProperty), uses: bindingsIn(nodes, locals) }];
  });
}

export function bindingsIn(nodes: readonly Node[], locals: ReadonlyMap<string, Binding>): readonly Binding[] {
  return nodes.flatMap((part) =>
    isIdentifier(part) && (isPropertyAccessExpression(part.parent) || isQualifiedName(part.parent))
      ? []
      : (readBinding(part, locals) ?? []),
  );
}

export function readExported(source: SourceFile, name: string, ignored: readonly Node[] = []): Exported | undefined {
  const locals = source.statements.flatMap((statement): readonly Node[] =>
    isVariableStatement(statement)
      ? statement.declarationList.declarations
      : isFunctionDeclaration(statement)
        ? [statement]
        : [],
  );
  const scripted =
    source.externalModuleIndicator === undefined ? locals.map((local) => [localName(local) ?? "", local] as const) : [];
  const matching = [...source.statements.flatMap(exportedValues), ...scripted].filter(
    ([exported, value]) => exported === name || localName(value) === name,
  );
  if (matching.length === 0) return undefined;
  const parts = matching.flatMap(([, value]) => {
    const local = localName(value);
    if (local === undefined) return isPlainRead(value) ? [] : [value];
    return locals.flatMap((declaration) => computedParts(declaration, local));
  });
  const declarations = matching.flatMap(([, value]) => {
    const local = localName(value);
    return local === undefined ? [value] : locals.filter((declaration) => localName(declaration) === local);
  });
  const ownName = name === "default" ? matching.flatMap(([, value]) => localName(value) ?? []).join() : name;
  const skipped = new Set(ignored.flatMap(descendants));
  const read = parts.flatMap(descendants).filter((node) => !skipped.has(node));
  return {
    ownName,
    names: matching.map(([exported]) => exported),
    reads: ownName === "" ? [] : read.flatMap(readProperty),
    declarations,
  };
}

function localName(value: Node): string | undefined {
  if (isIdentifier(value)) return value.text;
  return isVariableDeclaration(value) || isFunctionDeclaration(value) ? (nameText(value.name) ?? "") : undefined;
}

export function exportedValues(statement: Node): readonly ExportedValue[] {
  if (isExportDeclaration(statement)) {
    const { exportClause } = statement;
    return exportClause && isNamedExports(exportClause)
      ? exportClause.elements.map(({ name, propertyName }) => [name.text, propertyName ?? name])
      : [];
  }
  if (isExportAssignment(statement)) return membersOf(statement.expression);
  if (isExpressionStatement(statement)) return assignedExports(statement.expression);
  const names = declaredExports(statement);
  if (isFunctionDeclaration(statement)) return names.map((name) => [name, statement]);
  if (!isVariableStatement(statement) || names.length === 0) return [];
  return statement.declarationList.declarations.flatMap((declaration) =>
    boundNames(declaration.name).map((name) => [name, declaration] as const),
  );
}

function assignedExports(expression: Node): readonly ExportedValue[] {
  if (!isBinaryExpression(expression)) return [];
  const { left, right } = expression;
  if (isModuleExports(left)) return membersOf(right);
  if (!isAccessExpression(left)) return [];
  const name = isNamed(left.expression, "exports") || isModuleExports(left.expression) ? accessedName(left) : undefined;
  return name === undefined ? [] : [[name, right]];
}

function membersOf(value: Node): readonly ExportedValue[] {
  if (!isObjectLiteralExpression(value)) return [["default", value]];
  return value.properties.flatMap((property) => {
    if (isSpreadAssignment(property)) return [];
    const name = nameText(property.name);
    if (name === undefined) return [];
    return [
      [
        name,
        isPropertyAssignment(property)
          ? property.initializer
          : isShorthandPropertyAssignment(property)
            ? property.name
            : property,
      ] as const,
    ];
  });
}

function isModuleExports(node: Node): boolean {
  return isAccessExpression(node) && isNamed(node.expression, "module") && accessedName(node) === "exports";
}

function computedParts(node: Node, name: string): readonly Node[] {
  if (isFunctionDeclaration(node) || isMethodDeclaration(node) || isGetAccessorDeclaration(node)) {
    return node.body && nameText(node.name) === name ? [...node.parameters, node.body] : [];
  }
  return isVariableDeclaration(node) || isPropertyAssignment(node) || isPropertyDeclaration(node)
    ? computedValues(node, name)
    : [];
}

function computedValues(
  node: VariableDeclaration | PropertyAssignment | PropertyDeclaration,
  name: string,
): readonly Node[] {
  if (nameText(node.name) !== name) return [];
  const initial = node.initializer === undefined || isPlainRead(node.initializer) ? [] : [node.initializer];
  const block = node.parent.parent.parent;
  if (!isVariableDeclaration(node) || !(isBlock(block) || isSourceFile(block))) return initial;
  const assigning = block.statements.filter((statement) =>
    descendants(statement).some((child) => isComputedAssignment(child, name)),
  );
  return [...initial, ...assigning];
}

function isComputedAssignment(node: Node, name: string): boolean {
  return (
    isBinaryExpression(node) &&
    isNamed(node.left, name) &&
    isAssignmentOperator(node.operatorToken.kind) &&
    !(node.operatorToken.kind === SyntaxKind.EqualsToken && isPlainRead(node.right))
  );
}

function isPlainRead(node: Node): boolean {
  return isWrapper(node) ? isPlainRead(node.expression) : isAccessExpression(node);
}

function readProperty(node: Node): readonly string[] {
  const name = isBindingElement(node) ? boundProperty(node) : isAccessExpression(node) ? usedProperty(node) : undefined;
  return name === undefined || MEASURES.has(name) ? [] : [name];
}

function boundProperty({ parent, dotDotDotToken, propertyName, name }: BindingElement): string | undefined {
  return isObjectBindingPattern(parent) && !dotDotDotToken ? nameText(propertyName ?? name) : undefined;
}

function usedProperty(node: AccessExpression): string | undefined {
  if (isCallExpression(node.parent) && node.parent.expression === node) return undefined;
  if (isIdentifier(node.expression) && node.expression.text in globalThis) return undefined;
  return nameText(isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
}
