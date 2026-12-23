import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { escapeControls } from "../shared/quote.ts";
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

export function renderDiff({ from, to, before, after, isNewlyLinked = false }: FileDiff): string {
  const old = isNewlyLinked && before === after ? undefined : before;
  const header = [`--- ${old === undefined ? "/dev/null" : from}`, `+++ ${after === undefined ? "/dev/null" : to}`].map(
    (line) => `${escapeControls(line)}\n`,
  );
  const hunks = diffTexts(old ?? "", after ?? "", isNewlyLinked ? WHOLE_FILE : USUAL_CONTEXT);
  return header.join("") + hunks.replaceAll(PRINTED_LINES, escapeControls);
}

function diffTexts(before: string, after: string, context: number): string {
  if (before === after) return "";
  const directory = mkdtempSync(join(tmpdir(), "heldtrue-"));
  try {
    writeFileSync(join(directory, "before"), before);
    writeFileSync(join(directory, "after"), after);
    const output = gitDiff(directory, [`--unified=${context}`, "before", "after"]);
    return output.slice(output.indexOf("@@"));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
