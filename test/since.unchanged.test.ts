import assert from "node:assert/strict";
import { rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { branchFromMain, commitAll, git, mergeIntoMain, startRepository, writeRules } from "./git.helpers.ts";
import { blocked, heldtrue, incomplete, makeRepository, pass, rule, writeFiles } from "./repository.helpers.ts";
import { approval, checkSinceMain, pending, rejected, request, review, terminal } from "./since.helpers.ts";

const list = (...patterns: string[]) => `unchanged = ${JSON.stringify(patterns)}`;
const guarded = (id: string, level: string, ...patterns: string[]) => rule(id, level, list(...patterns));
const matchesNothing = (at: string, pattern: string) =>
  `${at} unchanged "${pattern}" matches no files (fix: create the file or correct the link)\n`;
const required = (cwd: string) => checkSinceMain(cwd, "--require-approval");

test("editing, adding or deleting a listed file needs approval at the rule's level and other files never do", () => {
  const root = branchFromMain({
    "tsconfig.json": "outer\n",
    "my äpp/rules.toml":
      guarded("kept", "block", "tsconfig.json", ".github/workflows/**") + guarded("soft", "warn", "hooks"),
    "my äpp/tsconfig.json": "one\ntwo\n",
    "my äpp/.github/workflows/ci.yml": "one\n",
    "my äpp/.github/workflows/old.yml": "one\n",
    "my äpp/.github/labels.yml": "one\n",
    "my äpp/hooks/deep/pre-commit": "one\n",
    "my äpp/notes.md": "one\n",
  });
  const app = join(root, "my äpp");
  const inside = join(app, "hooks");
  assert.deepEqual(heldtrue(app, "check"), pass());

  writeFiles(root, { "tsconfig.json": "changed\n" });
  writeFiles(app, {
    "tsconfig.json": "one\r\ntwo\r\n",
    "tsconfig.json.bak": "new\n",
    "packages/a/tsconfig.json": "new\n",
    ".github/labels.yml": "changed\n",
  });
  rmSync(join(app, "notes.md"));
  assert.deepEqual(checkSinceMain(inside), pass());

  writeFiles(app, {
    "tsconfig.json": "one\n",
    ".github/workflows/nested/a-name-that-is-longer-than-the-sixty-characters-shown.yml": "new\n",
    "hooks/deep/pre-commit": "two\n",
  });
  rmSync(join(app, ".github/workflows/old.yml"));
  const changed = blocked(
    approval(
      "kept rules.toml:4",
      'file ".github/workflows/nested/a-name-that-is-longer-than-the-sixty-characters-shown.yml" added',
    ) +
      approval("kept rules.toml:4", 'file ".github/workflows/old.yml" deleted') +
      approval("kept rules.toml:4", 'file "tsconfig.json" changed') +
      `warn ${approval("soft rules.toml:8", 'file "hooks/deep/pre-commit" changed')}`,
  );
  assert.deepEqual(checkSinceMain(inside), changed);
  commitAll(root);
  assert.deepEqual(checkSinceMain(inside), changed);
  assert.deepEqual(heldtrue(inside, "check"), pass());
});

test("each listed file is requested and decided separately, and an approval counts once", terminal, () => {
  const root = branchFromMain({
    "rules.toml": guarded("kept", "block", "config/**", "*.toml"),
    "config/a.json": "one\n",
  });
  const [edited, added] = [
    ["kept rules.toml:4", 'file "config/a.json" changed'],
    ["kept rules.toml:4", 'file "config/b.json" added'],
  ] as const;
  const change = () => {
    writeFiles(root, { "config/a.json": "two\n", "config/b.json": "two\n" });
  };
  change();
  const open = blocked(approval(...edited) + approval(...added));
  assert.deepEqual(required(root), open);
  assert.equal(request(root, "kept", "newer runner").code, 0);
  assert.deepEqual(checkSinceMain(root), pass(`warn ${pending(...edited)}warn ${pending(...added)}`));
  assert.deepEqual(required(root), blocked(pending(...edited) + pending(...added)));

  const { code, screen } = review(root, "approve", "reject");
  assert.equal(code, 0, screen);
  for (const part of ["1 of 2", "reason: newer runner", "-one", "+two", "2 of 2", "--- /dev/null", "config/b.json"])
    assert.ok(screen.includes(part), `${part}:\n${screen}`);
  assert.deepEqual(checkSinceMain(root), blocked(rejected(...added)));
  assert.equal(review(root, "approve").code, 0);
  assert.deepEqual(required(root), pass());

  writeFiles(root, { "config/a.json": "three\n" });
  assert.deepEqual(required(root), blocked(approval(...edited)));
  change();
  commitAll(root);
  assert.deepEqual(required(root), pass());

  mergeIntoMain(root);
  assert.deepEqual(required(root), pass());
  git(root, "switch", "--quiet", "main");
  writeFiles(root, { "config/a.json": "one\n" });
  rmSync(join(root, "config/b.json"));
  commitAll(root);
  git(root, "switch", "--quiet", "--create", "again");
  change();
  assert.deepEqual(required(root), open);
});

test("changing the list needs approval and does not hide edits to files it listed before and still lists", () => {
  const boundary = 'boundary = { from = "ui", cannot-import = ["db"] }';
  const root = branchFromMain({
    "rules.toml":
      guarded("narrowed", "block", "tsconfig.json", "package.json") +
      guarded("redrawn", "block", "package.json") +
      guarded("reordered", "block", "tsconfig.json", "package.json") +
      rule("dropped", "block", boundary, list("tsconfig.json")) +
      rule("gained", "block", boundary),
    "tsconfig.json": "{}\n",
    "package.json": "{}\n",
    "ui/view.ts": "",
    "db/client.ts": "",
  });
  writeRules(
    root,
    guarded("narrowed", "block", "tsconfig.json"),
    guarded("redrawn", "block", "*.json"),
    guarded("reordered", "block", "package.json", "tsconfig.json", "package.json"),
    rule("dropped", "block", boundary),
    rule("gained", "block", boundary, list("extra.json")),
  );
  writeFiles(root, { "package.json": '{ "private": true }\n', "extra.json": "{}\n" });
  assert.deepEqual(
    checkSinceMain(root),
    blocked(
      approval("narrowed rules.toml:1", "unchanged list changed") +
        approval("redrawn rules.toml:5", "unchanged list changed") +
        approval("redrawn rules.toml:8", 'file "package.json" changed') +
        approval("reordered rules.toml:12", 'file "package.json" changed') +
        approval("dropped rules.toml:13", "unchanged list removed"),
    ),
  );
  assert.deepEqual(
    heldtrue(root, "explain", "redrawn"),
    pass("redrawn\ndefined: rules.toml:5\npromise: p\nlevel: block\nunchanged: *.json\n"),
  );
});

test("a pattern that matches no file in the repository is reported and never reads outside it", () => {
  const patterns = ["gone.json", "none/**", "{..,none}/outside.json", "build/**", "only.json"];
  const root = branchFromMain({
    ".gitignore": "build/\n",
    "outside.json": "one\n",
    "app/rules.toml": guarded("lost", "warn", ...patterns),
    "app/only.json": "one\n",
  });
  const app = join(root, "app");
  writeFiles(root, { "outside.json": "two\n", "app/build/out.json": "built\n" });
  const report = (...unmatched: string[]) =>
    unmatched.map((pattern) => matchesNothing("lost rules.toml:4", pattern)).join("");
  const unmatched = incomplete(report("build/**", "gone.json", "none/**", "{..,none}/outside.json"));
  assert.deepEqual(heldtrue(app, "check"), unmatched);
  assert.deepEqual(checkSinceMain(app), unmatched);

  rmSync(join(app, "only.json"));
  assert.deepEqual(
    checkSinceMain(app),
    incomplete(
      report("build/**", "gone.json", "none/**", "only.json", "{..,none}/outside.json") +
        `warn ${approval("lost rules.toml:4", 'file "only.json" deleted')}`,
    ),
  );
});

test("git-ignored files count only while git tracks them", () => {
  const root = branchFromMain({ "rules.toml": guarded("kept", "block", "*.env"), "ci.env": "one\n" });
  writeFiles(root, { ".gitignore": "*.env\n", "local.env": "secret\n" });
  assert.deepEqual(checkSinceMain(root), pass());
  writeFiles(root, { "ci.env": "two\n" });
  assert.deepEqual(checkSinceMain(root), blocked(approval("kept rules.toml:4", 'file "ci.env" changed')));
  writeFiles(root, { "ci.env": "one\n" });
  git(root, "rm", "--quiet", "--cached", "ci.env");
  assert.deepEqual(
    checkSinceMain(root),
    incomplete(matchesNothing("kept rules.toml:4", "*.env") + approval("kept rules.toml:4", 'file "ci.env" deleted')),
  );
});

test("binary edits and retargeted symbolic links count as changes of the listed path", () => {
  const root = makeRepository({
    "rules.toml": guarded("kept", "block", "!(configs|rules.toml)"),
    "configs/strict.json": "strict\n",
    "configs/loose.json": "loose\n",
  });
  const link = join(root, "tsconfig.json");
  symlinkSync("configs/strict.json", link);
  symlinkSync(join(root, "configs/strict.json"), join(root, "absolute.json"));
  writeFileSync(join(root, "tool.wasm"), Buffer.from([0, 0xfe]));
  startRepository(root);
  assert.deepEqual(checkSinceMain(root), pass());

  writeFileSync(join(root, "tool.wasm"), Buffer.from([0, 0xff]));
  writeFiles(root, { "configs/other.json": "new\n" });
  rmSync(link);
  symlinkSync("configs/loose.json", link);
  assert.deepEqual(
    checkSinceMain(root),
    blocked(
      approval("kept rules.toml:4", 'file "tool.wasm" changed') +
        approval("kept rules.toml:4", 'file "tsconfig.json" changed'),
    ),
  );
});

test("an approved new block rule opens again when a listed file is edited", terminal, () => {
  const root = branchFromMain({ "rules.toml": "", "hooks/pre-commit": "one\n" });
  const added = blocked(approval("kept rules.toml:1", "block rule added"));
  writeRules(root, guarded("kept", "block", "hooks/**"));
  assert.deepEqual(required(root), added);
  assert.equal(review(root, "approve").code, 0);
  assert.deepEqual(required(root), pass());
  writeFiles(root, { "hooks/.settings": "new\n" });
  assert.deepEqual(required(root), added);
});

test("a listed file whose name is not valid UTF-8 stops the comparison", () => {
  const root = branchFromMain({ "rules.toml": guarded("kept", "block", "hooks"), "hooks/a": "one\n" });
  writeFileSync(Buffer.concat([Buffer.from(`${root}/hooks/`), Buffer.from([0xff])]), "new\n");
  const { code, stderr } = checkSinceMain(root);
  assert.equal(code, 2);
  assert.match(stderr, /is not valid UTF-8/u);
});
