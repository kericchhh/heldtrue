import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { boundary, imports } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, writeRules } from "./git.helpers.ts";
import {
  blocked,
  cli,
  error,
  heldtrue,
  incomplete,
  invoke,
  noRunner,
  pass,
  proofNotChecked,
  toml,
} from "./repository.helpers.ts";

const sources = {
  "ui/view.ts": "export {};",
  "db/client.ts": "export {};",
  "api/server.ts": "export {};",
  "src/cart.ts": "export const total = (item: { price: number; qty: number }) => item.price * item.qty;",
  "proof.lean": "theorem restores : True := trivial",
  "undo.test.ts": "restores",
};
const uiWithoutDb = 'boundary = { from = "ui", cannot-import = ["db"] }';

const rule = (id: string, level: string, ...evidence: string[]) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, ...evidence);
const reworded = (text: string) => text.replace('promise = "p"', 'promise = "q"');
const approval = (at: string, change: string) =>
  `${at} needs approval: ${change} (fix: ask the user if this was on purpose)\n`;

test("removing a rule, its evidence or its wording fails for block and warns for warn", () => {
  for (const [level, prefix, expect] of [
    ["block", "", blocked],
    ["warn", "warn ", pass],
  ] as const) {
    const root = branchFromMain({
      ...sources,
      "rules.toml": [
        boundary("gone", level, "ui", "db"),
        rule("untested", level, uiWithoutDb, 'test = "undo.test.ts"'),
        rule("unproved", level, uiWithoutDb, 'prove = "proof.lean"'),
        rule("reproved", level, 'prove = "proof.lean#restores"'),
        boundary("swapped", level, "ui", "db"),
        boundary("narrowed", level, "ui", "db", "api"),
        boundary("moved", level, "ui", "db"),
        rule("rekeyed", level, 'boundary = { owner = "src/cart.ts#total" }'),
      ].join(""),
    });
    writeRules(
      root,
      boundary("untested", level, "ui", "db"),
      boundary("unproved", level, "ui", "db"),
      reworded(rule("reproved", level, 'prove = "proof.lean"')),
      rule("swapped", level, 'prove = "proof.lean"'),
      boundary("narrowed", level, "ui", "db"),
      boundary("moved", level, "api", "db"),
      rule("rekeyed", level, 'boundary = { derived = "src/cart.ts#total" }'),
    );
    const changes = [
      ["gone rules.toml:1", "rule removed"],
      ["untested rules.toml:1", "test link removed"],
      ["unproved rules.toml:5", "prove link removed"],
      ["reproved rules.toml:9", "promise changed"],
      ["reproved rules.toml:9", "prove link changed"],
      ["swapped rules.toml:13", "boundary removed"],
      ["narrowed rules.toml:17", "boundary changed"],
      ["moved rules.toml:21", "boundary changed"],
      ["rekeyed rules.toml:25", "boundary changed"],
    ] as const;
    const unproven = `warn reproved rules.toml:12 ${proofNotChecked}warn swapped rules.toml:16 ${proofNotChecked}`;
    assert.deepEqual(
      heldtrue(root, "check", "--since", "main"),
      expect(changes.map(([at, change]) => prefix + approval(at, change)).join("") + unproven),
    );
    assert.deepEqual(heldtrue(root, "check"), pass(unproven));
  }
});

test("a rule that is block on either side of the change fails", () => {
  const lowered = boundary("lowered", "block", "ui", "db");
  const raised = boundary("raised", "warn", "ui", "db").replace('level = "warn"\n', "");
  const root = branchFromMain({
    ...sources,
    "rules.toml": lowered + raised + boundary("old-name", "block", "ui", "db"),
  });
  writeRules(
    root,
    reworded(lowered).replace('level = "block"\n', ""),
    boundary("raised", "block", "ui", "db"),
    boundary("new-name", "block", "ui", "db"),
    boundary("optional", "warn", "ui", "db"),
  );
  assert.deepEqual(
    heldtrue(root, "check", "--since", "main"),
    blocked(
      approval("lowered rules.toml:1", "level changed from block to warn") +
        approval("lowered rules.toml:1", "promise changed") +
        approval("old-name rules.toml:1", "rule removed") +
        approval("raised rules.toml:4", "level changed from warn to block") +
        approval("new-name rules.toml:8", "block rule added"),
    ),
  );
});

test("additions, reordering and formatting need no approval", () => {
  const root = branchFromMain({
    ...sources,
    "rules.toml": boundary("listed", "block", "ui", "db", "api") + rule("proved", "block", 'prove = "proof.lean"'),
  });
  writeRules(
    root,
    toml(
      "# proofs first",
      "[proved]",
      "prove = 'proof.lean' # unchanged",
      "level = 'block'",
      String.raw`promise = "\u0070"`,
      "boundary.cannot-import = ['db', 'db']",
      "boundary.from = 'ui'",
      "",
      "[listed]",
      "level = 'block'",
      "prove = 'proof.lean'",
      'promise = """p"""',
      "[listed.boundary]",
      "cannot-import = [",
      "  'api',",
      "  'db',",
      "]",
      "from = 'ui'",
    ),
    boundary("extra", "warn", "ui", "db"),
  );
  assert.deepEqual(
    heldtrue(root, "check", "--since", "main"),
    pass(`warn proved rules.toml:3 ${proofNotChecked}warn listed rules.toml:11 ${proofNotChecked}`),
  );
});

test("approvals join the other findings and keep the exit code precedence", () => {
  const linked = (level: string, link: string) => rule("undo", level, `test = "${link}"`);
  const since = (level: string, link: string) => {
    const root = branchFromMain({ ...sources, "rules.toml": linked(level, "undo.test.ts#restores") });
    writeRules(root, linked(level, link), boundary("ui", "block", "ui", "db").replace("block", "warn"));
    return { root, check: () => heldtrue(root, "check", "--since", "main") };
  };
  const relinked = approval("undo rules.toml:1", "test link changed");
  const unchecked = `undo rules.toml:4 test "undo.test.ts" ${noRunner}`;
  assert.deepEqual(since("warn", "undo.test.ts").check(), incomplete(`${unchecked}warn ${relinked}`));
  const { root, check } = since("block", "undo.test.ts");
  assert.deepEqual(check(), blocked(relinked + unchecked));
  writeFileSync(join(root, "ui/view.ts"), 'import "../db/client.ts";\n');
  assert.deepEqual(check(), blocked(`${relinked}${unchecked}warn ${imports("ui ui/view.ts:1", '"db/client.ts"')}`));
  assert.deepEqual(
    since("block", "gone.ts").check(),
    incomplete(
      `undo rules.toml:4 test "gone.ts" does not exist (fix: create the file or correct the link)\n${relinked}`,
    ),
  );
});

test("the working tree is compared with the merge base of the same nested rules file", () => {
  const kept = boundary("kept", "block", "ui", "db");
  const nested = Object.fromEntries(Object.entries(sources).map(([path, text]) => [`my äpp/${path}`, text]));
  const root = branchFromMain({
    ...nested,
    "rules.toml": rule("outer", "block", uiWithoutDb),
    "my äpp/rules.toml": kept,
  });
  const app = join(root, "my äpp");
  const check = () => heldtrue(join(app, "ui"), "check", "--since", "main");
  git(root, "switch", "--quiet", "main");
  writeRules(app, kept, boundary("later", "block", "ui", "db"));
  commitAll(root);
  git(root, "switch", "--quiet", "work");
  assert.deepEqual(check(), pass());
  const changed = blocked(approval("kept rules.toml:1", "promise changed"));
  writeRules(app, reworded(kept));
  assert.deepEqual(check(), changed);
  git(root, "add", "--all");
  assert.deepEqual(check(), changed);
  commitAll(root);
  assert.deepEqual(check(), changed);
  writeRules(app, kept);
  assert.deepEqual(check(), pass());
});

test("a rules file that the merge base does not have needs no approval", () => {
  const root = branchFromMain({ ...sources, "rules.toml": boundary("outer", "block", "ui", "db") });
  const app = join(root, "app");
  for (const directory of [app, join(app, "ui"), join(app, "db")]) mkdirSync(directory);
  for (const file of ["ui/view.ts", "db/client.ts"]) writeFileSync(join(app, file), "export {};");
  writeRules(app, boundary("first", "block", "ui", "db"));
  assert.deepEqual(heldtrue(app, "check", "--since", "main"), pass());
});

test("a moved rules file is compared with the one it replaces", () => {
  const kept = boundary("kept", "block", "ui", "db");
  const root = branchFromMain({
    "old/rules.toml": kept + boundary("second", "block", "ui", "db"),
    "old/ui/view.ts": "",
    "old/db/client.ts": "",
    "other/rules.toml": boundary("other", "block", "ui", "db"),
  });
  const app = join(root, "new äpp");
  const check = () => heldtrue(app, "check", "--since", "main");
  renameSync(join(root, "old"), app);
  assert.deepEqual(
    check(),
    blocked(approval("kept rules.toml:1", "boundary changed") + approval("second rules.toml:5", "boundary changed")),
  );
  writeRules(app, kept.replace("block", "warn"));
  const weakened = blocked(
    approval("kept rules.toml:1", "boundary changed") +
      approval("kept rules.toml:1", "level changed from block to warn") +
      approval("second rules.toml:1", "rule removed"),
  );
  assert.deepEqual(check(), weakened);
  commitAll(root);
  assert.deepEqual(check(), weakened);
  rmSync(join(root, "other/rules.toml"));
  assert.deepEqual(
    check(),
    error(
      'heldtrue: cannot compare with "main": this rules.toml could replace any of "old/rules.toml", "other/rules.toml"',
    ),
  );
});

test("deleting a nested rules file needs approval for each of its rules", () => {
  const nested = boundary("nested", "block", "ui", "db");
  const root = branchFromMain({
    "rules.toml": boundary("top", "block", "ui", "db"),
    "ui/view.ts": "",
    "db/client.ts": "",
    "app/rules.toml": boundary("app", "warn", "ui", "db"),
    "app/ui/view.ts": "",
    "app/db/client.ts": "",
    "app/api/rules.toml": nested,
    "other/rules.toml": nested,
    "other/my-rules.toml": nested,
    "tool/rules.toml": toml('title = "another tool"'),
  });
  for (const file of ["app/api/rules.toml", "other/my-rules.toml", "tool/rules.toml"]) rmSync(join(root, file));
  const removed = (file: string) => blocked(approval(`nested ${file}:1`, "rule removed"));
  assert.deepEqual(heldtrue(join(root, "app"), "check", "--since", "main"), removed("api/rules.toml"));
  assert.deepEqual(heldtrue(root, "check", "--since", "main"), removed("app/api/rules.toml"));
  rmSync(join(root, "other/rules.toml"));
  assert.deepEqual(heldtrue(join(root, "app"), "check", "--since", "main"), removed("api/rules.toml"));
});

test("checking out a multi-line promise with other line endings needs no approval", () => {
  const multiline = boundary("kept", "block", "ui", "db").replace('promise = "p"', 'promise = """a\nb"""');
  const root = branchFromMain({ "rules.toml": multiline, "ui/view.ts": "", "db/client.ts": "" });
  writeRules(root, multiline.replaceAll("\n", "\r\n"));
  assert.deepEqual(heldtrue(root, "check", "--since", "main"), pass());
});

test("a pre-commit hook in a linked worktree stops a commit that needs approval", () => {
  const kept = boundary("kept", "block", "ui", "db");
  const root = branchFromMain({ "app/rules.toml": kept, "app/ui/view.ts": "", "app/db/client.ts": "" });
  const hooks = join(root, ".git/hooks");
  mkdirSync(hooks);
  const command = `cd app && exec "${process.execPath}" "${cli}" check --since main`;
  writeFileSync(
    join(hooks, "pre-commit"),
    toml("#!/bin/sh", 'test -n "$GIT_DIR" && test -n "$GIT_INDEX_FILE" || exit 77', command),
    { mode: 0o755 },
  );
  const worktree = join(root, "../linked");
  git(root, "worktree", "add", "--quiet", "-b", "linked", worktree);
  writeRules(join(worktree, "app"), reworded(kept));
  assert.deepEqual(invoke(worktree, "git", "commit", "--quiet", "--all", "--message", "change"), {
    code: 1,
    stdout: "",
    stderr: approval("kept rules.toml:1", "promise changed"),
  });
});
