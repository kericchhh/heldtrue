import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { devNull } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { boundary } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, writeRules } from "./git.helpers.ts";
import { blocked, heldtrue, incomplete, noRunner, pass, proofNotChecked } from "./repository.helpers.ts";
import {
  approval,
  edit,
  onTerminal,
  rejected,
  review,
  reviewWhile,
  reworded,
  rule,
  terminal,
} from "./since.helpers.ts";

const check = (root: string, ...args: string[]) => heldtrue(root, "check", "--since", "main", ...args);
const folders = { "ui/view.ts": "", "db/client.ts": "", "api/server.ts": "" };
const kept = boundary("kept", "block", "ui", "db");

function assertScreen(screen: string, total: number, ...changes: (readonly string[])[]) {
  const parts = stripVTControlCharacters(screen).split(/(?=\b\d+ of \d+\b)/u);
  for (const [index, texts] of changes.entries()) {
    const position = `${index + 1} of ${total}`;
    const shown = parts.filter((part) => part.startsWith(position)).join("");
    for (const text of [position, ...texts]) assert.ok(shown.includes(text), `${position} lacks ${text}:\n${screen}`);
  }
}

test("the user decides each open change once, after seeing its reason and its diff", terminal, () => {
  const snapshot = "__snapshots__/a.test.ts.snap";
  const snapped = rule("snapped", "block", 'test = "a.test.ts"');
  const proof = rule("proof", "warn", 'prove = "proof.lean"');
  const root = branchFromMain({
    ...folders,
    ".gitattributes": "*.snap -diff\n",
    "rules.toml": kept + snapped + proof,
    "a.test.ts": "steady\n",
    "proof.lean": "one\n",
  });
  const file = join(root, "approvals.toml");
  writeRules(root, reworded(kept), snapped, proof);
  mkdirSync(join(root, "__snapshots__"));
  writeFileSync(join(root, snapshot), "brand new\u001B[8m\n");
  writeFileSync(join(root, "proof.lean"), "two\n");
  const reason = 'they said "yes"\nand left\u001B[8m';
  assert.equal(heldtrue(root, "request", "kept", "--since", "main", "--reason", reason).code, 0);

  const wording = ["kept", "block", "promise changed", '-promise = "p"', '+promise = "q"'];
  const image = ["snapped", "block", 'snapshot of test "a.test.ts" changed', "+brand new"];
  const proven = ["proof", "warn", 'proof "proof.lean" changed', "-one", "+two"];
  const first = review(root, "", "a", "yes", "approved", "approve");
  assertScreen(first.screen, 3, [...wording, String.raw`they said "yes"\u000aand left\u001b[8m`], image);
  assert.ok(!first.screen.includes("\u001B[8m"));
  const second = review(root, "reject", "skip");
  assertScreen(second.screen, 2, image, proven);
  const decided = readFileSync(file, "utf8");
  for (const part of ["kept", "approved", "snapped", "rejected"]) assert.ok(decided.includes(part), part);
  const third = review(root, "skip", "reject");
  assertScreen(third.screen, 2, [...image, "rejected this before"], proven);
  assert.deepEqual([first.code, second.code, third.code], [0, 0, 0]);

  const outcome = blocked(
    rejected("snapped rules.toml:8", 'snapshot of test "a.test.ts" changed') +
      `snapped rules.toml:8 test "a.test.ts" ${noRunner}` +
      `warn ${rejected("proof rules.toml:12", 'proof "proof.lean" changed')}` +
      `warn proof rules.toml:12 ${proofNotChecked}`,
  );
  assert.deepEqual(check(root), outcome);
  assert.deepEqual(check(root, "--require-approval"), outcome);
  const settled = readFileSync(file, "utf8");
  const refused = heldtrue(root, "request", "snapped", "--since", "main", "--reason", "please");
  assert.deepEqual({ ...refused, stderr: "" }, incomplete(""));
  assert.match(refused.stderr, /^heldtrue: [^\n]*rejected[^\n]*\n$/u);
  assert.equal(readFileSync(file, "utf8"), settled);

  rmSync(join(root, snapshot));
  writeFileSync(join(root, "proof.lean"), "one\n");
  const nothing = review(root);
  assert.equal(nothing.code, 0);
  assert.match(nothing.screen, /nothing to review/iu);
  assert.ok(!readFileSync(file, "utf8").includes("snapped"));
  writeRules(root, kept, snapped, proof);
  assert.equal(review(root).code, 0);
  assert.ok(!existsSync(file));
});

test("review refuses to run unless both its input and its output are a terminal", terminal, () => {
  const root = branchFromMain({ ...folders, "rules.toml": kept, answers: "approve\n" });
  writeRules(root, reworded(kept));
  const piped = heldtrue(root, "review", "--since", "main");
  assert.deepEqual({ ...piped, stderr: "" }, incomplete(""));
  assert.match(piped.stderr, /^heldtrue: [^\n]*terminal[^\n]*\n$/u);
  for (const redirect of ["< answers", "> output"]) {
    const { code, screen } = onTerminal(root, `review --since main ${redirect}`);
    assert.deepEqual({ code, screen }, { code: 2, screen: piped.stderr });
  }
  const file = join(root, "approvals.toml");
  assert.ok(!existsSync(file));
  writeFileSync(file, "[[approval]]\n");
  const { code, screen } = review(root, "approve");
  assert.equal(code, 2);
  assert.match(screen, /^[^\n]*approvals\.toml[^\n]*\n$/u);
  assert.equal(readFileSync(file, "utf8"), "[[approval]]\n");
});

test("the user can take back a rejection, and until then the rule cannot be requested", terminal, async () => {
  const root = branchFromMain({ ...folders, "rules.toml": kept });
  writeRules(root, reworded(kept).replace("block", "warn"));
  const [level, wording] = ["level changed from block to warn", "promise changed"] as const;
  const lock = () => {
    chmodSync(root, 0o555);
  };
  const failed = await reviewWhile(root, lock, "reject");
  chmodSync(root, 0o755);
  assert.equal(failed.code, 2);
  assert.match(failed.screen, /approvals\.toml cannot be written/u);
  assert.equal(review(root, "reject").code, 0);
  const halfOpen = blocked(approval("kept rules.toml:1", wording) + rejected("kept rules.toml:1", level));
  assert.deepEqual(check(root), halfOpen);
  assert.equal(heldtrue(root, "request", "kept", "--since", "main", "--reason", "please").code, 2);
  assert.deepEqual(check(root), halfOpen);
  const { screen } = review(root, "approve", "approve");
  assertScreen(screen, 2, [wording], [level, "rejected this before"]);
  assert.deepEqual(check(root), pass());
});

test("an approval of a new link covers the test behind it but not other tests", terminal, () => {
  const file = "b.test.ts";
  const link = `test = "${file}#undo"`;
  const linked = rule("linked", "block", 'test = "a.test.ts"');
  const swapped = rule("swapped", "block", 'test = "a.test.ts"');
  const source = 'test("undo", () => { expect(1); });\ntest("redo", () => { expect(2); });\n';
  const snapshot = (value: string) => `// Vitest Snapshot v1\n\nexports[\`undo 1\`] = \`${value}\`;\n`;
  const root = branchFromMain({
    "rules.toml": linked + swapped,
    "a.test.ts": 'test("old", () => {});\n',
    "proof.lean": "one\n",
    [file]: source,
    [`__snapshots__/${file}.snap`]: snapshot("a"),
  });
  const write = (path: string, text: string) => {
    writeFileSync(join(root, path), text);
  };
  writeRules(
    root,
    rule("linked", "block", link),
    rule("swapped", "block", 'prove = "proof.lean"'),
    rule("added", "block", link),
  );
  const { code, screen } = review(root, "approve", "approve", "approve");
  assert.equal(code, 0);
  const shown = [file, '+test("undo"', "+exports[`undo 1`]"];
  assertScreen(
    screen,
    3,
    ["test link changed", '-test("old"', ...shown],
    ["test link removed", "+one"],
    ["block rule added", ...shown],
  );
  const unproven = `warn swapped rules.toml:8 ${proofNotChecked}`;
  const missing = ["linked rules.toml:4", "added rules.toml:12"].map((at) => `${at} test "${file}" ${noRunner}`);
  const settled = incomplete(missing.join("") + unproven);
  assert.deepEqual(check(root), settled);

  write(file, `${edit(source, "expect(2)", "expect(3)")}test("more", () => {});\n`);
  assert.deepEqual(check(root), settled);
  const reopened = blocked(
    approval("linked rules.toml:1", "test link changed") +
      approval("added rules.toml:9", "block rule added") +
      missing.join("") +
      unproven,
  );
  write(file, edit(source, "expect(1)", ""));
  assert.deepEqual(check(root), reopened);
  write(file, source);
  write(`__snapshots__/${file}.snap`, snapshot("b"));
  assert.deepEqual(check(root), reopened);
  write(`__snapshots__/${file}.snap`, snapshot("a"));
  write("proof.lean", "two\n");
  assert.deepEqual(
    check(root),
    blocked(approval("swapped rules.toml:5", "test link removed") + missing.join("") + unproven),
  );
});

test("a moved rules file is shown against the one it replaces", terminal, (context) => {
  const root = branchFromMain({ "old/rules.toml": kept, "old/ui/view.ts": "", "old/db/client.ts": "" });
  const moved = join(root, "new");
  renameSync(join(root, "old"), moved);
  writeRules(moved, reworded(kept));
  const settings = join(root, ".git/user-settings");
  writeFileSync(settings, "[core]\n\tautocrlf = true\n");
  process.env.GIT_CONFIG_GLOBAL = settings;
  context.after(() => {
    process.env.GIT_CONFIG_GLOBAL = devNull;
  });
  const { screen } = review(moved, "approve", "approve");
  assertScreen(
    screen,
    2,
    ["boundary changed", "old/rules.toml"],
    ["promise changed", '-promise = "p"', '+promise = "q"'],
  );
  assert.deepEqual(check(moved), pass());
});

test("an approval of a rule change ends with the next edit and never covers another change", terminal, () => {
  const narrowed = (...targets: string[]) => boundary("narrowed", "block", "ui", ...targets);
  const added = boundary("added", "block", "ui", "db");
  const root = branchFromMain({
    ...folders,
    "rules.toml": kept + narrowed("db", "api") + boundary("gone", "block", "ui", "db"),
  });
  writeRules(root, reworded(kept, "o"), narrowed("db", "api"));
  commitAll(root);
  git(root, "branch", "earlier");
  const approved = [reworded(kept), narrowed("db"), added];
  writeRules(root, ...approved);
  assert.equal(review(root, "approve", "approve", "approve", "approve").code, 0);
  commitAll(root);
  assert.deepEqual(check(root), pass());
  assert.deepEqual(check(root, "--require-approval"), pass());
  assert.deepEqual(
    heldtrue(root, "check", "--since", "earlier"),
    blocked(approval("kept rules.toml:1", "promise changed", "earlier")),
  );
  const moved = [boundary("extra", "warn", "ui", "db"), ...approved];
  writeRules(root, ...moved.map((text) => text.replaceAll("\n", "\r\n")));
  assert.deepEqual(check(root), pass());

  writeRules(root, reworded(kept, "r"), narrowed("api"), reworded(added));
  assert.deepEqual(
    check(root),
    blocked(
      approval("kept rules.toml:1", "promise changed") +
        approval("narrowed rules.toml:5", "boundary changed") +
        approval("added rules.toml:9", "block rule added"),
    ),
  );
  writeRules(root, kept.replace("block", "warn"), narrowed("db"), added);
  assert.deepEqual(check(root), blocked(approval("kept rules.toml:1", "level changed from block to warn")));

  writeRules(root, ...approved);
  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "work");
  git(root, "switch", "--quiet", "--create", "next");
  assert.deepEqual(check(root, "--require-approval"), pass());
});

test("an approval of a linked test outlives edits to other tests but not to its own", terminal, () => {
  const file = "a.test.ts";
  const snapshot = `__snapshots__/${file}.snap`;
  const source = 'test("undo", () => { expect(1); });\ntest("redo", () => { expect(2); });\n';
  const entry = (name: string, value: string) => `exports[\`${name} 1\`] = \`${value}\`;\n\n`;
  const header = "// Vitest Snapshot v1, https://vitest.dev/guide/snapshot.html\n\n";
  const images = header + entry("redo", "a") + entry("undo", "a");
  const root = branchFromMain({
    "rules.toml": rule("undo", "block", `test = "${file}#undo"`) + rule("whole", "block", `test = "${file}"`),
    [file]: source,
    [snapshot]: images,
  });
  const write = (tests: string, snap: string) => {
    writeFileSync(join(root, file), tests);
    writeFileSync(join(root, snapshot), snap);
  };
  const [undo, whole] = ["undo rules.toml:4", "whole rules.toml:8"];
  const unchecked = `${undo} test "${file}" ${noRunner}${whole} test "${file}" ${noRunner}`;
  const [edited, redrawn] = [`test "${file}" changed`, `snapshot of test "${file}" changed`];
  const wholeOpen = blocked(approval(whole, redrawn) + approval(whole, edited) + unchecked);

  const changed = edit(source, "expect(1)", "expect(3)");
  const changedImages = edit(images, entry("undo", "a"), entry("undo", "b"));
  write(changed, changedImages);
  assert.equal(review(root, "approve", "approve").code, 0);
  assert.deepEqual(check(root), wholeOpen);

  const others = `${edit(changed, "expect(2)", "expect(4)")}test("more", () => {});\n`.replaceAll("\n", "\r\n");
  const otherImages = `${edit(changedImages, entry("redo", "a"), entry("redo", "b"))}${entry("more", "a")}`;
  write(others, otherImages.replaceAll("\n", "\r\n"));
  assert.deepEqual(check(root), wholeOpen);
  assert.equal(review(root, "approve", "approve").code, 0);
  assert.deepEqual(check(root), incomplete(unchecked));

  write(edit(others, "expect(4)", "expect(5)"), otherImages);
  assert.deepEqual(check(root), blocked(approval(whole, edited) + unchecked));
  write(edit(others, "expect(3)", "expect(5)"), edit(otherImages, entry("undo", "b"), entry("undo", "c")));
  assert.deepEqual(
    check(root),
    blocked(
      approval(undo, redrawn) + approval(undo, edited) + approval(whole, redrawn) + approval(whole, edited) + unchecked,
    ),
  );
});
