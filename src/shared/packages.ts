import { globSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import { join } from "node:path";
import { isRecord } from "./record.ts";

export interface Packages {
  readonly isWorkspace: (specifier: string) => boolean;
  readonly isKnown: (specifier: string) => boolean;
}

export type Manifest = Readonly<Record<string, unknown>>;

const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

export function openPackages(root: string): Packages {
  let manifests: readonly Manifest[] | undefined;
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
      return isWorkspace(specifier) || readManifests().some((manifest) => lists(manifest, name));
    },
  };
}

function packageName(specifier: string): string {
  return specifier.split("/", specifier.startsWith("@") ? 2 : 1).join("/");
}

export function lists(manifest: Manifest, name: string): boolean {
  return DEPENDENCY_FIELDS.some((field) => {
    const dependencies = manifest[field];
    return isRecord(dependencies) && Object.hasOwn(dependencies, name);
  });
}

export function scriptOf({ scripts }: Manifest, name: string): string {
  return isRecord(scripts) ? String(scripts[name]) : "";
}

export function readManifest(path: string): readonly Manifest[] {
  try {
    return parseManifest(readFileSync(path, "utf8"));
  } catch {
    return [];
  }
}

export function parseManifest(text: string): readonly Manifest[] {
  try {
    const manifest: unknown = JSON.parse(text);
    return isRecord(manifest) ? [manifest] : [];
  } catch {
    return [];
  }
}
