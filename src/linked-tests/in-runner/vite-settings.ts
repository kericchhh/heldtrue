import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Vite } from "vitest/node";
import { hasKeys } from "../../shared/record.ts";

export async function hasTestSettings(): Promise<boolean> {
  const root = process.cwd();
  const env = { ...process.env };
  try {
    const vitest = createRequire(join(root, "package.json")).resolve("vitest/node");
    const vite: unknown = await import(pathToFileURL(createRequire(vitest).resolve("vite")).href);
    if (!isVite(vite)) return true;
    const config = await vite.resolveConfig({ root, mode: "test" }, "serve", "test");
    return "test" in config && config.test !== undefined;
  } catch {
    return true;
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in env)) Reflect.deleteProperty(process.env, name);
    Object.assign(process.env, env);
  }
}

function isVite(module: unknown): module is typeof Vite {
  return hasKeys(module, "resolveConfig");
}
