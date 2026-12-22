import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, closeSync, existsSync, mkdirSync, openSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { test } from "node:test";
import { error, incomplete, linkedRepository, makeRepository, pass, verified } from "./repository.helpers.ts";
import { checkRepository } from "../src/check.ts";
import { run } from "../src/run.ts";

const toml = (...lines: string[]) => lines.join("\n") + "\n";

const notChecked = "not checked (fix: verify it by hand; heldtrue cannot yet)\n";
const cli = join(import.meta.dirname, "../dist/cli.js");
const usage = "usage: heldtrue <command>\n\n  check\n  explain <rule>\n";

function invoke(cwd: string, command: string, ...args: string[]) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8", timeout: 5000 });
  assert.ifError(result.error);
  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function heldtrue(cwd: string, ...args: string[]) {
  return invoke(cwd, process.execPath, cli, ...args);
}

test("help and argument errors work outside a repository", async () => {
  const cwd = makeRepository({});
  assert.deepEqual(await run([], cwd), pass(usage));
  assert.deepEqual(await run(["bad"], cwd), error('heldtrue: unknown command "bad"'));
  assert.deepEqual(await run(["check", ""], cwd), error("heldtrue: check takes no arguments"));
  for (const args of [[], ["a", "b"]]) {
    assert.deepEqual(await run(["explain", ...args], cwd), error("heldtrue: explain takes exactly one rule id"));
  }
  assert.deepEqual(await run(["check"], cwd), error("heldtrue: no rules.toml found in this directory or any parent"));
});

test("check reports every broken link and explain works beside them", () => {
  const root = makeRepository({
    "rules.toml": toml("z = {", 'promise = "p",', 'test = "a.ts#undo",', 'prove = "a.ts#redo",', "}",
      "[a]", 'promise = "p"', 'level = "block"', 'test = "gone.ts"', 'prove = "a.ts/b"'),
    "a.ts": "undo",
  });
  const redo = 'z rules.toml:4 prove "a.ts" has no "redo" (fix: add it to the file or correct the link)\n';
  const gone = [
    'a rules.toml:9 test "gone.ts" does not exist (fix: create the file or correct the link)\n',
    'a rules.toml:10 prove "a.ts/b" does not exist (fix: create the file or correct the link)\n',
  ];
  const unchecked = `z rules.toml:3 test ${notChecked}`;
  assert.deepEqual(heldtrue(root, "check"), incomplete(redo + gone.join("") + unchecked));
  assert.deepEqual(heldtrue(root, "explain", "a"), pass("a\ndefined: rules.toml:6\npromise: p\nlevel: block\n" +
    "test: gone.ts\nprove: a.ts/b\n" + gone.map((line) => `problem: ${line}`).join("")));
  assert.deepEqual(heldtrue(root, "explain", "z"), pass("z\ndefined: rules.toml:1\npromise: p\nlevel: warn\n" +
    `test: a.ts#undo\nprove: a.ts#redo\nproblem: ${redo}problem: ${unchecked}`));
});

test("fragments match literally at Unicode identifier boundaries", async () => {
  for (const [fragment, content, found] of [
    ["a a", "xa a a", true], [".only(", "test.only(state)", true],
    ["a.b", "axb", false], ["undo", "𝒳undo undo𝒳 undo\u0301 $undo", false],
  ] as const) {
    const root = makeRepository({ "rules.toml": toml("[r]", 'promise = "p"', `test = "a.ts#${fragment}"`), "a.ts": content });
    assert.deepEqual(await checkRepository(root, verified), found ? pass() : incomplete(`r rules.toml:3 test "a.ts" has no "${fragment}" (fix: add it to the file or correct the link)\n`));
  }
});

test("nested commands use the nearest rules file and explain only the requested evidence in stable order", async () => {
  const root = makeRepository({
    "../rules.toml": "[broken",
    "rules.toml": toml(
      "[undo]", 'promise = "Restore state"', 'level = "block"',
      'boundary = { from = "ui", cannot-import = ["pg", "db"] }',
      'prove = "src/history.ts#undo"', 'test = "src/tests/history.ts#restores"',
      "[history]", 'promise = "Keep\\nhistory"', 'prove = "src/empty.ts"',
      "[2024]", 'promise = "Year"', 'test = ".hidden/ok.ts"',
      "[1-2]", 'promise = "Separate"', 'boundary = { from = "ui", cannot-import = ["db"] }',
    ),
    ".hidden/ok.ts": "",
    "src/empty.ts": "",
    "src/history.ts": "function undo() {}",
    "src/tests/history.ts": "function restores() {}",
  });
  const cwd = join(root, "src/tests");
  assert.deepEqual(heldtrue(cwd, "check"), incomplete([
    "undo rules.toml:4 boundary", "undo rules.toml:5 prove", "undo rules.toml:6 test",
    "history rules.toml:9 prove", "2024 rules.toml:12 test", "1-2 rules.toml:15 boundary",
  ].map((line) => `${line} ${notChecked}`).join("")));
  const full = pass("undo\ndefined: rules.toml:1\npromise: Restore state\nlevel: block\ntest: src/tests/history.ts#restores\n" +
    "prove: src/history.ts#undo\nboundary: ui cannot import pg, db\n" +
    ["4 boundary", "5 prove", "6 test"].map((line) => `problem: undo rules.toml:${line} ${notChecked}`).join(""));
  assert.deepEqual(heldtrue(cwd, "explain", "undo"), full);
  assert.deepEqual(heldtrue(cwd, "explain", "history"),
    pass("history\ndefined: rules.toml:7\npromise: Keep\\u000ahistory\nlevel: warn\nprove: src/empty.ts\n" + `problem: history rules.toml:9 prove ${notChecked}`));
  assert.deepEqual(heldtrue(cwd, "explain", "2024"),
    pass("2024\ndefined: rules.toml:10\npromise: Year\nlevel: warn\ntest: .hidden/ok.ts\n" + `problem: 2024 rules.toml:12 test ${notChecked}`));
  assert.deepEqual(heldtrue(cwd, "explain", "1-2"),
    pass("1-2\ndefined: rules.toml:13\npromise: Separate\nlevel: warn\nboundary: ui cannot import db\n" + `problem: 1-2 rules.toml:15 boundary ${notChecked}`));
  assert.deepEqual(await run(["explain", "udno"], cwd), error('heldtrue: unknown rule "udno" (did you mean "undo"?)'));
});

test("a dangling rules symlink stops discovery below a valid parent", () => {
  const root = makeRepository({ "../rules.toml": "" });
  symlinkSync("missing", join(root, "rules.toml"));
  assert.deepEqual(heldtrue(root, "check"), error("rules.toml:1: rules.toml does not exist"));
});

test("discovery reports an inaccessible ancestor", { skip: !process.getuid?.() }, (t) => {
  const root = makeRepository({ "rules.toml": "", "parent/child/file": "" });
  const parent = join(root, "parent");
  const mode = statSync(parent).mode;
  try {
    const setup = 'chmod 600 .. || exit 77; [ -x .. ] && exit 77; exec "$@"';
    const result = invoke(join(parent, "child"), "sh", "-c", setup, "sh", process.execPath, cli, "check");
    if (result.code === 77) t.skip("search permissions are not enforced");
    else assert.deepEqual(result, error("rules.toml:1: rules.toml cannot be read (is not permitted to be read)"));
  } finally {
    chmodSync(parent, mode);
  }
});

test("only commands needing a repository fail from a deleted working directory", () => {
  const deleted = (...args: string[]) =>
    invoke(makeRepository({}), "sh", "-c", 'rmdir "$PWD" && exec "$@"', "sh", process.execPath, cli, ...args);
  assert.deepEqual(deleted("--help"), pass(usage));
  assert.deepEqual(deleted("check"), error("heldtrue: cannot determine the working directory"));
});

test("closed stdout and stderr preserve the command exit status", () => {
  const pipe = (root: string, command: string, ...args: string[]) =>
    invoke(root, "bash", "-c", command + ' | head -n 0; exit "${PIPESTATUS[0]}"', "bash", process.execPath, cli, ...args);
  assert.deepEqual(pipe(linkedRepository(), '"$@"', "explain", "r"), pass());
  assert.deepEqual(pipe(makeRepository({ "rules.toml": "[broken" }), '"$@" 2>&1', "check"), { ...pass(), code: 2 });
});

test("long ids are abbreviated without suggestions", async () => {
  const id = "x".repeat(60);
  const root = makeRepository({ "rules.toml": toml(`[${id}]`, 'promise="p"', 'test="rules.toml"') });
  assert.deepEqual(await run(["explain", id + "x"], root), error(`heldtrue: unknown rule "${id}..."`));
});

test("a failed output write exits 2", { skip: !existsSync("/dev/full") }, () => {
  const result = invoke(linkedRepository(), "sh", "-c", '"$@" > /dev/full', "sh", process.execPath, cli, "explain", "r");
  assert.deepEqual(result, { ...error("heldtrue: cannot write output"), stdout: "" });
});

const maxBytes = 4 * 1024 * 1024;

test("checks through a relative symlink close descriptors after success and failure", async () => {
  const root = makeRepository({
    "rules.toml": toml("[r]", 'promise="p"', 'test="a.ts#é"'),
    "..cache/full": " ".repeat(maxBytes - 2) + "é",
  });
  symlinkSync("..cache/full", join(root, "a.ts"));
  symlinkSync("repo", join(root, "../alias"));
  const alias = relative(process.cwd(), join(root, "../alias"));
  const nextDescriptor = () => {
    const fd = openSync(join(root, "a.ts"), "r");
    closeSync(fd);
    return fd;
  };
  const before = nextDescriptor();
  assert.deepEqual(await checkRepository(alias, verified), pass());
  writeFileSync(join(root, "a.ts"), Buffer.from([0xff]));
  assert.deepEqual(await checkRepository(alias, verified), incomplete('r rules.toml:3 test "a.ts" cannot be read (is not valid UTF-8) (fix: link to a readable text file in the repository)\n'));
  assert.equal(nextDescriptor(), before);
});

test("an empty file passes and unreadable evidence gives located errors", async (t) => {
  const root = makeRepository({ "rules.toml": "" });
  assert.deepEqual(await checkRepository(root, verified), pass());
  writeFileSync(join(root, "rules.toml"), "# only a comment\n");
  assert.deepEqual(await checkRepository(root, verified), pass());
  writeFileSync(join(root, "rules.toml"), toml("[r]", 'promise="p"', 'tset="a.ts"'));
  assert.deepEqual(heldtrue(root, "check"), error('rules.toml:3: unknown key "tset", did you mean "test"?'));
  const cases: [string, string, (path: string) => void][] = [
    ["dir", "is a directory", (path) => { mkdirSync(path); }],
    ["outside", "is outside the repository", (path) => { symlinkSync("../repo-evil/file", path); }],
    ["outside/file", "is outside the repository", (path) => { symlinkSync("../repo-evil", join(path, "..")); }],
    ["large", "is larger than 4 MiB", (path) => { writeFileSync(path, Buffer.alloc(maxBytes + 1)); }],
    ["loop", "has too many symbolic links", (path) => { symlinkSync(path, path); }],
    ["x".repeat(256), "has a name that is too long", () => undefined],
    ["fault", "unexpected error", () => undefined],
  ];
  if (spawnSync("mkfifo").error === undefined) {
    cases.push(["fifo", "is not a regular file", (path) => { assert.equal(spawnSync("mkfifo", [path]).status, 0); }]);
  }
  const resolve = realpathSync.native;
  t.mock.method(realpathSync, "native", (path: string) => {
    if (basename(path) === "fault") throw Object.assign(new Error("disk failure"), { code: "EIO" });
    return resolve(path);
  });
  for (const [name, reason, create] of cases) {
    const repo = makeRepository({ "../repo-evil/file": "", "rules.toml": toml("[r]", 'promise="p"', `test="${name}"`) });
    create(join(repo, name));
    const file = name.length > 60 ? "x".repeat(60) + "..." : name;
    assert.deepEqual(await checkRepository(repo, verified), incomplete(`r rules.toml:3 test "${file}" cannot be read (${reason}) (fix: link to a readable text file in the repository)\n`));
  }
});

test("check reuses shared fragment matches across hundreds of rules", async () => {
  const rules = Array.from({ length: 400 }, (_, i) => toml(`[rule-${i}]`, 'promise="p"', 'test="shared.ts#undo"'));
  const root = makeRepository({ "rules.toml": rules.join(""), "shared.ts": "undoAll ".repeat(50_000) + "undo" });
  const start = performance.now();
  assert.deepEqual(await checkRepository(root, verified), pass());
  assert.ok(performance.now() - start < 1000);
});
