import { win32 } from "node:path";
import { abbreviate, quote } from "../shared/quote.ts";
import { fail, mapValue, succeed } from "../shared/result.ts";
import type { Result } from "../shared/result.ts";
import { suggestKey } from "./suggest.ts";
import { readToml, tableFields } from "./toml.ts";
import type { TomlField } from "./toml.ts";

export type Level = "warn" | "block";

export const LINK_KINDS = ["test", "prove"] as const;
export const EVIDENCE_KINDS = [...LINK_KINDS, "boundary", "unchanged"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export interface Link {
  readonly file: string;
  readonly fragment?: string;
  readonly line: number;
}

export interface ImportBoundary {
  readonly from: string;
  readonly cannotImport: readonly string[];
  readonly line: number;
}

export interface LinkBoundary {
  readonly key: "owner" | "derived";
  readonly file: string;
  readonly name: string;
  readonly line: number;
}

export type Boundary = ImportBoundary | LinkBoundary;

export interface FileList {
  readonly patterns: readonly string[];
  readonly line: number;
}

export interface Rule {
  readonly id: string;
  readonly line: number;
  readonly promise: string;
  readonly level: Level;
  readonly test?: Link;
  readonly code?: Link;
  readonly prove?: Link;
  readonly boundary?: Boundary;
  readonly unchanged?: FileList;
}

export interface RulesSource {
  readonly text: string;
  readonly rules: readonly Rule[];
}

type RuleFields = Omit<Rule, "id" | "line">;
type BoundaryFields = Omit<ImportBoundary, "line"> & Readonly<Record<LinkBoundary["key"], LinkBoundary>>;
type FieldReaders<Fields> = Readonly<Record<string, (field: TomlField) => Result<Partial<Fields>>>>;

const DEFAULT_LEVEL: Level = "warn";
const DOT_SEGMENT_OR_TRAILING_SLASH = /(^|[\\/])\.\.?([\\/]|$)|[\\/]$/u;

const RULE_READERS: FieldReaders<RuleFields> = {
  promise: (field) => mapValue(readText(field), (promise) => ({ promise })),
  level: (field) => mapValue(readLevel(field), (level) => ({ level })),
  test: (field) => mapValue(readLink(field), (test) => ({ test })),
  code: (field) => mapValue(readNamedLink(field), ({ file, name, line }) => ({ code: { file, fragment: name, line } })),
  prove: (field) => mapValue(readLink(field), (prove) => ({ prove })),
  boundary: (field) => mapValue(readBoundary(field), (boundary) => ({ boundary })),
  unchanged: (field) => mapValue(readFileList(field), (unchanged) => ({ unchanged })),
};
const BOUNDARY_READERS: FieldReaders<BoundaryFields> = {
  from: (field) => mapValue(readText(field), (from) => ({ from })),
  "cannot-import": (field) => mapValue(readTextList(field), (cannotImport) => ({ cannotImport })),
  owner: (field) => mapValue(readNamedLink(field), (link) => ({ owner: { key: "owner", ...link } })),
  derived: (field) => mapValue(readNamedLink(field), (link) => ({ derived: { key: "derived", ...link } })),
};

export function parseRules(source: string): Result<readonly Rule[]> {
  const document = readToml(source);
  if (!document.ok) return document;
  const rules: Rule[] = [];
  for (const field of document.value) {
    const rule = readRule(field);
    if (!rule.ok) return rule;
    rules.push(rule.value);
  }
  return succeed(rules);
}

function readRule(field: TomlField): Result<Rule> {
  const { key: id, line } = field;
  if (!isKebabCase(id)) {
    return fail(line, `rule id ${quote(id)} must be kebab-case, like "undo-restores-state"`);
  }
  const fields = tableFields(field);
  if (fields === undefined) {
    const name = abbreviate(id);
    return fail(line, `"${name}" must be a rule table, written as [${name}]`);
  }
  const draft = readFields(fields, RULE_READERS);
  return draft.ok ? completeRule(id, line, draft.value) : draft;
}

function completeRule(id: string, line: number, draft: Partial<RuleFields>): Result<Rule> {
  const { promise, level = DEFAULT_LEVEL, ...evidence } = draft;
  if (promise === undefined) return fail(line, `rule ${quote(id)} is missing "promise"`);
  if (evidence.code !== undefined && evidence.test === undefined) {
    return fail(evidence.code.line, `rule ${quote(id)} has "code" but no "test": add the test that protects it`);
  }
  if (Object.keys(evidence).length === 0) {
    return fail(line, `rule ${quote(id)} has no evidence: add "test", "prove", "boundary" or "unchanged"`);
  }
  return succeed({ id, line, promise, level, ...evidence });
}

function readBoundary(field: TomlField): Result<Boundary> {
  const fields = tableFields(field);
  if (fields === undefined) {
    return fail(field.line, '"boundary" must be a table with "derived", "owner" or "from" and "cannot-import"');
  }
  const draft = readFields(fields, BOUNDARY_READERS);
  if (!draft.ok) return draft;
  const { from, cannotImport, owner, derived } = draft.value;
  const link = owner ?? derived;
  if (link !== undefined) {
    return Object.keys(draft.value).length === 1
      ? succeed({ ...link, line: field.line })
      : fail(field.line, '"boundary" must have either "derived", "owner" or "from" and "cannot-import"');
  }
  if (from === undefined) return fail(field.line, '"boundary" is missing "from"');
  if (cannotImport === undefined) return fail(field.line, '"boundary" is missing "cannot-import"');
  return succeed({ from, cannotImport, line: field.line });
}

function readNamedLink(field: TomlField): Result<Omit<LinkBoundary, "key">> {
  const link = readLink(field);
  if (!link.ok) return link;
  const { file, fragment: name, line } = link.value;
  return name === undefined
    ? fail(line, `"${field.key}" must be a link like "path/to/file#name"`)
    : succeed({ file, name, line });
}

function readFields<Fields>(fields: readonly TomlField[], readers: FieldReaders<Fields>): Result<Partial<Fields>> {
  const draft: Partial<Fields> = {};
  for (const field of fields) {
    const read = Object.hasOwn(readers, field.key) ? readers[field.key] : undefined;
    if (read === undefined) return rejectUnknownKey(field, Object.keys(readers));
    const part = read(field);
    if (!part.ok) return part;
    Object.assign(draft, part.value);
  }
  return succeed(draft);
}

function readText({ key, line, value }: TomlField): Result<string> {
  return isText(value) ? succeed(value) : fail(line, `"${key}" must be a non-empty string`);
}

function readTextList({ key, line, value }: TomlField): Result<readonly string[]> {
  return isTextList(value) ? succeed(value) : fail(line, `"${key}" must be a non-empty array of non-empty strings`);
}

function readFileList({ key, line, value }: TomlField): Result<FileList> {
  return isTextList(value) && value.every(isFilePattern)
    ? succeed({ patterns: value, line })
    : fail(
        line,
        `"${key}" must be a non-empty array of files, folders or globs, relative and without ".", ".." or a trailing slash`,
      );
}

function readLevel({ line, value }: TomlField): Result<Level> {
  return value === "warn" || value === "block" ? succeed(value) : fail(line, '"level" must be "warn" or "block"');
}

function readLink({ key, line, value }: TomlField): Result<Link> {
  if (typeof value === "string" && /\p{Cc}/u.test(value)) {
    return fail(line, `"${key}" must not contain control characters`);
  }
  const link = typeof value === "string" ? parseLink(value, line) : undefined;
  return link === undefined
    ? fail(
        line,
        `"${key}" must be a link like "path/to/file" or "path/to/file#name", relative and without ".", ".." or a trailing slash`,
      )
    : succeed(link);
}

function parseLink(text: string, line: number): Link | undefined {
  const [file, fragment, ...extra] = text.split("#");
  if (!isRepositoryPath(file) || extra.length > 0) return undefined;
  if (fragment === undefined) return { file, line };
  return isTrimmedText(fragment) ? { file, fragment, line } : undefined;
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value.trim() !== "";
}

function isTrimmedText(value: unknown): value is string {
  return isText(value) && value === value.trim();
}

function isRepositoryPath(value: unknown): value is string {
  return isTrimmedText(value) && win32.parse(value).root === "" && !DOT_SEGMENT_OR_TRAILING_SLASH.test(value);
}

function isFilePattern(value: string): boolean {
  return isRepositoryPath(value) && !/\p{Cc}/u.test(value);
}

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isText);
}

function isKebabCase(text: string): boolean {
  return text.split("-").every((word) => /^[a-z0-9]+$/u.test(word));
}

function rejectUnknownKey({ key, line }: TomlField, knownKeys: readonly string[]): Result<never> {
  const suggestion = suggestKey(key, knownKeys);
  const hint = suggestion === undefined ? "" : `, did you mean "${suggestion}"?`;
  return fail(line, `unknown key ${quote(key)}${hint}`);
}
