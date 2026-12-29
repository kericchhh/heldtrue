import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { readKeyTexts } from "../rules/toml.ts";
import { escapeControls, renderLines } from "../shared/quote.ts";
import { inTemporaryDirectory } from "../shared/temporary.ts";
import { gitDiff } from "./git.ts";

export interface FileDiff {
  readonly from: string;
  readonly to: string;
  readonly before: string | undefined;
  readonly after: string | undefined;
  readonly isNewlyLinked?: boolean;
}

const USUAL_CONTEXT = 3;
const WHOLE_FILE = 1_000_000_000;
const PRINTED_LINES = /[^\n\t]+/gu;

export function splitByRule({ before, after, ...files }: FileDiff): (rule: string) => FileDiff {
  const old = before === undefined ? undefined : readKeyTexts(before);
  const current = after === undefined ? undefined : readKeyTexts(after);
  return (rule) => ({ ...files, before: old && (old.get(rule) ?? ""), after: current && (current.get(rule) ?? "") });
}

export function renderDiff({ from, to, before, after, isNewlyLinked = false }: FileDiff): string {
  const old = isNewlyLinked && before === after ? undefined : before;
  const header = renderLines([
    `--- ${old === undefined ? "/dev/null" : from}`,
    `+++ ${after === undefined ? "/dev/null" : to}`,
  ]);
  const hunks = diffTexts(old ?? "", after ?? "", isNewlyLinked ? WHOLE_FILE : USUAL_CONTEXT);
  return header + hunks.replaceAll(PRINTED_LINES, escapeControls);
}

function diffTexts(before: string, after: string, context: number): string {
  if (before === after) return "";
  return inTemporaryDirectory((directory) => {
    writeFileSync(join(directory, "before"), before);
    writeFileSync(join(directory, "after"), after);
    const output = gitDiff(directory, [`--unified=${context}`, "before", "after"]);
    return output.slice(output.indexOf("@@"));
  });
}
