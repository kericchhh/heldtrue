import { readFileSync } from "node:fs";
import { dirname, relative } from "node:path";
import type { SourceFile } from "typescript/ast";
import { API } from "typescript/sync";
import { openProgram } from "./compiler-changes.ts";
import type { FindChanges, ModuleLink } from "./compiler-changes.ts";
import { readComputations, readExported } from "./compiler-computations.ts";
import type { Computation, Exported } from "./compiler-computations.ts";
import { readFacts } from "./compiler-facts.ts";
import type { ModuleFacts, Reference } from "./compiler-facts.ts";
import { openProjects, resolveAll, resolveReference } from "./compiler-projects.ts";
import type { Resolution } from "./compiler-projects.ts";

export interface Compiler {
  readonly requireProject: (path: string) => void;
  readonly read: (path: string) => ModuleFacts;
  readonly resolve: (fromPath: string, reference: Reference) => Resolution;
  readonly findExported: (path: string, name: string) => Exported | undefined;
  readonly findComputations: (path: string, name: string) => readonly Computation[];
  readonly openProgram: (files: readonly string[], links: readonly ModuleLink[]) => FindChanges;
  readonly close: () => void;
}

const MAY_HIDE_NAMES = /[\\\0]/u;

export function openCompiler(root: string): Compiler {
  const api = new API({ cwd: root });
  const projectsFor = openProjects(api, root);
  const readSource = (path: string): SourceFile =>
    readable(root, path, () => api.createSourceFileFromFile(path)).sourceFile;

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
      const text = readable(root, path, () => readFileSync(path, "utf8"));
      return text.includes(name) || MAY_HIDE_NAMES.test(text) ? readComputations(readSource(path), name) : [];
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
