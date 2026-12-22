import { execFileSync } from "node:child_process";

const freePaths = [
  /^(?:src|test)\/(?:(?!(?:dist|coverage|node_modules)\/)[\w-]+\/)*[\w-]+(?:\.(?!(?:d|config)\.)[\w-]+)*\.ts$/u,
  /^(?:docs\/)?[\w-]+\.md$/u,
  /^package\.json$/u,
];
const freeManifestKeys = new Set(["version", "description"]);
const testTitle = /\b(?:test|it|describe)\(\s*(?<quote>["'`])(?<title>(?:\\.|(?!\k<quote>).)*)\k<quote>/gsu;
const assertion = /\bassert\b[.(]/gu;
const mayNotGrow = {
  "skipped, only or early-exit tests": /\b(?:skip|only|todo)\s*[(:]|\{\s*(?:skip|only|todo)\s*[,}]|\bprocess\.exit\(/gu,
  "ignore directives":
    /(?:es|ox)lint-disable|@ts-(?:ignore|expect-error|nocheck)|(?:prettier|c8|v8|istanbul|knip)[ -]ignore|jscpd:ignore|nosem|gitleaks:allow|node:coverage/gu,
};
const skipInstruction = /\[(?:skip ci|ci skip|no ci|skip actions|actions skip)\]|^skip-checks:/imu;

function git(...args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8", maxBuffer: 2 ** 28 });
}

function readTree(revision: string, ...paths: string[]): string {
  const files = git("ls-tree", "-r", "-z", "--name-only", revision, "--", ...paths).split("\0");
  return files
    .filter((file) => file.endsWith(".ts"))
    .map((file) => git("show", `${revision}:${file}`))
    .join("\n");
}

function guardedManifest(revision: string): Map<string, string> {
  const manifest: unknown = JSON.parse(git("show", `${revision}:package.json`));
  if (typeof manifest !== "object" || manifest === null) throw new Error("package.json is not an object");
  const guarded = Object.entries(manifest).filter(([key]) => !freeManifestKeys.has(key));
  return new Map(guarded.map(([key, value]) => [key, JSON.stringify(value)]));
}

function escapeCommand(text: string): string {
  return text.replaceAll("%", "%25").replaceAll("\r", "%0D").replaceAll("\n", "%0A");
}

function count(text: string, pattern: RegExp): number {
  return [...text.matchAll(pattern)].length;
}

function findProtectedChanges(base: string, head: string): string[] {
  const changed = git("diff", "--no-renames", "--name-only", "-z", base, head).split("\0").filter(Boolean);
  const files = changed.filter((file) => !freePaths.some((path) => path.test(file)));
  const before = guardedManifest(base);
  const after = guardedManifest(head);
  const keys = [...new Set([...before.keys(), ...after.keys()])].filter((key) => before.get(key) !== after.get(key));
  return [...files, ...keys.map((key) => `package.json "${key}"`)].map((name) => `${name} is protected and changed`);
}

function titles(text: string): Set<string> {
  return new Set([...text.matchAll(testTitle)].map((match) => match.groups?.title ?? ""));
}

function findRemovedTests(base: string, head: string): string[] {
  const before = readTree(base, "test");
  const after = readTree(head, "test");
  const kept = titles(after);
  const removed = [...titles(before)].filter((title) => !kept.has(title)).map((title) => `test removed: ${title}`);
  const [old, now] = [count(before, assertion), count(after, assertion)];
  return now < old ? [...removed, `assertions fell from ${old} to ${now}`] : removed;
}

function findNewEscapes(base: string, head: string): string[] {
  const before = readTree(base, "src", "test");
  const after = readTree(head, "src", "test");
  return Object.entries(mayNotGrow)
    .map(([name, pattern]) => ({ name, old: count(before, pattern), now: count(after, pattern) }))
    .filter(({ old, now }) => now > old)
    .map(({ name, old, now }) => `${name} rose from ${old} to ${now}`);
}

const [target = "origin/main", head = "HEAD"] = process.argv.slice(2);
const base = git("merge-base", target, head).trim();
const problems = [
  ...findProtectedChanges(base, head),
  ...findNewEscapes(base, head),
  ...(skipInstruction.test(git("log", "--format=%B", `${base}..${head}`)) ? ["a commit message skips CI"] : []),
];
for (const notice of findRemovedTests(base, head))
  console.log(`::warning title=Tests removed::${escapeCommand(notice)}`);
for (const problem of problems) console.error(`guard: ${problem}`);
if (problems.length > 0) console.error("guard: only the repository owner may accept these changes");
process.exitCode = problems.length > 0 ? 1 : 0;
