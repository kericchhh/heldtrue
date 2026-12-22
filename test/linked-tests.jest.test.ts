import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test } from "node:test";
import { counting, evidence, heldtrueWithRunner, manifest, runnerRepository } from "./linked-tests.helpers.ts";
import { blocked, incomplete } from "./repository.helpers.ts";

const jestRunner = createRequire(createRequire(import.meta.url).resolve("jest")).resolve("jest-runner");

test("jest loads ES modules only for packages whose test script allows them and TypeScript through the project's transform", () => {
  const module = 'import { version } from "node:process";\ntest("fine", () => { expect(version).toMatch("v"); });\n';
  const allowing = '{ "type": "module", "scripts": { "test": "NODE_OPTIONS=--experimental-vm-modules jest" } }';
  const root = runnerRepository("jest", {
    "rules.toml":
      evidence("module", "block", "packages/module/a.test.js") +
      evidence("plain", "warn", "packages/plain/a.test.js") +
      evidence("typed", "block", "packages/typed/a.test.ts") +
      evidence("shared-module", "block", "shared/module/a.test.js") +
      evidence("shared-plain", "warn", "shared/plain/a.test.js"),
    "shared/jest.config.js": "module.exports = {};\n",
    "shared/module/package.json": allowing,
    "shared/module/a.test.js": module,
    "shared/plain/package.json": '{ "type": "module" }',
    "shared/plain/a.test.js": module,
    "packages/module/package.json": allowing,
    "packages/module/a.test.js": module,
    "packages/plain/package.json": '{ "type": "module", "scripts": { "test": "jest" } }',
    "packages/plain/a.test.js": module,
    "packages/typed/package.json": manifest("jest"),
    "packages/typed/jest.config.ts":
      'import type { Config } from "jest";\n' +
      'const config: Config = { transform: { "\\\\.ts$": "<rootDir>/strip.cjs" } };\nexport default config;\n',
    "packages/typed/strip.cjs":
      'exports.process = (code) => ({ code: require("node:module").stripTypeScriptTypes(code) });\n',
    "packages/typed/a.test.ts": 'const count: number = 1;\ntest("fine", () => { expect(count).toBe(1); });\n',
  });
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      'plain rules.toml:8 test "packages/plain/a.test.js" did not load ' +
        "(fix: cd packages/plain && npx jest --runTestsByPath a.test.js)\n" +
        'shared-plain rules.toml:20 test "shared/plain/a.test.js" did not load ' +
        "(fix: cd shared && npx jest --runTestsByPath plain/a.test.js)\n",
    ),
  );
});

test("a late rejection jest itself never reports is not checked", () => {
  const reject = `const later = (turns, run) => setTimeout(() => (turns > 1 ? later(turns - 1, run) : run()), 0);
const reject = () => later(3, () => void Promise.reject(new Error("detail")));
`;
  const bodies = { owned: 'test("fine", reject);\n', hooked: 'afterAll(reject);\ntest("fine", () => {});\n' };
  const names = Object.keys(bodies);
  const root = runnerRepository("jest", {
    "rules.toml": names.map((name) => evidence(name, "block", `packages/${name}/a.test.js`)).join(""),
    ...Object.fromEntries(names.map((name) => [`packages/${name}/package.json`, "{}"])),
    ...Object.fromEntries(
      names.map((name) => [
        `packages/${name}/jest.config.js`,
        "module.exports = { waitForUnhandledRejections: true };\n",
      ]),
    ),
    ...Object.fromEntries(Object.entries(bodies).map(([name, body]) => [`packages/${name}/a.test.js`, reject + body])),
  });
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      names
        .map(
          (name, index) =>
            `${name} rules.toml:${4 * (index + 1)} test "packages/${name}/a.test.js" not checked: ` +
            `jest reported an error (fix: cd packages/${name} && npx jest --runTestsByPath a.test.js)\n`,
        )
        .join(""),
    ),
  );
});

test("a jest run that passes its tests but ends abnormally is not checked", () => {
  const endings = {
    late: 'setTimeout(() => { throw new Error("detail"); }, 0);',
    stopped: "process.exit(0);",
    unexplained: "process.exitCode = 3;",
  };
  const directories = Object.keys(endings).map((name) => `packages/${name}`);
  const root = runnerRepository("jest", {
    "rules.toml": Object.keys(endings)
      .map((name) => evidence(name, "block", `packages/${name}/a.test.js`))
      .join(""),
    ...Object.fromEntries(directories.map((directory) => [`${directory}/package.json`, "{}"])),
    ...Object.fromEntries(
      Object.entries(endings).map(([name, ending]) => [
        `packages/${name}/a.test.js`,
        `test("fine", () => { ${ending} });\n`,
      ]),
    ),
  });
  const line = (name: string, at: number) =>
    `${name} rules.toml:${at} test "packages/${name}/a.test.js" not checked: jest reported an error ` +
    `(fix: cd packages/${name} && npx jest --runTestsByPath a.test.js)\n`;
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(line("late", 4) + line("stopped", 8) + line("unexplained", 12)),
  );
});

test("only the jest projects with a runner or testRunner of their own are reported as custom", () => {
  const root = runnerRepository("jest", {
    "rules.toml":
      evidence("default", "block", "a.test.js") +
      evidence("unloadable", "block", "unloadable.test.js") +
      evidence("custom", "block", "custom/a.test.js") +
      evidence("wrapped", "block", "wrapped/a.test.js"),
    "jest.config.js":
      'module.exports = { projects: [{ displayName: "default", testPathIgnorePatterns: ["custom", "wrapped"] }, ' +
      '{ displayName: "custom", testMatch: ["**/custom/*.test.js"], testRunner: "./runner.js" }, ' +
      '{ displayName: "wrapped", testMatch: ["**/wrapped/*.test.js"], runner: "./wrapper.js" }] };\n',
    "runner.js":
      "module.exports = (...call) => " +
      'Object.entries(require.cache).find(([path]) => path.endsWith("jest-circus/build/runner.js"))[1].exports.default(...call);\n',
    "wrapper.js": `module.exports = class extends require("${jestRunner}").default {};\n`,
    "a.test.js": 'test("fine", () => {});\n',
    "unloadable.test.js": 'require("./gone.js");\n',
    "wrapped/a.test.js": 'test("fine", () => {});\n',
    "custom/a.test.js": 'test("fine", () => {});\n',
  });
  const custom = "uses a custom jest runner (fix: use the default runner and testRunner)\n";
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      'unloadable rules.toml:8 test "unloadable.test.js" did not load ' +
        "(fix: run npx jest --runTestsByPath unloadable.test.js)\n" +
        `custom rules.toml:12 test "custom/a.test.js" ${custom}` +
        `wrapped rules.toml:16 test "wrapped/a.test.js" ${custom}`,
    ),
  );
});

test("a late error is seen even after another file failed to load", () => {
  const root = runnerRepository("jest", {
    "rules.toml": evidence("unloadable", "block", "unloadable.test.js") + evidence("late", "block", "late.test.js"),
    "unloadable.test.js": `require("./gone.js");\n${'test("fine", () => {});\n'.repeat(20)}`,
    "late.test.js": 'test("fine", () => { setTimeout(() => { throw new Error("detail"); }, 300); });\n',
  });
  const unchecked = (file: string) =>
    `test "${file}" not checked: jest reported an error (fix: run npx jest --runTestsByPath ${file})\n`;
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      `unloadable rules.toml:4 ${unchecked("unloadable.test.js")}late rules.toml:8 ${unchecked("late.test.js")}`,
    ),
  );
});

test("a late rejection that a retry of the whole group hides is flaky", () => {
  const root = runnerRepository("jest", {
    "rules.toml": evidence("late", "block", "late.test.js"),
    "late.test.js": `${counting("..")}
describe("cart", () => {
  jest.retryTimes(1, { entireDescribe: true });
  describe("undo", () => {
    test("rejects", () => {
      if (count("late") % 2 === 1) setTimeout(() => void Promise.reject(new Error("detail")), 10);
    });
    test("waits", () => new Promise((resolve) => setTimeout(resolve, 200)));
  });
});
`,
  });
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    blocked(
      'late rules.toml:4 test "late.test.js" flaky "cart > undo > rejects" ' +
        "(fix: run npx jest --runTestsByPath late.test.js)\n",
    ),
  );
});
