import {
  isAwaitExpression,
  isBinaryExpression,
  isBlock,
  isCallExpression,
  isElementAccessExpression,
  isFunctionLikeDeclaration,
  isIdentifier,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isReturnStatement,
  isStringLiteralLikeNode,
  isTypeOfExpression,
  isVariableDeclaration,
  isVariableStatement,
  NodeFlags,
  SyntaxKind,
} from "typescript/ast";
import type { BinaryExpression, CallExpression, Node, PrefixUnaryExpression, SourceFile } from "typescript/ast";
import { merge, readLiteral, single } from "./constants.ts";
import type { Collection, Constant, Constants } from "./constants.ts";
import { descendants, isNamed, strip } from "./syntax.ts";

export interface Test {
  readonly subject: Node;
  readonly negated: boolean;
  readonly set: Node;
  readonly lookups: readonly Node[];
  readonly collection: Collection | undefined;
}

export interface Found {
  readonly node: Node;
  readonly test: Test;
}

interface Grouped {
  readonly operand: Node;
  readonly test: Test;
}

const KINDS: ReadonlyMap<string, Collection["kind"]> = new Map([
  ["has", "set"],
  ["includes", "array"],
]);
const CHAINS: ReadonlyMap<SyntaxKind, boolean> = new Map([
  [SyntaxKind.BarBarToken, false],
  [SyntaxKind.AmpersandAmpersandToken, true],
]);
const NEGATIONS: ReadonlyMap<SyntaxKind, boolean> = new Map([
  [SyntaxKind.EqualsEqualsEqualsToken, false],
  [SyntaxKind.EqualsEqualsToken, false],
  [SyntaxKind.ExclamationEqualsEqualsToken, true],
  [SyntaxKind.ExclamationEqualsToken, true],
]);
const NORMALIZER = /^(to[A-Z]\w*|trim\w*|charAt|normalize|valueOf)$/u;

export class Decisions {
  readonly #constants: Constants;

  constructor(constants: Constants) {
    this.#constants = constants;
  }

  testsIn(source: SourceFile, path: string): readonly Found[] {
    const seen = new Set<Node>();
    return descendants(source).flatMap((node) => {
      if (seen.has(node)) return [];
      if (isBinaryExpression(node) && CHAINS.has(node.operatorToken.kind)) return this.#chained(node, path, seen);
      const test = isCallExpression(node) ? this.#testOf(node, path) : undefined;
      return test ? [{ node, test }] : [];
    });
  }

  decidedBy(declarations: readonly Node[], path: string): Test | undefined {
    const [expression] = declarations.flatMap(returnedBy);
    return expression && this.#decide(expression, path);
  }

  #chained(chain: BinaryExpression, path: string, seen: Set<Node>): readonly Found[] {
    const negated = CHAINS.get(chain.operatorToken.kind) === true;
    const { operands, links } = flatten(chain);
    for (const link of links) seen.add(link);
    const groups = new Map<string, Grouped[]>();
    for (const operand of operands) {
      const test = this.#testOf(operand, path);
      if (test?.negated !== negated) continue;
      const subject = textOf(test.subject);
      groups.set(subject, [...(groups.get(subject) ?? []), { operand, test }]);
    }
    return [...groups].flatMap(([subject, group]) => {
      for (const node of group.flatMap(({ operand }) => descendants(operand))) seen.add(node);
      const rivals = negated ? unguarded(operands, group) : operands;
      const test = isWidened(rivals, group, subject) ? undefined : union(testsOf(group), negated);
      return test ? [{ node: chain, test }] : [];
    });
  }

  #decide(node: Node, path: string): Test | undefined {
    const value = strip(node);
    if (!isBinaryExpression(value) || !CHAINS.has(value.operatorToken.kind)) return this.#testOf(value, path);
    const negated = CHAINS.get(value.operatorToken.kind) === true;
    const { operands } = flatten(value);
    const rest = negated ? operands.filter((operand) => guardedName(operand) === undefined) : operands;
    const [only, ...others] = rest;
    const test =
      negated && only && others.length === 0
        ? this.#decide(only, path)
        : union(
            rest.map((operand) => this.#testOf(operand, path)),
            negated,
          );
    const guards = negated ? operands.flatMap((operand) => guardedName(operand) ?? []) : [];
    return test && guards.every((name) => name === subjectName(test.subject)) ? test : undefined;
  }

  #testOf(node: Node, path: string): Test | undefined {
    const value = strip(node);
    if (isNot(value)) {
      const test = this.#testOf(value.operand, path);
      return test && { ...test, negated: !test.negated };
    }
    if (isCallExpression(value)) return this.#lookup(value, path);
    return isBinaryExpression(value) ? this.#comparison(value, path) : undefined;
  }

  #lookup({ expression: callee, arguments: [subject, ...others] }: CallExpression, path: string): Test | undefined {
    if (!isPropertyAccessExpression(callee) || subject === undefined || others.length > 0) return undefined;
    const kind = KINDS.get(callee.name.text);
    if (kind === undefined || readLiteral(strip(subject)) !== undefined) return undefined;
    const collection = this.#constants.collectionOf(callee.expression, path);
    const isKnown = collection?.kind === kind;
    const set = callee.expression;
    return { subject, negated: false, set, lookups: [set], collection: isKnown ? collection : undefined };
  }

  #comparison(comparison: BinaryExpression, path: string): Test | undefined {
    const { left, right, operatorToken } = comparison;
    const negated = NEGATIONS.get(operatorToken.kind);
    if (negated === undefined) return undefined;
    const [first, second] = this.#sides(left, right, path);
    const constant = first ?? second;
    if (constant === undefined || (first !== undefined && second !== undefined)) return undefined;
    return { subject: first ? right : left, negated, set: comparison, lookups: [], collection: single(constant) };
  }

  #sides(left: Node, right: Node, path: string): readonly (Constant | undefined)[] {
    const literals = [readLiteral(strip(left)), readLiteral(strip(right))];
    if (literals.some((literal) => literal !== undefined)) return literals;
    return [this.#constants.constantOf(left, path), this.#constants.constantOf(right, path)];
  }
}

export function subjectName(node: Node): string {
  const value = strip(node);
  if (isPropertyAccessExpression(value)) return value.name.text;
  if (isElementAccessExpression(value)) {
    const key = value.argumentExpression;
    return isStringLiteralLikeNode(key) ? key.text : subjectName(value.expression);
  }
  if (isCallExpression(value) && isPropertyAccessExpression(value.expression)) {
    const { expression, name } = value.expression;
    return NORMALIZER.test(name.text) ? subjectName(expression) : name.text;
  }
  if (isBinaryExpression(value)) return subjectName(value.left);
  return isAwaitExpression(value) ? subjectName(value.expression) : value.getText();
}

function returnedBy(declaration: Node): readonly Node[] {
  const value =
    isVariableDeclaration(declaration) && declaration.initializer ? strip(declaration.initializer) : declaration;
  if (!isFunctionLikeDeclaration(value) || value.body === undefined) return [];
  const { body } = value;
  if (!isBlock(body)) return [body];
  const last = body.statements.at(-1);
  const isDirect = body.statements
    .slice(0, -1)
    .every((statement) => isVariableStatement(statement) && (statement.declarationList.flags & NodeFlags.Const) !== 0);
  return isDirect && last && isReturnStatement(last) && last.expression ? [last.expression] : [];
}

function testsOf(group: readonly Grouped[]): readonly Test[] {
  return group.map(({ test }) => test);
}

function unguarded(operands: readonly Node[], group: readonly Grouped[]): readonly Node[] {
  const names = new Set(group.map(({ test }) => subjectName(test.subject)));
  return operands.filter((operand) => !names.has(guardedName(operand) ?? ""));
}

function isWidened(operands: readonly Node[], group: readonly Grouped[], subject: string): boolean {
  const others = operands.filter((operand) => !group.some((member) => member.operand === operand));
  return others.some((operand) => descendants(operand).some((node) => textOf(node) === subject));
}

function union(tests: readonly (Test | undefined)[], negated: boolean): Test | undefined {
  const known = tests.flatMap((test) => (test?.negated === negated ? [test] : []));
  const [first] = known;
  if (first === undefined || known.length < tests.length) return undefined;
  if (new Set(known.map(({ subject }) => textOf(subject))).size > 1) return undefined;
  const unknown = known.find(({ collection }) => collection === undefined);
  const collection = unknown ? undefined : merge(known.flatMap((test) => test.collection ?? []));
  return { ...first, set: (unknown ?? first).set, lookups: known.flatMap(({ lookups }) => lookups), collection };
}

function flatten(chain: BinaryExpression) {
  const links: Node[] = [];
  const operands: Node[] = [];
  const pending: Node[] = [chain];
  for (const node of pending) {
    const value = strip(node);
    if (isBinaryExpression(value) && value.operatorToken.kind === chain.operatorToken.kind) {
      links.push(value);
      pending.push(value.left, value.right);
    } else {
      operands.push(node);
    }
  }
  return { links, operands };
}

function guardedName(operand: Node): string | undefined {
  const node = strip(operand);
  if (isIdentifier(node) || isPropertyAccessExpression(node)) return subjectName(node);
  if (isBinaryExpression(node)) return comparedName(node);
  if (!isNot(node)) return undefined;
  const inner = strip(node.operand);
  return isNot(inner) ? guardedName(inner.operand) : undefined;
}

function comparedName({ left, right, operatorToken }: BinaryExpression): string | undefined {
  const negated = NEGATIONS.get(operatorToken.kind);
  const sides = [strip(left), strip(right)];
  const typed = sides.find(isTypeOfExpression);
  if (negated !== undefined && typed) return subjectName(typed.expression);
  const present = sides.filter((side) => side.kind !== SyntaxKind.NullKeyword && !isNamed(side, "undefined"));
  const [tested] = present;
  return negated === true && tested && present.length === 1 ? subjectName(tested) : undefined;
}

function isNot(node: Node): node is PrefixUnaryExpression {
  return isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken;
}

function textOf(node: Node): string {
  return strip(node).getText();
}
