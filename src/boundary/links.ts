import { join } from "node:path";
import { ALL_BUT_DEFAULT, NAMESPACE } from "../compiler/compiler.ts";
import type { Binding } from "../compiler/compiler.ts";
import { isCode } from "./modules.ts";
import type { Project, Target } from "./modules.ts";
import { quote, quoteInFull } from "../shared/quote.ts";
import { followReexports } from "./reexports.ts";
import type { Problem } from "../shared/problem.ts";
import { locateFile } from "../shared/repository.ts";
import { RULES_FILE } from "../rules/root.ts";
import type { LinkBoundary, Rule } from "../rules/rules.ts";

export interface LinkedRule {
  readonly rule: Rule;
  readonly link: LinkBoundary;
}

export function checkOwners(
  { root, compiler, modules }: Project,
  files: readonly string[],
  owned: readonly LinkedRule[],
): readonly Problem[] {
  const links = readLinks(modules, files);
  const reaching = new Set(owned.flatMap(({ link }) => locateFile(root, link.file) ?? []).filter(isCode));
  for (const file of reaching) for (const { from, to } of links) if (to === file) reaching.add(from);
  const findChanges = compiler.openProgram([...reaching], links);
  return owned.flatMap(({ rule, link }): readonly Problem[] => {
    const { name } = link;
    const file = locateFile(root, link.file);
    const changes = file !== undefined && isCode(file) ? findChanges(file, name) : undefined;
    if (changes === undefined) return [missingExport(rule, link, "variable")];
    const unresolved = links.filter(
      ({ from, names, isMissing }) => isMissing && from !== file && mayBring(names, [name]),
    );
    return [
      ...unresolved.map(({ from, line, reference }): Problem => ({
        rule: rule.id,
        file: from,
        line,
        status: "not checked",
        message: `cannot resolve ${quoteInFull(reference.specifier)}`,
        fix: "correct the import",
      })),
      ...changes.map(({ isUnclear, ...at }): Problem => ({
        rule: rule.id,
        ...at,
        ...describeChange(rule, link, isUnclear),
      })),
    ];
  });
}

function readLinks(modules: Project["modules"], files: readonly string[]) {
  const sources = new Set(files);
  return Array.from(sources, (from) =>
    modules.read(from).imports.flatMap(({ line, reference, names }) => {
      if (reference === undefined) return [];
      const { file, declaration, isMissing } = modules.resolve(from, reference);
      const to = file !== undefined && isCode(file) ? file : declaration;
      if (to !== undefined && isCode(to)) sources.add(to);
      return [{ from, line, reference, names, isMissing, to }];
    }),
  ).flat();
}

function describeChange({ level }: Rule, { file, name }: LinkBoundary, isUnclear: boolean) {
  if (isUnclear) {
    return { status: "not checked", message: `may change ${quoteInFull(name)}`, fix: "verify it by hand" } as const;
  }
  const owner = quoteInFull(file);
  return {
    status: level,
    message: `changes ${quoteInFull(name)} owned by ${owner}`,
    fix: `change it through ${owner}`,
  };
}

export function checkDerived(
  { root, compiler, modules }: Project,
  files: readonly string[],
  { rule, link }: LinkedRule,
): readonly Problem[] {
  const { file: written, name, line } = link;
  const owner = locateFile(root, written);
  const exported = owner !== undefined && isCode(owner) ? compiler.findExported(join(root, owner), name) : undefined;
  if (exported === undefined) return [missingExport(rule, link, "function or variable")];
  if (exported.reads.length === 0) {
    const message = `boundary ${quote(name)} reads no property to compare`;
    return [{ status: "not checked", rule: rule.id, file: RULES_FILE, line, message, fix: "verify it by hand" }];
  }
  const isOwner = ({ file }: Target) => file === owner;
  const usesOwner = (from: string, { reference, name: imported }: Binding) => {
    const target = modules.resolve(from, reference);
    const reached = isOwner(target)
      ? [imported]
      : followReexports(modules, target, [imported], isOwner).map((stop) => stop.name);
    return mayBring(reached, exported.names);
  };
  return files
    .filter((file) => file !== owner)
    .flatMap((file) =>
      compiler
        .findComputations(join(root, file), exported.ownName)
        .filter(
          ({ reads, uses }) =>
            exported.reads.every((property) => reads.includes(property)) &&
            !uses.some((binding) => usesOwner(file, binding)),
        )
        .map(({ line: at }): Problem => ({
          status: "warn",
          rule: rule.id,
          file,
          line: at,
          message: `works out its own ${quoteInFull(exported.ownName)}`,
          fix: `use ${quoteInFull(exported.ownName)} from ${quoteInFull(written)}`,
        })),
    );
}

function mayBring(imported: readonly string[], names: readonly string[]): boolean {
  return [...names, NAMESPACE, ALL_BUT_DEFAULT].some((name) => imported.includes(name));
}

function missingExport(rule: Rule, { file, name, line }: LinkBoundary, kind: string): Problem {
  const message = `boundary ${quote(file)} has no exported ${kind} ${quote(name)}`;
  return {
    status: "broken link",
    rule: rule.id,
    file: RULES_FILE,
    line,
    message,
    fix: "export it from the file or correct the link",
  };
}
