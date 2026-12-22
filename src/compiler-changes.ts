import { dirname, join } from "node:path";
import { SyntaxKind } from "typescript/ast";
import { JsxEmit, ModuleKind, ModuleResolutionKind, ScriptTarget, SymbolFlags } from "typescript/sync";
import type { API, Checker, Symbol } from "typescript/sync";
import type { Reference } from "./compiler-facts.ts";
import { keyOf, modeOf } from "./compiler-projects.ts";
import { descendants, lineOf } from "./compiler-syntax.ts";
import { touchedObjects } from "./compiler-touches.ts";
import { Tracer } from "./compiler-trace.ts";
import type { Locate } from "./compiler-trace.ts";

interface Change {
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

const PROGRAM_OPTIONS = {
  allowJs: true,
  strict: true,
  noEmit: true,
  types: [],
  jsx: JsxEmit.Preserve,
  target: ScriptTarget.ESNext,
  module: ModuleKind.ESNext,
  moduleResolution: ModuleResolutionKind.Bundler,
};

export function openProgram(
  api: API,
  root: string,
  files: readonly string[],
  links: readonly ModuleLink[],
): FindChanges {
  const resolutions = new Map(
    links.map(({ from, reference, to }) => {
      const containingDirectory = dirname(join(root, from));
      const resolutionMode = modeOf(reference);
      const result = { resolvedFileName: to === undefined ? undefined : join(root, to) };
      return [
        keyOf(containingDirectory, reference),
        { moduleName: reference.specifier, containingDirectory, resolutionMode, result },
      ];
    }),
  );
  const moduleResolutions = { fallback: "resolve" as const, entries: [...resolutions.values()] };
  const moduleResolver = api.createModuleResolver(PROGRAM_OPTIONS, { moduleResolutions });
  const paths = files.map((file) => join(root, file));
  const program = api.createProgram(paths, PROGRAM_OPTIONS, { moduleResolver });
  const locate: Locate = (path, reference) => resolutions.get(keyOf(dirname(path), reference))?.result.resolvedFileName;

  return (ownerFile, name) => {
    const { checker } = program.getProject();
    const variable = findVariable(checker, join(root, ownerFile), name);
    if (variable === undefined) return undefined;
    const tracer = new Tracer(checker, variable, locate);
    return files
      .filter((file) => file !== ownerFile)
      .flatMap((file) => {
        const source = program.getSourceFile(join(root, file));
        if (source === undefined) return [];
        const nodes = descendants(source).filter((node) => touchedObjects(node).length > 0);
        return tracer
          .findChanged(nodes)
          .map(({ node, isUnclear }) => ({ file, line: lineOf(source, node), isUnclear }));
      });
  };
}

function findVariable(checker: Checker, ownerPath: string, name: string): Symbol | undefined {
  const owner = checker.getSymbolOfSourceFile(ownerPath);
  const exported = owner && checker.getPropertyOfType(checker.getTypeOfSymbol(owner), name);
  const variable = exported && followAlias(checker, exported);
  if (!variable || !(variable.flags & SymbolFlags.Variable)) return undefined;
  return variable.valueDeclaration?.path === owner.valueDeclaration?.path ? variable : undefined;
}

function followAlias(checker: Checker, exported: Symbol): Symbol | undefined {
  const target = exported.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(exported) : exported;
  if (target.valueDeclaration?.kind !== SyntaxKind.ShorthandPropertyAssignment) return target;
  const shorthand = target.valueDeclaration.resolve();
  return shorthand ? checker.getShorthandAssignmentValueSymbol(shorthand) : target;
}
