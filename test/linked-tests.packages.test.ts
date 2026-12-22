import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { evidence, heldtrueWithRunner, install, manifest, passing, rerun, runners } from "./linked-tests.helpers.ts";
import type { Runner } from "./linked-tests.helpers.ts";
import { incomplete, makeRepository, pass } from "./repository.helpers.ts";

test("the import, then the nearest listing inside the repository, chooses an installed supported runner", () => {
  const bare = 'test("fine", () => {});\n';
  const old = (name: string, version: string) => ({
    [`packages/old-${name}/package.json`]: manifest(name),
    [`packages/old-${name}/node_modules/${name}/package.json`]: JSON.stringify({ name, version }),
    [`packages/old-${name}/a.test.js`]: bare,
  });
  const root = makeRepository({
    "../package.json": manifest("vitest"),
    "../vitest.config.js": 'export default { test: { setupFiles: "./gone.js" } };\n',
    "../jest.config.js": 'throw new Error("detail");\n',
    "rules.toml":
      evidence("none", "warn", "packages/none/a.test.js") +
      evidence("both", "warn", "packages/both/a.test.js") +
      evidence("imported", "block", "packages/both/imported.test.ts") +
      evidence("nearest", "block", "packages/both/nested/a.test.js") +
      evidence("no-vitest", "warn", "packages/vitest/a.test.js") +
      evidence("no-jest", "warn", "packages/jest/a.test.js") +
      evidence("import-only", "warn", "packages/none/imported.test.ts") +
      evidence("old-vitest", "warn", "packages/old-vitest/a.test.js") +
      evidence("old-jest", "warn", "packages/old-jest/a.test.js"),
    "packages/none/package.json": "{}",
    "packages/none/a.test.js": bare,
    "packages/none/imported.test.ts": passing,
    "packages/both/package.json": manifest("vitest", "jest"),
    "packages/both/a.test.js": bare,
    "packages/both/vite.config.js": "export default { define: { SIDE: '\"both\"' } };\n",
    "packages/both/imported.test.ts":
      'import { expect, test } from "vitest";\ntest("defined", () => { expect(SIDE).toBe("both"); });\n',
    "packages/both/nested/package.json": manifest("jest"),
    "packages/both/nested/a.test.js": bare,
    "packages/vitest/package.json": manifest("vitest"),
    "packages/vitest/a.test.js": bare,
    "packages/jest/package.json": manifest("jest"),
    "packages/jest/a.test.js": bare,
    ...old("vitest", "4.3.2"),
    ...old("jest", "29.7.0"),
  });
  install(join(root, "packages/both"), "vitest", "jest");
  const missing = (name: string) => `needs ${name}, which is not installed (fix: install the project's dependencies)\n`;
  assert.deepEqual(
    heldtrueWithRunner(root, "check"),
    incomplete(
      'none rules.toml:4 test "packages/none/a.test.js" has no supported runner ' +
        "(fix: add vitest 5 or jest 30 to package.json)\n" +
        'both rules.toml:8 test "packages/both/a.test.js" has both vitest and jest ' +
        '(fix: import from "vitest" or list one runner)\n' +
        `no-vitest rules.toml:20 test "packages/vitest/a.test.js" ${missing("vitest")}` +
        `no-jest rules.toml:24 test "packages/jest/a.test.js" ${missing("jest")}` +
        `import-only rules.toml:28 test "packages/none/imported.test.ts" ${missing("vitest")}` +
        'old-vitest rules.toml:32 test "packages/old-vitest/a.test.js" needs vitest 5, found 4.3.2 (fix: upgrade vitest)\n' +
        'old-jest rules.toml:36 test "packages/old-jest/a.test.js" needs jest 30, found 29.7.0 (fix: upgrade jest)\n',
    ),
  );
});

test("a package without a config of its own runs from the nearest one above it, whichever runner it uses", () => {
  const options = '{ setupFiles: ["./setup.js"] }';
  const own = {
    vitest: {
      "package.json": manifest("vitest"),
      "vite.config.js": `const test = ${options};\nexport default () => ({ test });\n`,
    },
    jest: { "package.json": '{ "devDependencies": { "jest": "30" }, "jest": { "setupFiles": ["./setup.js"] } }' },
  };
  const decoys = { vitest: "jest.config.js", jest: "vite.config.js" };
  const workspace = ({ name, imports, config }: Runner) => {
    const setup = (side: string) => `globalThis.side = "${side}";\n`;
    const checks = (side: string) =>
      `${imports("expect, test")}test("setup", () => { expect(globalThis.side).toBe("${side}"); });\n` +
      'test("broken", () => { throw new Error("detail"); });\n';
    return {
      "shared/package.json": manifest(name),
      [`shared/${decoys[name]}`]: 'throw new Error("detail");\n',
      "shared/a.test.js": checks("root"),
      [`near/${name}.config.js`]: config(options),
      "near/setup.js": setup("near"),
      "near/app/package.json": manifest(name),
      "near/app/vite.config.js":
        "export default { build: { rolldownOptions: { output: { codeSplitting: { groups: [{ test: /vendor/ }] } } } } };\n",
      "near/app/a.test.js": checks("near"),
      ...Object.fromEntries(Object.entries(own[name]).map(([file, content]) => [`own/${file}`, content])),
      "own/setup.js": setup("own"),
      "own/a.test.js": checks("own"),
    };
  };
  const root = makeRepository({
    "rules.toml": runners
      .flatMap(({ name }) =>
        ["shared", "near/app", "own"].map((directory, index) =>
          evidence(`${name}-${index}`, "warn", `${name}/${directory}/a.test.js`),
        ),
      )
      .join(""),
    "package.json": '{ "jest": { "setupFiles": ["./setup.js"] } }',
    "vitest.config.js": `export default { test: ${options} };\n`,
    "setup.js": 'globalThis.side = "root";\n',
    ...Object.fromEntries(
      runners.flatMap((runner) =>
        Object.entries(workspace(runner)).map(([file, content]) => [`${runner.name}/${file}`, content]),
      ),
    ),
  });
  install(root, "vitest", "jest");
  const expected = runners.flatMap((runner, index) => {
    const { name } = runner;
    const failed = (id: number, directory: string, fix: string) =>
      `warn ${name}-${id} rules.toml:${12 * index + 4 * id + 4} test "${name}/${directory}/a.test.js" failed "broken" ${fix}`;
    return [
      failed(0, "shared", rerun(runner, `${name}/shared/a.test.js`)),
      failed(1, "near/app", rerun(runner, "app/a.test.js", `${name}/near`)),
      failed(2, "own", rerun(runner, "a.test.js", `${name}/own`)),
    ];
  });
  assert.deepEqual(heldtrueWithRunner(root, "check"), pass(expected.join("")));
});
