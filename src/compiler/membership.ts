import {
  isFunctionDeclaration,
  isFunctionLikeDeclaration,
  isIdentifier,
  isMethodDeclaration,
  isPropertyAssignment,
  isPropertyDeclaration,
  isSourceFile,
  isTypeOfExpression,
  isVariableDeclaration,
  isVariableStatement,
  NodeFlags,
} from "typescript/ast";
import type { Node, SourceFile } from "typescript/ast";
import { bindingsIn, exportedValues, readExported } from "./computations.ts";
import { Constants, idOf } from "./constants.ts";
import type { Collection, Constant, Declared, Member } from "./constants.ts";
import { Decisions, subjectName } from "./decisions.ts";
import type { Found } from "./decisions.ts";
import { readLocals } from "./facts.ts";
import type { Binding } from "./facts.ts";
import { isFromArguments } from "./scope.ts";
import type { Locate } from "./trace.ts";
import { descendants, isNamed, lineOf, nameText, strip } from "./syntax.ts";

export type { Locate } from "./trace.ts";

interface Decided {
  readonly reads: readonly string[];
}

export interface OwnedSet extends Decided {
  readonly values: ReadonlyMap<Member, Constant>;
  readonly heads: readonly string[];
  readonly chain: readonly Declared[];
  readonly subject: string;
  readonly isTypeof: boolean;
  readonly ownName: string;
  readonly text: string;
}

export type Owned = OwnedSet | (Decided & { readonly unknown: string }) | undefined;

export interface Scan {
  readonly copies: readonly { readonly line: number; readonly uses: readonly Binding[] }[];
  readonly aliases: readonly string[];
}

interface Files {
  readonly read: (path: string) => SourceFile;
  readonly text: (path: string) => string;
}

const ESCAPED = /[\\\p{Cc}]/u;
const QUOTED = /["'`]/u;

export class Sets {
  readonly #constants: Constants;
  readonly #decisions: Decisions;
  readonly #text: (path: string) => string;

  constructor({ read, text }: Files, locate: Locate) {
    this.#constants = new Constants(read, locate);
    this.#decisions = new Decisions(this.#constants);
    this.#text = text;
  }

  readOwned(path: string, name: string): Owned {
    const source = this.#constants.source(path);
    const exported = readExported(source, name);
    const test = exported && this.#decisions.decidedBy(exported.declarations, path);
    if (exported === undefined || test === undefined) return undefined;
    const { collection, subject, set, lookups } = test;
    const outside = lookups.filter((lookup) => !isFromArguments(lookup));
    const reads = readExported(source, name, outside)?.reads ?? exported.reads;
    if (collection === undefined) return { reads, unknown: set.getText() };
    return {
      reads,
      values: collection.values,
      heads: collection.heads.map(idOf),
      chain: collection.chain,
      subject: subjectName(subject),
      isTypeof: isTypeOfExpression(strip(subject)),
      ownName: exported.ownName,
      text: set.getText(),
    };
  }

  inspect(path: string, { chain }: OwnedSet) {
    const ids = new Set(chain.map(idOf));
    return this.#constants.borrow(path, (source) => ({
      isChanged: [...ids].some((id) => this.#constants.mutatedIn(path).has(id)),
      exported: source.statements.flatMap(exportedValues).flatMap(([name]) => {
        const declared = this.#constants.exported(path, name);
        return declared && ids.has(idOf(declared)) ? [name] : [];
      }),
    }));
  }

  trace(files: readonly string[], owned: OwnedSet) {
    const names = new Set(owned.chain.flatMap((link) => this.#namesOf(link)));
    const asDefault = owned.chain.filter((link) => this.#namesOf(link).includes("default"));
    const defaults = new Set(asDefault.map(({ path }) => path));
    const pending = new Set(files);
    for (const name of names) {
      for (const file of name === "default" ? [] : pending) {
        if (!this.#text(file).includes(name)) continue;
        pending.delete(file);
        const { isChanged, exported } = this.inspect(file, owned);
        if (isChanged) return { isChanged, defaults };
        if (exported.includes("default")) defaults.add(file);
        for (const other of exported) names.add(other);
      }
    }
    return { isChanged: false, defaults };
  }

  scan(path: string, owned: OwnedSet, names: readonly string[]): Scan | undefined {
    const text = this.#text(path);
    if (!names.some((name) => text.includes(name)) && !holdsAll(text, owned.values)) return undefined;
    return this.#constants.borrow(path, (source) => ({
      copies: this.#copies(source, path, owned),
      aliases: this.#aliases(source, path, owned),
    }));
  }

  #copies(source: SourceFile, path: string, owned: OwnedSet): Scan["copies"] {
    const locals = readLocals(source.statements);
    return this.#decisions
      .testsIn(source, path)
      .filter((found) => isCopy(found, owned))
      .map(({ node }) => ({ line: lineOf(source, node), uses: bindingsIn(descendants(enclosing(node)), locals) }));
  }

  #aliases(source: SourceFile, path: string, owned: OwnedSet): readonly string[] {
    return source.statements
      .filter(isVariableStatement)
      .filter(({ declarationList }) => (declarationList.flags & NodeFlags.Const) !== 0)
      .flatMap((statement) => statement.declarationList.declarations)
      .flatMap((node) => {
        const { name, initializer } = node;
        if (!isIdentifier(name) || initializer === undefined) return [];
        const collection = this.#constants.collectionOf(initializer, path);
        const isAlias = collection !== undefined && isSame(collection, owned);
        return isAlias && !this.#constants.mutatedIn(path).has(idOf({ path, node }))
          ? exportNames(source, name.text)
          : [];
      });
  }

  #namesOf({ path, node }: Declared): readonly string[] {
    if (isPropertyAssignment(node)) return [];
    const name = isVariableDeclaration(node) ? nameText(node.name) : undefined;
    return name === undefined ? ["default"] : exportNames(this.#constants.source(path), name);
  }
}

function isCopy({ node, test: { collection, subject } }: Found, owned: OwnedSet): boolean {
  if (collection === undefined || !isSame(collection, owned)) return false;
  if (isTypeOfExpression(strip(subject)) !== owned.isTypeof) return false;
  return owned.values.size > 2 || subjectName(subject) === owned.subject || isNamedAfter(node, owned.ownName);
}

function isSame({ values, chain }: Collection, owned: OwnedSet): boolean {
  return (
    values.size === owned.values.size &&
    [...values.values()].every((constant) => isSameMember(constant, owned.values.get(constant.value))) &&
    !chain.some((link) => owned.heads.includes(idOf(link)))
  );
}

function isSameMember({ group }: Constant, mine: Constant | undefined): boolean {
  return mine !== undefined && (group === undefined || mine.group === undefined || group === mine.group);
}

function holdsAll(text: string, values: ReadonlyMap<Member, Constant>): boolean {
  return [...values].every(([value, { written }]) => {
    const spelled = String(value);
    if (ESCAPED.test(spelled)) return text.includes("\\");
    return QUOTED.test(spelled) || text.includes(spelled) || text.includes(written);
  });
}

function exportNames(source: SourceFile, local: string): readonly string[] {
  const exported = source.statements
    .flatMap(exportedValues)
    .flatMap(([name, value]) => (isNamed(value, local) ? [name] : []));
  return [local, ...exported];
}

function enclosing(node: Node): Node {
  let current = node;
  while (!isFunctionLikeDeclaration(current) && !isSourceFile(current.parent)) current = current.parent;
  return current;
}

function isNamedAfter(node: Node, name: string): boolean {
  for (let current = node; !isSourceFile(current); current = current.parent) {
    if (declaredName(current) === name) return true;
  }
  return false;
}

function declaredName(node: Node): string | undefined {
  const isDeclaration =
    isVariableDeclaration(node) ||
    isFunctionDeclaration(node) ||
    isPropertyAssignment(node) ||
    isPropertyDeclaration(node) ||
    isMethodDeclaration(node);
  return isDeclaration ? nameText(node.name) : undefined;
}
