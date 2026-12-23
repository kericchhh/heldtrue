import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { branchFromMain, startRepository } from "./git.helpers.ts";
import { describeRunners, evidence, heldtrueWithRunner, runnerRepository } from "./linked-tests.helpers.ts";
import { blocked, heldtrue, incomplete, invoker, noRunner, pass } from "./repository.helpers.ts";
import { approval, edit } from "./since.helpers.ts";

type Entries = Readonly<Record<string, string>>;

const formats = {
  vitest: {
    header: "// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html",
    separator: " > ",
    hint: " > ",
    update: ["node_modules/vitest/vitest.mjs", "run", "--update"],
  },
  jest: {
    header: "// Jest Snapshot v1, https://jestjs.io/docs/snapshot-testing",
    separator: " ",
    hint: ": ",
    update: ["node_modules/jest/bin/jest.js", "--updateSnapshot"],
  },
};

const source = `describe("cart", () => {
  test("undo", () => {});
  test("redo", () => {});
});
test("adds", () => {});
test("adds 1", () => {});
test(name, () => {});
`;
const updateSnapshots = invoker(60_000);

describeRunners(({ name, imports }) => {
  const { header, separator, hint, update } = formats[name];
  const undo = ["cart", "undo"].join(separator);
  const redo = ["cart", "redo"].join(separator);
  const base: Entries = {
    [`${undo} 1`]: "a",
    [`${undo}${hint}total 1`]: "a",
    [`${redo} 1`]: "a",
    [`${redo}${hint}total 1`]: "a",
    "adds 1": "a",
    "adds 1 1": "a",
    "unknown 1": "a",
  };
  const render = (entries: Entries) =>
    [header, ...Object.entries(entries).map(([key, value]) => `exports[\`${key}\`] = \`${value}\`;`), ""].join("\n\n");
  const without = (...keys: string[]) =>
    Object.fromEntries(Object.entries(base).filter(([key]) => !keys.includes(key)));

  test("snapshot entries of other named tests are ignored and any other difference is reported", () => {
    const cases: Readonly<Record<string, readonly [fragment: string, after: Entries | undefined, isFlagged: boolean]>> =
      {
        "other-edited": ["#undo", { ...base, [`${redo} 1`]: "b", [`${redo}${hint}total 1`]: "b" }, false],
        "other-added": ["#undo", { ...base, [`${redo} 2`]: "b" }, false],
        "other-removed": ["#cart > undo", without(`${redo} 1`, `${redo}${hint}total 1`, "adds 1"), false],
        "shorter-name": ["#adds 1", { ...base, "adds 1": "b" }, false],
        "own-edited": ["#undo", { ...base, [`${undo} 1`]: "b" }, true],
        "own-hint": ["#cart > undo", { ...base, [`${undo}${hint}total 1`]: "b" }, true],
        "own-added": ["#undo", { ...base, [`${undo} 2`]: "b" }, true],
        "own-removed": ["#undo", without(`${undo} 1`), true],
        "longer-name": ["#adds 1", { ...base, "adds 1 1": "b" }, true],
        group: ["#cart", { ...base, [`${redo} 1`]: "b" }, true],
        unknown: ["#undo", { ...base, "unknown 1": "b" }, true],
        deleted: ["#undo", undefined, true],
        "whole-file": ["", { ...base, [`${redo} 1`]: "b" }, true],
        "whole-deleted": ["", undefined, true],
      };
    const entries = Object.entries(cases);
    for (const group of [entries.slice(0, 7), entries.slice(7)]) {
      const snapshot = (id: string) => `__snapshots__/${id}.test.js.snap`;
      const root = branchFromMain({
        "rules.toml": group.map(([id, [fragment]]) => evidence(id, "block", `${id}.test.js${fragment}`)).join(""),
        ...Object.fromEntries(
          group.flatMap(([id]) => [
            [`${id}.test.js`, source],
            [snapshot(id), render(base)],
          ]),
        ),
      });
      for (const [id, [, after]] of group) {
        if (after === undefined) rmSync(join(root, snapshot(id)));
        else writeFileSync(join(root, snapshot(id)), render(after).replaceAll("\n", "\r\n"));
      }
      const places = group.map(([id, [, , isFlagged]], index) => ({
        at: `${id} rules.toml:${4 * (index + 1)}`,
        file: `${id}.test.js`,
        isFlagged,
      }));
      const lines = places
        .filter(({ isFlagged }) => isFlagged)
        .map(({ at, file }) => approval(at, `snapshot of test "${file}" changed`));
      const unchecked = places.map(({ at, file }) => `${at} test "${file}" ${noRunner}`);
      assert.deepEqual(heldtrue(root, "check", "--since", "main"), blocked([...lines, ...unchecked].join("")));
    }
  });

  test("snapshots of tests that came or went along with them are ignored", () => {
    const removed = {
      "a.test.js": edit(source, '  test("redo", () => {});\n', ""),
      snapshot: without(`${redo} 1`, `${redo}${hint}total 1`),
    };
    const full = { "a.test.js": source, snapshot: base };
    for (const [before, after] of [
      [full, removed],
      [removed, full],
    ] as const) {
      const root = branchFromMain({
        "rules.toml": evidence("named", "block", "a.test.js#undo") + evidence("whole", "warn", "a.test.js"),
        "a.test.js": before["a.test.js"],
        "__snapshots__/a.test.js.snap": render(before.snapshot),
      });
      writeFileSync(join(root, "a.test.js"), after["a.test.js"]);
      writeFileSync(join(root, "__snapshots__/a.test.js.snap"), render(after.snapshot));
      assert.deepEqual(
        heldtrue(root, "check", "--since", "main"),
        incomplete(
          `named rules.toml:4 test "a.test.js" ${noRunner}whole rules.toml:8 test "a.test.js" ${noRunner}` +
            `warn ${approval("whole rules.toml:8", 'snapshot of test "a.test.js" changed')}` +
            `warn ${approval("whole rules.toml:8", 'test "a.test.js" changed')}`,
        ),
      );
    }
  });

  test("a first snapshot needs approval", () => {
    const root = branchFromMain({
      "rules.toml": evidence("named", "block", "a.test.js#undo") + evidence("whole", "block", "a.test.js"),
      "a.test.js": source,
    });
    mkdirSync(join(root, "__snapshots__"));
    writeFileSync(join(root, "__snapshots__/a.test.js.snap"), render(base));
    const at = ["named rules.toml:4", "whole rules.toml:8"];
    assert.deepEqual(
      heldtrue(root, "check", "--since", "main"),
      blocked(
        at.map((place) => approval(place, 'snapshot of test "a.test.js" changed')).join("") +
          at.map((place) => `${place} test "a.test.js" ${noRunner}`).join(""),
      ),
    );
  });

  test("a snapshot that may belong to the linked test needs approval, one of only other tests does not", () => {
    const joined = ["cart", "undo"].join(separator);
    const ambiguous = `${source}test("${joined}", () => {});\n`;
    const others = { [`${redo} 1`]: "a", "adds 1": "a" };
    const cases = [
      { id: "ambiguous", name: "undo", test: ambiguous, before: base, after: { ...base, [`${joined} 1`]: "b" } },
      { id: "unmatched", name: "missing", test: source, before: base, after: { ...base, [`${redo} 1`]: "b" } },
      { id: "first", name: "undo", test: source, before: undefined, after: others },
      { id: "last", name: "undo", test: source, before: others, after: undefined },
    ];
    const path = (id: string) => `__snapshots__/${id}.test.js.snap`;
    const root = branchFromMain({
      "rules.toml": cases.map(({ id, name: title }) => evidence(id, "block", `${id}.test.js#${title}`)).join(""),
      ...Object.fromEntries(cases.map(({ id, test: content }) => [`${id}.test.js`, content])),
      ...Object.fromEntries(
        cases.flatMap(({ id, before }) => (before === undefined ? [] : [[path(id), render(before)]])),
      ),
    });
    mkdirSync(join(root, "__snapshots__"), { recursive: true });
    for (const { id, after } of cases) {
      if (after === undefined) rmSync(join(root, path(id)));
      else writeFileSync(join(root, path(id)), render(after));
    }
    assert.deepEqual(
      heldtrue(root, "check", "--since", "main"),
      blocked(
        approval("ambiguous rules.toml:4", 'snapshot of test "ambiguous.test.js" changed') +
          approval("unmatched rules.toml:8", 'snapshot of test "unmatched.test.js" changed') +
          cases.map(({ id }, index) => `${id} rules.toml:${4 * (index + 1)} test "${id}.test.js" ${noRunner}`).join(""),
      ),
    );
  });

  test("snapshots the runner wrote and tests it runs are told apart", () => {
    const prices = (linked: number, other: number) => JSON.stringify({ linked, other });
    const matching = (price: string) =>
      `() => {\n  expect(prices.${price}).toMatchSnapshot();\n  expect(prices.${price}).toMatchSnapshot("again");\n}`;
    const suite = `${imports("describe, expect, test")}const { readFileSync } = process.getBuiltinModule("node:fs");
const prices = JSON.parse(readFileSync("prices.json", "utf8"));
describe("cart", () => {
  test("total", ${matching("linked")});
  test("refund", ${matching("other")});
});
test("keeps \`ticks\` and \\\\ slashes", ${matching("other")});
`;
    const root = runnerRepository(name, {
      ".gitignore": "node_modules\n",
      "rules.toml": evidence("linked", "block", "a.test.js#total") + evidence("whole", "warn", "a.test.js"),
      "prices.json": prices(1, 1),
      "a.test.js": suite,
    });
    const change = (content: string, linked: number, other: number) => {
      writeFileSync(join(root, "a.test.js"), content);
      writeFileSync(join(root, "prices.json"), prices(linked, other));
      const { code, stdout, stderr } = updateSnapshots(root, process.execPath, ...update);
      assert.equal(code, 0, stdout + stderr);
    };
    change(suite, 1, 1);
    startRepository(root);
    const check = () => heldtrueWithRunner(root, "check", "--since", "main");
    assert.deepEqual(check(), pass());

    const snapshotChanged = 'snapshot of test "a.test.js" changed';
    const whole = `warn ${approval("whole rules.toml:8", snapshotChanged)}`;
    const extended = edit(suite, '  test("refund"', `  test("extra", ${matching("other")});\n\n  test("refund"`);
    change(extended, 1, 2);
    const wholeTest = `warn ${approval("whole rules.toml:8", 'test "a.test.js" changed')}`;
    assert.deepEqual(check(), pass(whole + wholeTest));
    change(suite, 2, 1);
    assert.deepEqual(check(), blocked(approval("linked rules.toml:4", snapshotChanged) + whole));
  });
});
