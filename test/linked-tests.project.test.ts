import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  describeRunners,
  evidence,
  heldtrueWithRunner,
  manifest,
  passing,
  rerun,
  runnerRepository,
  vitests,
} from "./linked-tests.helpers.ts";
import { blocked, cli, incomplete, invoker, makeRepository, pass } from "./repository.helpers.ts";

const readsLimit = 'process.getBuiltinModule("node:fs").readFileSync("limit.txt", "utf8")';
const caching = {
  vitest: {
    "vitest.config.js": `const transform = (code) => code.replace("LIMIT", () => ${readsLimit});
const cache = { fsModuleCache: true, fsModuleCachePath: "cache" };
const test = { name: "limit", ...cache, experimental: cache };
export default { test: { projects: [{ plugins: [{ name: "limit", transform }], test }] } };
`,
  },
  jest: {
    "jest.config.js":
      'module.exports = { projects: [{ cache: true, transform: { "limit\\\\.js$": "<rootDir>/transform.cjs" } }] };\n',
    "transform.cjs": `exports.process = (code) => ({ code: code.replace("LIMIT", () => ${readsLimit}) });\n`,
  },
};

describeRunners((runner) => {
  const { name, installs, imports } = runner;

  test("a change that only a transform reads is seen by the next check", () => {
    const load = {
      vitest: 'const { limit } = await import("./limit.js");',
      jest: 'const { limit } = require("./limit.js");',
    };
    const root = runnerRepository(installs, {
      "rules.toml": evidence("limit", "block", "a.test.js"),
      ...caching[name],
      "limit.txt": "1",
      "limit.js": name === "jest" ? "exports.limit = LIMIT;\n" : "export const limit = LIMIT;\n",
      "a.test.js": `${imports("expect, test")}${load[name]}\ntest("limited", () => { expect(limit).toBe(1); });\n`,
    });
    assert.deepEqual(heldtrueWithRunner(root, "check"), pass());
    writeFileSync(join(root, "limit.txt"), "2");
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      blocked(`limit rules.toml:4 test "a.test.js" failed "limited" ${rerun(runner, "a.test.js")}`),
    );
    assert.equal(existsSync(join(root, "cache")), false);
  });
});

describeRunners(({ installs }) => {
  test("only the vitest projects with a runner of their own are reported as custom", () => {
    const broken = 'import { test } from "vitest";\ntest("broken", () => { throw new Error("detail"); });\n';
    const root = runnerRepository(installs, {
      "rules.toml":
        evidence("default", "block", "a.test.js") +
        evidence("custom", "block", "custom/a.test.js") +
        evidence("shared", "block", "shared.test.js"),
      "vitest.config.js":
        'export default { test: { projects: [{ test: { name: "default", include: ["*.test.js"] } }, ' +
        '{ test: { name: "custom", include: ["custom/*.test.js", "shared.test.js"], runner: "./runner.js" } }] } };\n',
      "runner.js": 'import { TestRunner } from "vitest";\nexport default class extends TestRunner { runTask() {} }\n',
      "a.test.js": passing,
      "shared.test.js": passing,
      "custom/a.test.js": broken,
    });
    const custom = "uses a custom vitest runner (fix: use the default runner)\n";
    assert.deepEqual(
      heldtrueWithRunner(root, "check"),
      incomplete(
        `custom rules.toml:8 test "custom/a.test.js" ${custom}shared rules.toml:12 test "shared.test.js" ${custom}`,
      ),
    );
  });

  test("a heldtrue installed outside the project uses the project's vitest", () => {
    const home = makeRepository({ "package.json": '{ "type": "module" }' });
    cpSync(dirname(cli), join(home, "dist"), { recursive: true });
    mkdirSync(join(home, "node_modules"));
    const toml = dirname(dirname(fileURLToPath(import.meta.resolve("smol-toml"))));
    symlinkSync(toml, join(home, "node_modules/smol-toml"));
    const root = runnerRepository(installs, {
      "rules.toml": evidence("native", "block", "native.test.js") + evidence("usual", "block", "usual.test.js"),
      "vitest.config.js":
        'export default { test: { projects: [{ test: { name: "usual", include: ["usual.test.js"] } }, ' +
        '{ test: { name: "native", include: ["native.test.js"], experimental: { viteModuleRunner: false } } }] } };\n',
      "native.test.js": passing,
      "usual.test.js": passing,
    });
    assert.deepEqual(invoker(60_000)(root, process.execPath, join(home, "dist/cli.js"), "check"), pass());
  });

  test("finding the config shares a process with the first run only and leaves no trace in it", () => {
    const log = 'process.getBuiltinModule("node:fs").appendFileSync("../log", process.pid + "\\n");\n';
    const root = runnerRepository(installs, {
      "rules.toml": evidence("app", "block", "app/a.test.js"),
      "vitest.config.js": `${log}export default {};\n`,
      "app/package.json": manifest("vitest"),
      "app/vite.config.js": `${log.replace("../log", "../../log")}Object.assign(process.env, { SIDE: "app", PATH: "app" });\nexport default {};\n`,
      "app/a.test.js":
        'import { expect, test } from "vitest";\ntest("clean", () => { expect([process.env.SIDE, process.env.PATH === "app"]).toEqual([undefined, false]); });\n',
    });
    assert.deepEqual(heldtrueWithRunner(root, "check"), pass());
    const [found, first, second, ...others] = readFileSync(join(root, "../log"), "utf8").trimEnd().split("\n");
    assert.deepEqual([first, others], [found, []]);
    assert.notEqual(second, first);
  });
}, vitests);
