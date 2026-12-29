import {
  isBinaryExpression,
  isElementAccessExpression,
  isExpressionStatement,
  isStringLiteralLikeNode,
} from "typescript/ast";
import type { Statement } from "typescript/ast";
import type { Parser } from "../compiler/parser.ts";
import { isNamed } from "../compiler/syntax.ts";
import type { NamedTest } from "../linked-tests/test-calls.ts";
import { joinKept } from "./kept-text.ts";
import type { Kept, Versions } from "./kept-text.ts";
import type { Selection } from "./named-tests.ts";

interface Format {
  readonly header: string;
  readonly separator: string;
  readonly hint: string;
}

interface Pattern {
  readonly literals: readonly string[];
  readonly tail: string;
}

const FORMATS: readonly Format[] = [
  { header: "// Vitest Snapshot ", separator: " > ", hint: " > " },
  { header: "// Jest Snapshot ", separator: " ", hint: ": " },
  { header: "exports[`", separator: " > ", hint: " > " },
];
const COUNT = / \d+$/u;
const HEADER_LINE = /^\/\/.*\n?/u;

export function selectSnapshots(
  parser: Parser,
  snapshots: Versions<string | undefined>,
  { before, after }: Versions<Selection>,
): Versions<Kept> | undefined {
  const linked = [...before.linked, ...after.linked];
  const others = [...before.others, ...after.others];
  const [old, current] = [snapshots.before, snapshots.after].map((text) =>
    text === undefined ? { text: "", cut: [] } : keepEntries(parser, text, linked, others),
  );
  return old === undefined || current === undefined ? undefined : { before: old, after: current };
}

function keepEntries(
  parser: Parser,
  text: string,
  linked: readonly NamedTest[],
  others: readonly NamedTest[],
): Kept | undefined {
  const format = FORMATS.find(({ header }) => text.startsWith(header));
  if (format === undefined) return undefined;
  const source = parser.parse("snapshot.js", text);
  if (source === undefined) return undefined;
  const belongsTo = (tests: readonly NamedTest[]) => {
    const patterns = tests.map((test) => toPattern(test, format));
    return (name: string) => patterns.some((pattern) => matches(name, pattern));
  };
  const [isLinked, isOther] = [belongsTo(linked), belongsTo(others)];
  const { statements } = source;
  const ignored = statements.filter((statement) => {
    const name = readKey(statement)?.replace(COUNT, "");
    return name !== undefined && isOther(name) && !isLinked(name);
  });
  const kept = joinKept(source, [statements], new Set(ignored));
  const [header = ""] = HEADER_LINE.exec(text) ?? [];
  return { text: kept.text.replace(HEADER_LINE, ""), cut: [{ from: 0, to: header.length }, ...kept.cut] };
}

function readKey(statement: Statement): string | undefined {
  if (!isExpressionStatement(statement) || !isBinaryExpression(statement.expression)) return undefined;
  const { left, right } = statement.expression;
  if (!isElementAccessExpression(left) || !isNamed(left.expression, "exports")) return undefined;
  const { argumentExpression: key } = left;
  return isStringLiteralLikeNode(key) && isStringLiteralLikeNode(right) ? key.text : undefined;
}

function toPattern({ path, isGroup }: NamedTest, { separator, hint }: Format): Pattern {
  const literals = [""];
  for (const [index, part] of path.entries()) {
    const joint = index === 0 ? "" : separator;
    const open = `${literals.pop() ?? ""}${joint}`;
    literals.push(...(part === undefined ? [open, ""] : [open + part]));
  }
  return { literals, tail: isGroup ? separator : hint };
}

function matches(name: string, { literals: [head = "", ...rest], tail }: Pattern): boolean {
  const last = rest.pop();
  if (last === undefined) return name === head || name.startsWith(head + tail);
  if (!name.startsWith(head)) return false;
  let end = head.length;
  for (const literal of rest) {
    const at = name.indexOf(literal, end);
    if (at === -1) return false;
    end = at + literal.length;
  }
  return name.includes(last + tail, end) || (name.endsWith(last) && name.length - last.length >= end);
}
