import assert from "node:assert/strict";
import { test } from "node:test";
import { owned, changes, aliasedProject } from "./boundary.helpers.ts";
import { blocked, heldtrue, incomplete, makeRepository, pass, toml } from "./repository.helpers.ts";

test("only the owner file changes its state, however the change is written or aliased", () => {
  const direct = [
    "state.count = 1;",
    "state.past[0].n += 1;",
    'state.meta.label ??= "x";',
    "--state.past[0].tags.length;",
    "delete state.meta.label;",
    "[state.count] = [1];",
    "({ n: state.count } = entry);",
    "for (state.count of [1, 2]);",
    "const clear = () => { state.past.length = 0; };",
    "state.past?.push(entry);",
    'state.past["splice"](0);',
    "state.past[0].tags.sort();",
    "state.bytes.fill(1);",
    'state.byId.set("a", entry);',
    "state.tree.clear();",
    "state.seen.add(1);",
    "state.cache.delete(entry);",
    "state.marks.add(entry);",
    "(state as any).past.push(1);",
    "(state.past!).reverse();",
    "Object.assign(state.meta, {});",
    'Object.defineProperty(state, "count", {});',
    "Object.defineProperties(state, {});",
    "Object.setPrototypeOf(state, null);",
    'Reflect.set(state, "count", 1);',
    'Reflect.defineProperty(state, "count", {});',
    'Reflect.deleteProperty(state.meta, "label");',
    "state.past.at(-1)!.n = 1;",
    'state.byId.get("a")!.tags.push("x");',
    "state.past.find(Boolean)!.n++;",
    "{ const last = state.past.findLast(Boolean)!; last.n = 1; }",
    "state.past.slice(1)[0].n = 1;",
    "{ const [found] = state.past.filter(Boolean); found.n = 1; }",
    "for (const item of state.byId.values()) item.n = 1;",
    "for (const [, item] of state.byId.entries()) item.n = 1;",
    "Object.values(state.past).at(0)!.n = 1;",
    "for (const [, item] of Object.entries(state.past)) item.n = 1;",
  ];
  const aliased = [
    "all.history.count++;",
    "history.count++;",
    "renamed.past.pop();",
    "store.history.past.pop();",
    "shared.push(entry);",
    "latest.push(entry);",
    "whole.count++;",
    "{ const h = history; h.count++; }",
    "{ const h = history; const { past } = h; past.shift(); }",
    "{ const { past: [first] } = history; first.n++; }",
    '{ const { meta: { author: writer } } = history; writer.name = "x"; }',
    "{ const { past = [] } = history; past.unshift(entry); }",
    "{ const { count, ...rest } = history; rest.past.push(entry); }",
    "{ const [, ...others] = history.past; others[0].n = 1; }",
    "for (const item of history.past) item.n = 1;",
    'for (const { tags } of history.past) tags.push("x");',
  ];
  const required = [
    "history.past.push(1);",
    "lib.history.count = 1;",
    "lib.history = {};",
    'require("./history").history.count++;',
  ];
  const unclear = [
    "state.past[method]();",
    "state.loose.push(1);",
    "{ const { loose } = state; loose.push(1); }",
    "state.sorted.reverse();",
    "{ const { tags = [] } = state; tags.push(1); }",
  ];
  const stateImport = 'import { history as state } from "./history.ts";';
  const entryImport = 'import { entry } from "./other.ts";';
  const files = {
    "rules.toml": owned("r", "block", "src/history.ts#history"),
    "src/history.ts": toml(
      'import type { Entry } from "./other.ts";',
      "class Log { add(n: number) {} set(n: number) {} push(n: number) {} }",
      "class Tree extends Map<string, Entry> {}",
      "const history = {",
      "  count: 0, past: [] as Entry[], byId: new Map<string, Entry>(), tree: new Tree(), seen: new Set<number>(),",
      "  cache: new WeakMap<object, number>(), marks: new WeakSet<object>(), bytes: new Uint8Array(4), log: new Log(),",
      '  loose: JSON.parse("[]"), meta: { author: { name: "a" } } as { label?: string; author: { name: string } },',
      "  get sorted() { return [1]; }, tags: undefined as number[] | undefined,",
      "};",
      "export { history };",
      "export const record = (entry: Entry) => { history.past.push(entry); history.count++; };",
    ),
    "src/other.ts": toml(
      "export interface Entry { n: number; tags: string[] }",
      "export const entry: Entry = { n: 1, tags: [] };",
      "export const history = { count: 0, past: [entry] };",
    ),
    "src/barrel.ts": toml(
      'export * from "./history.ts";',
      'export { history as renamed } from "./history.ts";',
      'export * as store from "./history.ts";',
    ),
    "src/shared.ts": toml(
      'import { history } from "./history.ts";',
      "export const shared = history.past;",
      "export default history;",
    ),
    "src/latest.ts": toml('import { history } from "./history.ts";', "export default history.past;"),
    "src/direct.ts": toml(stateImport, entryImport, ...direct),
    "src/aliased.ts": toml(
      'import * as all from "./history.ts";',
      'import { history, renamed, store } from "./barrel.ts";',
      'import whole, { shared } from "./shared.ts";',
      'import latest from "./latest.ts";',
      entryImport,
      ...aliased,
    ),
    "src/required.js": toml(
      'const { history } = require("./history");',
      'const lib = require("./history");',
      ...required,
    ),
    "src/view.tsx": toml(
      'import { history } from "./history";',
      "export const Undo = () => <button onClick={() => history",
      "  .past.pop()}>undo</button>;",
    ),
    "src/unclear.ts": toml(stateImport, "declare const method: string;", ...unclear),
    "node_modules/dep/index.js": toml('import { history } from "../../src/history.ts";', "history.count++;"),
    "src/kept.ts": toml(
      'import { history as state, record } from "./history.ts";',
      'import { entry, history } from "./other.ts";',
      'import "./gone.ts";',
      "history.past.push(entry);",
      "record(entry);",
      "console.log(state.count === 1, state.past[0].n, state.past.includes(entry));",
      "[...state.past].sort();",
      "state.past.slice().reverse();",
      "{ const copy = state.past.filter(Boolean); copy.push(entry); }",
      "structuredClone(state).past.push(entry);",
      "Object.assign({}, state);",
      "state.log.add(1); state.log.set(1); state.log.push(1);",
      "{ let n = state.count; n++; }",
      "{ let { count } = state; count += 1; }",
      "{ let past = state.past; past = []; }",
      "{ const { count, ...rest } = state; rest.meta = { author: entry }; delete rest.past; }",
      "{ const [, ...others] = state.past; others.push(entry); }",
      "{ const state = { count: 0, past: [entry] }; state.count++; state.past.pop(); }",
      "const reset = (state: { count: number }) => { state.count = 0; };",
      "reset(state);",
      "{ const box = { state }; box.state.count = 1; }",
      "state.past.forEach((item) => { item.n = 1; });",
    ),
  };
  const changed = (file: string, firstLine: number, lines: readonly string[]) =>
    lines.map((_, index) => changes(`r ${file}:${firstLine + index}`, "history", "src/history.ts"));
  const mayChange = (line: number, more = "") =>
    `r src/unclear.ts:${line} may change "history" (fix: verify it by hand)${more}\n`;
  for (const project of [{}, aliasedProject(toml('import { history } from "@/history";', "history.count++;"))]) {
    const root = makeRepository({ ...files, ...project });
    const expected = [
      ...changed("src/aliased.ts", 6, aliased),
      ...changed("src/direct.ts", 3, direct),
      ...("src/paths.ts" in project ? changed("src/paths.ts", 2, [""]) : []),
      ...changed("src/required.js", 3, required),
      ...changed("src/view.tsx", 2, [""]),
    ];
    assert.deepEqual(
      heldtrue(root, "explain", "r"),
      pass(
        "r\ndefined: rules.toml:1\npromise: p\nlevel: block\nboundary: only src/history.ts may change history\n" +
          [...expected, ...unclear.map((_, index) => mayChange(index + 3))].map((line) => `problem: ${line}`).join(""),
      ),
    );
    assert.deepEqual(
      heldtrue(root, "check"),
      blocked(
        changes("r src/aliased.ts:6", "history", "src/history.ts", ` (+${expected.length - 1} more)`) +
          mayChange(3, ` (+${unclear.length - 1} more)`),
      ),
    );
  }
});

test("an owner that is not an exported variable is a broken link beside the warnings of a valid one", () => {
  const names = ["absent", "hidden", "nested", "act", "Shape"];
  const root = makeRepository({
    "rules.toml":
      owned("gone", "block", "src/gone.ts#state") +
      names.map((name) => owned(name.toLowerCase(), "block", `src/state.ts#${name}`)).join("") +
      owned("valid", "warn", "src/state.ts#state") +
      owned("sibling", "block", "src/state.ts#sibling") +
      owned("common", "warn", "src/common.cjs#shared"),
    "src/state.ts": toml(
      "const hidden = [];",
      "export function act() { const nested = []; return [hidden, nested]; }",
      "export interface Shape { absent: 1 }",
      "export const state = { n: 0 }, sibling = { n: 0 };",
    ),
    "src/use.ts": toml('import { state, sibling } from "./state.ts";', "state.n = sibling.n;"),
    "src/common.cjs": toml("const shared = { n: 0 };", "module.exports = { shared };"),
    "src/common-use.js": toml(
      'import * as all from "./common.cjs";',
      'const { shared } = require("./common.cjs");',
      "all.shared.n = 1;",
      "shared.n = 1;",
    ),
    "src/lost.ts": toml(
      'import { state as lost } from "@/state";',
      'import { other } from "@/other";',
      'export * from "@/barrel";',
    ),
  });
  assert.deepEqual(
    heldtrue(root, "check"),
    incomplete(
      'gone rules.toml:4 boundary "src/gone.ts" does not exist (fix: create the file or correct the link)\n' +
        names
          .map(
            (name, index) =>
              `${name.toLowerCase()} rules.toml:${8 + index * 4} boundary "src/state.ts" has no exported variable "${name}" ` +
              "(fix: export it from the file or correct the link)\n",
          )
          .join("") +
        'valid src/lost.ts:1 cannot resolve "@/state" (fix: correct the import)\n' +
        ["sibling", "valid", "common"]
          .toSorted()
          .map((id) => `${id} src/lost.ts:3 cannot resolve "@/barrel" (fix: correct the import)\n`)
          .join("") +
        changes("warn common src/common-use.js:3", "shared", "src/common.cjs", " (+1 more)") +
        changes("warn valid src/use.ts:2", "state", "src/state.ts"),
    ),
  );
});
