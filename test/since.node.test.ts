import assert from "node:assert/strict";
import { test } from "node:test";
import { branchFromMain } from "./git.helpers.ts";
import { evidence, heldtrueWithRunner } from "./linked-tests.helpers.ts";
import { blocked, writeFiles } from "./repository.helpers.ts";
import { approval, edit } from "./since.helpers.ts";

const source = `import assert from "node:assert/strict";
import { beforeEach, describe, it, test } from "node:test";
const cart = [];
describe("history", () => {
  beforeEach(() => cart.push(1));
  it("undo", () => assert.ok(cart.length > 0));
  it("redo", () => assert.ok(cart.length > 1));
});
test("order", async (context) => {
  await context.test("paid", () => assert.equal(2, 2));
  await context.test("sent", () => assert.equal(3, 3));
});
`;
const repeated = edit(source, '"paid"', '"undo"');
const snapshot = "exports[`history > undo 1`] = `\n1\n`;\n\nexports[`order 1`] = `\n2\n`;\n";

test("changes to a linked node:test test, its subtests and its snapshot need approval, changes beside it do not", () => {
  const cases = [
    { id: "beside", name: "#undo", find: "cart.length > 1", replacement: "cart.length > 0" },
    { id: "beside-subtest", name: "#undo", find: "3, 3", replacement: "4, 4" },
    { id: "beside-snapshot", name: "#undo", find: "\n2\n", replacement: "\n3\n", isSnapshot: true },
    { id: "whole", name: "", find: "3, 3", replacement: "4, 4", changed: "test" },
    { id: "edited", name: "#undo", find: "cart.length > 0", replacement: "true", changed: "test" },
    { id: "hook", name: "#undo", find: "cart.push(1)", replacement: "cart.push(2)", changed: "test" },
    { id: "subtest", name: "#order > paid", find: "2, 2", replacement: "4, 4", changed: "test" },
    { id: "same-title", name: "#undo", find: "2, 2", replacement: "4, 4", changed: "test", base: repeated },
    { id: "new-title", name: "#undo", find: '"sent"', replacement: '"undo"', changed: "test" },
    {
      id: "snapshot",
      name: "#undo",
      find: "\n1\n",
      replacement: "\n4\n",
      changed: "snapshot of test",
      isSnapshot: true,
    },
    {
      id: "whole-snapshot",
      name: "",
      find: "\n2\n",
      replacement: "\n3\n",
      changed: "snapshot of test",
      isSnapshot: true,
    },
  ].map((item) => ({ base: source, isSnapshot: false, ...item, file: `${item.id}.test.js` }));
  const root = branchFromMain({
    "rules.toml": cases.map(({ id, name, file }) => evidence(id, "block", file + name)).join(""),
    ...Object.fromEntries(
      cases.flatMap(({ file, base }) => [
        [file, base],
        [`${file}.snapshot`, snapshot],
      ]),
    ),
  });
  writeFiles(
    root,
    Object.fromEntries(
      cases.map(({ file, base, isSnapshot, find, replacement }) => [
        isSnapshot ? `${file}.snapshot` : file,
        edit(isSnapshot ? snapshot : base, find, replacement),
      ]),
    ),
  );
  const approvals = cases.flatMap(({ id, file, changed }, index) =>
    changed === undefined ? [] : [approval(`${id} rules.toml:${4 * (index + 1)}`, `${changed} "${file}" changed`)],
  );
  assert.deepEqual(heldtrueWithRunner(root, "check", "--since", "main"), blocked(approvals.join("")));
});
