import { mkdirSync, symlinkSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe } from "node:test";
import { fileURLToPath } from "node:url";
import { cli, invoker, makeRepository, rule } from "./repository.helpers.ts";

type Files = Readonly<Record<string, string>>;

type Install = "vitest" | "vitest-4" | "jest";

export interface Runner {
  readonly name: "vitest" | "jest";
  readonly installs: Install;
  readonly command: string;
  readonly exports: string;
  readonly imports: (names: string) => string;
  readonly config: (options: string) => string;
}

const vitest: Runner = {
  name: "vitest",
  installs: "vitest",
  command: "npx vitest run",
  exports: "export default",
  imports: (names) => `import { ${names} } from "vitest";\n`,
  config: (options) => `export default { test: ${options} };\n`,
};

const jest: Runner = {
  name: "jest",
  installs: "jest",
  command: "npx jest --runTestsByPath",
  exports: "module.exports =",
  imports: () => "",
  config: (options) => `module.exports = ${options};\n`,
};

export const runners: readonly Runner[] = [vitest, jest];
export const vitests: readonly Runner[] = [vitest, { ...vitest, installs: "vitest-4" }];

const installed = {
  vitest: dirname(fileURLToPath(import.meta.resolve("vitest/package.json"))),
  "vitest-4": dirname(fileURLToPath(import.meta.resolve("vitest-4/package.json"))),
  jest: dirname(fileURLToPath(import.meta.resolve("jest/package.json"))),
};
const packageOf = (installs: Install) => (installs === "jest" ? "jest" : "vitest");

export function describeRunners(suite: (runner: Runner) => void, covered: readonly Runner[] = [...vitests, jest]) {
  for (const runner of covered) {
    describe(runner.installs, () => {
      suite(runner);
    });
  }
}

const invokeRunner = invoker(60_000);

export const heldtrueWithRunner = (cwd: string, ...args: string[]) => invokeRunner(cwd, process.execPath, cli, ...args);

export const passing = 'import { test } from "vitest";\ntest("fine", () => {});\n';

export const manifest = (...names: string[]) =>
  JSON.stringify({ devDependencies: Object.fromEntries(names.map((name) => [name, "*"])) });

export const evidence = (id: string, level: string, link: string) => rule(id, level, `test = "${link}"`);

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

export const rerun = ({ command }: Pick<Runner, "command">, file: string, directory?: string) =>
  `(fix: ${directory === undefined ? "run" : `cd ${directory} &&`} ${command} ${file})\n`;

export function install(directory: string, ...installs: Install[]) {
  mkdirSync(join(directory, "node_modules"));
  for (const each of installs) symlinkSync(installed[each], join(directory, "node_modules", packageOf(each)));
}

export function runnerRepository(installs: Install, files: Files): string {
  const root = makeRepository({ "package.json": manifest(packageOf(installs)), ...files });
  install(root, installs);
  return root;
}
