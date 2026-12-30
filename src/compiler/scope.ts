import {
  isBindingElement,
  isBlock,
  isCaseClause,
  isCatchClause,
  isClassDeclaration,
  isDefaultClause,
  isEnumDeclaration,
  isForInStatement,
  isForOfStatement,
  isForStatement,
  isFunctionDeclaration,
  isFunctionLikeDeclaration,
  isIdentifier,
  isImportEqualsDeclaration,
  isModuleBlock,
  isModuleDeclaration,
  isParameterDeclaration,
  isPropertyAccessExpression,
  isSourceFile,
  isVariableDeclaration,
  isVariableDeclarationList,
  isVariableStatement,
} from "typescript/ast";
import type { BindingElement, Node, ParameterDeclaration, VariableDeclaration } from "typescript/ast";
import { NAMESPACE, readImport } from "./facts.ts";
import type { Binding } from "./facts.ts";
import { descendants, nameText } from "./syntax.ts";

const scopes = new WeakMap<Node, ReadonlyMap<string | undefined, Node>>();

export function findLocal(node: Node, name: string): Node | undefined {
  for (let current = node; !isSourceFile(current); current = current.parent) {
    const found = declaredIn(current.parent, name);
    if (found !== undefined) return found;
  }
  return undefined;
}

export function isFromArguments(expression: Node): boolean {
  return descendants(expression).some(
    (node) =>
      isIdentifier(node) &&
      !(isPropertyAccessExpression(node.parent) && node.parent.name === node) &&
      isParameter(findLocal(expression, node.text)),
  );
}

export function declaredIn(scope: Node, name: string): Node | undefined {
  const names = scopes.get(scope) ?? namesIn(scope);
  scopes.set(scope, names);
  return names.get(name);
}

export function requireBinding(declaration: Node): Binding | undefined {
  if (isVariableDeclaration(declaration)) return required(declaration.initializer, NAMESPACE);
  if (!isBindingElement(declaration)) return undefined;
  const owner = declaration.parent.parent;
  const name = nameText(declaration.propertyName ?? declaration.name);
  return isVariableDeclaration(owner) && name !== undefined ? required(owner.initializer, name) : undefined;
}

function required(initializer: Node | undefined, name: string): Binding | undefined {
  const reference = initializer && readImport(initializer)?.reference;
  return reference?.isRequire === true ? { reference, name } : undefined;
}

function isParameter(declaration: Node | undefined): boolean {
  if (declaration === undefined) return false;
  return isBindingElement(declaration) ? isParameter(declaration.parent.parent) : isParameterDeclaration(declaration);
}

function valueName(node: Node): string | undefined {
  const declaresValue =
    isVariableDeclaration(node) ||
    isBindingElement(node) ||
    isParameterDeclaration(node) ||
    isFunctionDeclaration(node) ||
    isClassDeclaration(node) ||
    isEnumDeclaration(node) ||
    isImportEqualsDeclaration(node) ||
    isModuleDeclaration(node);
  return declaresValue ? nameText(node.name) : undefined;
}

function namesIn(scope: Node): ReadonlyMap<string | undefined, Node> {
  const declarations = declarationsIn(scope).toReversed();
  return new Map(declarations.map((node) => [valueName(node), node]));
}

function declarationsIn(scope: Node): readonly Node[] {
  if (isFunctionLikeDeclaration(scope)) return scope.parameters.flatMap(bound);
  if (isForStatement(scope) || isForOfStatement(scope) || isForInStatement(scope)) {
    const { initializer } = scope;
    return initializer && isVariableDeclarationList(initializer) ? initializer.declarations.flatMap(bound) : [];
  }
  if (isCatchClause(scope)) return scope.variableDeclaration ? bound(scope.variableDeclaration) : [];
  return statementsIn(scope).flatMap((statement) =>
    isVariableStatement(statement) ? statement.declarationList.declarations.flatMap(bound) : [statement],
  );
}

function statementsIn(scope: Node): readonly Node[] {
  const isList = isSourceFile(scope) || isBlock(scope) || isModuleBlock(scope);
  return isList || isCaseClause(scope) || isDefaultClause(scope) ? scope.statements : [];
}

function bound(declaration: VariableDeclaration | ParameterDeclaration | BindingElement): readonly Node[] {
  const { name } = declaration;
  if (name === undefined || isIdentifier(name)) return [declaration];
  return name.elements.flatMap((element) => (isBindingElement(element) ? bound(element) : []));
}
