import { dirname, join, relative, resolve } from "node:path";
import {
  canHaveModifiers, isAccessExpression, isArrayLiteralExpression, isAsExpression, isAssignmentOperator, isAwaitExpression,
  isBinaryExpression, isBindingElement, isCallExpression, isDeleteExpression, isExportAssignment, isExportDeclaration,
  isExternalModuleReference, isForInStatement, isForOfStatement, isIdentifier, isImportDeclaration, isImportEqualsDeclaration,
  isImportTypeNode, isLiteralTypeNode, isNamedExports, isNamespaceExport, isNamespaceImport, isNonNullExpression,
  isNumericLiteral, isObjectLiteralExpression, isParenthesizedExpression, isPostfixUnaryExpression, isPrefixUnaryExpression,
  isPropertyAccessExpression, isPropertyAssignment, isQualifiedName, isSatisfiesExpression, isShorthandPropertyAssignment, isSpreadAssignment, isSpreadElement,
  isStringLiteralLikeNode, isTypeAssertion, isVariableDeclaration, isVariableStatement, SyntaxKind,
} from "typescript7/ast";
import type {
  AccessExpression, BindingName, EntityName, ImportClause, ImportDeclaration, NamedExportBindings, Node, SourceFile,
} from "typescript7/ast";
import { API, JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget, SymbolFlags, TypeFlags } from "typescript7/sync";
import type { Checker, ModuleResolver, ParsedCommandLine, Program, RetainedSourceFile, Symbol, Type } from "typescript7/sync";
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
  readonly read: (path: string) => ModuleFacts;
  readonly resolve: (fromPath: string, reference: Reference) => Resolution;
  readonly openProgram: (files: readonly string[], links: readonly ModuleLink[]) => FindChanges;
  readonly close: () => void;
}

interface Project {
  readonly files: ReadonlySet<string>;
  readonly aliases: readonly Alias[];
  readonly resolver: ModuleResolver;
}

interface Alias {
  readonly pattern: string;
  readonly targets: readonly string[];
}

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
const IMPORT_WORD = /\b(import|require|from|exports)\b/;

export function openCompiler(root: string): Compiler {
  const api = new API({ cwd: root });
  const defaults: Project = {
    files: new Set(),
    aliases: [],
    resolver: api.createModuleResolver({
      allowJs: true, module: ModuleKind.ESNext, moduleResolution: ModuleResolutionKind.Bundler,
    }),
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
      { files: new Set(parsed.fileNames), aliases, resolver: api.createModuleResolver({ ...parsed.options, paths }) },
      ...references.flatMap((reference) => load(reference, seen)),
    ];
  };
  const projectsIn = (directory: string): readonly Project[] => {
    const known = projects.get(directory);
    if (known !== undefined) return known;
    const config = CONFIG_NAMES.map((name) => join(directory, name)).find(isFile);
    const loaded = config === undefined ? [] : load(config, new Set());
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
      if (owner !== undefined) return [owner, defaults];
      candidates.push(...nearby);
    }
    return [...candidates, defaults];
  };

  return {
    read: (path) => {
      projectsFor(path);
      const retained = openSource(api, root, path);
      try {
        return readFacts(retained.sourceFile);
      } finally {
        retained.dispose();
      }
    },
    resolve: (fromPath, { specifier, isRequire }) => {
      const mode = isRequire ? ModuleKind.CommonJS : ModuleKind.ESNext;
      const candidates = projectsFor(fromPath);
      for (const { resolver } of candidates) {
        const { resolvedModule } = resolver.resolveModuleName(specifier, dirname(fromPath), mode);
        if (resolvedModule !== undefined) return { path: resolvedModule.resolvedFileName, isAlias: false };
      }
      const matches = candidates.flatMap(({ aliases }) => aliases)
        .map(({ pattern, targets }) => ({ pattern, targets, rest: matchAlias(pattern, specifier) }));
      const path = matches.flatMap(({ targets, rest }) => rest === undefined ? [] : targets.map((target) => target.replace("*", () => rest))).find(isFile);
      return { path, isAlias: matches.some(({ pattern, rest }) => pattern !== "*" && rest !== undefined) };
    },
    openProgram: (files, links) => {
      const keyOf = (directory: string, { specifier, isRequire }: Reference) => JSON.stringify([directory, specifier, isRequire]);
      const resolutions = new Map(links.map(({ from, reference, to }) => {
        const containingDirectory = dirname(join(root, from));
        const resolutionMode = reference.isRequire ? ModuleKind.CommonJS as const : ModuleKind.ESNext as const;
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

function openSource(api: API, root: string, path: string): RetainedSourceFile {
  try {
    return api.createSourceFileFromFile(path);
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

function readImports(source: SourceFile): { readonly imports: readonly ImportFact[]; readonly usesExports: boolean } {
  const imports: ImportFact[] = [];
  let usesExports = false;
  const pending: Node[] = source.statements.filter(({ pos, end }) => IMPORT_WORD.test(source.text.slice(pos, end)));
  for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
    usesExports ||= isNamed(node, "exports");
    const found = readImport(node);
    if (found !== undefined) {
      imports.push({ ...found, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
    }
    node.forEachChild((child) => {
      pending.push(child);
    });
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
    const nodes: Node[] = [];
    const pending: Node[] = [source];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      if (touchedObjects(node).length > 0) nodes.push(node);
      node.forEachChild((child) => {
        pending.push(child);
      });
    }
    return findChanged(nodes).map(({ node, isUnclear }) =>
      ({ file, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1, isUnclear }));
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
      const value = member(parent, key && (isIdentifier(key) || isStringLiteralLikeNode(key)) ? key.text : undefined);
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
