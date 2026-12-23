import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { boundary } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, writeRules } from "./git.helpers.ts";
import { blocked, heldtrue, incomplete, pass } from "./repository.helpers.ts";
import { approval, edit, pending, review, reviewWhile, reworded, terminal } from "./since.helpers.ts";

const kept = boundary("kept", "block", "ui", "db");
const soft = boundary("soft", "warn", "ui", "db");
const steady = boundary("steady", "block", "ui", "db");
const folders = { "ui/view.ts": "", "db/client.ts": "" };

const request = (cwd: string, id: string, reason: string) =>
  heldtrue(cwd, "request", id, "--since", "main", "--reason", reason);

function assertFiled(cwd: string, id: string, change: string, reason: string) {
  const { code, stdout, stderr } = request(cwd, id, reason);
  assert.deepEqual({ code, stderr }, { code: 0, stderr: "" });
  assert.match(stdout, new RegExp(`^[^\\n]*\\b${id}\\b[^\\n]*${change}[^\\n]*\\n$`, "u"));
}

test("a requested change stays pending, passes locally and fails where approval is required", () => {
  const root = branchFromMain({
    "my äpp/rules.toml": boundary("gone", "block", "ui", "db") + kept + soft,
    ...Object.fromEntries(Object.entries(folders).map(([path, text]) => [`my äpp/${path}`, text])),
  });
  const app = join(root, "my äpp");
  const inside = join(app, "ui");
  const file = join(app, "approvals.toml");
  const check = (...args: string[]) => heldtrue(inside, "check", "--since", "main", ...args);
  writeRules(app, reworded(kept), reworded(soft));
  const [gone, wording, softened] = [
    ["gone rules.toml:1", "rule removed"],
    ["kept rules.toml:1", "promise changed"],
    ["soft rules.toml:5", "promise changed"],
  ] as const;
  const open = blocked(`${approval(...gone)}${approval(...wording)}warn ${approval(...softened)}`);
  assert.deepEqual(check(), open);
  assert.deepEqual(check("--require-approval"), open);

  assertFiled(inside, "kept", "promise changed", "first wording");
  assert.deepEqual(check(), blocked(`${approval(...gone)}warn ${pending(...wording)}warn ${approval(...softened)}`));
  assertFiled(inside, "gone", "rule removed", "feature dropped");
  assertFiled(inside, "soft", "promise changed", "matches the docs");
  assertFiled(inside, "kept", "promise changed", "second wording");
  const filed = readFileSync(file, "utf8");
  for (const part of [
    "kept",
    "promise changed",
    "second wording",
    "gone",
    "rule removed",
    "feature dropped",
    "pending",
  ])
    assert.ok(filed.includes(part), part);
  assert.ok(!filed.includes("first wording"));
  assert.ok(!existsSync(join(root, "approvals.toml")));

  const waiting = pass(`warn ${pending(...gone)}warn ${pending(...wording)}warn ${pending(...softened)}`);
  assert.deepEqual(check(), waiting);
  commitAll(root);
  assert.deepEqual(check(), waiting);
  assert.deepEqual(
    check("--require-approval"),
    blocked(`${pending(...gone)}${pending(...wording)}warn ${pending(...softened)}`),
  );

  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "work");
  git(root, "switch", "--quiet", "--create", "next");
  assert.deepEqual(check("--require-approval"), pass());
});

test("a request that cannot be filed explains why and writes nothing", () => {
  const root = branchFromMain({ "rules.toml": kept + steady, ...folders });
  writeRules(root, reworded(kept), steady);
  const since = ["--since", "main"];
  const reason = ["--reason", "asked"];
  for (const [args, problem] of [
    [["nope", ...since, ...reason], /unknown rule "nope"/u],
    [["steady", ...since, ...reason], /nothing to approve/u],
    [["kept", ...since], /reason/u],
    [["kept", ...since, "--reason"], /reason/u],
    [["kept", ...since, "--reason", " \t\n"], /reason/u],
    [["kept", ...reason], /--since/u],
    [["kept", "--since", "nope", ...reason], /cannot compare with "nope": unknown git ref/u],
  ] as const) {
    const { code, stdout, stderr } = heldtrue(root, "request", ...args);
    assert.deepEqual({ code, stdout }, { code: 2, stdout: "" });
    assert.match(stderr, /^heldtrue: [^\n]+\n$/u);
    assert.match(stderr, problem);
  }
  assert.ok(!existsSync(join(root, "approvals.toml")));
  assert.deepEqual(
    heldtrue(root, "check", "--since", "main~0"),
    blocked(approval("kept rules.toml:1", "promise changed", "'main~0'")),
  );
});

test("an approvals file that cannot be understood stops only the commands that compare", () => {
  const root = branchFromMain({ "rules.toml": kept, ...folders });
  const file = join(root, "approvals.toml");
  writeRules(root, reworded(kept));
  assertFiled(root, "kept", "promise changed", "asked");
  const filed = readFileSync(file, "utf8");
  const invalid = [filed.replaceAll("pending", "perhaps"), edit(filed, "asked", 'asked"""'), Buffer.from([0xff])];
  for (const content of invalid) {
    writeFileSync(file, content);
    for (const { code, stdout, stderr } of [
      heldtrue(root, "check", "--since", "main"),
      request(root, "kept", "asked again"),
    ]) {
      assert.deepEqual({ code, stdout }, { code: 2, stdout: "" });
      assert.match(stderr, /^[^\n]*approvals\.toml[^\n]*\n$/u);
    }
    assert.deepEqual(readFileSync(file), Buffer.from(content));
  }
  assert.deepEqual(heldtrue(root, "check"), pass());
  assert.equal(heldtrue(root, "explain", "kept").code, 0);
  rmSync(file);
  mkdirSync(file);
  const unreadable = heldtrue(root, "check", "--since", "main");
  assert.deepEqual({ ...unreadable, stderr: "" }, incomplete(""));
  assert.match(unreadable.stderr, /approvals\.toml/u);
});

test("requesting against another ref keeps the records made against the first one", () => {
  const root = branchFromMain({ ...folders, "rules.toml": kept + steady });
  writeRules(root, reworded(kept), steady);
  assertFiled(root, "kept", "promise changed", "first");
  commitAll(root);
  writeRules(root, reworded(kept), reworded(steady));
  assert.equal(heldtrue(root, "request", "steady", "--since", "HEAD", "--reason", "second").code, 0);
  const waiting = ["kept rules.toml:1", "steady rules.toml:5"].map((at) => `warn ${pending(at, "promise changed")}`);
  assert.deepEqual(heldtrue(root, "check", "--since", "main"), pass(waiting.join("")));
});

test("a request filed while the review is open is kept", terminal, async () => {
  const root = branchFromMain({ ...folders, "rules.toml": kept + steady });
  writeRules(root, reworded(kept), reworded(steady));
  const fileMeanwhile = () => {
    writeRules(root, reworded(kept), reworded(steady, "r"));
    assertFiled(root, "steady", "promise changed", "late");
  };
  const { code, screen } = await reviewWhile(root, fileMeanwhile, "approve", "skip");
  assert.equal(code, 0, screen);
  const waiting = pending("steady rules.toml:5", "promise changed");
  assert.deepEqual(heldtrue(root, "check", "--since", "main"), pass(`warn ${waiting}`));
});

test("equal rules removed with two nested files are decided separately", terminal, () => {
  const nested = boundary("nested", "block", "ui", "db");
  const files = ["api/rules.toml", "web/rules.toml"];
  const root = branchFromMain({
    ...folders,
    "rules.toml": kept,
    ...Object.fromEntries(files.map((path) => [path, nested])),
  });
  for (const path of files) rmSync(join(root, path));
  const { stdout } = heldtrue(root, "request", "nested", "--since", "main", "--reason", "moved");
  assert.equal(stdout.match(/nested[^\n]*rule removed[^\n]*\n/gu)?.length, 2);
  const { screen } = review(root, "approve");
  for (const part of ["1 of 2", "2 of 2", "api/rules.toml", "web/rules.toml", "-[nested]"])
    assert.ok(screen.includes(part), part);
  assert.deepEqual(
    heldtrue(root, "check", "--since", "main", "--require-approval"),
    blocked(pending("nested web/rules.toml:1", "rule removed")),
  );
});
