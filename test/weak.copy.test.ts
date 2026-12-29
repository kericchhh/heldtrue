import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { branchFromMain } from "./git.helpers.ts";
import { blocked, cli, incomplete, invoker, rule, writeFiles } from "./repository.helpers.ts";

const source = (limit: number) => `const LIMIT = ${limit};\nexport const fits = (items) => items <= LIMIT;\n`;
const importing = (from: string, body: string) => `import assert from "node:assert/strict";
import { chmodSync, mkdirSync, renameSync, writeFileSync } from "node:fs";
import { test } from "node:test";
import { fits } from "${from}";
test("fits", async () => { ${body} });
`;
const running = (...command: string[]) => `import { execFileSync } from "node:child_process";
import { test } from "node:test";
test("fits", () => { execFileSync(${command.join(", ")}, "50"]); });
`;
const loose = (from: string) => importing(from, "assert.equal(fits(50), true);");
const backed = (id: string, level: string, file: string, code: string) =>
  rule(id, level, `test = "${file}"`, `code = "${code}"`);

function snapshot(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => join(entry.parentPath, entry.name))
    .filter((path) => !path.startsWith(join(root, ".git/")))
    .toSorted()
    .map((path) => {
      const { mtimeMs, mode } = lstatSync(path);
      return { path, mtimeMs, mode, content: lstatSync(path).isSymbolicLink() ? "" : readFileSync(path, "base64") };
    });
}

function temporaryBeside(root: string): string {
  const directory = join(root, "../temporary");
  mkdirSync(directory);
  return directory;
}

const checkIn = (root: string, temporary: string, ...env: string[]) =>
  invoker(60_000)(root, "env", `TMPDIR=${temporary}`, ...env, process.execPath, cli, "check", "--since", "main");
const weak = (at: string, file: string, change: string) =>
  `${at} weak test "${file}": ${change} still passes (fix: add a case that fails on this change)\n`;

test("changes are tried in a copy that sees uncommitted files and workspace packages, and the copy is removed", () => {
  const root = branchFromMain({
    ".gitignore": "node_modules\nbuild\n",
    "packages/limits/package.json": '{ "name": "@shop/limits", "type": "module", "exports": "./limits.js" }',
    "packages/limits/limits.js": source(10),
    "packages/limits/cli.js": `import { fits } from "./limits.js";
process.exitCode = fits(Number(process.argv[2])) ? 0 : 1;
`,
    "packages/app/package.json": '{ "type": "module" }',
  });
  mkdirSync(join(root, "node_modules/@shop"), { recursive: true });
  symlinkSync("../../packages/limits", join(root, "node_modules/@shop/limits"));
  mkdirSync(join(root, "node_modules/.bin"));
  symlinkSync("../@shop/limits/cli.js", join(root, "node_modules/.bin/linked"));
  const bin = 'import.meta.dirname + "/../../node_modules/.bin';
  const caught = {
    workspace: loose("@shop/limits"),
    linked: running(`process.execPath, [${bin}/linked"`),
    shim: running(`"sh", [${bin}/shim"`),
    environment: `import assert from "node:assert/strict";
import { test } from "node:test";
const { fits } = await import(process.env.LIMITS_HOME + "/limits.js");
test("fits", () => { assert.equal(fits(50), true); });
`,
  };
  const sources = { ...caught, built: loose("./dist/limits.js"), ignored: loose("./build/limits.js") };
  writeFiles(root, {
    "node_modules/.bin/shim": `#!/bin/sh
basedir=$(dirname "$(echo "$0" | sed -e 's,\\\\,/,g')")
exec node  "$basedir/../@shop/limits/cli.js" "$@"
`,
    "packages/limits/limits.js": source(100),
    ...Object.fromEntries(Object.entries(sources).map(([id, text]) => [`packages/app/${id}.test.js`, text])),
    "packages/app/dist/limits.js": source(100),
    "packages/app/build/limits.js": source(100),
    "rules.toml": Object.keys(sources)
      .map((id) => backed(id, "warn", `packages/app/${id}.test.js`, "packages/limits/limits.js#fits"))
      .join(""),
  });
  const temporary = temporaryBeside(root);
  const before = snapshot(root);
  const check = () => checkIn(root, temporary, `LIMITS_HOME=${join(root, "packages/limits")}`);
  const unchecked = 'code "packages/limits/limits.js#fits" not checked: test';
  const expected = incomplete(
    `built rules.toml:25 ${unchecked} "packages/app/built.test.js" passes when it throws ` +
      "(fix: link code that the test runs from source, or check the error message)\n" +
      `ignored rules.toml:30 ${unchecked} "packages/app/ignored.test.js" does not pass in a copy of the working tree ` +
      "(fix: unignore or commit the files it needs)\n" +
      Object.keys(caught)
        .map((id, index) => {
          const change = 'packages/limits/limits.js:1 "100" became "101"';
          return `warn ${weak(`${id} rules.toml:${5 * (index + 1)}`, `packages/app/${id}.test.js`, change)}`;
        })
        .join(""),
  );
  assert.deepEqual(check(), expected);
  assert.deepEqual(check(), expected);
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(readdirSync(temporary), []);
});

test("no run sees what an earlier one left behind, and neither a locked folder nor an unreadable file loses a result", () => {
  const root = branchFromMain({
    "package.json": '{ "type": "module" }',
    "state.txt": "fresh",
    "kept.txt": "kept",
  });
  const temporary = temporaryBeside(root);
  writeFiles(root, {
    "limits.js": `${source(100)}const MOST = 7;\nexport const holds = (items) => items <= MOST;\n`,
    "limits.test.js": `import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fits, holds } from "./limits.js";
const at = (name) => join(import.meta.dirname, name);
const isCopy = !existsSync(at("../temporary"));
test("limits", () => {
  assert.equal(readFileSync(at("state.txt"), "utf8"), "fresh");
  writeFileSync(at("state.txt"), "used");
  renameSync(at("kept.txt"), at("moved.txt"));
  mkdirSync(at("out"));
  mkdirSync(join(tmpdir(), "out"));
  if (isCopy) {
    mkdirSync(at("locked"));
    mkdirSync(at("locked/inner"));
    chmodSync(at("locked"), 0o555);
    if (process.env.PINNED_FOLDER) chmodSync(process.env.PINNED_FOLDER, 0o555);
  }
  assert.equal(fits(50), true);
  assert.deepEqual([5, 7, 8].map(holds), [true, true, false]);
  rmdirSync(join(tmpdir(), "out"));
  rmdirSync(at("out"));
  renameSync(at("moved.txt"), at("kept.txt"));
  writeFileSync(at("state.txt"), "fresh");
});
`,
    "secret.txt": "secret",
    "rules.toml":
      backed("loose", "block", "limits.test.js", "limits.js#fits") +
      backed("pinned", "block", "limits.test.js", "limits.js#holds"),
  });
  chmodSync(join(root, "secret.txt"), 0);
  const expected = blocked(weak("loose rules.toml:5", "limits.test.js", 'limits.js:1 "100" became "101"'));
  assert.deepEqual(checkIn(root, temporary), expected);
  assert.deepEqual(readdirSync(temporary), []);
  const { code, stdout } = checkIn(root, temporary, `PINNED_FOLDER=${temporary}`);
  chmodSync(temporary, 0o755);
  assert.notDeepEqual(readdirSync(temporary), []);
  assert.deepEqual({ code, stdout, stderr: "" }, expected);
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP", "SIGQUIT"] as const) {
  test(`${signal} while a change is tried leaves no copy, no process and no edit`, { timeout: 30_000 }, async () => {
    const root = branchFromMain({ "package.json": '{ "type": "module" }', "limits.js": source(10) });
    const [started, draft] = [join(root, "../runner"), join(root, "../draft")];
    writeFiles(root, {
      "limits.js": source(100),
      "limits.test.js": importing(
        "./limits.js",
        `assert.equal(fits(100), true);
  if (!fits(101)) return;
  mkdirSync(import.meta.dirname + "/locked/inner", { recursive: true });
  chmodSync(import.meta.dirname + "/locked", 0o555);
  writeFileSync("${draft}", String(process.pid));
  renameSync("${draft}", "${started}");
  await new Promise((resolve) => setTimeout(resolve, 20_000));`,
      ),
      "rules.toml": backed("waiting", "block", "limits.test.js", "limits.js#fits"),
    });
    const temporary = temporaryBeside(root);
    const before = snapshot(root);
    const check = spawn(process.execPath, [cli, "check", "--since", "main"], {
      cwd: root,
      stdio: "ignore",
      env: { ...process.env, TMPDIR: temporary },
    });
    const exit = once(check, "exit");
    while (!existsSync(started) && check.exitCode === null) await sleep(50);
    assert.equal(check.exitCode, null);
    const runner = readFileSync(started, "utf8");
    const group = -Number(execFileSync("ps", ["-o", "pgid=", "-p", runner], { encoding: "utf8" }));
    assert.notDeepEqual(readdirSync(temporary), []);
    assert.deepEqual(snapshot(root), before);
    check.kill(signal);
    assert.deepEqual(await exit, [null, signal]);
    await sleep(500);
    assert.throws(() => process.kill(group, 0), { code: "ESRCH" });
    assert.deepEqual(readdirSync(temporary), []);
    assert.deepEqual(snapshot(root), before);
  });
}
