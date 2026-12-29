import assert from "node:assert/strict";
import { test } from "node:test";
import { boundary } from "./boundary.helpers.ts";
import { branchFromMain, writeRules } from "./git.helpers.ts";
import { blocked, pass } from "./repository.helpers.ts";
import { approval, checkSinceMain } from "./since.helpers.ts";

const folders = { "ui/view.ts": "", "db/client.ts": "", "api/server.ts": "", "jobs/run.ts": "" };

test("adding to cannot-import needs no approval", () => {
  const rules = (...targets: string[]) =>
    boundary("strict", "block", "ui", ...targets) + boundary("soft", "warn", "ui", ...targets);
  const root = branchFromMain({ ...folders, "rules.toml": rules("db", "api") });
  writeRules(root, rules("jobs", "api", "db"));
  assert.deepEqual(checkSinceMain(root), pass());
});

test("adding to cannot-import does not hide a removed or replaced entry, a new from or a raised level", () => {
  const before = (id: string, level = "block") => boundary(id, level, "ui", "db", "api");
  const root = branchFromMain({
    ...folders,
    "rules.toml": before("replaced") + before("shortened") + before("moved") + before("raised", "warn"),
  });
  writeRules(
    root,
    boundary("replaced", "block", "ui", "db", "jobs"),
    boundary("shortened", "block", "ui", "db"),
    boundary("moved", "block", "ui/view.ts", "db", "api", "jobs"),
    before("raised"),
  );
  assert.deepEqual(
    checkSinceMain(root),
    blocked(
      approval("replaced rules.toml:1", "boundary changed") +
        approval("shortened rules.toml:5", "boundary changed") +
        approval("moved rules.toml:9", "boundary changed") +
        approval("raised rules.toml:13", "level changed from warn to block"),
    ),
  );
});
