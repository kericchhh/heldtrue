import { parse, TomlDate, TomlError } from "smol-toml";
import { fail, mapValue, succeed } from "../shared/result.ts";
import type { Result } from "../shared/result.ts";

interface Position {
  readonly line: number;
  readonly offset: number;
}

interface KeyLocation extends Position {
  readonly nested: ReadonlyMap<string, KeyLocation>;
}

interface MutableKeyLocation extends Position {
  readonly nested: Map<string, MutableKeyLocation>;
}

interface KeyOccurrence {
  readonly path: readonly string[];
  readonly offset: number;
  readonly isTableHeader: boolean;
}

export interface TomlField extends KeyLocation {
  readonly key: string;
  readonly value: unknown;
}

type TomlTable = Readonly<Record<string, unknown>>;

const LOCATED_DEPTH = 3;
const SEPARATORS = " \t\r\n\uFEFF,";

export function readToml(source: string): Result<readonly TomlField[]> {
  return mapValue(parseTable(source), (table) => locateFields(table, locateKeys(source)));
}

export function readKeyTexts(validSource: string): ReadonlyMap<string, string> {
  const texts = new Map<string, string>();
  let end = 0;
  for (const { path, offset } of findKeys(validSource)) {
    if (offset < end) continue;
    end = findUnnested(validSource, offset, "\n");
    const [name = ""] = path;
    texts.set(name, `${texts.get(name) ?? ""}${validSource.slice(offset, end)}\n`);
  }
  return texts;
}

export function tableFields(field: TomlField): readonly TomlField[] | undefined {
  return isTable(field.value) ? locateFields(field.value, field) : undefined;
}

function isTable(value: unknown): value is TomlTable {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof TomlDate);
}

function parseTable(source: string): Result<TomlTable> {
  try {
    return succeed(parse(source));
  } catch (cause) {
    return describeParserFailure(cause);
  }
}

function describeParserFailure(cause: unknown): Result<never> {
  if (!(cause instanceof TomlError)) return fail(1, "Invalid TOML document: the parser failed");
  const [summary = cause.message] = cause.message.split("\n", 1);
  return fail(cause.line, summary);
}

function locateFields(table: TomlTable, location: KeyLocation): readonly TomlField[] {
  return Object.entries(table)
    .map(([key, value]): TomlField => ({ ...(location.nested.get(key) ?? location), key, value }))
    .toSorted((a, b) => a.offset - b.offset);
}

function locateKeys(validSource: string): KeyLocation {
  const root: MutableKeyLocation = { line: 1, offset: 0, nested: new Map() };
  let position: Position = root;
  for (const occurrence of findKeys(validSource)) {
    const { offset } = occurrence;
    position = { line: position.line + countLineFeeds(validSource, position.offset, offset), offset };
    recordKey(root, occurrence, position);
  }
  return root;
}

function recordKey(root: MutableKeyLocation, { path, isTableHeader }: KeyOccurrence, position: Position): void {
  let parent = root;
  for (const [index, key] of path.slice(0, LOCATED_DEPTH).entries()) {
    const known = parent.nested.get(key);
    const isExplicit = isTableHeader && index === path.length - 1;
    const location =
      known === undefined || isExplicit
        ? { ...position, nested: known?.nested ?? new Map<string, MutableKeyLocation>() }
        : known;
    parent.nested.set(key, location);
    parent = location;
  }
}

function* findKeys(source: string): Generator<KeyOccurrence, void> {
  let tablePath: readonly string[] = [];
  let at = skipSeparators(source, 0);
  while (at < source.length) {
    if (source.charAt(at) === "[") {
      const isArray = source.startsWith("[[", at);
      const nameStart = at + (isArray ? 2 : 1);
      const nameEnd = findUnnested(source, nameStart, "]");
      tablePath = readKeyPath(source.slice(nameStart, nameEnd));
      yield { path: tablePath, offset: at, isTableHeader: !isArray };
      at = endOfLine(source, nameEnd);
    } else {
      at = yield* findEntryKeys(source, at, tablePath, "\n");
    }
    at = skipSeparators(source, at);
  }
}

function* findEntryKeys(
  source: string,
  start: number,
  tablePath: readonly string[],
  terminators: string,
): Generator<KeyOccurrence, number> {
  const keyEnd = findUnnested(source, start, "=");
  const path = [...tablePath, ...readKeyPath(source.slice(start, keyEnd))];
  yield { path, offset: start, isTableHeader: false };
  const valueStart = skipSeparators(source, keyEnd + 1);
  if (source.charAt(valueStart) === "{") {
    yield* findInlineTableKeys(source, valueStart + 1, path);
  }
  return findUnnested(source, valueStart, terminators);
}

function* findInlineTableKeys(
  source: string,
  start: number,
  tablePath: readonly string[],
): Generator<KeyOccurrence, void> {
  let at = skipSeparators(source, start);
  while (at < source.length && source.charAt(at) !== "}") {
    at = skipSeparators(source, yield* findEntryKeys(source, at, tablePath, ",}"));
  }
}

function readKeyPath(keyText: string): readonly string[] {
  const parsed = parseTable(`${keyText}=0`);
  const path: string[] = [];
  let remaining: unknown = parsed.ok ? parsed.value : undefined;
  while (isTable(remaining)) {
    const [entry] = Object.entries(remaining);
    if (entry === undefined) break;
    path.push(entry[0]);
    remaining = entry[1];
  }
  return path;
}

function skipSeparators(source: string, from: number): number {
  let at = from;
  while (at < source.length) {
    const character = source.charAt(at);
    if (character === "#") at = endOfLine(source, at);
    else if (SEPARATORS.includes(character)) at += 1;
    else break;
  }
  return at;
}

function findUnnested(source: string, from: number, terminators: string): number {
  let depth = 0;
  let at = from;
  while (at < source.length) {
    const character = source.charAt(at);
    if (depth === 0 && terminators.includes(character)) return at;
    if (character === '"' || character === "'") {
      at = endOfString(source, at, character);
    } else if (character === "#") {
      at = endOfLine(source, at);
    } else {
      depth += nestingChange(character);
      at += 1;
    }
  }
  return at;
}

function nestingChange(character: string): -1 | 0 | 1 {
  if (character === "[" || character === "{") return 1;
  if (character === "]" || character === "}") return -1;
  return 0;
}

function endOfString(source: string, start: number, quote: '"' | "'"): number {
  const isMultiline = source.startsWith(quote.repeat(3), start);
  const delimiter = isMultiline ? quote.repeat(3) : quote;
  let at = start + delimiter.length;
  while (at < source.length && !source.startsWith(delimiter, at)) {
    at += quote === '"' && source.charAt(at) === "\\" ? 2 : 1;
  }
  at += delimiter.length;
  const lastPossibleQuote = at + 2;
  while (at < lastPossibleQuote && source.charAt(at) === quote) at += 1;
  return at;
}

function endOfLine(source: string, from: number): number {
  const lineFeed = source.indexOf("\n", from);
  return lineFeed === -1 ? source.length : lineFeed;
}

function countLineFeeds(source: string, from: number, to: number): number {
  let count = 0;
  for (let at = from; at < to; at += 1) {
    if (source.charAt(at) === "\n") count += 1;
  }
  return count;
}
