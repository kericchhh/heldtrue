import { join } from "node:path";
import { ALL_BUT_DEFAULT, NAMESPACE } from "../compiler/compiler.ts";
import type { Binding, Exported, Owned, OwnedSet, Reference, Scan, Sets } from "../compiler/compiler.ts";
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

export function checkDerived(project: Project, files: readonly string[], linked: LinkedRule): readonly Problem[] {
  const { root, compiler, modules } = project;
  const { rule, link } = linked;
  const { file: written, name } = link;
  const owner = locateFile(root, written);
  const exported = owner !== undefined && isCode(owner) ? compiler.findExported(join(root, owner), name) : undefined;
  if (owner === undefined || exported === undefined) return [missingExport(rule, link, "function or variable")];
  const others = files.filter((file) => file !== owner);
  const { owned, reads, copies } = compareSets(project, others, { file: owner, name }, exported);
  if (reads.length === 0 && copies === undefined) return [notAnalysed(linked, owned)];
  const isOwner = ({ file }: Target) => file === owner;
  const usesOwner = (from: string, { reference, name: imported }: Binding) =>
    mayBring(reached(modules, from, { reference, names: [imported] }, isOwner), exported.names);
  const label = quoteInFull(exported.ownName || name);
  return [...findRecomputed(project, others, { ...exported, reads }), ...(copies ?? [])]
    .filter(({ file, uses }) => !uses.some((binding) => usesOwner(file, binding)))
    .map(({ file, line }) => ({
      status: "warn",
      rule: rule.id,
      file,
      line,
      message: `works out its own ${label}`,
      fix: `use ${label} from ${quoteInFull(written)}`,
    }));
}

function compareSets(
  { compiler, modules }: Project,
  others: readonly string[],
  { file, name }: { readonly file: string; readonly name: string },
  exported: Exported,
) {
  const sets = compiler.openSets((from, reference) => locateCode(modules, from, reference));
  const owned = sets.readOwned(file, name);
  const canCompare = isComparable(owned) && !isChanged(modules, [file, ...others], sets, owned);
  return {
    owned,
    reads: owned?.reads ?? exported.reads,
    copies: canCompare ? findCopies(sets, others, owned) : undefined,
  };
}

function reached(
  modules: Project["modules"],
  from: string,
  { reference, names }: { readonly reference: Reference; readonly names: readonly string[] },
  isStop: (target: Target) => boolean,
): readonly string[] {
  const target = modules.resolve(from, reference);
  return isStop(target) ? names : followReexports(modules, target, names, isStop).map((stop) => stop.name);
}

function isChanged(modules: Project["modules"], files: readonly string[], sets: Sets, owned: OwnedSet): boolean {
  const { isChanged: isChangedByName, defaults } = sets.trace(files, owned);
  const isDefaultExporter = ({ file }: Target) => file !== undefined && defaults.has(file);
  const isImporter = (from: string) =>
    modules
      .read(from)
      .imports.some(
        ({ reference, names }) =>
          reference !== undefined && reached(modules, from, { reference, names }, isDefaultExporter).length > 0,
      );
  const isChangedByImporter = () => files.some((file) => isImporter(file) && sets.inspect(file, owned).isChanged);
  return isChangedByName || (defaults.size > 0 && isChangedByImporter());
}

function locateCode(modules: Project["modules"], from: string, reference: Reference): string | undefined {
  const { file } = modules.resolve(from, reference);
  return file !== undefined && isCode(file) ? file : undefined;
}

function findRecomputed({ root, compiler }: Project, files: readonly string[], { ownName, reads }: Exported) {
  if (reads.length === 0) return [];
  return files.flatMap((file) =>
    compiler
      .findComputations(join(root, file), ownName)
      .filter((computation) => reads.every((property) => computation.reads.includes(property)))
      .map(({ line, uses }) => ({ file, line, uses })),
  );
}

function isComparable(owned: Owned): owned is OwnedSet {
  return owned !== undefined && !("unknown" in owned) && owned.values.size > 1;
}

function findCopies(sets: Sets, files: readonly string[], owned: OwnedSet) {
  const scans = new Map<string, Scan>();
  const visit = (names: readonly string[]) => {
    for (const file of files) {
      const scan = scans.has(file) ? undefined : sets.scan(file, owned, names);
      if (scan !== undefined) scans.set(file, scan);
    }
  };
  visit([]);
  const aliases = [...scans.values()].flatMap((scan) => scan.aliases);
  if (aliases.length > 0) visit(aliases);
  return [...scans].flatMap(([file, { copies }]) => copies.map((copy) => ({ file, ...copy })));
}

function notAnalysed({ rule, link }: LinkedRule, owned: Owned): Problem {
  const message = `boundary ${quote(link.name)} cannot be analysed: ${describeLimit(owned)}`;
  return {
    status: "not checked",
    rule: rule.id,
    file: RULES_FILE,
    line: link.line,
    message,
    fix: "verify it by hand",
  };
}

function describeLimit(owned: Owned): string {
  if (owned === undefined)
    return "derived supports functions that read properties, or whose whole result is a test for membership in a constant set";
  if (!("unknown" in owned) && owned.values.size < 2) return "a set needs two values or more to tell its copies apart";
  return `${quote("unknown" in owned ? owned.unknown : owned.text)} is not a constant set of strings or numbers`;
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
