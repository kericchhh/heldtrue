import {
  isBinaryExpression,
  isElementAccessExpression,
  isExpressionStatement,
  isStringLiteralLikeNode,
} from "typescript/ast";
import type { Statement } from "typescript/ast";
import type { Parser } from "../compiler/parser.ts";
import { isNamed } from "../compiler/syntax.ts";
import { joinKept } from "./kept-text.ts";
import type { NamedTest, Selection } from "./named-tests.ts";

export interface Versions<Value> {
  readonly before: Value;
  readonly after: Value;
}

interface Format {
  readonly header: string;
  readonly separator: string;
  readonly hint: string;
}

const FORMATS: readonly Format[] = [
  { header: "// Vitest Snapshot ", separator: " > ", hint: " > " },
  { header: "// Jest Snapshot ", separator: " ", hint: ": " },
];
const COUNT = / \d+$/u;
const SPECIAL = /[\\^$.*+?()[\]{}|/]/gu;
const HEADER_LINE = /^\/\/.*\n?/u;

export function selectSnapshots(
  parser: Parser,
  snapshots: Versions<string | undefined>,
  { before, after }: Versions<Selection>,
): Versions<string> | undefined {
  const linked = [...before.linked, ...after.linked];
  const others = [...before.others, ...after.others];
  const [old, current] = [snapshots.before, snapshots.after].map((text) =>
    text === undefined ? "" : keepEntries(parser, text, linked, others),
  );
  return old === undefined || current === undefined ? undefined : { before: old, after: current };
}

function keepEntries(
  parser: Parser,
  text: string,
  linked: readonly NamedTest[],
  others: readonly NamedTest[],
): string | undefined {
  const format = FORMATS.find(({ header }) => text.startsWith(header));
  if (format === undefined) return undefined;
  const source = parser.parse("snapshot.js", text);
  if (source === undefined) return undefined;
  const belongsTo = (tests: readonly NamedTest[]) => {
    const patterns = tests.map((test) => toPattern(test, format));
    return (name: string) => patterns.some((pattern) => pattern.test(name));
  };
  const [isLinked, isOther] = [belongsTo(linked), belongsTo(others)];
  const { statements } = source;
  const ignored = statements.filter((statement) => {
    const name = readKey(statement)?.replace(COUNT, "");
    return name !== undefined && isOther(name) && !isLinked(name);
  });
  return joinKept(source, [statements], new Set(ignored)).replace(HEADER_LINE, "");
}

function readKey(statement: Statement): string | undefined {
  if (!isExpressionStatement(statement) || !isBinaryExpression(statement.expression)) return undefined;
  const { left, right } = statement.expression;
  if (!isElementAccessExpression(left) || !isNamed(left.expression, "exports")) return undefined;
  const { argumentExpression: key } = left;
  return isStringLiteralLikeNode(key) && isStringLiteralLikeNode(right) ? key.text : undefined;
}

function toPattern({ path, isGroup }: NamedTest, { separator, hint }: Format): RegExp {
  const name = path.map((part) => part?.replaceAll(SPECIAL, String.raw`\$&`) ?? ".*").join(separator);
  return new RegExp(`^${name}(?:${isGroup ? separator : hint}.*)?$`, "su");
}
