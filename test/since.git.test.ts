import assert from "node:assert/strict";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";
import { boundary } from "./boundary.helpers.ts";
import { branchFromMain, commitAll, git, startRepository, writeRules } from "./git.helpers.ts";
import { blocked, cli, error, heldtrue, invoke, makeRepository, pass, toml } from "./repository.helpers.ts";

const kept = boundary("kept", "block", "ui", "db");
const files = { "rules.toml": kept, "ui/view.ts": "", "db/client.ts": "" };
const since = (root: string, ref: string) => heldtrue(root, "check", "--since", ref);
const incomparable = (ref: string, reason: string) => error(`heldtrue: cannot compare with "${ref}": ${reason}`);

test("a ref that cannot be compared never passes and never runs as a command or an option", () => {
  assert.deepEqual(since(makeRepository(files), "main"), incomparable("main", "not a git repository"));
  const root = branchFromMain(files);
  const before = readdirSync(root);
  for (const ref of ["nope", "", "$(touch pwned)", "nope; touch pwned", "main:rules.toml", "^main", "main..work"]) {
    assert.deepEqual(since(root, ref), incomparable(ref, "unknown git ref"));
  }
  for (const ref of ["--all", "--output=pwned", "-"]) {
    assert.deepEqual(since(root, ref), incomparable(ref, 'a git ref cannot start with "-"'));
  }
  assert.deepEqual(readdirSync(root), before);
});

test("unrelated history and a shallow clone have no merge base", () => {
  const reason = "no merge base with HEAD (fetch the full history)";
  const root = branchFromMain(files);
  commitAll(root);
  git(root, "switch", "--quiet", "main");
  commitAll(root);
  git(root, "switch", "--quiet", "work");
  assert.deepEqual(since(root, "main"), pass());
  const clone = join(root, "../clone");
  git(root, "clone", "--quiet", "--depth=1", "--no-single-branch", pathToFileURL(root).href, clone);
  assert.ok(existsSync(join(clone, ".git/shallow")));
  assert.deepEqual(since(clone, "origin/main"), incomparable("origin/main", reason));
  git(root, "switch", "--quiet", "--orphan", "unrelated");
  git(root, "checkout", "--quiet", "work", "--", ".");
  commitAll(root);
  assert.deepEqual(since(root, "main"), incomparable("main", reason));
});

test("an invalid rules file at the merge base is reported at its line", () => {
  for (const [source, problem] of [
    [toml("[kept]", 'promise = "p"', 'tset = "a.ts"'), 'rules.toml:3: unknown key "tset", did you mean "test"?'],
    [toml("[kept]", "promise ="), "rules.toml:2: Invalid TOML document: invalid value"],
  ] as const) {
    const root = branchFromMain({ ...files, "rules.toml": source });
    writeRules(root, kept);
    assert.deepEqual(since(root, "main"), incomparable("main", `at the merge base, ${problem}`));
  }
});

function ruledSince(committed: string) {
  const root = branchFromMain({ "ui/view.ts": "", "db/client.ts": "" });
  const empty = git(root, "rev-parse", "HEAD");
  git(root, "switch", "--quiet", "main");
  writeRules(root, kept);
  commitAll(root);
  git(root, "switch", "--quiet", "--force-create", "work");
  writeRules(root, committed);
  commitAll(root);
  return { root, empty };
}

test("replacement objects cannot change what the base says", () => {
  const { root, empty } = ruledSince(kept.replace('"p"', '"q"'));
  const changed = blocked(
    "kept rules.toml:1 needs approval: promise changed (fix: ask the user if this was on purpose)\n",
  );
  assert.deepEqual(since(root, "main"), changed);
  git(root, "replace", "main:rules.toml", "work:rules.toml");
  assert.equal(git(root, "show", "main:rules.toml"), git(root, "show", "work:rules.toml"));
  assert.deepEqual(since(root, "main"), changed);
  git(root, "replace", "--delete", git(root, "--no-replace-objects", "rev-parse", "main:rules.toml"));
  git(root, "replace", "--graft", "work", empty);
  assert.equal(git(root, "merge-base", "main", "work"), empty);
  assert.deepEqual(since(root, "main"), changed);
});

test("a base that git cannot read never passes", () => {
  const root = branchFromMain(files);
  const absent = invoke(root, "env", "PATH=/nonexistent", process.execPath, cli, "check", "--since", "main");
  assert.deepEqual(absent, incomparable("main", "git is not installed"));
  for (const name of ["main:rules.toml", "main^{tree}", "main"]) {
    const object = git(root, "rev-parse", name);
    const path = join(root, ".git/objects", object.slice(0, 2), object.slice(2));
    renameSync(path, `${path}.moved`);
    const { code, stdout, stderr } = since(root, "main");
    assert.deepEqual({ code, stdout }, { code: 2, stdout: "" });
    assert.match(stderr, /^heldtrue: cannot compare with "main": [^\n]+\n$/u);
    renameSync(`${path}.moved`, path);
  }
  assert.deepEqual(since(root, "main"), pass());
});

test("a base rules file that is a symbolic link or not text is not compared", () => {
  const linked = makeRepository({ ...files, "shared.toml": kept });
  rmSync(join(linked, "rules.toml"));
  symlinkSync("shared.toml", join(linked, "rules.toml"));
  startRepository(linked);
  assert.deepEqual(since(linked, "main"), incomparable("main", "at the merge base, rules.toml is not a regular file"));
  const binary = makeRepository(files);
  writeFileSync(join(binary, "rules.toml"), Buffer.from([0xff]));
  startRepository(binary);
  writeRules(binary, kept);
  assert.deepEqual(since(binary, "main"), incomparable("main", "at the merge base, rules.toml is not valid UTF-8"));
});

test("a tag named like the base ref cannot stand in for it", () => {
  for (const ref of ["main", "origin/main"]) {
    const root = branchFromMain(files);
    if (ref === "origin/main") git(root, "update-ref", "refs/remotes/origin/main", "main");
    writeRules(root, kept.replace("block", "warn"));
    commitAll(root);
    assert.equal(since(root, ref).code, 1);
    git(root, "tag", ref, "HEAD");
    git(root, "config", "core.warnAmbiguousRefs", "false");
    assert.deepEqual(
      since(root, ref),
      incomparable(ref, "ambiguous git ref (use its full name, like refs/heads/main)"),
    );
  }
});

test("several merge bases are not reduced to one of them", () => {
  const root = branchFromMain({ "ui/view.ts": "", "db/client.ts": "" });
  git(root, "switch", "--quiet", "main");
  writeRules(root, kept);
  commitAll(root);
  const ruled = git(root, "rev-parse", "HEAD");
  git(root, "switch", "--quiet", "work");
  commitAll(root);
  const own = git(root, "rev-parse", "HEAD");
  git(root, "switch", "--quiet", "main");
  git(root, "merge", "--quiet", "--no-edit", own);
  git(root, "switch", "--quiet", "work");
  git(root, "merge", "--quiet", "--no-edit", ruled);
  writeRules(root, kept.replace("block", "warn"));
  const reason = "several merge bases with HEAD (merge the ref into your branch first)";
  assert.deepEqual(since(root, "main"), incomparable("main", reason));
});

test("a graft file cannot move the merge base", () => {
  const { root, empty } = ruledSince(kept.replace("block", "warn"));
  mkdirSync(join(root, ".git/info"), { recursive: true });
  writeFileSync(join(root, ".git/info/grafts"), `${git(root, "rev-parse", "HEAD")} ${empty}\n`);
  assert.equal(since(root, "main").code, 1);
});
