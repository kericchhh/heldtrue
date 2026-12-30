import { readFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import type { SourceFile } from "typescript/ast";
import { API } from "typescript/sync";
import { openProgram } from "./changes.ts";
import type { FindChanges, ModuleLink } from "./changes.ts";
import { readComputations, readExported } from "./computations.ts";
import type { Computation, Exported } from "./computations.ts";
import { readFacts } from "./facts.ts";
import type { ModuleFacts, Reference } from "./facts.ts";
import { textsUnder } from "./syntax.ts";
import { openProjects, resolveAll, resolveReference } from "./projects.ts";
import type { Resolution } from "./projects.ts";
import { Sets } from "./membership.ts";
import type { Locate } from "./membership.ts";

export { ALL_BUT_DEFAULT, NAMESPACE } from "./facts.ts";
export type { Binding, ImportFact, ModuleFacts, Reference } from "./facts.ts";
export type { Exported } from "./computations.ts";
export type { Owned, OwnedSet, Scan, Sets } from "./membership.ts";

export interface Compiler {
  readonly requireProject: (path: string) => void;
  readonly read: (path: string) => ModuleFacts;
  readonly resolve: (fromPath: string, reference: Reference) => Resolution;
  readonly findExported: (path: string, name: string) => Exported | undefined;
  readonly findComputations: (path: string, name: string) => readonly Computation[];
  readonly findTexts: (path: string, keys: readonly string[]) => readonly string[];
  readonly openSets: (locate: Locate) => Sets;
  readonly openProgram: (files: readonly string[], links: readonly ModuleLink[]) => FindChanges;
  readonly close: () => void;
}

const MAY_HIDE_NAMES = /[\\\0]/u;

export function openCompiler(root: string): Compiler {
  const api = new API({ cwd: root });
  const projectsFor = openProjects(api, root);
  const leaseSource = (path: string) => readable(root, path, () => api.createSourceFileFromFile(path));
  const readSource = (path: string): SourceFile => leaseSource(path).sourceFile;
  const readPassingSource = (path: string): SourceFile => {
    const lease = leaseSource(path);
    lease.dispose();
    return lease.sourceFile;
  };
  const readText = (path: string) => readable(root, path, () => readFileSync(path, "utf8"));

  return {
    requireProject: (path) => {
      for (const { failure } of projectsFor(path)) if (failure) throw failure;
    },
    read: (path) => {
      const [project] = projectsFor(path);
      const facts = readFacts(readSource(path));
      const references = facts.imports.flatMap(({ reference }) => reference ?? []);
      if (project !== undefined) resolveAll(api, project, dirname(path), references);
      return facts;
    },
    findExported: (path, name) => readExported(readSource(path), name),
    findComputations: (path, name) => {
      const text = readText(path);
      return text.includes(name) || MAY_HIDE_NAMES.test(text) ? readComputations(readSource(path), name) : [];
    },
    findTexts: (path, keys) => textsUnder(readSource(path), keys),
    openSets: (locate) => {
      const files = {
        read: (file: string) => readPassingSource(join(root, file)),
        text: (file: string) => readText(join(root, file)),
      };
      return new Sets(files, locate);
    },
    resolve: (fromPath, reference) => resolveReference(api, projectsFor(fromPath), dirname(fromPath), reference),
    openProgram: (files, links) => openProgram(api, root, files, links),
    close: () => {
      api.close();
    },
  };
}

function readable<T>(root: string, path: string, read: () => T): T {
  try {
    return read();
  } catch (cause) {
    throw new Error(`${relative(root, path)} cannot be read`, { cause });
  }
}
