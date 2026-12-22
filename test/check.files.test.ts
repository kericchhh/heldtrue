import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { closeSync, mkdirSync, openSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { test } from "node:test";
import { error, heldtrue, incomplete, makeRepository, pass, toml, verified } from "./repository.helpers.ts";
import { checkRepository } from "../src/commands/check.ts";

const maxBytes = 4 * 1024 * 1024;

test("checks through a relative symlink close descriptors after success and failure", async () => {
  const root = makeRepository({
    "rules.toml": toml("[r]", 'promise="p"', 'prove="a.ts#é"'),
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
  assert.deepEqual(
    await checkRepository(alias, verified),
    incomplete(
      'r rules.toml:3 prove "a.ts" cannot be read (is not valid UTF-8) (fix: link to a readable text file in the repository)\n',
    ),
  );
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
    [
      "dir",
      "is a directory",
      (path) => {
        mkdirSync(path);
      },
    ],
    [
      "outside",
      "is outside the repository",
      (path) => {
        symlinkSync("../repo-evil/file", path);
      },
    ],
    [
      "outside/file",
      "is outside the repository",
      (path) => {
        symlinkSync("../repo-evil", join(path, ".."));
      },
    ],
    [
      "large",
      "is larger than 4 MiB",
      (path) => {
        writeFileSync(path, Buffer.alloc(maxBytes + 1));
      },
    ],
    [
      "loop",
      "has too many symbolic links",
      (path) => {
        symlinkSync(path, path);
      },
    ],
    ["x".repeat(256), "has a name that is too long", () => undefined],
    ["fault", "unexpected error", () => undefined],
  ];
  if (spawnSync("mkfifo").error === undefined) {
    cases.push([
      "fifo",
      "is not a regular file",
      (path) => {
        assert.equal(spawnSync("mkfifo", [path]).status, 0);
      },
    ]);
  }
  const resolve = realpathSync.native;
  t.mock.method(realpathSync, "native", (path: string) => {
    if (basename(path) === "fault") throw Object.assign(new Error("disk failure"), { code: "EIO" });
    return resolve(path);
  });
  for (const [name, reason, create] of cases) {
    const repo = makeRepository({
      "../repo-evil/file": "",
      "rules.toml": toml("[r]", 'promise="p"', `test="${name}"`),
    });
    create(join(repo, name));
    const file = name.length > 60 ? "x".repeat(60) + "..." : name;
    assert.deepEqual(
      await checkRepository(repo, verified),
      incomplete(
        `r rules.toml:3 test "${file}" cannot be read (${reason}) (fix: link to a readable text file in the repository)\n`,
      ),
    );
  }
});

test("check reuses shared fragment matches across hundreds of rules", async () => {
  const rules = Array.from({ length: 400 }, (_, i) => toml(`[rule-${i}]`, 'promise="p"', 'prove="shared.ts#undo"'));
  const root = makeRepository({ "rules.toml": rules.join(""), "shared.ts": "undoAll ".repeat(50_000) + "undo" });
  const start = performance.now();
  assert.deepEqual(await checkRepository(root, verified), pass());
  assert.ok(performance.now() - start < 1000);
});
