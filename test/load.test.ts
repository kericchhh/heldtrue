import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { describeLoadFailure, loadRules } from "../src/load.ts";
import { makeRepository } from "./repository.helpers.ts";
import { toml } from "./rules.helpers.ts";

test("the documented example loads from a real repository", () => {
  const root = makeRepository({
    "rules.toml": `[undo-restores-state]
promise = "Undo always restores the previous state"
test    = "src/history.test.ts#undo"
prove   = "src/history.ts#undo"      # optional
`,
    "src/history.test.ts": 'test("undo", () => {});\n',
    "src/history.ts": "export function undo() {}\n",
  });
  assert.deepEqual(loadRules(root), {
    ok: true,
    value: [
      {
        id: "undo-restores-state",
        line: 1,
        promise: "Undo always restores the previous state",
        level: "warn",
        test: { file: "src/history.test.ts", fragment: "undo", line: 3 },
        prove: { file: "src/history.ts", fragment: "undo", line: 4 },
      },
    ],
  });
});

test("a typo or a missing link becomes one located line and exit code 2", () => {
  for (const [line, message] of [
    ['tset = "a.ts"', 'unknown key "tset", did you mean "test"?'],
    ['test = "gone.ts"', 'test "gone.ts" does not exist'],
  ] as const) {
    const result = loadRules(makeRepository({ "rules.toml": toml("[r]", line, 'promise = "p"') }));
    if (result.ok) assert.fail(`expected an error for ${line}`);
    assert.deepEqual(describeLoadFailure(result.error), { code: 2, stdout: "", stderr: `rules.toml:2: ${message}\n` });
  }
});

test("an absent or unreadable rules.toml is an error, never an exception", () => {
  const empty = makeRepository({});
  for (const [root, message] of [
    [empty, "rules.toml does not exist"],
    [join(empty, "gone"), "rules.toml does not exist"],
    [makeRepository({ "rules.toml/a": "" }), "rules.toml cannot be read"],
  ] as const) {
    assert.deepEqual(loadRules(root), { ok: false, error: { line: 1, message } });
  }
});
