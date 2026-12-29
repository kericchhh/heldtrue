import * as ast from "typescript/ast";
import type { Identifier, Node, ObjectLiteralElementLike, ObjectLiteralExpression, Statement } from "typescript/ast";
import { accessedName, boundNames, isWrapper, nameText } from "../compiler/syntax.ts";

export function withConstants(statements: readonly Statement[], root: Node): readonly Node[] {
  const constants = new Map(
    statements
      .flatMap((statement) => (ast.isVariableStatement(statement) ? [statement.declarationList] : []))
      .flatMap(({ flags, declarations }) => ((flags & ast.NodeFlags.Const) === 0 ? [] : declarations))
      .flatMap((constant) => boundNames(constant.name).map((bound) => [bound, constant] as const)),
  );
  const read = new Set<Node>([root]);
  for (const node of read) {
    for (const reference of freeReferences(node)) {
      const { name, initializer } = constants.get(reference.text) ?? {};
      if (!name || !initializer) continue;
      for (const part of ast.isIdentifier(name) ? readParts(reference, initializer) : [initializer]) read.add(part);
    }
  }
  return [...read];
}

function readParts(reference: Node, value: Node): readonly Node[] {
  const object = unfrozen(value);
  let used = reference;
  while (isWrapper(used.parent)) used = used.parent;
  if (!ast.isObjectLiteralExpression(object)) return [value];
  const parts = readKeys(used)?.map(({ key, at }) => {
    const part = key === undefined ? undefined : partAt(object, key);
    return part === undefined || readsThis(part) ? undefined : readParts(at, part);
  });
  return parts?.every((part) => part !== undefined) === true ? parts.flat() : [value];
}

function readKeys(used: Node): readonly { readonly key: string | undefined; readonly at: Node }[] | undefined {
  const { parent } = used;
  if (ast.isAccessExpression(parent)) {
    return parent.expression === used ? [{ key: accessedName(parent), at: parent }] : undefined;
  }
  if (!ast.isVariableDeclaration(parent) || !ast.isObjectBindingPattern(parent.name)) return undefined;
  return parent.name.elements.map((element) => ({
    key: element.dotDotDotToken === undefined ? nameText(element.propertyName ?? element.name) : undefined,
    at: element,
  }));
}

function partAt({ properties }: ObjectLiteralExpression, key: string): Node | undefined {
  const property = properties.findLast((member) => {
    const name = keyOf(member);
    return !ast.isSetAccessorDeclaration(member) && (name === undefined || name === key);
  });
  if (property === undefined || keyOf(property) === undefined) return undefined;
  return ast.isPropertyAssignment(property) ? property.initializer : property;
}

function unfrozen(value: Node): Node {
  const node = unwrapped(value);
  if (!ast.isCallExpression(node) || node.expression.getText() !== "Object.freeze") return node;
  const [frozen] = node.arguments;
  return frozen === undefined ? node : unfrozen(frozen);
}

function keyOf(member: ObjectLiteralElementLike): string | undefined {
  if (ast.isSpreadAssignment(member)) return undefined;
  const { name } = member;
  return ast.isNumericLiteral(name) ? name.text : nameText(name);
}

function readsThis(node: Node): boolean {
  return (
    ast.isFunctionLike(unwrapped(node)) && runtimeNodes(node).some(({ kind }) => kind === ast.SyntaxKind.ThisKeyword)
  );
}

function unwrapped(node: Node): Node {
  return isWrapper(node) ? unwrapped(node.expression) : node;
}

function freeReferences(root: Node): readonly Identifier[] {
  const identifiers = runtimeNodes(root).filter((node) => ast.isIdentifier(node));
  const locals = identifiers.flatMap((node) => {
    const scope = scopeOf(node);
    return scope === undefined || ast.isSourceFile(scope) ? [] : [{ name: node.text, scope }];
  });
  return identifiers
    .filter((node) => isReference(node))
    .filter(({ text, pos }) => !locals.some(({ name, scope }) => name === text && scope.pos <= pos && pos < scope.end));
}

function isReference(node: Node): boolean {
  const { parent } = node;
  if (ast.isShorthandPropertyAssignment(parent)) return true;
  if (ast.isJsxOpeningLikeElement(parent) || ast.isJsxClosingElement(parent)) return !/^[a-z]/u.test(node.getText());
  return !["name", "propertyName", "label"].some((key) => Reflect.get(parent, key) === node);
}

function scopeOf(node: Node): Node | undefined {
  let { parent } = node;
  if (Reflect.get(parent, "name") !== node) return undefined;
  if (ast.isFunctionExpression(parent) || ast.isClassExpression(parent)) return parent;
  while (ast.isBindingElement(parent)) parent = parent.parent.parent;
  if (!isBinding(parent)) return undefined;
  const list = parent.parent;
  const isHoisted = ast.isVariableDeclarationList(list) && (list.flags & ast.NodeFlags.BlockScoped) === 0;
  return enclosingScope(list, isHoisted);
}

function enclosingScope(node: Node, isHoisted: boolean): Node {
  if (ast.isFunctionLike(node) || ast.isClassStaticBlockDeclaration(node) || ast.isSourceFile(node)) return node;
  const isWithin =
    ast.isVariableDeclarationList(node) || ast.isVariableStatement(node) || ast.isCaseOrDefaultClause(node);
  return isHoisted || isWithin ? enclosingScope(node.parent, isHoisted) : node;
}

function isBinding(node: Node): boolean {
  return (
    ast.isVariableDeclaration(node) ||
    ast.isParameterDeclaration(node) ||
    ast.isFunctionDeclaration(node) ||
    ast.isClassDeclaration(node) ||
    ast.isEnumDeclaration(node)
  );
}

export function runtimeNodes(root: Node): readonly Node[] {
  const nodes = [root];
  for (const node of nodes) {
    node.forEachChild((child) => {
      if (!isTypeOnly(child)) nodes.push(child);
    });
  }
  return nodes;
}

function isTypeOnly(node: Node): boolean {
  return (
    ast.isTypeNode(node) ||
    ast.isTypeParameterDeclaration(node) ||
    ast.isInterfaceDeclaration(node) ||
    ast.isTypeAliasDeclaration(node) ||
    (ast.isHeritageClause(node) && node.token === ast.SyntaxKind.ImplementsKeyword)
  );
}
