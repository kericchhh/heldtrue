import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { checkRepository } from "../src/commands/check.ts";
import type { Producer } from "../src/evidence.ts";
import type { Problem } from "../src/shared/problem.ts";
import { explainRule } from "../src/commands/run.ts";
import { error, incomplete, linkedRepository, makeRepository, pass, verified } from "./repository.helpers.ts";

const problem: Problem = { status: "block", rule: "r", file: "Z.ts", line: 2, message: "m", fix: "f" };

test("mixed findings sort and group by level, counting distinct locations past the cutoff", async () => {
  const root = linkedRepository();
  const ties: Producer = (context) => {
    assert.equal(context.root, root);
    assert.deepEqual(context.rules, [
      {
        id: "r",
        line: 1,
        promise: "p",
        level: "warn",
        test: { file: "a.ts", fragment: "undo", line: 3 },
        prove: { file: "a.ts", line: 4 },
      },
    ]);
    return Promise.resolve<readonly Problem[]>([
      { ...problem, line: 10, rule: "b" },
      { ...problem, status: "warn" },
      problem,
      { ...problem, status: "warn", fix: "Z" },
      { ...problem, message: "Z" },
      { ...problem, status: "warn", rule: "Z" },
    ]);
  };
  const rows = Array.from({ length: 14 }, (_, i) => ({ ...problem, file: "a.ts", rule: `r${i}`, line: i + 1 }));
  const hidden: Problem = { ...problem, status: "warn", file: "b.ts", rule: "hidden" };
  const rest: Producer = () =>
    Promise.resolve<readonly Problem[]>([
      { ...problem, file: "z.ts" },
      hidden,
      ...rows.toReversed(),
      { ...problem },
      { ...hidden },
      { ...hidden, line: 3 },
      { ...problem, line: 4 },
    ]);
  const stdout =
    "r Z.ts:2 Z (fix: f)\nr Z.ts:2 m (fix: f) (+2 more)\nb Z.ts:10 m (fix: f)\n" +
    rows.map(({ rule, line }) => `${rule} a.ts:${line} m (fix: f)\n`).join("") +
    "warn Z Z.ts:2 m (fix: f)\nwarn r Z.ts:2 m (fix: Z)\nwarn r Z.ts:2 m (fix: f)\n... 2 more problems hidden\n";
  const outcome = await checkRepository(root, { test: ties, prove: rest });
  assert.deepEqual(outcome, { code: 1, stdout, stderr: "" });
});

test("a blocker sorting after twenty warnings displaces the last warning", async () => {
  const warnings = Array.from({ length: 20 }, (_, i): Problem => ({
    ...problem,
    status: "warn",
    file: "a.ts",
    rule: `w${i}`,
    line: i + 1,
  }));
  const produce: Producer = () => Promise.resolve([...warnings, { ...problem, file: "z.ts" }]);
  const stdout =
    "r z.ts:2 m (fix: f)\n" +
    warnings
      .slice(0, 19)
      .map(({ rule, line }) => `warn ${rule} a.ts:${line} m (fix: f)\n`)
      .join("") +
    "... 1 more problem hidden\n";
  assert.deepEqual(await checkRepository(linkedRepository(), { ...verified, test: produce }), {
    code: 1,
    stdout,
    stderr: "",
  });
});

test("warnings alone print escaped fields on one line and succeed", async () => {
  const warn: Producer = () =>
    Promise.resolve<readonly Problem[]>([
      {
        status: "warn",
        rule: "r\u001B",
        file: "a\u009B",
        line: 1,
        message: "m\u202E\r",
        fix: "f\n\u2028",
      },
    ]);
  assert.deepEqual(
    await checkRepository(linkedRepository(), { ...verified, test: warn }),
    pass("warn r\\u001b a\\u009b:1 m\\u202e\\u000d (fix: f\\u000a\\u2028)\n"),
  );
});

test("check awaits producers in order and keeps earlier findings on rejection", async () => {
  const events: string[] = [];
  const first: Producer = async () => {
    await Promise.resolve();
    events.push("finished");
    return [problem];
  };
  const reject: Producer = () => {
    events.push("rejected");
    return Promise.reject(new Error("broken\nproducer\u001B"));
  };
  const result = await checkRepository(linkedRepository(), { test: first, prove: reject });
  assert.deepEqual(events, ["finished", "rejected"]);
  const stdout =
    "r Z.ts:2 m (fix: f)\nr rules.toml:4 prove not checked (fix: verify it by hand; heldtrue cannot yet)\n";
  assert.deepEqual(result, { ...error("heldtrue: prove check failed: broken\\u000aproducer\\u001b"), stdout });
  const failures: [unknown, string][] = [
    ["offline", "offline"],
    [42, "producer failed"],
  ];
  for (const [cause, message] of failures) {
    const fail: Producer = async () => {
      await Promise.resolve();
      throw cause;
    };
    const outcome = await checkRepository(linkedRepository(), { ...verified, test: fail });
    assert.equal(outcome.code, 2);
    assert.equal(outcome.stderr, error(`heldtrue: test check failed: ${message}`).stderr);
  }
});

test("a broken link exits 2 and a blocker exits 1 whatever else is not checked", async () => {
  const root = makeRepository({
    "rules.toml":
      '[a]\npromise = "p"\ntest = "gone.ts"\n[r]\npromise = "p"\ntest = "a.ts"\n[r.boundary]\nfrom = "a.ts"\ncannot-import = ["b"]\n',
    "a.ts": "",
  });
  const block: Producer = ({ rules }) => {
    assert.deepEqual(
      rules.map(({ id }) => id),
      ["r"],
    );
    return Promise.resolve([problem]);
  };
  const rest =
    "r Z.ts:2 m (fix: f)\nr rules.toml:7 boundary not checked (fix: verify it by hand; heldtrue cannot yet)\n";
  assert.deepEqual(
    await checkRepository(root, { test: block }),
    incomplete('a rules.toml:3 test "gone.ts" does not exist (fix: create the file or correct the link)\n' + rest),
  );
  writeFileSync(join(root, "gone.ts"), "");
  const both: Producer = () => Promise.resolve([problem]);
  assert.deepEqual(await checkRepository(root, { test: both }), { ...pass(rest), code: 1 });
});

test("explain lists every problem of the rule and keeps the definition when a producer fails", async () => {
  const definition = "r\ndefined: rules.toml:1\npromise: p\nlevel: warn\ntest: a.ts#undo\nprove: a.ts\n";
  const problems = Array.from({ length: 25 }, (_, i) => ({ ...problem, line: i + 1 }));
  const many: Producer = () => Promise.resolve([...problems.toReversed(), problem]);
  const unproved = "problem: warn r rules.toml:4 prove not checked (fix: verify it by hand; heldtrue cannot yet)\n";
  const lines = problems.map(({ line }) => `problem: r Z.ts:${line} m (fix: f)\n`).join("");
  assert.deepEqual(
    await explainRule(linkedRepository(), "r", { ...verified, test: many }),
    pass(definition + "test status: broken\n" + lines),
  );
  const fail: Producer = () => Promise.reject(new Error("offline"));
  assert.deepEqual(await explainRule(linkedRepository(), "r", { test: fail }), {
    ...error("heldtrue: test check failed: offline"),
    stdout:
      definition +
      "test status: not checked\nproof status: not checked\n" +
      "problem: r rules.toml:3 test not checked (fix: verify it by hand; heldtrue cannot yet)\n" +
      unproved,
  });
});
