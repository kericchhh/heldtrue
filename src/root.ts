import { lstatSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

export const RULES_FILE = "rules.toml";

export function findRoot(cwd: string): string | undefined {
  let directory = resolve(cwd);
  for (;;) {
    try {
      if (lstatSync(join(directory, RULES_FILE), { throwIfNoEntry: false })) return directory;
    } catch {
      return directory;
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}
