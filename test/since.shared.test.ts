import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { boundary } from "./boundary.helpers.ts";
import { branchFromMain, writeRules } from "./git.helpers.ts";
import { evidence } from "./linked-tests.helpers.ts";
import { blocked, incomplete, noRunner, pass, proofNotChecked, rule } from "./repository.helpers.ts";
import { approval, checkSinceMain, edit, rejected, request, review, reworded, terminal } from "./since.helpers.ts";

const file = "cart.test.ts";
const body = "() => {\n  expect(start).toBe(1);\n}";
const undo = `test("undo", ${body});\n`;
const redo = `test("redo", ${body});\n`;
const source = `const start = 1;\n${undo}${redo}`;
const rules =
  evidence("undo", "block", `${file}#undo`) +
  rule("frozen", "block", `unchanged = ["${file}"]`) +
  evidence("redo", "warn", `${file}#redo`) +
  rule("proof", "warn", 'prove = "proof.lean"');
const undoOpen = ["undo rules.toml:4", `test "${file}" changed`] as const;
const frozenOpen = ["frozen rules.toml:8", `file "${file}" changed`] as const;
const redoOpen = ["redo rules.toml:12", `test "${file}" changed`] as const;
const unchecked = ["undo rules.toml:4", "redo rules.toml:12"].map((at) => `${at} test "${file}" ${noRunner}`).join("");
const unproven = `warn proof rules.toml:16 ${proofNotChecked}`;

function sharedRepository() {
  const root = branchFromMain({ "rules.toml": rules, [file]: source, "proof.lean": "one\n" });
  const write = (path: string, text: string) => {
    writeFileSync(join(root, path), text);
  };
  return { root, write };
}

function readQuestions(screen: string): readonly string[] {
  return stripVTControlCharacters(screen)
    .split(/^(?=\d+ of \d+$)/mu)
    .slice(1);
}

const count = (text: string, part: string) => text.split(part).length - 1;

test("one edit that affects several rules is asked once and recorded for each rule", terminal, () => {
  const { root, write } = sharedRepository();
  const moved = edit(source, "start = 1", "start = 2");
  write(file, moved);
  write("proof.lean", "two\n");
  assert.equal(request(root, "redo", "new start").code, 0);

  const first = review(root, "reject", "approve");
  const [shared = "", proof = "", ...others] = readQuestions(first.screen);
  assert.deepEqual([first.code, others], [0, []], first.screen);
  const listed = [undoOpen, frozenOpen, redoOpen].flat();
  for (const part of ["1 of 2", ...listed, "new start"]) assert.ok(shared.includes(part), `${part}:\n${shared}`);
  assert.equal(count(first.screen, "+const start = 2;"), 1, first.screen);
  for (const part of ["2 of 2", "proof rules.toml:16", "-one", "+two"]) assert.ok(proof.includes(part), part);
  assert.deepEqual(
    checkSinceMain(root),
    blocked(rejected(...undoOpen) + rejected(...frozenOpen) + unchecked + `warn ${rejected(...redoOpen)}` + unproven),
  );

  const second = review(root, "approve");
  assert.equal(readQuestions(second.screen).length, 1, second.screen);
  assert.ok(second.screen.includes("rejected this before"), second.screen);
  assert.equal(count(readFileSync(join(root, "approvals.toml"), "utf8"), "[[approval]]"), 4);
  assert.deepEqual(checkSinceMain(root), incomplete(unchecked + unproven));

  write(file, edit(moved, undo, undo.replace("toBe(1)", "toBe(2)")));
  assert.deepEqual(
    checkSinceMain(root),
    blocked(approval(...undoOpen) + approval(...frozenOpen) + unchecked + unproven),
  );
});

test("different edits in one file stay separate questions even when their lines are equal", terminal, () => {
  const { root, write } = sharedRepository();
  write(file, source.replaceAll("toBe(1)", "toBe(2)"));
  const { code, screen } = review(root, "approve", "skip", "reject");
  const questions = readQuestions(screen);
  assert.deepEqual([code, questions.length], [0, 3], screen);
  for (const [index, [at]] of [undoOpen, frozenOpen, redoOpen].entries())
    assert.ok(questions[index]?.includes(at) === true, `${at}:\n${screen}`);
  assert.deepEqual(
    checkSinceMain(root),
    blocked(approval(...frozenOpen) + unchecked + `warn ${rejected(...redoOpen)}` + unproven),
  );
});

test("each changed rule is asked separately and shows only its own part of rules.toml", terminal, () => {
  const folders = { "ui/view.ts": "", "db/client.ts": "", "api/server.ts": "" };
  const named = (id: string, promise: string, ...targets: string[]) =>
    reworded(boundary(id, "block", "ui", ...targets), promise);
  const root = branchFromMain({
    ...folders,
    "rules.toml":
      named("gone", "gone promise", "db") +
      named("worded", "old words", "db") +
      named("narrowed", "kept", "db", "api") +
      named("hashed", '""kept\n# strict""', "db"),
  });
  writeRules(
    root,
    named("worded", "new words", "db"),
    named("narrowed", "kept", "api"),
    named("hashed", '""kept\n# loose""', "db"),
    named("added", "added promise", "db"),
  );
  const { code, screen } = review(root, "approve", "approve", "approve", "approve", "approve");
  const changed = [
    ['-promise = "gone promise"'],
    ['-promise = "old words"', '+promise = "new words"'],
    [
      '-boundary = { from = "ui", cannot-import = ["db","api"] }',
      '+boundary = { from = "ui", cannot-import = ["api"] }',
    ],
    ['-# strict"""', '+# loose"""'],
    ['+promise = "added promise"'],
  ];
  const questions = readQuestions(screen);
  assert.deepEqual([code, questions.length], [0, changed.length], screen);
  for (const [index, question] of questions.entries())
    for (const [owner, lines] of changed.entries())
      for (const line of lines) assert.equal(count(question, line), owner === index ? 1 : 0, `${line}:\n${question}`);
  assert.deepEqual(checkSinceMain(root), pass());
});
