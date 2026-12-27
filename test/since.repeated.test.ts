import assert from "node:assert/strict";
import { renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { boundary } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, writeRules } from "./git.helpers.ts";
import {
  blocked,
  heldtrue,
  incomplete,
  noRunner,
  pass,
  proofNotChecked,
  rule,
  writeFiles,
} from "./repository.helpers.ts";
import { approval, checkSinceMain, pending, request, review, reworded, terminal } from "./since.helpers.ts";

const kept = boundary("kept", "block", "ui", "db");
const lowered = kept.replace("block", "warn");
const steady = boundary("steady", "block", "ui", "db");
const folders = { "ui/view.ts": "", "db/client.ts": "" };
const downgrade = ["kept rules.toml:1", "level changed from block to warn"] as const;
const required = (cwd: string) => checkSinceMain(cwd, "--require-approval");

function mergeWork(root: string): string {
  git(root, "switch", "--quiet", "main");
  const previous = git(root, "rev-parse", "HEAD");
  git(root, "merge", "--quiet", "--no-edit", "work");
  return previous;
}

function restoreOnMain(root: string, restore: () => void) {
  restore();
  commitAll(root);
  git(root, "switch", "--quiet", "--force-create", "work");
}

test("each repeat of an approved change needs its own approval, which survives the merge", terminal, () => {
  const root = branchFromMain({ ...folders, "rules.toml": kept });
  for (const round of ["first", "second", "third"]) {
    writeRules(root, lowered);
    assert.deepEqual(required(root), blocked(approval(...downgrade)), round);
    assert.deepEqual(checkSinceMain(root), blocked(approval(...downgrade)), round);
    const { code, screen } = review(root, "approve");
    assert.equal(code, 0, screen);
    assert.ok(screen.includes("1 of 1"), screen);
    commitAll(root);
    assert.deepEqual(required(root), pass(), round);
    assert.match(review(root).screen, /nothing to review/iu);

    git(root, "switch", "--quiet", "main");
    writeFileSync(join(root, "notes.md"), round);
    commitAll(root);
    git(root, "switch", "--quiet", "work");
    assert.deepEqual(required(root), pass(), round);
    const previous = mergeWork(root);
    assert.deepEqual(heldtrue(root, "check", "--since", previous, "--require-approval"), pass(), round);
    restoreOnMain(root, () => {
      writeRules(root, kept);
    });
  }
});

test("a used approval of a rule, linked test, snapshot or proof does not cover the same change again", terminal, () => {
  const snapshot = "__snapshots__/a.test.ts.snap";
  const evidence = rule("linked", "block", 'test = "a.test.ts"', 'prove = "proof.lean"');
  const gone = boundary("gone", "block", "ui", "db");
  const before = {
    "rules.toml": kept + evidence + gone,
    "a.test.ts": "one\n",
    [snapshot]: "one\n",
    "proof.lean": "one\n",
  };
  const after = {
    "rules.toml": lowered + evidence + steady,
    "a.test.ts": "two\n",
    [snapshot]: "two\n",
    "proof.lean": "two\n",
  };
  const root = branchFromMain({ ...folders, ...before });
  const unchecked = `linked rules.toml:8 test "a.test.ts" ${noRunner}warn linked rules.toml:9 ${proofNotChecked}`;
  const open = blocked(
    approval("gone rules.toml:1", "rule removed") +
      approval(...downgrade) +
      approval("linked rules.toml:8", 'snapshot of test "a.test.ts" changed') +
      approval("linked rules.toml:8", 'test "a.test.ts" changed') +
      approval("linked rules.toml:9", 'proof "proof.lean" changed') +
      approval("steady rules.toml:10", "block rule added") +
      unchecked,
  );
  for (const round of ["first", "second"]) {
    writeFiles(root, after);
    assert.deepEqual(required(root), open, round);
    const answers = Array.from({ length: 6 }, () => "approve");
    assert.equal(review(root, ...answers).code, 0);
    commitAll(root);
    assert.deepEqual(required(root), incomplete(unchecked), round);
    const previous = mergeWork(root);
    const pushed = heldtrue(root, "check", "--since", previous, "--require-approval");
    assert.deepEqual(pushed, incomplete(unchecked), round);
    restoreOnMain(root, () => {
      writeFiles(root, before);
    });
  }
});

test("only a new request or decision replaces a used approval, even with the same reason", terminal, () => {
  const root = branchFromMain({ ...folders, "rules.toml": kept + steady });
  writeRules(root, lowered, steady);
  assert.equal(request(root, "kept", "too noisy").code, 0);
  assert.equal(review(root, "approve").code, 0);
  commitAll(root);
  mergeWork(root);
  restoreOnMain(root, () => {
    writeRules(root, kept, steady);
  });

  writeRules(root, lowered, reworded(steady));
  const other = pending("steady rules.toml:5", "promise changed");
  assert.equal(request(root, "steady", "clearer").code, 0);
  assert.deepEqual(required(root), blocked(approval(...downgrade) + other));
  const skipped = review(root, "skip", "skip");
  assert.ok(skipped.screen.includes("2 of 2"), skipped.screen);
  assert.ok(!skipped.screen.includes("too noisy"), skipped.screen);
  assert.deepEqual(required(root), blocked(approval(...downgrade) + other));

  assert.equal(request(root, "kept", "too noisy").code, 0);
  assert.deepEqual(checkSinceMain(root), pass(`warn ${pending(...downgrade)}warn ${other}`));
  commitAll(root);
  assert.deepEqual(required(root), blocked(pending(...downgrade) + other));
  const decided = review(root, "approve", "approve");
  assert.ok(decided.screen.includes("reason: too noisy"), decided.screen);
  commitAll(root);
  assert.deepEqual(required(root), pass());
});

test("a pending request that reached main does not stand for a new request", () => {
  const root = branchFromMain({
    "app/rules.toml": kept,
    ...Object.fromEntries(Object.entries(folders).map(([path, text]) => [`app/${path}`, text])),
  });
  const app = join(root, "app");
  for (const round of ["first", "second", "third"]) {
    writeRules(app, lowered);
    assert.deepEqual(checkSinceMain(app), blocked(approval(...downgrade)), round);
    assert.equal(request(app, "kept", "too noisy").code, 0);
    commitAll(root);
    assert.deepEqual(checkSinceMain(app), pass(`warn ${pending(...downgrade)}`), round);
    assert.deepEqual(required(app), blocked(pending(...downgrade)), round);
    mergeWork(root);
    restoreOnMain(root, () => {
      writeRules(app, kept);
    });
  }
});

test("a used approval of a moved rules file does not cover the same move again", terminal, () => {
  const root = branchFromMain({ "old/rules.toml": kept, "old/ui/view.ts": "", "old/db/client.ts": "" });
  const [old, moved] = [join(root, "old"), join(root, "new")];
  for (const round of ["first", "second"]) {
    renameSync(old, moved);
    assert.deepEqual(required(moved), blocked(approval("kept rules.toml:1", "boundary changed")), round);
    assert.equal(review(moved, "approve").code, 0);
    commitAll(root);
    assert.deepEqual(required(moved), pass(), round);
    mergeWork(root);
    restoreOnMain(root, () => {
      renameSync(moved, old);
    });
  }
});
