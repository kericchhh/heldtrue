import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  counting,
  describeRunners,
  evidence,
  heldtrueWithRunner,
  manifest,
  rerun,
  runnerRepository,
} from "./linked-tests.helpers.ts";
import { blocked, incomplete, pass, toml } from "./repository.helpers.ts";

const log = (depth: string, name: string) =>
  toml(`process.getBuiltinModule("node:fs").appendFileSync("${depth}/log", "${name}\\n");`);

const differences = {
  vitest: {
    ordering: '{ globalSetup: "./setup.js", fileParallelism: false, sequence: { shuffle: true } }',
    project: (name: string) => `{ test: { name: "${name}", setupFiles: "./${name}.js" } }`,
    writing:
      '{ reporters: ["json"], outputFile: "report.json", projects: [{ test: { name: "only" } }], ' +
      'experimental: { fsModuleCache: true, fsModuleCachePath: "modules" } }',
    noting:
      'async ({ annotate }) => { await annotate("note", { path: "reporter.cjs" }); expect("a").toMatchSnapshot(); }',
    storing:
      '{ projects: [{ test: { name: "usual", include: ["usual.test.js"], experimental: { viteModuleRunner: false } } }, ' +
      '{ test: { name: "own", include: ["own.test.js"], snapshotEnvironment: "./storage.ts" } }] }',
    storage: `import { VitestSnapshotEnvironment } from "vitest/runtime";
class Storage extends VitestSnapshotEnvironment {
  resolvePath = (file: string) => Promise.resolve(file.replace("test.js", "stored"));
}
export default new Storage();
`,
  },
  jest: {
    ordering: '{ globalSetup: "./setup.js", randomize: true }',
    project: (name: string) => `{ displayName: "${name}", setupFiles: ["./${name}.js"] }`,
    writing: '{ collectCoverage: true, cacheDirectory: "<rootDir>/.cache", reporters: ["<rootDir>/reporter.cjs"] }',
    noting: '() => { expect("a").toMatchSnapshot(); }',
    storing:
      '{ projects: [{ displayName: "usual", testMatch: ["**/usual.test.js"] }, ' +
      '{ displayName: "own", testMatch: ["**/own.test.js"], snapshotResolver: "./storage.ts" }] }',
    storage: `exports.resolveSnapshotPath = (file) => file.replace("test.js", "stored");
exports.resolveTestPath = (file) => file.replace("stored", "test.js");
exports.testPathForConsistencyCheck = "a.test.js";
`,
  },
};

describeRunners((runner) => {
  const { name, installs, imports, exports, config } = runner;
  const { ordering, project, writing, noting, storing, storage } = differences[name];

  test("a link covers exactly the tests it names and a failure follows the rule level", () => {
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("file", "block", "src/cart.test.js") +
        evidence("title", "block", "src/cart.test.js#undo") +
        evidence("group", "warn", "src/cart.test.js#history") +
        evidence("path", "block", "src/cart.test.js#cart > undo") +
        evidence("deep-path", "block", "src/cart.test.js#cart > totals > undo") +
        evidence("outer", "block", "src/cart.test.js#cart") +
        evidence("inner", "block", "src/cart.test.js#totals") +
        evidence("symbols", "block", "src/cart.test.js#costs $5 (net)") +
        evidence("partial", "warn", "src/cart.test.js#totals > undo") +
        evidence("code", "warn", "src/cart.test.js#expect") +
        evidence("inner-path", "block", "src/cart.test.js#cart > totals") +
        evidence("each", "block", "src/cart.test.js#adds 1") +
        evidence("escaped", "block", "src/cart.test.js#don't stop") +
        evidence("template", "block", "src/cart.test.js#keeps 2 items") +
        evidence("joined", "warn", "src/cart.test.js#cart undo"),
      [`${name}.config.js`]: config("{ bail: 1 }"),
      "src/cart.test.js": `${imports("describe, expect, test")}describe("cart", () => {
  test("undo", () => { console.log("noise"); console.error("noise"); setInterval(() => {}, 1000); });
  test("costs $5 (net)", () => {});
  describe("totals", () => {
    test("undo", () => {});
  });
});
describe("history", () => {
  test("undo", () => { expect(1).toBe(2); });
  test("redo", () => { throw new Error("detail"); });
});
test("undo all", () => { throw new Error("detail"); });
test.each([1])("adds %i", () => {});
test('don\\'t stop', () => {});
test(\`keeps \${1 + 1} items\`, () => {});
`,
    });
    const failed = 'test "src/cart.test.js" failed "history > undo"';
    const fix = rerun(runner, "src/cart.test.js");
    const unknown = '(fix: link a test or describe name, or a path like "a > b")\n';
    const expected = incomplete(
      `partial rules.toml:36 test "src/cart.test.js" has no test named "totals > undo" ${unknown}` +
        `code rules.toml:40 test "src/cart.test.js" has no test named "expect" ${unknown}` +
        `joined rules.toml:60 test "src/cart.test.js" has no test named "cart undo" ${unknown}` +
        `file rules.toml:4 ${failed} and 2 more ${fix}` +
        `title rules.toml:8 ${failed} ${fix}` +
        `warn group rules.toml:12 ${failed} and 1 more ${fix}`,
    );
    assert.deepEqual(heldtrueWithRunner(root, "check"), expected);
    assert.deepEqual(heldtrueWithRunner(root, "check"), expected);
  });

  test("each package runs its linked files in two equal calls and explain runs only its own rule", () => {
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("whole", "warn", "packages/a/cart.test.js") +
        evidence("named", "warn", "packages/a/cart.test.js#undo") +
        evidence("other", "block", "packages/a/api.test.js") +
        evidence("second", "warn", "packages/b/src/b.test.js"),
      "packages/a/package.json": "{}",
      [`packages/a/${name}.config.js`]: config(ordering),
      "packages/a/setup.js": `${log("../../..", "call a")}${exports} () => {};\n`,
      "packages/a/cart.test.js": `${imports("expect, test")}${log("../../..", "cart")}test("undo", () => { expect(1).toBe(2); });\n`,
      "packages/a/api.test.js": `${imports("test")}${counting("../../..")}test.each([1, 2, 3, 4, 5, 6, 7, 8])("fine %i", (id) => {
  appendFileSync("../../../log", "api " + id + "\\n");
});
`,
      "packages/a/old/cart.test.js": log("../../..", "unlinked"),
      "packages/b/package.json": manifest(name),
      "packages/b/src/b.test.js": `${imports("test")}${counting("../../..")}test("b", failsOn("b", 2));\n`,
    });
    const takeLog = () => {
      const lines = readFileSync(join(root, "../log"), "utf8").trimEnd().split("\n");
      rmSync(join(root, "../log"));
      const first = lines.slice(0, lines.length / 2);
      assert.deepEqual(lines, [...first, ...first]);
      return first.toSorted();
    };
    const failed = (id: string, line: number) =>
      `warn ${id} rules.toml:${line} test "packages/a/cart.test.js" failed "undo" ` +
      rerun(runner, "cart.test.js", "packages/a");
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      pass(
        failed("whole", 4) +
          failed("named", 8) +
          'warn second rules.toml:16 test "packages/b/src/b.test.js" flaky "b" ' +
          rerun(runner, "src/b.test.js", "packages/b"),
      ),
    );
    assert.deepEqual(takeLog(), [...Array.from({ length: 8 }, (_, index) => `api ${index + 1}`), "call a", "cart"]);
    assert.deepEqual(
      heldtrueWithRunner(root, "explain", "named"),
      pass(
        "named\ndefined: rules.toml:5\npromise: p\nlevel: warn\ntest: packages/a/cart.test.js#undo\n" +
          `test status: broken\nproblem: ${failed("named", 8)}`,
      ),
    );
    assert.deepEqual(takeLog(), ["call a", "cart"]);
  });

  test("a file run by several projects gives the same result whichever project finishes first", () => {
    const sides = (slow: string) => `${imports("beforeAll, expect, test")}beforeAll(async () => {
  if (globalThis.side === "${slow}") await new Promise((resolve) => setTimeout(resolve, 500));
});
test("one", () => { expect(globalThis.side).toBe("b"); });
test("two", () => { expect(globalThis.side).toBe("a"); });
test("both", () => { expect(1).toBe(2); });
`;
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("slow-a", "block", "slow-a.test.js") +
        evidence("slow-b", "block", "slow-b.test.js") +
        evidence("shared", "block", "slow-a.test.js#both"),
      [`${name}.config.js`]: config(`{ projects: [${project("b")}, ${project("a")}] }`),
      "a.js": 'globalThis.side = "a";\n',
      "b.js": 'globalThis.side = "b";\n',
      "slow-a.test.js": sides("a"),
      "slow-b.test.js": sides("b"),
    });
    const failed = (file: string, names: string) => `test "${file}" failed ${names} ${rerun(runner, file)}`;
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      blocked(
        `slow-a rules.toml:4 ${failed("slow-a.test.js", '"one" and 2 more')}` +
          `slow-b rules.toml:8 ${failed("slow-b.test.js", '"one" and 2 more')}` +
          `shared rules.toml:12 ${failed("slow-a.test.js", '"both"')}`,
      ),
    );
  });

  test("a missing snapshot fails and the project files stay untouched", () => {
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("stored", "block", "snapshot.test.js#stored") + evidence("inline", "block", "snapshot.test.js#inline"),
      [`${name}.config.js`]: config(writing),
      "reporter.cjs":
        'module.exports = class { onRunComplete() { require("node:fs").writeFileSync("report.json", ""); } };\n',
      "snapshot.test.js": `${imports("expect, test")}test("stored", ${noting});
test("inline", () => { expect("a").toMatchInlineSnapshot(); });
`,
    });
    const contents = () =>
      readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && !entry.parentPath.includes("node_modules"))
        .map((entry) => join(entry.parentPath, entry.name))
        .toSorted()
        .map((path) => [path, readFileSync(path, "utf8")]);
    const before = contents();
    const fix = rerun(runner, "snapshot.test.js");
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      blocked(
        `stored rules.toml:4 test "snapshot.test.js" failed "stored" ${fix}` +
          `inline rules.toml:8 test "snapshot.test.js" failed "inline" ${fix}`,
      ),
    );
    assert.deepEqual(contents(), before);
  });

  test("an outdated snapshot file is compared but left exactly as it was", () => {
    const outdated =
      "// Jest Snapshot v1, https://jestjs.io/docs/snapshot-testing\r\n\r\n" +
      "exports[`old 1`] = `2`;\r\nexports[`fine 1`] = `1`;\r\n";
    const compared = `${imports("expect, test")}test("fine", () => { expect(1).toMatchSnapshot(); });
test("changed", () => { expect(1).toMatchSnapshot(); });
`;
    const stored = ["__snapshots__/usual.test.js.snap", "own.stored"];
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("usual", "block", "usual.test.js#fine") +
        evidence("own", "block", "own.test.js#fine") +
        evidence("changed", "warn", "own.test.js#changed"),
      [`${name}.config.js`]: config(storing),
      "storage.ts": storage,
      "usual.test.js": compared,
      "own.test.js": compared,
      ...Object.fromEntries(stored.map((file) => [file, outdated])),
    });
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      pass(`warn changed rules.toml:12 test "own.test.js" failed "changed" ${rerun(runner, "own.test.js")}`),
    );
    for (const file of stored) assert.equal(readFileSync(join(root, file), "utf8"), outdated);
  });
});
