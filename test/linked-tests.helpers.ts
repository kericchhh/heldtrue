import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe } from "node:test";
import { fileURLToPath } from "node:url";
import { cli, invoker, makeRepository, toml } from "./repository.helpers.ts";

type Files = Readonly<Record<string, string>>;

export interface Runner {
  readonly name: "vitest" | "jest";
  readonly command: string;
  readonly exports: string;
  readonly imports: (names: string) => string;
  readonly config: (options: string) => string;
}

export const runners: readonly Runner[] = [
  {
    name: "vitest",
    command: "npx vitest run",
    exports: "export default",
    imports: (names) => `import { ${names} } from "vitest";\n`,
    config: (options) => `export default { test: ${options} };\n`,
  },
  {
    name: "jest",
    command: "npx jest --runTestsByPath",
    exports: "module.exports =",
    imports: () => "",
    config: (options) => `module.exports = ${options};\n`,
  },
];

const installed = {
  vitest: dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))),
  jest: dirname(fileURLToPath(import.meta.resolve("jest/package.json"))),
};

export function describeRunners(suite: (runner: Runner) => void) {
  for (const runner of runners) {
    describe(runner.name, () => {
      suite(runner);
    });
  }
}

const invokeRunner = invoker(60_000);

export const heldtrueWithRunner = (cwd: string, ...args: string[]) => invokeRunner(cwd, process.execPath, cli, ...args);

export const passing = 'import { test } from "vitest";\ntest("fine", () => {});\n';

export const manifest = (...names: string[]) =>
  JSON.stringify({ devDependencies: Object.fromEntries(names.map((name) => [name, "*"])) });

export const evidence = (id: string, level: string, link: string) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, `test = "${link}"`);

export const counting = (outside: string) =>
  `const { appendFileSync, readFileSync } = process.getBuiltinModule("node:fs");
const count = (name) => {
  appendFileSync("${outside}/" + name, "x");
  return readFileSync("${outside}/" + name, "utf8").length;
};
const failsOn = (name, ...attempts) => () => {
  if (attempts.includes(count(name))) throw new Error("detail");
};
`;

export const rerun = ({ command }: Runner, file: string, directory?: string) =>
  `(fix: ${directory === undefined ? "run" : `cd ${directory} &&`} ${command} ${file})\n`;

export function install(directory: string, ...names: Runner["name"][]) {
  mkdirSync(join(directory, "node_modules"));
  for (const name of names) symlinkSync(installed[name], join(directory, "node_modules", name));
}

export function runnerRepository(name: Runner["name"], files: Files): string {
  const root = makeRepository({ "package.json": manifest(name), ...files });
  install(root, name);
  return root;
}
