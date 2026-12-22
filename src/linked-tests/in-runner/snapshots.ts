import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type * as Vitest from "vitest";
import type * as VitestRuntime from "vitest/runtime";

declare module "vitest" {
  interface ProvidedContext {
    heldtrueSnapshotEnvironment: string;
  }
}

const runtimeUrl = pathToFileURL(createRequire(join(process.cwd(), "package.json")).resolve("vitest/runtime")).href;
const vitest: unknown = await import(new URL("index.js", runtimeUrl).href);
if (!isVitest(vitest)) throw new Error("vitest has no inject");
const own = vitest.inject("heldtrueSnapshotEnvironment");
const environment: unknown = own === "" ? await createDefault() : await loadDefault(own);
if (typeof environment !== "object" || environment === null) throw new Error("snapshotEnvironment has no default");

export default Object.assign(environment, {
  saveSnapshotFile: () => Promise.resolve(),
  removeSnapshotFile: () => Promise.resolve(),
});

async function createDefault(): Promise<unknown> {
  const runtime: unknown = await import(runtimeUrl);
  return isRuntime(runtime) ? new runtime.VitestSnapshotEnvironment() : undefined;
}

async function loadDefault(path: string): Promise<unknown> {
  const module: unknown = await import(path);
  return typeof module === "object" && module !== null && "default" in module ? module.default : undefined;
}

function isVitest(module: unknown): module is typeof Vitest {
  return typeof module === "object" && module !== null && "inject" in module;
}

function isRuntime(module: unknown): module is typeof VitestRuntime {
  return typeof module === "object" && module !== null && "VitestSnapshotEnvironment" in module;
}
