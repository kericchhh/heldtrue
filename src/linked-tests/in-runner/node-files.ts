import { resolve } from "node:path";
import { finished } from "node:stream/promises";
import { run } from "node:test";
import type { ModuleReport, Names, TestReport } from "../call.ts";
import { toPattern } from "../names.ts";

interface Result {
  readonly name: string;
  readonly nesting: number;
  readonly skip?: string | boolean;
  readonly todo?: string | boolean;
  readonly expectFailure?: unknown;
  readonly details: { readonly type?: string; readonly error?: object };
}

const LATE_ERROR = "generated asynchronous activity after the test ended";
const FILTER = /--test[-_](?:only|name|skip)/u;

export async function runFiles(files: readonly string[], names: Names): Promise<readonly ModuleReport[]> {
  if (FILTER.test(process.env.NODE_OPTIONS ?? "")) throw new Error("NODE_OPTIONS filters tests");
  const reports: ModuleReport[] = [];
  for (const file of files) reports.push(await runFile(file, names[file]));
  return reports;
}

async function runFile(file: string, names: readonly string[] | undefined): Promise<ModuleReport> {
  const path = resolve(file);
  const levels: TestReport[][] = [];
  const seen = { fileError: false, lateError: false, summary: false };
  const record = (result: Result) => {
    const { name, nesting, details } = result;
    const isTest = details.type === "suite" || judge(result) === "skipped";
    if (nesting === 0 && name === path && !isTest) {
      seen.fileError ||= details.error !== undefined;
      return;
    }
    const children = levels[nesting + 1] ?? [];
    levels[nesting + 1] = [];
    (levels[nesting] ??= []).push(...report(result, children));
  };
  const stream = run({ files: [path], ...(names && { testNamePatterns: toPattern(names) }) })
    .on("test:pass", record)
    .on("test:fail", record)
    .on("test:diagnostic", ({ message }) => {
      seen.lateError ||= message.includes(LATE_ERROR);
    })
    .on("test:summary", (summary) => {
      seen.summary ||= summary.file === path;
    });
  await finished(stream.resume());
  const tests = levels[0] ?? [];
  const isTrusted = seen.summary && !seen.fileError && !seen.lateError;
  return {
    file,
    status: tests.length === 0 && seen.fileError ? "unloaded" : "loaded",
    tests: isTrusted ? tests : tests.map((test) => ({ ...test, outcome: "errored" })),
  };
}

function report(result: Result, children: readonly TestReport[]): readonly TestReport[] {
  const inner = children.map(({ path, outcome }) => ({ path: [result.name, ...path], outcome }));
  const outcome = judge(result);
  const own: TestReport = { path: [result.name], outcome };
  if (result.details.type !== "suite") return [own, ...inner];
  if (outcome === "skipped") return inner.length === 0 ? [own] : inner.map((test) => ({ ...test, outcome }));
  if (outcome === "passed") return inner.length === 0 ? [{ ...own, outcome: "empty" }] : inner;
  return [
    { ...own, outcome: "errored" },
    ...inner.map((test): TestReport => (test.outcome === "failed" ? test : { ...test, outcome: "errored" })),
  ];
}

function judge({ skip, todo, expectFailure, details: { error } }: Result): TestReport["outcome"] {
  if (skip !== undefined || todo !== undefined) return "skipped";
  if (error === undefined) return expectFailure === undefined ? "passed" : "inverted";
  const failure = "failureType" in error ? error.failureType : undefined;
  if (failure === "subtestsFailed") return "passed";
  return failure === "cancelledByParent" ? "errored" : "failed";
}
