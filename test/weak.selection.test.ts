import assert from "node:assert/strict";
import { test } from "node:test";
import { branchFromMain, writeRules } from "./git.helpers.ts";
import { heldtrueWithRunner } from "./linked-tests.helpers.ts";
import { blocked, error, heldtrue, incomplete, makeRepository, pass, rule, writeFiles } from "./repository.helpers.ts";
import { approval, checkSinceMain, reworded } from "./since.helpers.ts";

const checkSince = (root: string) => heldtrueWithRunner(root, "check", "--since", "main");
const linking = (id: string, link: string, code?: string, level = "block") =>
  rule(id, level, `test = "${link}"`, ...(code === undefined ? [] : [`code = "${code}"`]));
const weak = (at: string, file: string) =>
  `${at} weak test "${file}": limits.ts:1 "100" became "101" still passes (fix: add a case that fails on this change)\n`;

const limits = `const LIMIT = 100;
export const fits = (items: number): boolean => items <= LIMIT;
export const allows = (items: number): boolean => items <= LIMIT;
`;
const probing = (...checks: string[]) => `import assert from "node:assert/strict";
import { test } from "node:test";
import { allows, fits } from "./limits.ts";
test("limit", () => { ${checks.join(" ")} });
test("other", () => { assert.equal(1, 1); });
`;
const loose = probing("assert.equal(fits(50), true);", "assert.equal(allows(50), true);");

test("only a rule that is new, relinked or whose test file changed is tried, and only by check --since", () => {
  const link = (id: string) => `${id}.test.js#limit`;
  const old = ["steady", "reworded", "retested", "recoded", "relinked", "gained"];
  const added = ["fresh", "failing"];
  const root = branchFromMain({
    "limits.ts": limits,
    ...Object.fromEntries(old.map((id) => [`${id}.test.js`, loose])),
    "rules.toml": old
      .map((id) => linking(id, link(id), id === "gained" ? undefined : "limits.ts#fits", "warn"))
      .join(""),
  });
  assert.deepEqual(checkSince(root), pass());

  writeFiles(root, {
    "limits.ts": `${limits}export const more = 1;\n`,
    "retested.test.js": loose.replace("equal(1, 1)", "equal(2, 2)"),
    "fresh.test.js": loose,
    "failing.test.js": probing("assert.equal(fits(50), false);"),
  });
  writeRules(
    root,
    linking("steady", link("steady"), "limits.ts#fits", "warn"),
    reworded(linking("reworded", link("reworded"), "limits.ts#fits", "warn")),
    linking("retested", link("retested"), "limits.ts#fits", "warn"),
    linking("recoded", link("recoded"), "limits.ts#allows", "warn"),
    linking("relinked", "relinked.test.js", "limits.ts#fits", "warn"),
    linking("gained", link("gained"), "limits.ts#fits", "warn"),
    ...added.map((id) => linking(id, link(id), "limits.ts#fits", "warn")),
  );
  const failed =
    'warn failing rules.toml:39 test "failing.test.js" failed "limit" (fix: run node --test failing.test.js)\n';
  assert.deepEqual(heldtrueWithRunner(root, "check"), pass(failed));
  assert.deepEqual(
    checkSince(root),
    pass(
      [
        `warn ${approval("reworded rules.toml:6", "promise changed")}`,
        `warn ${weak("retested rules.toml:15", "retested.test.js")}`,
        `warn ${approval("recoded rules.toml:16", "code link changed")}`,
        `warn ${weak("recoded rules.toml:20", "recoded.test.js")}`,
        `warn ${approval("relinked rules.toml:21", "test link changed")}`,
        `warn ${weak("relinked rules.toml:25", "relinked.test.js")}`,
        `warn ${weak("gained rules.toml:30", "gained.test.js")}`,
        `warn ${weak("fresh rules.toml:35", "fresh.test.js")}`,
        failed,
      ].join(""),
    ),
  );
});

test("removing or changing the code link needs approval at the rule's level and adding one never does", () => {
  const pinned = probing(
    "for (const holds of [fits, allows]) {",
    "assert.equal(holds(50), true); assert.equal(holds(100), true); assert.equal(holds(101), false); }",
  );
  const ids = ["removed", "changed", "added"].flatMap((id) => [id, `soft-${id}`]);
  const rules = (codes: Readonly<Record<string, string | undefined>>) =>
    ids.map((id) => {
      const isSoft = id.startsWith("soft-");
      return linking(id, "limits.test.js", codes[id.replace("soft-", "")], isSoft ? "warn" : "block");
    });
  const root = branchFromMain({
    "limits.ts": limits,
    "limits.test.js": pinned,
    "rules.toml": rules({ removed: "limits.ts#fits", changed: "limits.ts#fits" }).join(""),
  });
  writeRules(root, ...rules({ changed: "limits.ts#allows", added: "limits.ts#fits" }));
  assert.deepEqual(
    checkSince(root),
    blocked(
      approval("removed rules.toml:1", "code link removed") +
        approval("changed rules.toml:9", "code link changed") +
        `warn ${approval("soft-removed rules.toml:5", "code link removed")}` +
        `warn ${approval("soft-changed rules.toml:14", "code link changed")}`,
    ),
  );
});

test("a code link needs a name, a test and an existing file, and explain shows it", () => {
  const load = (text: string) => heldtrue(makeRepository({ "rules.toml": text }), "check");
  const unnamed = 'rules.toml:5: "code" must be a link like "path/to/file#name"';
  assert.deepEqual(load(linking("a", "limits.test.js", "limits.ts")), error(unnamed));
  const untested = load(rule("a", "block", 'code = "limits.ts#fits"'));
  assert.deepEqual([untested.code, untested.stdout], [2, ""]);
  assert.match(untested.stderr, /^rules\.toml:4: rule "a" [^\n]*"test"[^\n]*\n$/u);

  const root = branchFromMain({ "limits.ts": limits, "limits.test.js": loose });
  writeRules(root, linking("a", "limits.test.js", "gone.ts#fits"));
  const missing = incomplete(
    'a rules.toml:5 code "gone.ts" does not exist (fix: create the file or correct the link)\n',
  );
  assert.deepEqual(heldtrueWithRunner(root, "check"), missing);
  assert.deepEqual(checkSinceMain(root), missing);
  writeRules(root, linking("a", "limits.test.js", "limits.ts#fits"));
  assert.match(heldtrueWithRunner(root, "explain", "a").stdout, /^code: limits\.ts#fits$/mu);
});
