import { createRequire } from "node:module";
import { join, posix } from "node:path";
import type { LinkProblem } from "./links.ts";
import { lists, readManifest } from "./packages.ts";
import type { Manifest } from "./packages.ts";
import { diskFiles } from "./repository.ts";

export interface Target {
  readonly directory: string;
  readonly file: string;
}

interface Package {
  readonly directory: string;
  readonly manifest: Manifest;
}

const RUNNERS = ["vitest", "jest"];
const VITEST_IMPORT = /^\s*(?:import|export)\b[^;"'`]*["']vitest["']/mu;

export function targetFinder(root: string): (link: string) => Target | LinkProblem {
  const { read } = diskFiles(root);
  const readPackage = remember((directory) => readManifest(join(root, directory, "package.json")));
  const readVersion = remember((directory) => installedVersion(join(root, directory)));
  return (link) => {
    const file = posix.normalize(link);
    const packages = ancestors(file).flatMap((directory): readonly Package[] =>
      readPackage(directory).map((manifest) => ({ directory, manifest })),
    );
    const runners = VITEST_IMPORT.test(read(file) ?? "") ? ["vitest"] : listedRunners(packages);
    if (runners.length > 1) {
      return { message: "has both vitest and jest", fix: 'import from "vitest" or list one runner' };
    }
    if (runners[0] !== "vitest") {
      return { message: "has no supported runner", fix: "add vitest 5 to package.json" };
    }
    const directory = packages[0]?.directory ?? "";
    return (
      findVersionProblem(readVersion(directory)) ?? {
        directory,
        file: file.slice(directory === "" ? 0 : directory.length + 1),
      }
    );
  };
}

function ancestors(file: string): readonly string[] {
  const parts = file.split("/");
  return parts.map((_, index) => parts.slice(0, parts.length - 1 - index).join("/"));
}

function listedRunners(packages: readonly Package[]): readonly string[] {
  return (
    packages
      .map(({ manifest }) => RUNNERS.filter((runner) => lists(manifest, runner)))
      .find((runners) => runners.length > 0) ?? []
  );
}

function findVersionProblem(version: string | undefined): LinkProblem | undefined {
  if (version === undefined) {
    return { message: "needs vitest, which is not installed", fix: "install the project's dependencies" };
  }
  return version.startsWith("5.") ? undefined : { message: `needs vitest 5, found ${version}`, fix: "upgrade vitest" };
}

function installedVersion(directory: string): string | undefined {
  try {
    const path = createRequire(join(directory, "package.json")).resolve("vitest/package.json");
    const version = readManifest(path)[0]?.version;
    return typeof version === "string" ? version : undefined;
  } catch {
    return undefined;
  }
}

function remember<Value>(read: (key: string) => Value): (key: string) => Value {
  const values = new Map<string, Value>();
  return (key) => {
    const value = values.get(key) ?? read(key);
    values.set(key, value);
    return value;
  };
}
