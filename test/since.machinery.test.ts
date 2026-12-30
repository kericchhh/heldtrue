import assert from "node:assert/strict";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { branchFromMain, commitAll, git, mergeIntoMain, startRepository, writeRules } from "./git.helpers.ts";
import {
  describeRunners,
  evidence,
  heldtrueWithRunner,
  manifest,
  runnerRepository,
  runners,
} from "./linked-tests.helpers.ts";
import { blocked, error, pass, rule, writeFiles } from "./repository.helpers.ts";
import { approval, request } from "./since.helpers.ts";

const check = (root: string, ...args: string[]) => heldtrueWithRunner(root, "check", "--since", "main", ...args);
const dependsOn = (at: string, link: string, ...files: string[]) =>
  `warn ${at} test "${link}" depends on changed ${files.map((file) => `"${file}"`).join(", ")} ` +
  "(fix: check that it still tests the promise)\n";
const nodeTest = (...lines: string[]) => ['import { test } from "node:test";', ...lines, ""].join("\n");

test("a changed helper warns once per rule that reaches it, and product code or an unrelated helper never does", () => {
  const files = {
    "test/cart.test.js": nodeTest(
      'import { total } from "../src/cart.js";',
      'import { filled } from "./helpers/filled.js";',
      'test("undo", () => total(filled));',
      'test("redo", () => total(filled));',
    ),
    "test/helpers/filled.js":
      'import { total } from "../../src/cart.js";\nexport { filled } from "./items.js";\nexport const all = total;\n',
    "test/helpers/items.js":
      'import data from "../data/items.json" with { type: "json" };\nexport const filled = data;\n',
    "test/data/items.json": "[1]\n",
    "test/helpers/unrelated.js": "export const other = 1;\n",
    "src/cart.js": 'import { rate } from "./rate.js";\nexport const total = (items) => items.length * rate;\n',
    "src/rate.js": "export const rate = 1;\n",
    "src/latest/contest.js": "export const latest = 1;\n",
    "src/latest/contest.test.js": nodeTest(
      'import { latest } from "./contest.js";',
      'import { now } from "../test-utils.js";',
      'import { clock } from "../__mocks__/clock.js";',
      'import { server } from "../mockServer.js";',
      'test("latest", () => latest + now + clock + server);',
    ),
    "src/test-utils.js": "export const now = 1;\n",
    "src/__mocks__/clock.js": "export const clock = 1;\n",
    "src/mockServer.js": "export const server = 1;\n",
  };
  const root = branchFromMain({
    "test/my äpp/rules.toml":
      evidence("undo", "block", "test/cart.test.js#undo") +
      evidence("redo", "warn", "test/cart.test.js#redo") +
      evidence("beside", "block", "src/latest/contest.test.js"),
    ...Object.fromEntries(Object.entries(files).map(([path, text]) => [`test/my äpp/${path}`, text])),
  });
  const app = join(root, "test/my äpp");
  writeFiles(app, {
    "src/cart.js": files["src/cart.js"].replace("items.length", "2"),
    "src/rate.js": "export const rate = 2;\n",
    "src/latest/contest.js": "export const latest = 2;\n",
    "test/helpers/unrelated.js": "export const other = 2;\n",
    "test/helpers/filled.js": files["test/helpers/filled.js"].replaceAll("\n", "\r\n"),
  });
  assert.deepEqual(check(app), pass());

  writeFiles(app, {
    "test/helpers/items.js": "export const filled = [];\n",
    "src/test-utils.js": "export const now = 2;\n",
    "src/__mocks__/clock.js": "export const clock = 2;\n",
    "src/mockServer.js": "export const server = 2;\n",
  });
  const beside = dependsOn(
    "beside rules.toml:12",
    "src/latest/contest.test.js",
    "src/__mocks__/clock.js",
    "src/mockServer.js",
    "src/test-utils.js",
  );
  const faked = pass(
    dependsOn("undo rules.toml:4", "test/cart.test.js", "test/helpers/items.js") +
      dependsOn("redo rules.toml:8", "test/cart.test.js", "test/helpers/items.js") +
      beside,
  );
  assert.deepEqual(check(app), faked);
  assert.deepEqual(check(app, "--require-approval"), faked);
  assert.deepEqual(request(app, "undo", "why"), error('heldtrue: rule "undo" has nothing to approve'));

  writeFiles(app, { "test/helpers/items.js": files["test/helpers/items.js"], "test/data/items.json": "[]\n" });
  commitAll(root);
  assert.deepEqual(
    check(app),
    pass(
      dependsOn("undo rules.toml:4", "test/cart.test.js", "test/data/items.json") +
        dependsOn("redo rules.toml:8", "test/cart.test.js", "test/data/items.json") +
        beside,
    ),
  );
});

test("a file already reported as protected or as the linked test, and a rule new on the branch, get no warning", () => {
  const source = nodeTest(
    'import { one } from "./helpers/one.js";',
    'import { two } from "./helpers/two.js";',
    "export const both = () => one + two;",
    'test("undo", () => both());',
  );
  const linked = evidence("linked", "block", "test/cart.test.js");
  const guarded = rule("guarded", "block", 'unchanged = ["test/helpers/one.js"]');
  const root = branchFromMain({
    "rules.toml": linked + guarded,
    "test/cart.test.js": source,
    "test/helpers/one.js": 'export { both } from "../cart.test.js";\nexport const one = 1;\n',
    "test/helpers/two.js": "export const two = 1;\n",
  });
  writeRules(root, linked, guarded, evidence("added", "warn", "test/cart.test.js"));
  writeFiles(root, {
    "test/cart.test.js": source.replace("one + two", "3"),
    "test/helpers/one.js": 'export { both } from "../cart.test.js";\nexport const one = 2;\n',
  });
  const approvals =
    approval("linked rules.toml:4", 'test "test/cart.test.js" changed') +
    approval("guarded rules.toml:8", 'file "test/helpers/one.js" changed');
  assert.deepEqual(check(root), blocked(approvals));

  writeFiles(root, { "test/helpers/two.js": "export const two = 2;\n" });
  assert.deepEqual(
    check(root),
    blocked(approvals + dependsOn("linked rules.toml:4", "test/cart.test.js", "test/helpers/two.js")),
  );
});

test("a failure while looking for changed helpers is noted and the check goes on", () => {
  const root = branchFromMain({
    ".gitattributes": "*.bin filter=broken\n",
    "data.bin": "1",
    "rules.toml": evidence("undo", "block", "cart.test.js"),
    "cart.test.js": nodeTest('test("undo", () => {});'),
  });
  git(root, "config", "filter.broken.clean", "false");
  git(root, "config", "filter.broken.required", "true");
  writeFiles(root, { "data.bin": "22" });
  const { code, stdout, stderr } = check(root);
  assert.match(stdout, /^changed test helpers could not be checked: git failed: .+\n$/u);
  assert.deepEqual({ code, stderr }, { code: 0, stderr: "" });
});

describeRunners(({ name, imports }) => {
  test("a changed setup file, a helper it loads and an edited, removed or added config each warn", () => {
    const config = `${name}.config.js`;
    const { settings, load } = {
      vitest: {
        settings:
          'import { defineConfig } from "vitest/config";\n' +
          'export default defineConfig({ test: { setupFiles: "./prepare.js" } });\n',
        load: 'import "./test/globals.js";\n',
      },
      jest: {
        settings: 'module.exports = { setupFilesAfterEnv: ["<rootDir>/prepare.js"] };\n',
        load: 'require("./test/globals.js");\n',
      },
    }[name];
    const files = {
      "prepare.js": `${load}globalThis.limit = 1;\n`,
      "test/globals.js": "globalThis.size = 1;\n",
      [config]: settings,
    };
    const root = runnerRepository(name, {
      ".gitignore": "node_modules\n",
      "rules.toml": evidence("undo", "block", "test/cart.test.js"),
      "test/cart.test.js": `${imports("expect, test")}test("undo", () => expect(1).toBe(1));\n`,
      "unrelated.js": "",
      ...files,
    });
    startRepository(root);
    writeFiles(root, { "unrelated.js": "globalThis.limit = 2;\n" });
    assert.deepEqual(check(root), pass());

    const warning = (...changed: string[]) => pass(dependsOn("undo rules.toml:4", "test/cart.test.js", ...changed));
    writeFiles(root, { "prepare.js": `${load}globalThis.limit = 2;\n` });
    assert.deepEqual(check(root), warning("prepare.js"));

    writeFiles(root, { ...files, "test/globals.js": "globalThis.size = 2;\n" });
    assert.deepEqual(check(root), warning("test/globals.js"));

    writeFiles(root, { ...files, [config]: `${settings}globalThis.unused = 1;\n` });
    assert.deepEqual(check(root), warning(config));

    rmSync(join(root, config));
    assert.deepEqual(check(root), warning(config));

    commitAll(root);
    mergeIntoMain(root);
    writeFiles(root, files);
    assert.deepEqual(check(root), warning(config));
  });
}, runners);

test("jest settings in package.json count as its config, and other package.json edits do not", () => {
  const packageJson = (version: string, jest: object) =>
    JSON.stringify({ version, devDependencies: { jest: "*" }, jest });
  const settings = { setupFiles: ["./prepare.js"] };
  const root = runnerRepository("jest", {
    ".gitignore": "node_modules\n",
    "package.json": packageJson("1.0.0", settings),
    "rules.toml": evidence("undo", "block", "cart.test.js"),
    "cart.test.js": 'test("undo", () => {});\n',
    "prepare.js": "",
  });
  startRepository(root);
  writeFileSync(join(root, "package.json"), packageJson("1.0.1", settings));
  assert.deepEqual(check(root), pass());

  writeFiles(root, {
    "package.json": packageJson("1.0.1", { ...settings, testTimeout: 9000 }),
    "prepare.js": "globalThis.limit = 2;\n",
  });
  assert.deepEqual(check(root), pass(dependsOn("undo rules.toml:4", "cart.test.js", "package.json", "prepare.js")));
});

test("a helper imported through a tsconfig path warns and product code imported the same way does not", () => {
  const root = runnerRepository("vitest", {
    ".gitignore": "node_modules\n",
    "package.json": manifest("vitest"),
    "rules.toml": evidence("undo", "block", "test/cart.test.ts"),
    "tsconfig.json": JSON.stringify({
      compilerOptions: { module: "ESNext", moduleResolution: "bundler", paths: { "@/*": ["./*"] } },
    }),
    "vitest.config.js": 'export default { resolve: { alias: { "@": import.meta.dirname } } };\n',
    "test/cart.test.ts": `import { test } from "vitest";
import { total } from "@/src/cart";
import { filled } from "@/test/helpers/filled";
test("undo", () => { total(filled); });
`,
    "test/helpers/filled.ts": "export const filled = [1];\n",
    "src/cart.ts": "export const total = (items: number[]) => items.length;\n",
  });
  startRepository(root);
  writeFiles(root, { "src/cart.ts": "export const total = (items: number[]) => items.length + 1;\n" });
  assert.deepEqual(check(root), pass());

  writeFiles(root, { "test/helpers/filled.ts": "export const filled = [];\n" });
  assert.deepEqual(check(root), pass(dependsOn("undo rules.toml:4", "test/cart.test.ts", "test/helpers/filled.ts")));
});
