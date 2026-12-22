import {
  isAsExpression,
  isCallExpression,
  isExportAssignment,
  isExportDeclaration,
  isExternalModuleReference,
  isIdentifier,
  isImportDeclaration,
  isImportEqualsDeclaration,
  isImportTypeNode,
  isLiteralTypeNode,
  isNamedExports,
  isNamespaceExport,
  isNamespaceImport,
  isParenthesizedExpression,
  isPropertyAccessExpression,
  isQualifiedName,
  isStringLiteralLikeNode,
  isVariableDeclaration,
  isVariableStatement,
  SyntaxKind,
} from "typescript/ast";
import type {
  CallExpression,
  EntityName,
  ExportDeclaration,
  ImportClause,
  ImportDeclaration,
  NamedExportBindings,
  Node,
  SourceFile,
  VariableDeclaration,
} from "typescript/ast";
import { boundNames, declaredExports, descendants, isNamed, lineOf } from "./compiler-syntax.ts";

export const NAMESPACE = "*";
export const ALL_BUT_DEFAULT = "export *";

export interface Reference {
  readonly specifier: string;
  readonly isRequire: boolean;
}

export interface Binding {
  readonly reference: Reference;
  readonly name: string;
  readonly isUnclear?: boolean;
}

export interface ImportFact {
  readonly line: number;
  readonly reference: Reference | undefined;
  readonly names: readonly string[];
}

export interface ModuleFacts {
  readonly imports: readonly ImportFact[];
  readonly exports: ReadonlyMap<string, Binding | undefined>;
  readonly stars: readonly Reference[];
  readonly required: readonly Reference[];
  readonly hasUnknownNames: boolean;
}

type Locals = ReadonlyMap<string, Binding>;
type NamedBinding = readonly [name: string, binding: Binding];

interface ExportFacts {
  readonly exports: readonly (readonly [name: string, binding: Binding | undefined])[];
  readonly stars: readonly Reference[];
}

const IMPORT_WORD = /\b(import|require|from|exports)\b/u;

export function readFacts(source: SourceFile): ModuleFacts {
  const { imports, usesExports } = readImports(source);
  const isExportedValue = source.statements.some(
    (statement) => isExportAssignment(statement) && statement.isExportEquals && !isIdentifier(statement.expression),
  );
  const required = imports.flatMap(({ reference }) =>
    reference !== undefined && (isExportedValue || (usesExports && reference.isRequire)) ? [reference] : [],
  );
  return { imports, required, hasUnknownNames: source.externalModuleIndicator === undefined, ...readExports(source) };
}

function readImports(source: SourceFile): { readonly imports: readonly ImportFact[]; readonly usesExports: boolean } {
  const imports: ImportFact[] = [];
  let usesExports = false;
  for (const node of source.statements
    .filter(({ pos, end }) => IMPORT_WORD.test(source.text.slice(pos, end)))
    .flatMap(descendants)) {
    usesExports ||= isNamed(node, "exports");
    const found = readImport(node);
    if (found !== undefined) imports.push({ ...found, line: lineOf(source, node) });
  }
  return { imports, usesExports };
}

export function readImport(node: Node): Omit<ImportFact, "line"> | undefined {
  if (isCallExpression(node)) {
    const isRequire = isNamed(node.expression, "require");
    if (!isRequire && node.expression.kind !== SyntaxKind.ImportKeyword) return undefined;
    return { reference: literalReference(node.arguments[0], isRequire), names: [NAMESPACE] };
  }
  if (isImportTypeNode(node) && isLiteralTypeNode(node.argument)) {
    const names = [node.qualifier === undefined ? NAMESPACE : firstName(node.qualifier)];
    return { reference: literalReference(node.argument.literal), names };
  }
  return readImportStatement(node);
}

function readImportStatement(node: Node): Omit<ImportFact, "line"> | undefined {
  if (isImport(node)) {
    return {
      reference: literalReference(node.moduleSpecifier),
      names: importedBindings(node.importClause).map(([, name]) => name),
    };
  }
  if (isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
    return { reference: literalReference(node.moduleSpecifier), names: reexportedNames(node.exportClause) };
  }
  if (isImportEqualsDeclaration(node) && isExternalModuleReference(node.moduleReference)) {
    return { reference: literalReference(node.moduleReference.expression, true), names: [NAMESPACE] };
  }
  return undefined;
}

function isImport(node: Node): node is ImportDeclaration {
  return node.kind === SyntaxKind.JSImportDeclaration || isImportDeclaration(node);
}

function literalReference(node: Node | undefined, isRequire = false): Reference | undefined {
  return node !== undefined && isStringLiteralLikeNode(node) ? { specifier: node.text, isRequire } : undefined;
}

function firstName(name: EntityName): string {
  return isQualifiedName(name) ? firstName(name.left) : name.text;
}

function importedBindings(clause: ImportClause | undefined): readonly (readonly [local: string, name: string])[] {
  if (clause === undefined) return [];
  const { name, namedBindings } = clause;
  const byDefault = name === undefined ? [] : [[name.text, "default"] as const];
  if (namedBindings === undefined) return byDefault;
  if (isNamespaceImport(namedBindings)) return [...byDefault, [namedBindings.name.text, NAMESPACE]];
  return [
    ...byDefault,
    ...namedBindings.elements.map(
      (element) => [element.name.text, (element.propertyName ?? element.name).text] as const,
    ),
  ];
}

function reexportedNames(clause: NamedExportBindings | undefined): readonly string[] {
  if (clause === undefined) return [ALL_BUT_DEFAULT];
  return isNamedExports(clause)
    ? clause.elements.map(({ name, propertyName }) => (propertyName ?? name).text)
    : [NAMESPACE];
}

function readExports({ statements }: SourceFile): Pick<ModuleFacts, "exports" | "stars"> {
  const locals = readLocals(statements);
  const found = statements.map((statement) => readExportStatement(statement, locals));
  return { exports: new Map(found.flatMap(({ exports }) => exports)), stars: found.flatMap(({ stars }) => stars) };
}

function readExportStatement(statement: Node, locals: Locals): ExportFacts {
  if (isExportDeclaration(statement)) return readExportClause(statement, locals);
  if (isExportAssignment(statement)) {
    const binding = readBinding(statement.expression, locals);
    const isStar = statement.isExportEquals && binding?.name === NAMESPACE;
    return { exports: [["default", binding]], stars: isStar ? [binding.reference] : [] };
  }
  return { exports: declaredExports(statement).map((name) => [name, locals.get(name)]), stars: [] };
}

function readExportClause({ exportClause, moduleSpecifier }: ExportDeclaration, locals: Locals): ExportFacts {
  const reference = literalReference(moduleSpecifier);
  if (exportClause === undefined) return { exports: [], stars: reference === undefined ? [] : [reference] };
  if (isNamespaceExport(exportClause)) {
    return { exports: [[exportClause.name.text, reference && { reference, name: NAMESPACE }]], stars: [] };
  }
  const exports = exportClause.elements.map(({ name, propertyName }) => {
    const source = (propertyName ?? name).text;
    return [name.text, reference === undefined ? locals.get(source) : { reference, name: source }] as const;
  });
  return { exports, stars: [] };
}

export function readBinding(value: Node, locals: Locals): Binding | undefined {
  if (isIdentifier(value)) return locals.get(value.text);
  if (isParenthesizedExpression(value) || isAsExpression(value)) return readBinding(value.expression, locals);
  if (isPropertyAccessExpression(value)) {
    const owner = readBinding(value.expression, locals);
    return owner?.name === NAMESPACE ? { ...owner, name: value.name.text } : owner;
  }
  return isCallExpression(value) ? readRequireCall(value) : undefined;
}

function readRequireCall(call: CallExpression): Binding | undefined {
  const reference = readImport(call)?.reference;
  return reference?.isRequire === true ? { reference, name: NAMESPACE } : undefined;
}

export function readLocals(statements: SourceFile["statements"]): Locals {
  const locals = new Map<string, Binding>();
  const nodes = statements.flatMap((statement): readonly Node[] =>
    isVariableStatement(statement) ? statement.declarationList.declarations : [statement],
  );
  for (const node of nodes) for (const [local, binding] of readLocal(node, locals)) locals.set(local, binding);
  return locals;
}

function readLocal(node: Node, locals: Locals): readonly NamedBinding[] {
  if (isImportDeclaration(node)) {
    const reference = literalReference(node.moduleSpecifier);
    if (reference === undefined) return [];
    return importedBindings(node.importClause).map(([local, name]) => [local, { reference, name }]);
  }
  if (isImportEqualsDeclaration(node) && isExternalModuleReference(node.moduleReference)) {
    const reference = literalReference(node.moduleReference.expression, true);
    return reference === undefined ? [] : [[node.name.text, { reference, name: NAMESPACE }]];
  }
  return isVariableDeclaration(node) ? readRequired(node, locals) : [];
}

function readRequired({ name, initializer }: VariableDeclaration, locals: Locals): readonly NamedBinding[] {
  const binding = initializer && readBinding(initializer, locals);
  if (binding?.reference.isRequire !== true) return [];
  if (isIdentifier(name)) return [[name.text, binding]];
  return boundNames(name).map((local) => [local, { ...binding, isUnclear: true }]);
}
