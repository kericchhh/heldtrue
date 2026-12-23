import { win32 } from "node:path";
import { abbreviate, quote } from "../shared/quote.ts";
import { fail, mapValue, succeed } from "../shared/result.ts";
import type { Result, SourceError } from "../shared/result.ts";
import { suggestKey } from "./suggest.ts";
import { readToml, tableFields } from "./toml.ts";
import type { TomlField } from "./toml.ts";

export type Level = "warn" | "block";

export const EVIDENCE_KINDS = ["test", "prove", "boundary"] as const;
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

export interface Rule {
  readonly id: string;
  readonly line: number;
  readonly promise: string;
  readonly level: Level;
  readonly test?: Link;
  readonly prove?: Link;
  readonly boundary?: Boundary;
}

export interface RulesSource {
  readonly text: string;
  readonly rules: readonly Rule[];
}

type RuleDraft = Partial<Omit<Rule, "id" | "line">>;
type BoundaryDraft = Partial<Omit<ImportBoundary, "line"> & { readonly links: readonly LinkBoundary[] }>;
type FieldReader<Draft, Key> = (draft: Draft, key: Key, field: TomlField) => Result<Draft>;

const RULE_KEYS = ["promise", "level", ...EVIDENCE_KINDS] as const;
const BOUNDARY_KEYS = ["from", "cannot-import", "owner", "derived"] as const;
const DEFAULT_LEVEL: Level = "warn";
const DOT_SEGMENT_OR_TRAILING_SLASH = /(^|[\\/])\.\.?([\\/]|$)|[\\/]$/u;
const LINE_BREAKS = /[\n\r\v\f\u0085\u2028\u2029]+/gu;

type RuleKey = (typeof RULE_KEYS)[number];
type BoundaryKey = (typeof BOUNDARY_KEYS)[number];

const RULE_READERS: Readonly<Record<RuleKey, (field: TomlField) => Result<RuleDraft>>> = {
  promise: (field) => mapValue(readText(field), (promise) => ({ promise })),
  level: (field) => mapValue(readLevel(field), (level) => ({ level })),
  test: (field) => mapValue(readLink(field), (test) => ({ test })),
  prove: (field) => mapValue(readLink(field), (prove) => ({ prove })),
  boundary: (field) => mapValue(readBoundary(field), (boundary) => ({ boundary })),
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

export function formatRuleError(file: string, { line, message }: SourceError): string {
  return `${file}:${line}: ${message}`.replaceAll(LINE_BREAKS, " ");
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
  const draft = readFields(fields, RULE_KEYS, {}, readRuleField);
  return draft.ok ? completeRule(id, line, draft.value) : draft;
}

function completeRule(id: string, line: number, draft: RuleDraft): Result<Rule> {
  const { promise, level = DEFAULT_LEVEL, ...evidence } = draft;
  if (promise === undefined) return fail(line, `rule ${quote(id)} is missing "promise"`);
  if (Object.keys(evidence).length === 0) {
    return fail(line, `rule ${quote(id)} has no evidence: add "test", "prove" or "boundary"`);
  }
  return succeed({ id, line, promise, level, ...evidence });
}

function readRuleField(draft: RuleDraft, key: RuleKey, field: TomlField): Result<RuleDraft> {
  return mapValue(RULE_READERS[key](field), (part) => ({ ...draft, ...part }));
}

function readBoundary(field: TomlField): Result<Boundary> {
  const fields = tableFields(field);
  if (fields === undefined) {
    return fail(field.line, '"boundary" must be a table with "derived", "owner" or "from" and "cannot-import"');
  }
  const draft = readFields(fields, BOUNDARY_KEYS, {}, readBoundaryField);
  if (!draft.ok) return draft;
  const { from, cannotImport, links: [link, ...others] = [] } = draft.value;
  if (link !== undefined) {
    return from === undefined && cannotImport === undefined && others.length === 0
      ? succeed({ ...link, line: field.line })
      : fail(field.line, '"boundary" must have either "derived", "owner" or "from" and "cannot-import"');
  }
  if (from === undefined) return fail(field.line, '"boundary" is missing "from"');
  if (cannotImport === undefined) return fail(field.line, '"boundary" is missing "cannot-import"');
  return succeed({ from, cannotImport, line: field.line });
}

function readBoundaryField(draft: BoundaryDraft, key: BoundaryKey, field: TomlField): Result<BoundaryDraft> {
  if (key === "from") return mapValue(readText(field), (from) => ({ ...draft, from }));
  if (key === "cannot-import") return mapValue(readTextList(field), (cannotImport) => ({ ...draft, cannotImport }));
  return mapValue(readNamedLink(key, field), (link) => ({ ...draft, links: [...(draft.links ?? []), link] }));
}

function readNamedLink(key: LinkBoundary["key"], field: TomlField): Result<LinkBoundary> {
  const link = readLink(field);
  if (!link.ok) return link;
  const { file, fragment: name, line } = link.value;
  return name === undefined
    ? fail(line, `"${key}" must be a link like "path/to/file#name"`)
    : succeed({ key, file, name, line });
}

function readFields<Draft, Key extends string>(
  fields: readonly TomlField[],
  knownKeys: readonly Key[],
  emptyDraft: Draft,
  readField: FieldReader<Draft, Key>,
): Result<Draft> {
  let draft = emptyDraft;
  for (const field of fields) {
    const key = knownKeys.find((known) => known === field.key);
    if (key === undefined) return rejectUnknownKey(field, knownKeys);
    const next = readField(draft, key, field);
    if (!next.ok) return next;
    draft = next.value;
  }
  return succeed(draft);
}

function readText({ key, line, value }: TomlField): Result<string> {
  return isText(value) ? succeed(value) : fail(line, `"${key}" must be a non-empty string`);
}

function readTextList({ key, line, value }: TomlField): Result<readonly string[]> {
  return isTextList(value) ? succeed(value) : fail(line, `"${key}" must be a non-empty array of non-empty strings`);
}

function readLevel({ line, value }: TomlField): Result<Level> {
  return isLevel(value) ? succeed(value) : fail(line, '"level" must be "warn" or "block"');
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

function isTextList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.length > 0 && value.every(isText);
}

function isLevel(value: unknown): value is Level {
  return value === "warn" || value === "block";
}

function isKebabCase(text: string): boolean {
  return text.split("-").every((word) => /^[a-z0-9]+$/u.test(word));
}

function rejectUnknownKey({ key, line }: TomlField, knownKeys: readonly string[]): Result<never> {
  const suggestion = suggestKey(key, knownKeys);
  const hint = suggestion === undefined ? "" : `, did you mean "${suggestion}"?`;
  return fail(line, `unknown key ${quote(key)}${hint}`);
}
