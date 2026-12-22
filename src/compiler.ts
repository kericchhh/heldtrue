import { readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { dirname, join, relative, resolve } from "node:path";
import {
  canHaveModifiers, isAccessExpression, isArrayLiteralExpression, isAsExpression, isAssignmentOperator, isAwaitExpression,
  isBinaryExpression, isBindingElement, isBlock, isCallExpression, isDeleteExpression, isExportAssignment, isExportDeclaration,
  isExternalModuleReference, isForInStatement, isForOfStatement, isFunctionDeclaration, isExpressionStatement, isGetAccessorDeclaration,
  isIdentifier, isImportDeclaration, isImportEqualsDeclaration, isImportTypeNode, isLiteralTypeNode, isMethodDeclaration, isNamedExports,
  isNamespaceExport, isNamespaceImport, isNonNullExpression, isNumericLiteral, isObjectBindingPattern, isObjectLiteralExpression,
  isParenthesizedExpression, isPostfixUnaryExpression, isPrefixUnaryExpression, isPropertyAccessExpression, isPropertyAssignment,
  isPropertyDeclaration, isQualifiedName, isSatisfiesExpression, isShorthandPropertyAssignment, isSourceFile, isSpreadAssignment, isSpreadElement,
  isStringLiteralLikeNode, isTypeAssertion, isVariableDeclaration, isVariableStatement, SyntaxKind,
} from "typescript7/ast";
import type {
  AccessExpression, BindingName, EntityName, ImportClause, ImportDeclaration, NamedExportBindings, Node, SourceFile,
} from "typescript7/ast";
import { API, JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget, SymbolFlags, TypeFlags } from "typescript7/sync";
import type { Checker, ModuleResolver, ParsedCommandLine, Program, Symbol, Type } from "typescript7/sync";
import { isFile, isInside } from "./repository.ts";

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

export interface Computation {
  readonly line: number;
  readonly reads: readonly string[];
  readonly uses: readonly Binding[];
}

export interface Exported {
  readonly ownName: string;
  readonly names: readonly string[];
  readonly reads: readonly string[];
}

export interface Resolution {
  readonly path: string | undefined;
  readonly isAlias: boolean;
}

export interface Change {
  readonly file: string;
  readonly line: number;
  readonly isUnclear: boolean;
}

export interface ModuleLink {
  readonly from: string;
  readonly reference: Reference;
  readonly to: string | undefined;
}

export type FindChanges = (ownerFile: string, name: string) => readonly Change[] | undefined;

export interface Compiler {
  readonly requireProject: (path: string) => void;
  readonly read: (path: string) => ModuleFacts;
  readonly resolve: (fromPath: string, reference: Reference) => Resolution;
  readonly findExported: (path: string, name: string) => Exported | undefined;
  readonly findComputations: (path: string, name: string) => readonly Computation[];
  readonly openProgram: (files: readonly string[], links: readonly ModuleLink[]) => FindChanges;
  readonly close: () => void;
}

interface Project {
  readonly files: ReadonlySet<string>;
  readonly aliases: readonly Alias[];
  readonly resolver: ModuleResolver;
  readonly resolved: Map<string, string | undefined>;
  readonly failure?: Error;
}

interface Alias {
  readonly pattern: string;
  readonly targets: readonly string[];
}

type ExportedValue = readonly [name: string, value: Node];
type Locals = ReadonlyMap<string, Binding>;

interface Value {
  readonly type: Type;
  readonly owned: "whole" | "copy" | undefined;
  readonly isUnclear: boolean;
}

const CONFIG_NAMES = ["tsconfig.json", "jsconfig.json"];
const HARMLESS_CONFIG_ERRORS = {
  unknownOption: 5023,
  unknownOptionWithSuggestion: 5025,
  invalidOptionValue: 6046,
  emptyFilesList: 18002,
  noInputsFound: 18003,
} as const;
const HARMLESS_CONFIG_CODES: ReadonlySet<number> = new Set(Object.values(HARMLESS_CONFIG_ERRORS));
const PROGRAM_OPTIONS = {
  allowJs: true, strict: true, noEmit: true, types: [], jsx: JsxEmit.Preserve, target: ScriptTarget.ESNext,
  module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler,
};
const MUTATING_METHODS = [
  "push", "set", "add", "delete", "clear", "fill", "pop", "shift", "unshift", "splice", "sort", "reverse", "copyWithin",
  "getOrInsert", "getOrInsertComputed",
];
const ELEMENT_METHODS = ["at", "get", "find", "findLast"];
const COPYING_METHODS = ["slice", "filter", "values", "entries"];
const MUTATING_FUNCTIONS: Readonly<Partial<Record<string, readonly string[]>>> = {
  Object: ["assign", "defineProperty", "defineProperties", "setPrototypeOf"],
  Reflect: ["set", "defineProperty", "deleteProperty"],
};
const COLLECTION = /^(Readonly|Weak)?(Map|Set)$|Array$/;
const LIBRARY_FILE = /\/lib\.[^/]+\.d\.ts$/;
const MEASURES = ["length", "size"];
const MAY_HIDE_NAMES = /[\\\0]/;
const IMPORT_WORD = /\b(import|require|from|exports)\b/;

export function openCompiler(root: string): Compiler {
  const api = new API({ cwd: root });
  const defaults: Project = {
    files: new Set(),
    aliases: [],
    resolver: api.createModuleResolver({
      allowJs: true, module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler,
    }),
    resolved: new Map(),
  };
  const projects = new Map<string, readonly Project[]>();

  const load = (config: string, seen: Set<string>): Project[] => {
    if (seen.has(config)) return [];
    seen.add(config);
    const parsed = parseConfig(api, root, config);
    const references = (parsed.projectReferences ?? []).map(({ path }) => path.endsWith(".json") ? path : join(path, "tsconfig.json"));
    const aliases = readAliases(parsed.options, dirname(config));
    const paths = Object.fromEntries(aliases.map(({ pattern, targets }) => [pattern, [...targets]]));
    return [
      { files: new Set(parsed.fileNames), aliases, resolver: api.createModuleResolver({ ...parsed.options, paths }), resolved: new Map() },
      ...references.flatMap((reference) => load(reference, seen)),
    ];
  };
  const projectsIn = (directory: string): readonly Project[] => {
    const known = projects.get(directory);
    if (known !== undefined) return known;
    const config = CONFIG_NAMES.map((name) => join(directory, name)).find(isFile);
    let loaded: readonly Project[] = [];
    try {
      if (config !== undefined) loaded = load(config, new Set());
    } catch (cause) {
      loaded = [{ ...defaults, failure: cause instanceof Error ? cause : new Error(String(cause)) }];
    }
    projects.set(directory, loaded);
    return loaded;
  };
  const projectsFor = (path: string): readonly Project[] => {
    const candidates: Project[] = [];
    let directory = path;
    while (directory !== root) {
      directory = dirname(directory);
      const nearby = projectsIn(directory);
      const owner = nearby.find(({ files }) => files.has(path));
      if (owner !== undefined) return [owner, ...candidates.filter(({ failure }) => failure), defaults];
      candidates.push(...nearby);
    }
    return [...candidates, defaults];
  };
  const resolveAll = ({ resolver, resolved }: Project, directory: string, references: readonly Reference[]) => {
    const pending = references.filter((reference) => !resolved.has(keyOf(directory, reference)));
    const results = api.batch(...pending.map((reference) => resolver.resolveModuleName.gen(reference.specifier, directory, modeOf(reference))));
    for (const [index, reference] of pending.entries()) {
      resolved.set(keyOf(directory, reference), results[index]?.resolvedModule?.resolvedFileName);
    }
  };

  const readSource = (path: string): SourceFile => readable(root, path, () => api.createSourceFileFromFile(path)).sourceFile;

  return {
    requireProject: (path) => {
      for (const { failure } of projectsFor(path)) if (failure) throw failure;
    },
    read: (path) => {
      const [project = defaults] = projectsFor(path);
      const facts = readFacts(readSource(path));
      resolveAll(project, dirname(path), facts.imports.flatMap(({ reference }) => reference ?? []));
      return facts;
    },
    findExported: (path, name) => readExported(readSource(path), name),
    findComputations: (path, name) => {
      const text = readable(root, path, () => readFileSync(path, "utf8"));
      return text.includes(name) || MAY_HIDE_NAMES.test(text) ? readComputations(readSource(path), name) : [];
    },
    resolve: (fromPath, reference) => {
      const { specifier } = reference;
      const candidates = projectsFor(fromPath);
      for (const project of candidates) {
        resolveAll(project, dirname(fromPath), [reference]);
        const path = project.resolved.get(keyOf(dirname(fromPath), reference));
        if (path !== undefined) return { path, isAlias: false };
      }
      const matches = candidates.flatMap(({ aliases }) => aliases)
        .map(({ pattern, targets }) => ({ pattern, targets, rest: matchAlias(pattern, specifier) }));
      const path = matches.flatMap(({ targets, rest }) => rest === undefined ? [] : targets.map((target) => target.replace("*", () => rest))).find(isFile);
      return { path, isAlias: (candidates.some(({ failure }) => failure) && !isBuiltin(specifier)) || matches.some(({ pattern, rest }) => pattern !== "*" && rest !== undefined) };
    },
    openProgram: (files, links) => {
      const resolutions = new Map(links.map(({ from, reference, to }) => {
        const containingDirectory = dirname(join(root, from));
        const resolutionMode = modeOf(reference);
        const result = { resolvedFileName: to && join(root, to) };
        return [keyOf(containingDirectory, reference), { moduleName: reference.specifier, containingDirectory, resolutionMode, result }];
      }));
      const moduleResolutions = { fallback: "resolve" as const, entries: [...resolutions.values()] };
      const moduleResolver = api.createModuleResolver(PROGRAM_OPTIONS, { moduleResolutions });
      const program = api.createProgram(files.map((file) => join(root, file)), PROGRAM_OPTIONS, { moduleResolver });
      const locate = (path: string, reference: Reference) => resolutions.get(keyOf(dirname(path), reference))?.result.resolvedFileName;
      return (ownerFile, name) => findChanges(program, root, files, { ownerFile, name }, locate);
    },
    close: () => {
      api.close();
    },
  };
}

function keyOf(directory: string, { specifier, isRequire }: Reference): string {
  return JSON.stringify([directory, specifier, isRequire]);
}

function modeOf({ isRequire }: Reference) {
  return isRequire ? ModuleKind.CommonJS as const : ModuleKind.ESNext as const;
}

function readable<T>(root: string, path: string, read: () => T): T {
  try {
    return read();
  } catch (cause) {
    throw new Error(`${relative(root, path)} cannot be read`, { cause });
  }
}

function parseConfig(api: API, root: string, config: string): ParsedCommandLine {
  const name = isInside(root, config) ? relative(root, config) : "a project outside the repository";
  if (!isFile(config)) throw new Error(`${name} does not exist`);
  const parsed = api.parseConfigFile(config);
  const failure = api.readConfigFile(config).error ?? parsed.errors.find(({ code }) => !HARMLESS_CONFIG_CODES.has(code));
  if (failure !== undefined) throw new Error(`${name} cannot be loaded (TS${failure.code})`);
  return parsed;
}

function readAliases(options: ParsedCommandLine["options"], directory: string): readonly Alias[] {
  const baseUrl = "baseUrl" in options && typeof options.baseUrl === "string" ? options.baseUrl : undefined;
  const pathsBase = "pathsBasePath" in options && typeof options.pathsBasePath === "string" ? options.pathsBasePath : directory;
  return Object.entries({ ...(baseUrl === undefined ? {} : { "*": ["*"] }), ...options.paths })
    .map(([pattern, targets]) => ({ pattern, targets: targets.map((target) => resolve(baseUrl ?? pathsBase, target)) }));
}

function matchAlias(pattern: string, specifier: string): string | undefined {
  const [prefix = "", suffix] = pattern.split("*");
  if (suffix === undefined) return specifier === pattern ? "" : undefined;
  const isMatch = specifier.length >= prefix.length + suffix.length && specifier.startsWith(prefix) && specifier.endsWith(suffix);
  return isMatch ? specifier.slice(prefix.length, specifier.length - suffix.length) : undefined;
}

function readFacts(source: SourceFile): ModuleFacts {
  const { imports, usesExports } = readImports(source);
  const isExportedValue = source.statements.some((statement) =>
    isExportAssignment(statement) && statement.isExportEquals && !isIdentifier(statement.expression));
  const required = imports.flatMap(({ reference }) =>
    reference !== undefined && (isExportedValue || (usesExports && reference.isRequire)) ? [reference] : []);
  return { imports, required, hasUnknownNames: source.externalModuleIndicator === undefined, ...readExports(source) };
}

function readComputations(source: SourceFile, name: string): readonly Computation[] {
  const locals = readLocals(source.statements);
  return descendants(source).flatMap((node) => {
    const nodes = computedParts(node, name).flatMap(descendants);
    if (nodes.length === 0) return [];
    return [{
      line: lineOf(source, node),
      reads: nodes.flatMap(readProperty),
      uses: nodes.flatMap((part) => isIdentifier(part) && (isPropertyAccessExpression(part.parent) || isQualifiedName(part.parent))
        ? [] : readBinding(part, locals) ?? []),
    }];
  });
}

function readExported(source: SourceFile, name: string): Exported | undefined {
  const locals = source.statements.flatMap((statement): readonly Node[] =>
    isVariableStatement(statement) ? statement.declarationList.declarations : isFunctionDeclaration(statement) ? [statement] : []);
  const scripted = source.externalModuleIndicator === undefined ? locals.map((local) => [localName(local) ?? "", local] as const) : [];
  const matching = [...source.statements.flatMap(exportedValues), ...scripted]
    .filter(([exported, value]) => exported === name || localName(value) === name);
  if (matching.length === 0) return undefined;
  const parts = matching.flatMap(([, value]) => {
    const local = localName(value);
    if (local === undefined) return isPlainRead(value) ? [] : [value];
    return locals.flatMap((declaration) => computedParts(declaration, local));
  });
  const ownName = name === "default" ? matching.flatMap(([, value]) => localName(value) ?? []).join() : name;
  return { ownName, names: matching.map(([exported]) => exported), reads: ownName === "" ? [] : parts.flatMap(descendants).flatMap(readProperty) };
}

function localName(value: Node): string | undefined {
  if (isIdentifier(value)) return value.text;
  return isVariableDeclaration(value) || isFunctionDeclaration(value) ? nameText(value.name) ?? "" : undefined;
}

function exportedValues(statement: Node): readonly ExportedValue[] {
  if (isExportDeclaration(statement)) {
    const { exportClause } = statement;
    return exportClause && isNamedExports(exportClause)
      ? exportClause.elements.map(({ name, propertyName }) => [name.text, propertyName ?? name]) : [];
  }
  if (isExportAssignment(statement)) return membersOf(statement.expression);
  if (isExpressionStatement(statement) && isBinaryExpression(statement.expression)) {
    const { left, right } = statement.expression;
    if (isModuleExports(left)) return membersOf(right);
    const name = isAccessExpression(left) && (isNamed(left.expression, "exports") || isModuleExports(left.expression)) ? accessedName(left) : undefined;
    return name === undefined ? [] : [[name, right]];
  }
  const names = declaredExports(statement);
  if (isFunctionDeclaration(statement)) return names.map((name) => [name, statement]);
  if (!isVariableStatement(statement) || names.length === 0) return [];
  return statement.declarationList.declarations.flatMap((declaration) => boundNames(declaration.name).map((name) => [name, declaration] as const));
}

function membersOf(value: Node): readonly ExportedValue[] {
  if (!isObjectLiteralExpression(value)) return [["default", value]];
  return value.properties.flatMap((property) => {
    if (isSpreadAssignment(property)) return [];
    const name = nameText(property.name);
    if (name === undefined) return [];
    return [[name, isPropertyAssignment(property) ? property.initializer : isShorthandPropertyAssignment(property) ? property.name : property] as const];
  });
}

function isModuleExports(node: Node): boolean {
  return isAccessExpression(node) && isNamed(node.expression, "module") && accessedName(node) === "exports";
}

function computedParts(node: Node, name: string): readonly Node[] {
  if (isFunctionDeclaration(node) || isMethodDeclaration(node) || isGetAccessorDeclaration(node)) {
    return node.body && nameText(node.name) === name ? [...node.parameters, node.body] : [];
  }
  if (!(isVariableDeclaration(node) || isPropertyAssignment(node) || isPropertyDeclaration(node)) || nameText(node.name) !== name) return [];
  const block = node.parent.parent.parent;
  const assigning = isVariableDeclaration(node) && (isBlock(block) || isSourceFile(block))
    ? block.statements.filter((statement) => descendants(statement).some((child) => isBinaryExpression(child) && isNamed(child.left, name)
      && isAssignmentOperator(child.operatorToken.kind) && !(child.operatorToken.kind === SyntaxKind.EqualsToken && isPlainRead(child.right))))
    : [];
  return [...(node.initializer === undefined || isPlainRead(node.initializer) ? [] : [node.initializer]), ...assigning];
}

function isPlainRead(node: Node): boolean {
  return isWrapper(node) ? isPlainRead(node.expression) : isAccessExpression(node);
}

function readProperty(node: Node): readonly string[] {
  let name: string | undefined;
  if (isBindingElement(node) && isObjectBindingPattern(node.parent) && !node.dotDotDotToken) {
    name = nameText(node.propertyName ?? node.name);
  } else if (isAccessExpression(node) && !(isCallExpression(node.parent) && node.parent.expression === node)) {
    const isGlobal = isIdentifier(node.expression) && node.expression.text in globalThis;
    name = isGlobal ? undefined : nameText(isPropertyAccessExpression(node) ? node.name : node.argumentExpression);
  }
  return name === undefined || MEASURES.includes(name) ? [] : [name];
}

function nameText(node: Node | undefined): string | undefined {
  return node && (isIdentifier(node) || isStringLiteralLikeNode(node)) ? node.text : undefined;
}

function descendants(root: Node): readonly Node[] {
  const nodes = [root];
  for (const node of nodes) {
    node.forEachChild((child) => {
      nodes.push(child);
    });
  }
  return nodes;
}

function lineOf(source: SourceFile, node: Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function readImports(source: SourceFile): { readonly imports: readonly ImportFact[]; readonly usesExports: boolean } {
  const imports: ImportFact[] = [];
  let usesExports = false;
  for (const node of source.statements.filter(({ pos, end }) => IMPORT_WORD.test(source.text.slice(pos, end))).flatMap(descendants)) {
    usesExports ||= isNamed(node, "exports");
    const found = readImport(node);
    if (found !== undefined) imports.push({ ...found, line: lineOf(source, node) });
  }
  return { imports, usesExports };
}

function readImport(node: Node): Omit<ImportFact, "line"> | undefined {
  if (isImport(node)) {
    return { reference: literalReference(node.moduleSpecifier), names: importedBindings(node.importClause).map(([, name]) => name) };
  }
  if (isExportDeclaration(node) && node.moduleSpecifier !== undefined) {
    return { reference: literalReference(node.moduleSpecifier), names: reexportedNames(node.exportClause) };
  }
  if (isImportEqualsDeclaration(node) && isExternalModuleReference(node.moduleReference)) {
    return { reference: literalReference(node.moduleReference.expression, true), names: [NAMESPACE] };
  }
  if (isImportTypeNode(node) && isLiteralTypeNode(node.argument)) {
    const names = [node.qualifier === undefined ? NAMESPACE : firstName(node.qualifier)];
    return { reference: literalReference(node.argument.literal), names };
  }
  if (isCallExpression(node)) {
    const isRequire = isNamed(node.expression, "require");
    if (!isRequire && node.expression.kind !== SyntaxKind.ImportKeyword) return undefined;
    return { reference: literalReference(node.arguments[0], isRequire), names: [NAMESPACE] };
  }
  return undefined;
}

function isImport(node: Node): node is ImportDeclaration {
  return node.kind === SyntaxKind.JSImportDeclaration || isImportDeclaration(node);
}

function isNamed(node: Node, name: string): boolean {
  return isIdentifier(node) && node.text === name;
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
  return [...byDefault, ...namedBindings.elements.map((element) => [element.name.text, (element.propertyName ?? element.name).text] as const)];
}

function reexportedNames(clause: NamedExportBindings | undefined): readonly string[] {
  if (clause === undefined) return [ALL_BUT_DEFAULT];
  return isNamedExports(clause) ? clause.elements.map(({ name, propertyName }) => (propertyName ?? name).text) : [NAMESPACE];
}

function readExports({ statements }: SourceFile): Pick<ModuleFacts, "exports" | "stars"> {
  const locals = readLocals(statements);
  const exports = new Map<string, Binding | undefined>();
  const stars: Reference[] = [];
  for (const statement of statements) {
    if (isExportDeclaration(statement)) {
      const { exportClause, moduleSpecifier } = statement;
      const reference = literalReference(moduleSpecifier);
      if (exportClause === undefined) {
        if (reference !== undefined) stars.push(reference);
      } else if (isNamespaceExport(exportClause)) {
        exports.set(exportClause.name.text, reference && { reference, name: NAMESPACE });
      } else {
        for (const { name, propertyName } of exportClause.elements) {
          const source = (propertyName ?? name).text;
          exports.set(name.text, reference === undefined ? locals.get(source) : { reference, name: source });
        }
      }
    } else if (isExportAssignment(statement)) {
      const binding = readBinding(statement.expression, locals);
      exports.set("default", binding);
      if (statement.isExportEquals && binding?.name === NAMESPACE) stars.push(binding.reference);
    } else {
      for (const name of declaredExports(statement)) exports.set(name, locals.get(name));
    }
  }
  return { exports, stars };
}

function readBinding(value: Node, locals: Locals): Binding | undefined {
  if (isIdentifier(value)) return locals.get(value.text);
  if (isParenthesizedExpression(value) || isAsExpression(value)) return readBinding(value.expression, locals);
  if (isPropertyAccessExpression(value)) {
    const owner = readBinding(value.expression, locals);
    return owner?.name === NAMESPACE ? { ...owner, name: value.name.text } : owner;
  }
  const reference = isCallExpression(value) ? readImport(value)?.reference : undefined;
  return reference?.isRequire ? { reference, name: NAMESPACE } : undefined;
}

function readLocals(statements: SourceFile["statements"]): Locals {
  const locals = new Map<string, Binding>();
  for (const statement of statements) {
    if (isImportDeclaration(statement)) {
      const reference = literalReference(statement.moduleSpecifier);
      if (reference === undefined) continue;
      for (const [local, name] of importedBindings(statement.importClause)) locals.set(local, { reference, name });
    } else if (isImportEqualsDeclaration(statement) && isExternalModuleReference(statement.moduleReference)) {
      const reference = literalReference(statement.moduleReference.expression, true);
      if (reference !== undefined) locals.set(statement.name.text, { reference, name: NAMESPACE });
    } else if (isVariableStatement(statement)) {
      for (const { name, initializer } of statement.declarationList.declarations) {
        const binding = initializer && readBinding(initializer, locals);
        if (!binding?.reference.isRequire) continue;
        for (const local of boundNames(name)) locals.set(local, isIdentifier(name) ? binding : { ...binding, isUnclear: true });
      }
    }
  }
  return locals;
}

function declaredExports(statement: Node): readonly string[] {
  if (!canHaveModifiers(statement)) return [];
  const has = (kind: SyntaxKind) => statement.modifiers?.some((modifier) => modifier.kind === kind) ?? false;
  if (!has(SyntaxKind.ExportKeyword)) return [];
  if (has(SyntaxKind.DefaultKeyword)) return ["default"];
  if (isVariableStatement(statement)) return statement.declarationList.declarations.flatMap(({ name }) => boundNames(name));
  return "name" in statement && isIdentifier(statement.name) ? [statement.name.text] : [];
}

function boundNames(name: BindingName): readonly string[] {
  if (isIdentifier(name)) return [name.text];
  return name.elements.flatMap((element) => isBindingElement(element) && element.name !== undefined ? boundNames(element.name) : []);
}

function findChanges(
  program: Program,
  root: string,
  files: readonly string[],
  { ownerFile, name }: { readonly ownerFile: string; readonly name: string },
  locate: (path: string, reference: Reference) => string | undefined,
): readonly Change[] | undefined {
  const { checker } = program.getProject();
  const ownerModule = checker.getSymbolOfSourceFile(join(root, ownerFile));
  const exported = ownerModule && checker.getPropertyOfType(checker.getTypeOfSymbol(ownerModule), name);
  const target = exported && exported.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  const shorthand = target?.valueDeclaration?.kind === SyntaxKind.ShorthandPropertyAssignment ? target.valueDeclaration.resolve() : undefined;
  const variable = shorthand ? checker.getShorthandAssignmentValueSymbol(shorthand) : target;
  if (!variable || !(variable.flags & SymbolFlags.Variable)) return undefined;
  if (variable.valueDeclaration?.path !== ownerModule?.valueDeclaration?.path) return undefined;
  const findChanged = changeFinder(checker, variable, locate);
  return files.filter((file) => file !== ownerFile).flatMap((file) => {
    const source = program.getSourceFile(join(root, file));
    if (source === undefined) return [];
    const nodes = descendants(source).filter((node) => touchedObjects(node).length > 0);
    return findChanged(nodes).map(({ node, isUnclear }) => ({ file, line: lineOf(source, node), isUnclear }));
  });
}

function changeFinder(
  checker: Checker,
  variable: Symbol,
  locate: (path: string, reference: Reference) => string | undefined,
): (nodes: readonly Node[]) => readonly { readonly node: Node; readonly isUnclear: boolean }[] {
  const symbols = new Map<Node, Symbol | undefined>();
  const values = new Map<number, Value | undefined>();

  const trace = (node: Node): Value | undefined => {
    const value = follow(node);
    if (value === undefined) return undefined;
    const type = checker.getTypeAtLocation(node);
    return isUntyped(type) ? value : { ...value, type };
  };

  const follow = (node: Node): Value | undefined => {
    if (isWrapper(node)) return trace(node.expression);
    if (isIdentifier(node)) return traceSymbol(symbols.has(node) ? symbols.get(node) : checker.getSymbolAtLocation(node));
    if (isAccessExpression(node)) return member(trace(node.expression), accessedName(node));
    const reference = readImport(isAwaitExpression(node) ? node.expression : node)?.reference;
    if (reference !== undefined) {
      const path = locate(node.getSourceFile().fileName, reference);
      return traceSymbol(path === undefined ? undefined : checker.getSymbolOfSourceFile(path));
    }
    if (!isCallExpression(node) || !isAccessExpression(node.expression)) return undefined;
    const method = accessedName(node.expression);
    const isCopy = method !== undefined && COPYING_METHODS.includes(method);
    if (method === undefined || (!isCopy && !ELEMENT_METHODS.includes(method))) return undefined;
    const isObject = isCopy && isNamed(node.expression.expression, "Object");
    const source = isObject ? node.arguments[0] : node.expression.expression;
    const list = source && trace(source);
    if (!list?.owned || (!isObject && !isBuiltIn(list.type, method))) return undefined;
    return { ...list, owned: isCopy ? "copy" : "whole", type: checker.getAnyType() };
  };

  const member = (parent: Value | undefined, name: string | undefined): Value | undefined => {
    const property = parent && name !== undefined ? checker.getPropertyOfType(parent.type, name) : undefined;
    if (!parent?.owned) return traceSymbol(property);
    const isComputed = property?.declarations.some(({ kind, path }) => kind === SyntaxKind.GetAccessor && !path.includes("/node_modules/"));
    return {
      owned: "whole",
      type: property ? checker.getTypeOfSymbol(property) : checker.getAnyType(),
      isUnclear: parent.isUnclear || isComputed === true,
    };
  };

  const traceSymbol = (symbol: Symbol | undefined): Value | undefined => {
    if (symbol === undefined || values.has(symbol.id)) return symbol && values.get(symbol.id);
    values.set(symbol.id, undefined);
    const isOwned = symbol.id === variable.id;
    const value = isOwned || symbol.flags & SymbolFlags.ValueModule
      ? { type: checker.getTypeOfSymbol(symbol), owned: isOwned ? "whole" as const : undefined, isUnclear: false }
      : traceDeclaration(symbol);
    values.set(symbol.id, value);
    return value;
  };

  const traceDeclaration = (symbol: Symbol): Value | undefined => {
    const declaration = (symbol.valueDeclaration ?? symbol.declarations[0])?.resolve();
    if (declaration === undefined) return undefined;
    if (isExportAssignment(declaration)) return trace(declaration.expression);
    if (isBinaryExpression(declaration)) {
      const isModule = symbol.name === "export=";
      return trace(declaration.right) ?? (isModule ? { type: checker.getTypeOfSymbol(symbol), owned: undefined, isUnclear: false } : undefined);
    }
    if (isShorthandPropertyAssignment(declaration)) return traceSymbol(checker.getShorthandAssignmentValueSymbol(declaration));
    if (symbol.flags & SymbolFlags.Alias) return traceSymbol(checker.getImmediateAliasedSymbol(symbol));
    if (!isVariableDeclaration(declaration) && !isBindingElement(declaration)) return undefined;
    const value = traceBinding(declaration);
    return value?.owned && isReassigned(symbol, declaration) ? { ...value, isUnclear: true } : value;
  };

  const traceBinding = (declaration: Node): Value | undefined => {
    if (isBindingElement(declaration)) {
      const parent = traceBinding(declaration.parent.parent);
      if (declaration.dotDotDotToken !== undefined) return parent?.owned && { ...parent, owned: "copy" };
      const key = declaration.propertyName ?? declaration.name;
      const value = member(parent, nameText(key));
      const mayDefault = value && declaration.initializer
        && (isUntyped(value.type) || checker.getNonNullableType(value.type).id !== value.type.id);
      return mayDefault ? { ...value, isUnclear: true } : value;
    }
    if (!isVariableDeclaration(declaration)) return undefined;
    const loop = declaration.parent.parent;
    if (isForOfStatement(loop)) return member(trace(loop.expression), undefined);
    return declaration.initializer && trace(declaration.initializer);
  };

  const isReassigned = (symbol: Symbol, declaration: Node) =>
    checker.getReferencesToSymbolInFile(declaration.getSourceFile().fileName, symbol).some((reference) => {
      const node = reference.resolve();
      return node !== undefined && isBinaryExpression(node.parent) && node.parent.left === node
        && isAssignmentOperator(node.parent.operatorToken.kind);
    });

  const isBuiltIn = (type: Type, method: string): boolean => {
    const property = checker.getPropertyOfType(checker.getNonNullableType(type), method);
    return property !== undefined && checker.getRootSymbols(property).some((root) =>
      COLLECTION.test(root.getParent()?.name ?? "") && root.declarations.some(({ path }) => LIBRARY_FILE.test(path)));
  };

  const findCall = (callee: AccessExpression, object: Node | undefined): Value | undefined => {
    const value = object && trace(object);
    if (value?.owned !== "whole" || object !== callee.expression) return value;
    const method = accessedName(callee);
    if (method !== undefined && isBuiltIn(value.type, method)) return value;
    const mayMutate = isUntyped(value.type) || (method === undefined && MUTATING_METHODS.some((name) => isBuiltIn(value.type, name)));
    const isElement = !isPropertyAccessExpression(callee)
      && checker.getTypeAtLocation(callee.argumentExpression).flags & (TypeFlags.NumberLike | TypeFlags.ESSymbolLike);
    return mayMutate && !isElement ? { ...value, isUnclear: true } : undefined;
  };

  return (nodes) => {
    const roots = nodes.flatMap(touchedObjects).map(rootOf).filter(isIdentifier);
    const found = checker.getSymbolAtLocation(roots);
    for (const [index, root] of roots.entries()) symbols.set(root, found[index]);
    return nodes.flatMap((node) => {
      const changed = (isCallExpression(node) && isAccessExpression(node.expression)
        ? [findCall(node.expression, touchedObjects(node)[0])]
        : changedTargets(node).map((target) => {
            const parent = trace(target.expression);
            return parent?.owned ? parent : parent && trace(target);
          })).filter((value) => value?.owned === "whole");
      return changed.length === 0 ? [] : [{ node, isUnclear: changed.every((value) => value?.isUnclear) }];
    });
  };
}

function touchedObjects(node: Node): readonly Node[] {
  if (!isCallExpression(node)) return changedTargets(node).map(({ expression }) => expression);
  if (!isAccessExpression(node.expression)) return [];
  const { expression } = node.expression;
  const method = accessedName(node.expression);
  if (method !== undefined && isIdentifier(expression) && MUTATING_FUNCTIONS[expression.text]?.includes(method)) {
    return node.arguments.slice(0, 1);
  }
  return method === undefined || MUTATING_METHODS.includes(method) ? [expression] : [];
}

function rootOf(node: Node): Node {
  let root = node;
  while (isAccessExpression(root) || isCallExpression(root) || isWrapper(root)) root = root.expression;
  return root;
}

function isUntyped({ flags }: Type): boolean {
  return (flags & TypeFlags.AnyOrUnknown) !== 0;
}

function isWrapper(node: Node) {
  return isParenthesizedExpression(node) || isAsExpression(node) || isNonNullExpression(node) || isSatisfiesExpression(node)
    || isTypeAssertion(node);
}

function accessedName(node: AccessExpression): string | undefined {
  if (isPropertyAccessExpression(node)) return node.name.text;
  const { argumentExpression } = node;
  return isStringLiteralLikeNode(argumentExpression) || isNumericLiteral(argumentExpression) ? argumentExpression.text : undefined;
}

function changedTargets(node: Node): readonly AccessExpression[] {
  if (isBinaryExpression(node)) return isAssignmentOperator(node.operatorToken.kind) ? assignedAccesses(node.left) : [];
  if (isForOfStatement(node) || isForInStatement(node)) return assignedAccesses(node.initializer);
  if (isDeleteExpression(node)) return assignedAccesses(node.expression);
  const isUpdate = isPostfixUnaryExpression(node)
    || (isPrefixUnaryExpression(node) && (node.operator === SyntaxKind.PlusPlusToken || node.operator === SyntaxKind.MinusMinusToken));
  return isUpdate ? assignedAccesses(node.operand) : [];
}

function assignedAccesses(target: Node): readonly AccessExpression[] {
  if (isAccessExpression(target)) return [target];
  if (isWrapper(target) || isSpreadElement(target) || isSpreadAssignment(target)) return assignedAccesses(target.expression);
  if (isPropertyAssignment(target)) return assignedAccesses(target.initializer);
  if (isArrayLiteralExpression(target)) return target.elements.flatMap(assignedAccesses);
  return isObjectLiteralExpression(target) ? target.properties.flatMap(assignedAccesses) : [];
}
