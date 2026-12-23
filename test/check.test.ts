import assert from "node:assert/strict";
import { chmodSync, existsSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  blocked,
  cli,
  error,
  heldtrue,
  incomplete,
  invoke,
  linkedRepository,
  makeRepository,
  noRunner,
  pass,
  proofNotChecked,
  toml,
  verified,
} from "./repository.helpers.ts";
import { boundary, derived, imports as importProblem, worksOut } from "./boundary.helpers.ts";
import { checkRepository } from "../src/commands/check.ts";
import { run } from "../src/commands/run.ts";

const usage =
  "usage: heldtrue <command>\n\n  check\n  check --since <ref> [--require-approval]\n" +
  "  request <rule> --since <ref> --reason <text>\n  review --since <ref>\n  explain <rule>\n";

test("help and argument errors work outside a repository", async () => {
  const cwd = makeRepository({});
  assert.deepEqual(await run([], cwd), pass(usage));
  assert.deepEqual(await run(["bad"], cwd), error('heldtrue: unknown command "bad"'));
  const misused = ["", "main", "--since", "--since=main", "--sinc main", "--since main x", "--require-approval"];
  for (const args of misused) {
    assert.deepEqual(
      await run(["check", ...args.split(" ")], cwd),
      error("heldtrue: check takes no arguments except --since <ref> [--require-approval]"),
    );
  }
  for (const args of [[], ["a", "b"]]) {
    assert.deepEqual(await run(["explain", ...args], cwd), error("heldtrue: explain takes exactly one rule id"));
  }
  for (const args of [[], ["--since", "main"]]) {
    assert.deepEqual(
      await run(["check", ...args], cwd),
      error("heldtrue: no rules.toml found in this directory or any parent"),
    );
  }
});

test("check reports every broken link and explain works beside them", () => {
  const root = makeRepository({
    "rules.toml": toml(
      "z = {",
      'promise = "p",',
      'test = "a.ts#undo",',
      'prove = "a.ts#redo",',
      "}",
      "[a]",
      'promise = "p"',
      'level = "block"',
      'test = "gone.ts"',
      'prove = "a.ts/b"',
    ),
    "a.ts": "undo",
  });
  const redo = 'z rules.toml:4 prove "a.ts" has no "redo" (fix: add it to the file or correct the link)\n';
  const gone = [
    'a rules.toml:9 test "gone.ts" does not exist (fix: create the file or correct the link)\n',
    'a rules.toml:10 prove "a.ts/b" does not exist (fix: create the file or correct the link)\n',
  ];
  const unchecked = `z rules.toml:3 test "a.ts" ${noRunner}`;
  assert.deepEqual(heldtrue(root, "check"), incomplete(redo + gone.join("") + unchecked));
  assert.deepEqual(
    heldtrue(root, "explain", "a"),
    pass(
      "a\ndefined: rules.toml:6\npromise: p\nlevel: block\n" +
        "test: gone.ts\nprove: a.ts/b\ntest status: broken\nproof status: broken\n" +
        gone.map((line) => `problem: ${line}`).join(""),
    ),
  );
  assert.deepEqual(
    heldtrue(root, "explain", "z"),
    pass(
      "z\ndefined: rules.toml:1\npromise: p\nlevel: warn\n" +
        `test: a.ts#undo\nprove: a.ts#redo\ntest status: not checked\nproof status: broken\n` +
        `problem: ${redo}problem: ${unchecked}`,
    ),
  );
});

test("a proof that cannot be run warns on every check and never decides the exit code", () => {
  const linked = toml("[undo]", 'promise = "p"', 'level = "block"', 'prove = "proofs/undo.lean#restores"');
  const root = makeRepository({
    "rules.toml":
      linked + toml("[redo]", 'promise = "p"', 'prove = "proofs/redo.lean"') + boundary("ui", "block", "ui", "db"),
    "proofs/undo.lean": "theorem restores : True := trivial",
    "proofs/redo.lean": "",
    "ui/view.ts": "export {};",
    "db/client.ts": "export {};",
  });
  const undo = `warn undo rules.toml:4 ${proofNotChecked}`;
  const redo = `warn redo rules.toml:7 ${proofNotChecked}`;
  assert.deepEqual(heldtrue(root, "check"), pass(undo + redo));
  assert.deepEqual(
    heldtrue(root, "explain", "undo"),
    pass(
      "undo\ndefined: rules.toml:1\npromise: p\nlevel: block\nprove: proofs/undo.lean#restores\n" +
        `proof status: not checked\nproblem: ${undo}`,
    ),
  );
  writeFileSync(join(root, "ui/view.ts"), 'import "../db/client.ts";\n');
  const crossed = importProblem("ui ui/view.ts:1", '"db/client.ts"');
  assert.deepEqual(heldtrue(root, "check"), blocked(crossed + undo + redo));
  writeFileSync(join(root, "proofs/undo.lean"), "theorem restored : True := trivial");
  const missing =
    'undo rules.toml:4 prove "proofs/undo.lean" has no "restores" (fix: add it to the file or correct the link)\n';
  assert.deepEqual(heldtrue(root, "check"), incomplete(missing + crossed + redo));
});

test("proofs that cannot be run never hide another warning", () => {
  const proofs = Array.from({ length: 20 }, (_, i) => toml(`[p${i}]`, 'promise = "p"', 'prove = "proof.lean"'));
  const root = makeRepository({
    "rules.toml": proofs.join("") + derived("total", "warn", "src/cart.ts#total"),
    "proof.lean": "",
    "src/cart.ts": "export const total = (item: { price: number; qty: number }) => item.price * item.qty;",
    "src/invoice.ts": "export const total = (item: { price: number; qty: number }) => item.price * item.qty;",
  });
  const warnings = proofs.map((_, i) => `warn p${i} rules.toml:${i * 3 + 3} ${proofNotChecked}`);
  assert.deepEqual(
    heldtrue(root, "check"),
    pass(
      worksOut("total src/invoice.ts:1", "total", "src/cart.ts") +
        warnings.slice(0, 19).join("") +
        "... 1 more problem hidden\n",
    ),
  );
});

test("fragments match literally at Unicode identifier boundaries", async () => {
  for (const [fragment, content, found] of [
    ["a a", "xa a a", true],
    [".only(", "test.only(state)", true],
    ["a.b", "axb", false],
    ["undo", "𝒳undo undo𝒳 undo\u0301 $undo", false],
  ] as const) {
    const root = makeRepository({
      "rules.toml": toml("[r]", 'promise = "p"', `prove = "a.ts#${fragment}"`),
      "a.ts": content,
    });
    assert.deepEqual(
      await checkRepository(root, verified),
      found
        ? pass()
        : incomplete(
            `r rules.toml:3 prove "a.ts" has no "${fragment}" (fix: add it to the file or correct the link)\n`,
          ),
    );
  }
});

test("nested commands use the nearest rules file and explain only the requested evidence in stable order", async () => {
  const root = makeRepository({
    "../rules.toml": "[broken",
    "rules.toml": toml(
      "[undo]",
      'promise = "Restore state"',
      'level = "block"',
      'boundary = { from = "ui", cannot-import = ["pg", "db"] }',
      'prove = "src/history.ts#undo"',
      'test = "src/tests/history.ts#restores"',
      "[history]",
      'promise = "Keep\\nhistory"',
      'prove = "src/empty.ts"',
      "[2024]",
      'promise = "Year"',
      'test = ".hidden/ok.ts"',
      "[1-2]",
      'promise = "Separate"',
      'boundary = { from = "ui", cannot-import = ["db"] }',
    ),
    ".hidden/ok.ts": "",
    "src/empty.ts": "",
    "src/history.ts": "function undo() {}",
    "src/tests/history.ts": "function restores() {}",
    "db/client.ts": "export {};",
    "ui/view.ts": toml('import "../db/client.ts";', 'import "pg";'),
  });
  const cwd = join(root, "src/tests");
  const imports = [
    'ui/view.ts:1 imports "db/client.ts" (fix: remove this import)\n',
    'ui/view.ts:2 imports "pg" (fix: remove this import)\n',
  ] as const;
  assert.deepEqual(
    heldtrue(cwd, "check"),
    blocked(
      imports.map((line) => `undo ${line}`).join("") +
        `undo rules.toml:6 test "src/tests/history.ts" ${noRunner}` +
        `2024 rules.toml:12 test ".hidden/ok.ts" ${noRunner}` +
        `warn 1-2 ${imports[0]}` +
        `warn undo rules.toml:5 ${proofNotChecked}` +
        `warn history rules.toml:9 ${proofNotChecked}`,
    ),
  );
  const full = pass(
    "undo\ndefined: rules.toml:1\npromise: Restore state\nlevel: block\ntest: src/tests/history.ts#restores\n" +
      "prove: src/history.ts#undo\nboundary: ui cannot import pg, db\ntest status: not checked\nproof status: not checked\n" +
      imports.map((line) => `problem: undo ${line}`).join("") +
      `problem: undo rules.toml:6 test "src/tests/history.ts" ${noRunner}` +
      `problem: warn undo rules.toml:5 ${proofNotChecked}`,
  );
  assert.deepEqual(heldtrue(cwd, "explain", "undo"), full);
  assert.deepEqual(
    heldtrue(cwd, "explain", "history"),
    pass(
      "history\ndefined: rules.toml:7\npromise: Keep\\u000ahistory\nlevel: warn\nprove: src/empty.ts\n" +
        `proof status: not checked\nproblem: warn history rules.toml:9 ${proofNotChecked}`,
    ),
  );
  assert.deepEqual(
    heldtrue(cwd, "explain", "2024"),
    pass(
      "2024\ndefined: rules.toml:10\npromise: Year\nlevel: warn\ntest: .hidden/ok.ts\ntest status: not checked\n" +
        `problem: 2024 rules.toml:12 test ".hidden/ok.ts" ${noRunner}`,
    ),
  );
  assert.deepEqual(
    heldtrue(cwd, "explain", "1-2"),
    pass(
      "1-2\ndefined: rules.toml:13\npromise: Separate\nlevel: warn\nboundary: ui cannot import db\n" +
        `problem: warn 1-2 ${imports[0]}`,
    ),
  );
  assert.deepEqual(await run(["explain", "udno"], cwd), error('heldtrue: unknown rule "udno" (did you mean "undo"?)'));
});

test("a dangling rules symlink stops discovery below a valid parent", () => {
  const root = makeRepository({ "../rules.toml": "" });
  symlinkSync("missing", join(root, "rules.toml"));
  assert.deepEqual(heldtrue(root, "check"), error("rules.toml:1: rules.toml does not exist"));
});

test("discovery reports an inaccessible ancestor", { skip: (process.getuid?.() ?? 0) === 0 }, (t) => {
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
    invoke(
      root,
      "bash",
      "-c",
      command + ' | head -n 0; exit "${PIPESTATUS[0]}"',
      "bash",
      process.execPath,
      cli,
      ...args,
    );
  assert.deepEqual(pipe(linkedRepository(), '"$@"', "explain", "r"), pass());
  assert.deepEqual(pipe(makeRepository({ "rules.toml": "[broken" }), '"$@" 2>&1', "check"), { ...pass(), code: 2 });
});

test("long ids are abbreviated without suggestions", async () => {
  const id = "x".repeat(60);
  const root = makeRepository({ "rules.toml": toml(`[${id}]`, 'promise="p"', 'test="rules.toml"') });
  assert.deepEqual(await run(["explain", id + "x"], root), error(`heldtrue: unknown rule "${id}..."`));
});

test("a failed output write exits 2", { skip: !existsSync("/dev/full") }, () => {
  const result = invoke(
    linkedRepository(),
    "sh",
    "-c",
    '"$@" > /dev/full',
    "sh",
    process.execPath,
    cli,
    "explain",
    "r",
  );
  assert.deepEqual(result, { ...error("heldtrue: cannot write output"), stdout: "" });
});
