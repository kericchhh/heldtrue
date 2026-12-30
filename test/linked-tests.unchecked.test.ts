import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  counting,
  describeRunners,
  evidence,
  heldtrueWithRunner,
  rerun,
  runnerRepository,
} from "./linked-tests.helpers.ts";
import { incomplete } from "./repository.helpers.ts";

const differences = {
  vitest: {
    options: '{ passWithNoTests: true, typecheck: { enabled: true, include: ["*.test-d.js"] } }',
    ignored: "types.test-d.js",
    missing: 'import "./gone.js";',
    conditional: 'test("conditional", (context) => { context.skip(); });',
    inverted: `test.fails("first", () => { throw new Error("detail"); });
  test("second", { fails: true }, () => { throw new Error("detail"); });`,
    quiet: "{ dangerouslyIgnoreUnhandledErrors: true, onUnhandledError: () => false }",
    teardown: '{ globalSetup: "./down.js" }',
    down: 'export function teardown() { throw new Error("detail"); }\n',
  },
  jest: {
    options: '{ passWithNoTests: true, testPathIgnorePatterns: ["ignored"] }',
    ignored: "ignored.test.js",
    missing: 'require("./gone.js");',
    conditional: 'test.skip("conditional", () => {});',
    inverted: `test.failing("first", () => { throw new Error("detail"); });
  test.failing.each([1])("second", () => { throw new Error("detail"); });`,
    quiet: "{ passWithNoTests: true }",
    teardown: '{ globalTeardown: "./down.js" }',
    down: 'module.exports = () => { throw new Error("detail"); };\n',
  },
};

describeRunners((runner) => {
  const { name, installs, imports, config } = runner;
  const { options, ignored, missing, conditional, inverted, quiet, teardown, down } = differences[name];
  const fine = `${imports("test")}test("fine", () => {});\n`;
  const excluded = `was not run by ${name} (fix: include it in the ${name} config)\n`;

  test("a test that did not run is never treated as tested and does not affect its neighbours", () => {
    const held = 'describe.skip("cart", () => { beforeAll(() => {}); });\n';
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("skipped", "warn", "state.test.js#later") +
        evidence("planned", "warn", "state.test.js#someday") +
        evidence("runtime", "block", "state.test.js#group") +
        evidence("ran", "block", "state.test.js#fine") +
        evidence("unloadable", "warn", "unloadable.test.js") +
        evidence("unloadable-name", "block", "unloadable.test.js#fine") +
        evidence("empty", "warn", "empty.test.js") +
        evidence("excluded", "warn", "spec/extra.js") +
        evidence("absent", "warn", "state.test.js#group > gone") +
        evidence("mixed", "warn", "state.test.js#mixed") +
        evidence("setup", "warn", "state.test.js#setup") +
        evidence("teardown", "block", "state.test.js#teardown") +
        evidence("inverted", "block", "state.test.js#inverted") +
        evidence("hollow", "block", "hollow.test.js") +
        evidence("hollow-group", "block", "hollow.test.js#cart") +
        evidence("hollow-neighbour", "block", "hollow.test.js#cart > fine") +
        evidence("half-loaded", "block", "half.test.js#cart > undo") +
        evidence("ignored", "block", ignored) +
        evidence("held", "block", "held.test.js") +
        evidence("held-group", "block", "held.test.js#cart") +
        evidence("held-neighbour", "block", "held.test.js#fine") +
        evidence("held-only", "block", "held-only.test.js"),
      [`${name}.config.js`]: config(options),
      "state.test.js": `${imports("afterAll, beforeAll, describe, test")}
test("fine", () => {});
test.skip("later", () => {});
test.todo("someday");
describe("group", () => {
  ${conditional}
});
describe("mixed", () => {
  test("broken", () => { throw new Error("detail"); });
  test.skip("first", () => {});
  test.skip("second", () => {});
});
describe("setup", () => {
  beforeAll(() => { throw new Error("detail"); });
  test("prepared", () => {});
});
describe("teardown", () => {
  afterAll(() => { throw new Error("detail"); });
  test("cleaned", () => {});
});
describe("inverted", () => {
  ${inverted}
});
`,
      "hollow.test.js": `${imports("describe, test")}describe("cart", () => {
  test("fine", () => {});
  describe("undo", () => {});
});
`,
      "held.test.js": `${imports("beforeAll, describe, test")}test("fine", () => {});\n${held}`,
      "held-only.test.js": `${imports("beforeAll, describe")}${held}`,
      "half.test.js": `${imports("describe, test")}test("fine", () => {});
describe("cart", () => { throw new Error("detail"); });
`,
      [ignored]: fine,
      "unloadable.test.js": `${missing}\n${fine}`,
      "empty.test.js": imports("test"),
      "spec/extra.js": fine,
    });
    const skipped = (title: string, more = "") =>
      `test "state.test.js" skipped "${title}"${more} (fix: remove the skip or link another test)\n`;
    const errored = `test "state.test.js" not checked: ${name} reported an error ${rerun(runner, "state.test.js")}`;
    const heldGroup = (file: string) => `test "${file}" skipped "cart" (fix: remove the skip or link another test)\n`;
    const hollow = 'test "hollow.test.js" has an empty group "cart > undo" (fix: add a test to it)\n';
    const unloadable = (file: string) => `test "${file}" did not load ${rerun(runner, file)}`;
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      incomplete(
        'absent rules.toml:36 test "state.test.js" has no test named "group > gone" ' +
          '(fix: link a test or describe name, or a path like "a > b")\n' +
          `skipped rules.toml:4 ${skipped("later")}` +
          `planned rules.toml:8 ${skipped("someday")}` +
          `runtime rules.toml:12 ${skipped("group > conditional")}` +
          `unloadable rules.toml:20 ${unloadable("unloadable.test.js")}` +
          `unloadable-name rules.toml:24 ${unloadable("unloadable.test.js")}` +
          'empty rules.toml:28 test "empty.test.js" has no tests (fix: add one or link another file)\n' +
          `excluded rules.toml:32 test "spec/extra.js" ${excluded}` +
          `mixed rules.toml:40 ${skipped("mixed > first", " and 1 more")}` +
          `setup rules.toml:44 ${errored}` +
          `teardown rules.toml:48 ${errored}` +
          'inverted rules.toml:52 test "state.test.js" expects "inverted > first" and 1 more to fail ' +
          "(fix: link a test that passes when the promise holds)\n" +
          `hollow rules.toml:56 ${hollow}` +
          `hollow-group rules.toml:60 ${hollow}` +
          `half-loaded rules.toml:68 ${unloadable("half.test.js")}` +
          `ignored rules.toml:72 test "${ignored}" ${excluded}` +
          `held rules.toml:76 ${heldGroup("held.test.js")}` +
          `held-group rules.toml:80 ${heldGroup("held.test.js")}` +
          `held-only rules.toml:88 ${heldGroup("held-only.test.js")}` +
          `warn mixed rules.toml:40 test "state.test.js" failed "mixed > broken" ${rerun(runner, "state.test.js")}`,
      ),
    );
  });

  test("an error the runner cannot place leaves only that call unchecked", () => {
    const packages = ["stray", "config", "hook", "excluded", "healthy", "teardown"];
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("stray", "warn", "packages/stray/stray.test.js") +
        evidence("calm", "block", "packages/stray/calm.test.js#fine") +
        evidence("config", "warn", "packages/config/a.test.js") +
        evidence("hook", "warn", "packages/hook/a.test.js") +
        evidence("excluded", "warn", "packages/excluded/spec/a.js") +
        evidence("healthy", "block", "packages/healthy/a.test.js") +
        evidence("teardown", "block", "packages/teardown/a.test.js"),
      ...Object.fromEntries(packages.map((directory) => [`packages/${directory}/package.json`, "{}"])),
      "packages/stray/stray.test.js": `${imports("test")}${counting("../../..")}count("runs");
test("fine", () => { void Promise.reject(new Error("detail")); });\n`,
      "packages/stray/calm.test.js": fine,
      [`packages/stray/${name}.config.js`]: config(quiet),
      [`packages/config/${name}.config.js`]: 'throw new Error("detail");\n',
      "packages/config/a.test.js": fine,
      "packages/hook/a.test.js": `${imports("afterAll, test")}afterAll(() => { throw new Error("detail"); });
test("fine", () => {});
`,
      "packages/excluded/spec/a.js": fine,
      "packages/healthy/a.test.js": fine,
      [`packages/teardown/${name}.config.js`]: config(teardown),
      "packages/teardown/down.js": down,
      "packages/teardown/a.test.js": fine,
    });
    const unchecked = (directory: string, file: string) =>
      `test "${directory}/${file}" not checked: ${name} reported an error ${rerun(runner, file, directory)}`;
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      incomplete(
        `stray rules.toml:4 ${unchecked("packages/stray", "stray.test.js")}` +
          `calm rules.toml:8 ${unchecked("packages/stray", "calm.test.js")}` +
          `config rules.toml:12 ${unchecked("packages/config", "a.test.js")}` +
          `hook rules.toml:16 ${unchecked("packages/hook", "a.test.js")}` +
          `excluded rules.toml:20 test "packages/excluded/spec/a.js" ${excluded}` +
          `teardown rules.toml:28 ${unchecked("packages/teardown", "a.test.js")}`,
      ),
    );
    assert.equal(readFileSync(join(root, "../runs"), "utf8"), "x");
  });
});
