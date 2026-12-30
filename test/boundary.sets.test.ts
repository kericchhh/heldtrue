import assert from "node:assert/strict";
import { test } from "node:test";
import { derived, worksOut } from "./boundary.helpers.ts";
import { heldtrue, incomplete, makeRepository, pass, toml } from "./repository.helpers.ts";

const reported = (root: string, id: string) =>
  heldtrue(root, "explain", id)
    .stdout.split("\n")
    .filter((line) => line.startsWith("problem: "));

const copies = (id: string, name: string, owner: string, places: readonly string[]) =>
  places.map((place) => `problem: ${worksOut(`${id} ${place}`, name, owner).trimEnd()}`);

test("every written form of a linked constant set is reported, and code that shares the set stays silent", () => {
  const all = "[301, 302, 303, 307, 308]";
  const chain = "status === 301 || status === 302 || status === 303 || status === 307 || status === 308";
  const written = [
    "[308, 307, 303, 302, 301].includes(status);",
    `new Set(${all}).has(status);`,
    "(LOCAL as readonly number[]).includes(status);",
    "status === 301 || 302 === status || status == 303 || status === 307 || status === 308;",
    "if (status !== 301 && status !== 302 && status !== 303 && status !== 307 && status !== 308) {}",
    `if ((${chain}) && res) {}`,
    "[301, 302].includes(status) || status === 303 || status === 307 || status === 308;",
    "new Set([...[301, 302], 303, 0x133, 3_08]).has(status);",
    "[HTTP.moved, HTTP.found, HTTP.other, HTTP.temporary, HTTP.permanent].includes(status);",
    "[Code.Moved, Code.Found, Code.Other, Code.Temporary, Code.Permanent].includes(status);",
    "export const follows = (code: number) => !new Set(LOCAL).has(code);",
    "status && !LOCAL.includes(status);",
    "if (status !== undefined && status !== 301 && status !== 302 && status !== 303 && status !== 307 && status !== 308) {}",
  ];
  const root = makeRepository({
    "rules.toml": derived("redirect", "block", "src/status.ts#isRedirect"),
    "src/codes.ts": toml(
      `export const CODES = ${all} as const;`,
      "export const REDIRECTS: ReadonlySet<number> = new Set(CODES);",
      "export const kind = (value: unknown) => toString.call(value);",
    ),
    "src/status.ts": toml(
      'import { REDIRECTS } from "./codes.ts";',
      "export function isRedirect(status: number): boolean {",
      "  return REDIRECTS.has(status);",
      "}",
    ),
    "src/legacy.ts": toml(`export const LEGACY = Object.freeze(${all} as const);`),
    "src/barrel.ts": toml('export { REDIRECTS as moved } from "./codes.ts";', 'export * from "./legacy.ts";'),
    "src/copies.ts": toml(
      "const HTTP = { moved: 301, found: 302, other: 303, temporary: 307, permanent: 308 } as const;",
      "enum Code { Moved = 301, Found = 302, Other = 303, Temporary = 307, Permanent = 308 }",
      "type LOCAL = number; const LOCAL = <const>[301, 302, 303, 307, 308];",
      "declare const status: number; declare const res: { status: number };",
      ...written,
    ),
    "src/copy.js": toml(
      'const { LEGACY: moved } = require("./legacy.ts");',
      "exports.follow = (res) => moved.includes(res.status);",
    ),
    "src/handler.ts": toml(
      'import { LEGACY } from "./barrel.ts";',
      "export const follow = (res: { status: never }) => LEGACY.includes(res.status);",
    ),
    "src/kept.ts": toml(
      'import { CODES, REDIRECTS } from "./codes.ts";',
      'import { moved } from "./barrel.ts";',
      'import { isRedirect } from "./status.ts";',
      "declare const status: number; declare const text: string;",
      "REDIRECTS.has(status); moved.has(status); [...REDIRECTS].includes(status); new Set(moved).has(status);",
      "CODES.includes(status); new Set(CODES).has(status);",
      "[301, 302, 303, 307].includes(status); [301, 302, 303, 307, 308, 309].includes(status);",
      `if (${chain} || status === 309) {}`,
      `if (${chain} || status > 400) {}`,
      "if (status !== null && status !== 301 && status !== 302 && status !== 303 && status !== 307 && status !== res) {}",
      `if (status === undefined || ${chain}) {}`,
      'if (status === 301 || status === 302 || status === 303 || status === 307 || text === "308") {}',
      `for (const code of ${all}) ${all}.indexOf(code);`,
      `${all}.map(String); ${all}.some((code) => code === status);`,
      "export const checked = (code: number) => {",
      "  if (isRedirect(code)) return true;",
      `  return ${all}.includes(code);`,
      "};",
      `const seen = new Set(${all}); seen.add(500); seen.has(status);`,
      `let later = ${all}; later.includes(status);`,
      `new Map(${all}.map((code) => [code, 1])).has(status);`,
      '["301", "302", "303", "307", "308"].includes(text); "301 302 303 307 308".includes(text);',
      "export const listed = (codes: number[]) => codes.includes(301) && codes.includes(302);",
    ),
  });
  const places = [...written.map((_, index) => `src/copies.ts:${index + 5}`), "src/copy.js:2", "src/handler.ts:2"];
  assert.deepEqual(reported(root, "redirect"), copies("redirect", "isRedirect", "src/status.ts", places));
  assert.deepEqual(
    heldtrue(root, "check"),
    pass(worksOut("redirect src/copies.ts:5", "isRedirect", "src/status.ts", ` (+${places.length - 1} more)`)),
  );
});

test("two values need the same tested name, and chains, guards, enums and CommonJS owners count as sets", () => {
  const owners = [
    ["auth", "isAuthError", "src/owners.ts", ["3", "4", "15"]],
    ["web", "isWeb", "src/owners.ts", ["6", "7"]],
    ["settled", "isSettled", "src/owners.ts", ["9", "10", "16", "17"]],
    ["closed", "isClosed", "src/owners.ts", ["11", "12", "19"]],
    ["level", "isLevel", "src/level.js", ["13"]],
    ["admin", "isAdmin", "src/owners.ts", []],
    ["tier", "default", "src/tier.ts", ["18"]],
    ["retried", "isRetried", "src/owners.ts", ["23"]],
    ["role", "hasRole", "src/owners.ts", ["25"]],
    ["step", "isStep", "src/owners.ts", ["26"]],
    ["moved", "isMoved", "src/owners.ts", []],
    ["coded", "isCoded", "src/owners.ts", []],
  ] as const;
  const root = makeRepository({
    "rules.toml": owners.map(([id, name, file]) => derived(id, "warn", `${file}#${name}`)).join(""),
    "src/owners.ts": toml(
      "export const isAuthError = (status: number) => status === 401 || status === 403;",
      'const PROTOCOLS = ["http:", "https:"] as const;',
      "export function isWeb(protocol: unknown): boolean {",
      '  return typeof protocol === "string" && (PROTOCOLS as readonly string[]).includes(protocol);',
      "}",
      'const SETTLED = new Set(["paid", "refunded", "void"]);',
      "export const isSettled = (order: { state: string }) => SETTLED.has(order.state);",
      "export enum Stage { Done = 5, Shipped, Closed }",
      "export function isClosed(stage: Stage) {",
      "  return stage === Stage.Done || stage === Stage.Shipped || stage === Stage.Closed;",
      "}",
      'const admins = new Set(process.env.ADMINS?.split(","));',
      "export const isAdmin = (user: { id: string }) => admins.has(user.id);",
      "export const HTTP = { retried: [20, 21, 22] } as const;",
      "export const isRetried = (status: number) => HTTP.retried.includes(status);",
      "export const hasRole = (user: { roles: string[] }, role: string) => user.roles.includes(role);",
      "enum Step {",
      "  S0 = 30,",
      ...Array.from({ length: 39 }, (_, index) => `  S${index + 1} = Step.S${index},`),
      "}",
      "export const isStep = (code: number) => [Step.S39, 31, 32].includes(code);",
      'export const MOVED = ["moved", "gone", "lost"];',
      "export const isMoved = (page: { state: string }) => MOVED.includes(page.state);",
      "export const CODES = { first: 51, second: 52, third: 53 };",
      "export const isCoded = (res: { code: number }) => [CODES.first, CODES.second, CODES.third].includes(res.code);",
    ),
    "src/level.js": toml('exports.isLevel = (level) => ["low", "mid", "high"].includes(level);'),
    "src/tier.ts": toml('export default (tier: string) => ["free", "pro", "team"].includes(tier);'),
    "src/use.ts": toml(
      'import { HTTP, Stage } from "./owners.ts";',
      "declare const res: { status: number; state: string; id: string }; declare const url: URL; declare const name: string; declare const code: number;",
      "res.status === 401 || res.status === 403;",
      "[403, 401].includes(res.status!);",
      "code === 401 || code === 403;",
      'url.protocol === "http:" || url.protocol === "https:";',
      'new Set(["https:", "http:"]).has(url.protocol.toLowerCase());',
      '["http:", "https:"].includes(name);',
      '["void", "paid", "refunded"].includes(res.state);',
      '["void", "paid", "refunded"].includes(name);',
      "[5, 6, 7].includes(code);",
      "[Stage.Closed, Stage.Done, Stage.Shipped].includes(code);",
      '["high", "mid", "low"].includes(name);',
      '["a", "b", "c"].includes(res.id);',
      "export function isAuthError(code: number) { return code === 401 || code === 403; }",
      'export function isSettled(order: { state: string }) { return order.state === "paid"; }',
      'export const view = { isSettled: (order: { state: string }) => ["paid", "refunded", "void"].includes(order.state) };',
      '["team", "pro", "free"].includes(name);',
      "namespace Vendor { enum Stage { Done = 5, Shipped, Closed } [Stage.Done, Stage.Shipped, Stage.Closed].includes(code); }",
      "enum Phase { Done = 5, Shipped, Closed } [Phase.Done, Phase.Shipped, Phase.Closed].includes(code);",
      "const RANK = { low: 5, mid: 6, top: 7 } as const; [RANK.low, RANK.mid, RANK.top].includes(code);",
      "namespace Other { enum Stage { Open = 5, Held, Late } [Stage.Open, Stage.Held, Stage.Late].includes(code); }",
      "[22, 20, 21].includes(code);",
      "new Set(HTTP.retried).has(code); HTTP.retried.includes(code);",
      "namespace Mirror { export function hasRole(member: { roles: string[] }) { return member.roles.length > 0; } }",
      "[32, 31, 30].includes(code);",
      '["lost", "gone", "moved"].includes(name);',
      'import { ns } from "./barrel.ts"; ns.MOVED.push("new");',
      "[53, 52, 51].includes(code);",
      'import { CODES } from "./owners.ts"; CODES.first = 50;',
    ),
    "src/barrel.ts": toml('export * as ns from "./owners.ts";'),
  });
  for (const [id, name, file, lines] of owners) {
    const places = lines.map((line) => `src/use.ts:${line}`);
    assert.deepEqual(reported(root, id), copies(id, name, file, places), id);
  }
});

test("a set that is not constant, or another kind of function, is never a pass", () => {
  const kinds =
    "derived supports functions that read properties, or whose whole result is a test for membership in a constant set";
  const unknown = (set: string) => `"${set}" is not a constant set of strings or numbers`;
  const cases = [
    ["built", "isBuilt", unknown("built")],
    ["grown", "isGrown", unknown("grown")],
    ["shared", "isShared", unknown("SHARED")],
    ["spread", "isSpread", unknown("[...extra(), 'a', 'b']")],
    ["listed", "isListed", unknown("names")],
    ["current", "isCurrent", unknown("current")],
    ["known", "isKnown", unknown("PACKAGED")],
    ["one", "isPaid", "a set needs two values or more to tell its copies apart"],
    ["api", "isApi", kinds],
    ["query", "hasQuery", kinds],
    ["long", "isLong", kinds],
    ["table", "NAMES", kinds],
    ["loop", "isLoop", unknown("first")],
    ["level", "isLevel", unknown("levels")],
    ["flag", "isFlag", unknown("FLAGS")],
    ["colour", "isColour", unknown("COLOURS")],
    ["held", "isHeld", unknown("HELD.codes")],
    ["static", "isStatic", unknown("Codes.all")],
    ["cycle", "isCycle", unknown("[Cycle.A, Cycle.B]")],
    ["lone", "isLone", "a set needs two values or more to tell its copies apart"],
  ] as const;
  const root = makeRepository({
    "rules.toml": cases.map(([id, name]) => derived(id, "block", `src/owners.ts#${name}`)).join(""),
    "src/owners.ts": toml(
      'import { PACKAGED } from "pkg";',
      'import levels from "./levels.ts";',
      'import { FLAGS } from "./flags.ts";',
      'import { BASE } from "./base.ts";',
      "declare function extra(): string[];",
      'const built = new Set(process.env.NAMES?.split(","));',
      "export const isBuilt = (name: string) => built.has(name);",
      'const grown = new Set(["a", "b", "c"]);',
      'grown.add("d");',
      "export const isGrown = (name: string) => grown.has(name);",
      'export const SHARED = ["a", "b", "c"];',
      "export const isShared = (name: string) => SHARED.includes(name);",
      "export const isSpread = (name: string) => [...extra(), 'a', 'b'].includes(name);",
      "export const isListed = (names: string[], name: string) => names.includes(name);",
      'let current = ["a", "b", "c"];',
      "export const isCurrent = (name: string) => current.includes(name);",
      "export const isKnown = (name: string) => PACKAGED.includes(name);",
      'export const isPaid = (state: string) => ["paid"].includes(state);',
      'export const isApi = (path: string) => ["/api", "/rpc"].some((prefix) => path.startsWith(prefix));',
      'export const hasQuery = (url: string) => url.includes("?");',
      'export const NAMES = ["a", "b", "c"];',
      "export const isLong = (name: string) => NAMES.includes(name) && name.length > 3;",
      "const first: string[] = second;",
      "const second: string[] = first;",
      "export const isLoop = (name: string) => first.includes(name);",
      "export const isLevel = (name: string) => levels.includes(name);",
      "export const isFlag = (name: string) => FLAGS.includes(name);",
      'const COLOURS = [...BASE, "blue"];',
      "export const isColour = (name: string) => COLOURS.includes(name);",
      "const HELD = { codes: [601, 602, 603] };",
      "HELD.codes.push(604);",
      "export const isHeld = (code: number) => HELD.codes.includes(code);",
      "class Codes { static all = [701, 702, 703]; }",
      "export const isStatic = (all: number) => Codes.all.includes(all);",
      "enum Cycle { A = Cycle.A, B = 1 }",
      "export const isCycle = (code: number) => [Cycle.A, Cycle.B].includes(code);",
      'export const isLone = (state: string) => state === "paid";',
    ),
    "src/levels.ts": toml('const LEVELS = ["low", "mid", "high"];', "export default LEVELS;"),
    "src/flags.ts": toml('export const FLAGS = ["alpha", "beta", "gamma"];'),
    "src/barrel.ts": toml('export { FLAGS as T } from "./flags.ts";'),
    "src/base.ts": toml('export const BASE = ["red", "green"];'),
    "src/register.ts": toml(
      'import { SHARED } from "./owners.ts";',
      'import x from "./levels.ts";',
      'import { T } from "./barrel.ts";',
      'import { BASE } from "./base.ts";',
      'SHARED.push("d");',
      'x.push("top");',
      'T.push("delta");',
      'BASE.push("pink");',
    ),
    "src/use.ts": toml(
      "declare const name: string;",
      '["a", "b", "c"].includes(name); ["a", "b", "c", "d"].includes(name); ["paid"].includes(name);',
    ),
    "node_modules/pkg/index.js": 'exports.PACKAGED = ["a", "b"];\n',
  });
  assert.deepEqual(
    heldtrue(root, "check"),
    incomplete(
      cases
        .map(
          ([id, name, reason], index) =>
            `${id} rules.toml:${index * 4 + 4} boundary "${name}" cannot be analysed: ${reason} (fix: verify it by hand)\n`,
        )
        .join(""),
    ),
  );
});
