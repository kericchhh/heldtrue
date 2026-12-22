import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { cli, invoker, makeRepository, toml } from "./repository.helpers.ts";

const vitest = dirname(fileURLToPath(import.meta.resolve("vitest/package.json")));

const invokeRunner = invoker(60_000);

export const heldtrueWithRunner = (cwd: string, ...args: string[]) => invokeRunner(cwd, process.execPath, cli, ...args);

export const passing = 'import { test } from "vitest";\ntest("fine", () => {});\n';

export const manifest = (...runners: string[]) =>
  JSON.stringify({ devDependencies: Object.fromEntries(runners.map((name) => [name, "*"])) });

export const evidence = (id: string, level: string, link: string) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, `test = "${link}"`);

export function installVitest(directory: string) {
  mkdirSync(join(directory, "node_modules"));
  symlinkSync(vitest, join(directory, "node_modules/vitest"));
}

export function vitestRepository(files: Readonly<Record<string, string>>): string {
  const root = makeRepository({ "package.json": manifest("vitest"), ...files });
  installVitest(root);
  return root;
}
