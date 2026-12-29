import { isStringLiteralLikeNode, isTemplateLiteralLikeNode } from "typescript/ast";
import type { Node, SourceFile } from "typescript/ast";
import { descendants } from "../compiler/syntax.ts";
import type { Statements } from "../linked-tests/test-calls.ts";

export interface Range {
  readonly from: number;
  readonly to: number;
}

export interface Versions<Value> {
  readonly before: Value;
  readonly after: Value;
}

export interface Kept {
  readonly text: string;
  readonly cut: readonly Range[];
}

const BLANK_LINE = /(?<![^\n])[ \t]*\n/gu;
const DOCBLOCK = /(?<=^\s*)\/\*[^]*?\*\//u;

export function joinKept(source: SourceFile, lists: readonly Statements[], removed: ReadonlySet<Node>): Kept {
  const [first] = source.statements;
  const breaks = lists.flatMap((statements) => {
    const end = statements.at(-1)?.end ?? statements.pos;
    return [
      ...statements.map((statement) => {
        const from = statement === first ? statement.getStart(source) : statement.pos;
        return { from, to: removed.has(statement) ? statement.end : from };
      }),
      { from: end, to: end },
    ];
  });
  const kept: string[] = [];
  let at = 0;
  for (const { from, to } of breaks.toSorted((a, b) => a.from - b.from)) {
    kept.push(source.text.slice(at, from));
    at = to;
  }
  kept.push(source.text.slice(at));
  return {
    text: kept.flatMap((part) => part.trim() || []).join("\n"),
    cut: breaks.filter(({ from, to }) => from < to),
  };
}

export function dropBlankLines(source: SourceFile): string {
  const docblock = DOCBLOCK.exec(source.text);
  const kept = [
    ...(docblock === null ? [] : [{ from: docblock.index, to: docblock.index + docblock[0].length }]),
    ...descendants(source)
      .filter((node) => isStringLiteralLikeNode(node) || isTemplateLiteralLikeNode(node))
      .map((node) => ({ from: node.getStart(source), to: node.end })),
  ];
  return source.text.replaceAll(BLANK_LINE, (line, at: number) =>
    kept.some(({ from, to }) => from < at && at < to) ? line : "",
  );
}
