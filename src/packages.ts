import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";

export interface Packages {
  readonly isWorkspace: (specifier: string) => boolean;
  readonly isKnown: (specifier: string) => boolean;
}

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

export function openPackages(root: string): Packages {
  let manifests: readonly Readonly<Record<string, unknown>>[] | undefined;
  const readManifests = () =>
    (manifests ??= globSync("**/package.json", { cwd: root, exclude: ["**/node_modules", "**/.git"] }).flatMap((path) =>
      readManifest(join(root, path)),
    ));
  const isWorkspace = (specifier: string) => {
    const name = packageName(specifier);
    return readManifests().some((manifest) => manifest.name === name);
  };
  return {
    isWorkspace,
    isKnown: (specifier) => {
      if (isBuiltin(specifier)) return true;
      const name = packageName(specifier);
      return (
        isWorkspace(specifier) ||
        readManifests().some((manifest) =>
          DEPENDENCY_FIELDS.some((field) => {
            const dependencies = manifest[field];
            return isRecord(dependencies) && Object.hasOwn(dependencies, name);
          }),
        )
      );
    },
  };
}

function packageName(specifier: string): string {
  return specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
}

function readManifest(path: string): readonly Readonly<Record<string, unknown>>[] {
  try {
    const manifest: unknown = JSON.parse(readFileSync(path, "utf8"));
    return isRecord(manifest) ? [manifest] : [];
  } catch {
    return [];
  }
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null;
}
