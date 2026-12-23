import assert from "node:assert/strict";
import { mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { branchFromMain, commitAll, git, startRepository, writeRules } from "./git.helpers.ts";
import {
  blocked,
  heldtrue,
  incomplete,
  makeRepository,
  noRunner,
  pass,
  proofNotChecked,
} from "./repository.helpers.ts";
import { approval, rule } from "./since.helpers.ts";

const since = (directory: string) => heldtrue(directory, "check", "--since", "main");
const unchecked = (at: string, file: string) => `${at} test "${file}" ${noRunner}`;
const tested = (id: string, link: string) => rule(id, "block", `test = "${link}"`);

function write(root: string, files: Readonly<Record<string, string>>) {
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
}

test("a changed test, snapshot or proof file is reported once at each unchanged link to it", () => {
  const files = {
    "a.test.ts": "one\ntwo\n",
    "__snapshots__/a.test.ts.snap": "one\ntwo\n",
    "proof.lean": "theorem restores : True := trivial\ntheorem other : True := trivial\n",
    "steady.test.ts": "one\n",
  };
  const both = ['test = "a.test.ts"', 'prove = "proof.lean#restores"'];
  const root = branchFromMain({
    ...files,
    "rules.toml":
      rule("both", "block", ...both) +
      rule("lowered", "block", ...both) +
      rule("proof", "warn", 'prove = "proof.lean"') +
      rule("proved-by-test", "warn", 'prove = "a.test.ts"') +
      tested("steady", "steady.test.ts"),
  });
  const untested =
    unchecked("both rules.toml:4", "a.test.ts") +
    unchecked("lowered rules.toml:9", "a.test.ts") +
    unchecked("steady rules.toml:22", "steady.test.ts");
  const unproved = [
    "both rules.toml:5",
    "lowered rules.toml:10",
    "proof rules.toml:14",
    "proved-by-test rules.toml:18",
  ];
  const unproven = unproved.map((at) => `warn ${at} ${proofNotChecked}`);
  write(root, Object.fromEntries(Object.entries(files).map(([path, text]) => [path, text.replaceAll("\n", "\r\n")])));
  assert.deepEqual(since(root), incomplete(untested + unproven.join("")));

  write(root, {
    "a.test.ts": "one\nthree\n",
    "__snapshots__/a.test.ts.snap": "one\nthree\n",
    "proof.lean": files["proof.lean"].replace("other", "another"),
  });
  writeRules(
    root,
    rule("both", "block", ...both),
    rule("lowered", "warn", ...both),
    rule("proof", "warn", 'prove = "proof.lean"'),
    rule("proved-by-test", "warn", 'prove = "a.test.ts"'),
    tested("steady", "steady.test.ts"),
  );
  assert.deepEqual(
    since(root),
    blocked(
      approval("both rules.toml:4", 'snapshot of test "a.test.ts" changed') +
        approval("both rules.toml:4", 'test "a.test.ts" changed') +
        approval("both rules.toml:5", 'proof "proof.lean" changed') +
        approval("lowered rules.toml:6", "level changed from block to warn") +
        approval("lowered rules.toml:9", 'snapshot of test "a.test.ts" changed') +
        approval("lowered rules.toml:9", 'test "a.test.ts" changed') +
        approval("lowered rules.toml:10", 'proof "proof.lean" changed') +
        untested +
        `warn ${approval("proof rules.toml:14", 'proof "proof.lean" changed')}` +
        `warn ${approval("proved-by-test rules.toml:18", 'proof "a.test.ts" changed')}` +
        unproven.join(""),
    ),
  );
});

test("a changed file behind a warn proof link warns and passes", () => {
  const root = branchFromMain({ "rules.toml": rule("proof", "warn", 'prove = "proof.lean"'), "proof.lean": "one" });
  write(root, { "proof.lean": "two" });
  assert.deepEqual(
    since(root),
    pass(
      `warn ${approval("proof rules.toml:4", 'proof "proof.lean" changed')}warn proof rules.toml:4 ${proofNotChecked}`,
    ),
  );
});

test("a link that was itself changed, added or moved reports nothing more about its file", () => {
  const root = branchFromMain({
    "old/rules.toml":
      tested("relinked", "a.test.ts") +
      tested("narrowed", "a.test.ts") +
      rule("unlinked", "block", 'test = "a.test.ts"', 'prove = "proof.lean"') +
      rule("gained", "block", 'prove = "proof.lean"') +
      tested("same", "a.test.ts"),
    "old/a.test.ts": 'test("undo", () => {});\n',
    "old/b.test.ts": "one",
    "old/proof.lean": "one",
  });
  const old = join(root, "old");
  write(old, { "a.test.ts": 'test("undo", () => { expect(1); });\n', "b.test.ts": "two" });
  writeRules(
    old,
    tested("relinked", "b.test.ts"),
    tested("narrowed", "a.test.ts#undo"),
    rule("unlinked", "block", 'prove = "proof.lean"'),
    rule("gained", "block", 'prove = "proof.lean"', 'test = "a.test.ts"'),
    tested("same", "a.test.ts"),
    tested("added", "a.test.ts"),
  );
  const links = [
    ["relinked rules.toml:4", "b.test.ts"],
    ["narrowed rules.toml:8", "a.test.ts"],
    ["gained rules.toml:17", "a.test.ts"],
    ["same rules.toml:21", "a.test.ts"],
    ["added rules.toml:25", "a.test.ts"],
  ] as const;
  const unverified =
    links.map(([at, file]) => unchecked(at, file)).join("") +
    `warn unlinked rules.toml:12 ${proofNotChecked}warn gained rules.toml:16 ${proofNotChecked}`;
  const relinked =
    approval("relinked rules.toml:1", "test link changed") + approval("narrowed rules.toml:5", "test link changed");
  const unlinked = approval("unlinked rules.toml:9", "test link removed");
  const added = approval("added rules.toml:22", "block rule added");
  assert.deepEqual(
    since(old),
    blocked(relinked + unlinked + approval("same rules.toml:21", 'test "a.test.ts" changed') + added + unverified),
  );
  renameSync(old, join(root, "new"));
  assert.deepEqual(
    since(join(root, "new")),
    blocked(
      relinked +
        approval("unlinked rules.toml:9", "prove link changed") +
        unlinked +
        approval("gained rules.toml:13", "prove link changed") +
        approval("same rules.toml:18", "test link changed") +
        added +
        unverified,
    ),
  );
});

test("linked files on disk are compared with the merge base below a nested rules folder", () => {
  const file = "tests/a.test.ts";
  const snapshot = "tests/__snapshots__/a.test.ts.snap";
  const root = branchFromMain({
    "my äpp/rules.toml": tested("kept", file),
    [`my äpp/${file}`]: "one",
    [`my äpp/${snapshot}`]: "one",
    [file]: "outer",
    [snapshot]: "outer",
  });
  const app = join(root, "my äpp");
  git(root, "switch", "--quiet", "main");
  write(app, { [file]: "later", [snapshot]: "later" });
  commitAll(root);
  git(root, "switch", "--quiet", "work");
  write(root, { [file]: "changed", [snapshot]: "changed" });
  const missingRunner = unchecked("kept rules.toml:4", file);
  assert.deepEqual(since(app), incomplete(missingRunner));

  const changed = blocked(
    approval("kept rules.toml:4", `snapshot of test "${file}" changed`) +
      approval("kept rules.toml:4", `test "${file}" changed`) +
      missingRunner,
  );
  write(app, { [file]: "two", [snapshot]: "two" });
  assert.deepEqual(since(join(app, "tests")), changed);
  commitAll(root);
  assert.deepEqual(since(app), changed);
  write(app, { [file]: "one", [snapshot]: "one" });
  assert.deepEqual(since(app), incomplete(missingRunner));
});

test("a deleted linked file is only a broken link and one the base lacks is changed", () => {
  const root = branchFromMain({
    "rules.toml":
      tested("deleted", "deleted.test.ts") +
      tested("created", "created.test.ts#undo") +
      rule("replaced", "block", 'prove = "replaced.lean"'),
    "deleted.test.ts": "one",
    "__snapshots__/deleted.test.ts.snap": "one",
    "replaced.lean/proof.lean": "one",
  });
  for (const path of ["deleted.test.ts", "__snapshots__", "replaced.lean"])
    rmSync(join(root, path), { recursive: true });
  write(root, { "created.test.ts": 'test("undo", () => {});\n', "replaced.lean": "one" });
  assert.deepEqual(
    since(root),
    incomplete(
      'deleted rules.toml:4 test "deleted.test.ts" does not exist (fix: create the file or correct the link)\n' +
        approval("created rules.toml:8", 'test "created.test.ts" changed') +
        approval("replaced rules.toml:12", 'proof "replaced.lean" changed') +
        unchecked("created rules.toml:8", "created.test.ts") +
        `warn replaced rules.toml:12 ${proofNotChecked}`,
    ),
  );
});

test("a symbolic link needs approval only when it leads to other content", () => {
  const links = [
    ["steady", "links/steady.lean"],
    ["edited", "links/edited.lean"],
    ["retargeted", "links/retargeted.lean"],
    ["through-folder", "folder/a.lean"],
    ["moved-folder", "moved/a.lean"],
  ] as const;
  const root = makeRepository({
    "rules.toml": links.map(([id, path]) => rule(id, "block", `prove = "${path}"`)).join(""),
    "real/steady.lean": "one",
    "real/edited.lean": "one",
    "real/other.lean": "other",
    "versions/one/a.lean": "one",
    "versions/two/a.lean": "two",
  });
  const point = (path: string, target: string) => {
    rmSync(join(root, path), { force: true });
    symlinkSync(target, join(root, path));
  };
  mkdirSync(join(root, "links"));
  point("links/steady.lean", "chained.lean");
  point("links/chained.lean", "../real/steady.lean");
  point("links/edited.lean", "../real/edited.lean");
  point("links/retargeted.lean", "../real/steady.lean");
  point("folder", "versions/one");
  point("moved", "versions/one");
  startRepository(root);
  const unproven = links.map(([id], index) => `warn ${id} rules.toml:${4 * (index + 1)} ${proofNotChecked}`).join("");
  assert.deepEqual(since(root), pass(unproven));

  write(root, { "real/edited.lean": "two" });
  point("links/retargeted.lean", "../real/other.lean");
  point("moved", "versions/two");
  assert.deepEqual(
    since(root),
    blocked(
      approval("edited rules.toml:8", 'proof "links/edited.lean" changed') +
        approval("retargeted rules.toml:12", 'proof "links/retargeted.lean" changed') +
        approval("moved-folder rules.toml:20", 'proof "moved/a.lean" changed') +
        unproven,
    ),
  );
});

test("a linked file that git cannot read at the merge base never passes", () => {
  const root = branchFromMain({ "rules.toml": rule("proof", "warn", 'prove = "proof.lean"'), "proof.lean": "one" });
  const object = git(root, "rev-parse", "main:proof.lean");
  rmSync(join(root, ".git/objects", object.slice(0, 2), object.slice(2)));
  write(root, { "proof.lean": "two" });
  const { code, stdout, stderr } = since(root);
  assert.deepEqual({ code, stdout }, { code: 2, stdout: "" });
  assert.match(stderr, /^heldtrue: cannot compare with "main": [^\n]+\n$/u);
});
