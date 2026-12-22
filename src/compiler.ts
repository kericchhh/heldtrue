import { dirname, join, relative, resolve } from "node:path";
import {
  canHaveModifiers, isAsExpression, isBindingElement, isCallExpression, isExportAssignment, isExportDeclaration,
  isExternalModuleReference, isIdentifier, isImportDeclaration, isImportEqualsDeclaration, isImportTypeNode,
  isLiteralTypeNode, isNamedExports, isNamespaceExport, isNamespaceImport, isParenthesizedExpression,
  isPropertyAccessExpression, isQualifiedName, isStringLiteralLikeNode, isVariableStatement, SyntaxKind,
} from "typescript7/ast";
import type {
  BindingName, EntityName, ImportClause, ImportDeclaration, NamedExportBindings, Node, SourceFile,
} from "typescript7/ast";
import { API, ModuleKind, ModuleResolutionKind } from "typescript7/sync";
import type { ModuleResolver, ParsedCommandLine, RetainedSourceFile } from "typescript7/sync";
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

export interface Compiler {
  readonly read: (path: string) => ModuleFacts;
  readonly resolve: (fromPath: string, reference: Reference) => Resolution;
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

const CONFIG_NAMES = ["tsconfig.json", "jsconfig.json"];
const HARMLESS_CONFIG_ERRORS = {
  unknownOption: 5023,
  unknownOptionWithSuggestion: 5025,
  invalidOptionValue: 6046,
  emptyFilesList: 18002,
  noInputsFound: 18003,
} as const;
const HARMLESS_CONFIG_CODES: ReadonlySet<number> = new Set(Object.values(HARMLESS_CONFIG_ERRORS));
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
