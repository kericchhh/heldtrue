import assert from "node:assert/strict";
import { test } from "node:test";
import { evidence, heldtrueWithRunner, passing, vitestRepository } from "./linked-tests.helpers.ts";
import { incomplete } from "./repository.helpers.ts";

test("a test that did not run is never treated as tested and does not affect its neighbours", () => {
  const root = vitestRepository({
    "rules.toml":
      evidence("skipped", "warn", "state.test.ts#later") +
      evidence("planned", "warn", "state.test.ts#someday") +
      evidence("runtime", "block", "state.test.ts#group") +
      evidence("ran", "block", "state.test.ts#fine") +
      evidence("unloadable", "warn", "unloadable.test.ts") +
      evidence("unloadable-name", "block", "unloadable.test.ts#fine") +
      evidence("empty", "warn", "empty.test.ts") +
      evidence("excluded", "warn", "spec/extra.ts") +
      evidence("absent", "warn", "state.test.ts#group > gone") +
      evidence("mixed", "warn", "state.test.ts#mixed") +
      evidence("setup", "warn", "state.test.ts#setup") +
      evidence("teardown", "block", "state.test.ts#teardown") +
      evidence("inverted", "block", "state.test.ts#inverted") +
      evidence("hollow", "block", "hollow.test.ts") +
      evidence("hollow-group", "block", "hollow.test.ts#cart") +
      evidence("hollow-neighbour", "block", "hollow.test.ts#cart > fine") +
      evidence("half-loaded", "block", "half.test.ts#cart > undo") +
      evidence("types", "block", "types.test-d.ts"),
    "vitest.config.ts":
      'export default { test: { passWithNoTests: true, typecheck: { enabled: true, include: ["*.test-d.ts"] } } };\n',
    "state.test.ts": `import { afterAll, beforeAll, describe, test } from "vitest";
test("fine", () => {});
test.skip("later", () => {});
test.todo("someday");
describe("group", () => {
  test("conditional", (context) => { context.skip(); });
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
  test.fails("first", () => { throw new Error("detail"); });
  test("second", { fails: true }, () => { throw new Error("detail"); });
});
`,
    "hollow.test.ts": `import { describe, test } from "vitest";
describe("cart", () => {
  test("fine", () => {});
  describe("undo", () => {});
});
`,
    "half.test.ts": `${passing}import { describe } from "vitest";\ndescribe("cart", () => { throw new Error("detail"); });\n`,
    "types.test-d.ts": passing,
    "unloadable.test.ts": `import "./gone.ts";\n${passing}`,
    "empty.test.ts": 'import "vitest";\n',
    "spec/extra.ts": passing,
  });
  const skipped = (name: string, more = "") =>
    `test "state.test.ts" skipped "${name}"${more} (fix: remove the skip or link another test)\n`;
  const rerun = "(fix: run npx vitest run state.test.ts)\n";
  const errored = (file: string) =>
    `test "${file}" not checked: vitest reported an error (fix: run npx vitest run ${file})\n`;
  const unloadable = (file: string) => `test "${file}" did not load (fix: run npx vitest run ${file})\n`;
  const excluded = "was not run by vitest (fix: include it in the vitest config)\n";
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      'absent rules.toml:36 test "state.test.ts" has no test named "group > gone" ' +
        '(fix: link a test or describe name, or a path like "a > b")\n' +
        `skipped rules.toml:4 ${skipped("later")}` +
        `planned rules.toml:8 ${skipped("someday")}` +
        `runtime rules.toml:12 ${skipped("group > conditional")}` +
        `unloadable rules.toml:20 ${unloadable("unloadable.test.ts")}` +
        `unloadable-name rules.toml:24 ${unloadable("unloadable.test.ts")}` +
        'empty rules.toml:28 test "empty.test.ts" has no tests (fix: add one or link another file)\n' +
        `excluded rules.toml:32 test "spec/extra.ts" ${excluded}` +
        `mixed rules.toml:40 ${skipped("mixed > first", " and 1 more")}` +
        `setup rules.toml:44 ${errored("state.test.ts")}` +
        `teardown rules.toml:48 ${errored("state.test.ts")}` +
        'inverted rules.toml:52 test "state.test.ts" expects "inverted > first" and 1 more to fail ' +
        "(fix: link a test that passes when the promise holds)\n" +
        `hollow rules.toml:56 ${errored("hollow.test.ts")}` +
        `hollow-group rules.toml:60 ${errored("hollow.test.ts")}` +
        `half-loaded rules.toml:68 ${unloadable("half.test.ts")}` +
        `types rules.toml:72 test "types.test-d.ts" ${excluded}` +
        `warn mixed rules.toml:40 test "state.test.ts" failed "mixed > broken" ${rerun}`,
    ),
  );
});

test("an error the runner cannot place leaves only that call unchecked", () => {
  const root = vitestRepository({
    "rules.toml":
      evidence("stray", "warn", "packages/stray/stray.test.ts") +
      evidence("calm", "block", "packages/stray/calm.test.ts#fine") +
      evidence("config", "warn", "packages/config/a.test.ts") +
      evidence("hook", "warn", "packages/hook/a.test.ts") +
      evidence("excluded", "warn", "packages/excluded/spec/a.ts") +
      evidence("healthy", "block", "packages/healthy/a.test.ts"),
    ...Object.fromEntries(
      ["stray", "config", "hook", "excluded", "healthy"].map((name) => [`packages/${name}/package.json`, "{}"]),
    ),
    "packages/stray/stray.test.ts":
      'import { test } from "vitest";\ntest("fine", () => { void Promise.reject(new Error("detail")); });\n',
    "packages/stray/calm.test.ts": passing,
    "packages/stray/vitest.config.ts":
      "export default { test: { dangerouslyIgnoreUnhandledErrors: true, onUnhandledError: () => false } };\n",
    "packages/config/vitest.config.ts": 'throw new Error("detail");\n',
    "packages/config/a.test.ts": passing,
    "packages/hook/a.test.ts": `import { afterAll } from "vitest";\nafterAll(() => { throw new Error("detail"); });\n${passing}`,
    "packages/excluded/spec/a.ts": passing,
    "packages/healthy/a.test.ts": passing,
  });
  const unchecked = (directory: string, file: string) =>
    `test "${directory}/${file}" not checked: vitest reported an error ` +
    `(fix: cd ${directory} && npx vitest run ${file})\n`;
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      `stray rules.toml:4 ${unchecked("packages/stray", "stray.test.ts")}` +
        `calm rules.toml:8 ${unchecked("packages/stray", "calm.test.ts")}` +
        `config rules.toml:12 ${unchecked("packages/config", "a.test.ts")}` +
        `hook rules.toml:16 ${unchecked("packages/hook", "a.test.ts")}` +
        'excluded rules.toml:20 test "packages/excluded/spec/a.ts" was not run by vitest ' +
        "(fix: include it in the vitest config)\n",
    ),
  );
});
