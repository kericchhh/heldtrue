import {
  isAccessExpression,
  isArrayLiteralExpression,
  isElementAccessExpression,
  isEnumDeclaration,
  isIdentifier,
  isImportEqualsDeclaration,
  isNewExpression,
  isNumericLiteral,
  isObjectLiteralExpression,
  isPrefixUnaryExpression,
  isPropertyAccessExpression,
  isPropertyAssignment,
  isSpreadElement,
  isStringLiteralLikeNode,
  isVariableDeclaration,
  NodeFlags,
  SyntaxKind,
} from "typescript/ast";
import type {
  AccessExpression,
  EnumDeclaration,
  Node,
  PropertyAccessExpression,
  SourceFile,
  VariableDeclaration,
} from "typescript/ast";
import { exportedValues } from "./computations.ts";
import { NAMESPACE, readFacts, readLocals } from "./facts.ts";
import type { Binding, ModuleFacts, Reference } from "./facts.ts";
import { declaredIn, findLocal, requireBinding } from "./scope.ts";
import type { Locate } from "./trace.ts";
import { remember } from "../shared/remember.ts";
import { accessedName, descendants, isNamed, nameText, strip } from "./syntax.ts";
import { changedObjects } from "./touches.ts";

export type Member = string | number;

export interface Declared {
  readonly path: string;
  readonly node: Node;
  readonly holder?: Declared;
}

export interface Constant {
  readonly value: Member;
  readonly written: string;
  readonly group?: string | undefined;
  readonly chain?: readonly Declared[];
}

export interface Collection {
  readonly kind: "array" | "set";
  readonly values: ReadonlyMap<Member, Constant>;
  readonly heads: readonly Declared[];
  readonly chain: readonly Declared[];
}

type Seen = ReadonlySet<string>;

export class Constants {
  readonly mutatedIn: (path: string) => ReadonlySet<string>;
  readonly #read: (path: string) => SourceFile;
  readonly #sources = new Map<string, SourceFile>();
  readonly #following = new Set<Node>();
  readonly #enums = new Map<EnumDeclaration, ReadonlyMap<string, Constant>>();
  readonly #locate: Locate;
  readonly #imports: (path: string) => ReadonlyMap<string, Binding>;
  readonly #facts: (path: string) => ModuleFacts;

  constructor(read: (path: string) => SourceFile, locate: Locate) {
    this.#read = read;
    this.#locate = locate;
    this.#imports = remember((path: string) => readLocals(this.source(path).statements));
    this.#facts = remember((path: string) => readFacts(this.source(path)));
    this.mutatedIn = remember(
      (path: string) =>
        new Set(
          descendants(this.source(path))
            .flatMap(changedObjects)
            .flatMap((object) => {
              const declared = this.#declarationOf(object, path);
              return declared ? [idOf(declared)] : [];
            }),
        ),
    );
  }

  source(path: string): SourceFile {
    const source = this.#sources.get(path) ?? this.#read(path);
    this.#sources.set(path, source);
    return source;
  }

  borrow<T>(path: string, use: (source: SourceFile) => T): T {
    const isKept = this.#sources.has(path);
    const result = use(this.source(path));
    if (!isKept) this.#sources.delete(path);
    return result;
  }

  collectionOf(node: Node, path: string, seen: Seen = new Set()): Collection | undefined {
    const value = strip(node);
    if (isArrayLiteralExpression(value)) return this.#array(value.elements, path, seen);
    if (!isNewExpression(value) || !isNamed(value.expression, "Set")) return this.#referenced(value, path, seen);
    const [argument] = value.arguments ?? [];
    const inner = argument ? this.collectionOf(argument, path, seen) : merge([]);
    return inner && { ...inner, kind: "set" };
  }

  constantOf(node: Node, path: string, seen: Seen = new Set()): Constant | undefined {
    const value = strip(node);
    const known = readLiteral(value) ?? this.#enumMember(value, path);
    if (known !== undefined) return known;
    const declared = this.#declarationOf(value, path);
    const found = declared && this.#content(declared, seen);
    const constant = found && this.constantOf(found[0], declared.path, found[1]);
    if (declared === undefined || constant === undefined) return undefined;
    const key = isAccessExpression(value) ? accessedName(value) : undefined;
    return fromHolder(declared, { ...constant, written: key ?? value.getText() });
  }

  #referenced(value: Node, path: string, seen: Seen): Collection | undefined {
    const declared = this.#declarationOf(value, path);
    const found = declared && this.#content(declared, seen);
    const inner = found && this.collectionOf(found[0], declared.path, found[1]);
    return inner && { ...inner, heads: [declared, ...inner.heads], chain: [...chainOf(declared), ...inner.chain] };
  }

  #array(elements: readonly Node[], path: string, seen: Seen): Collection | undefined {
    const parts = elements.map((element) => {
      if (isSpreadElement(element)) return this.collectionOf(element.expression, path, seen);
      const constant = this.constantOf(element, path);
      return constant && single(constant);
    });
    if (!parts.every((part) => part !== undefined)) return undefined;
    const merged = merge(parts);
    return parts.length === 1 ? merged : { ...merged, heads: [] };
  }

  #content(declared: Declared, seen: Seen): readonly [Node, Seen] | undefined {
    const id = idOf(declared);
    const value = initialOf(declared.node);
    const isChanged = chainOf(declared).some((link) => this.mutatedIn(link.path).has(idOf(link)));
    if (value === undefined || seen.has(id) || isChanged) return undefined;
    return [value, new Set([...seen, id])];
  }

  #enumMember(value: Node, path: string): Constant | undefined {
    if (!isAccessExpression(value)) return undefined;
    const key = accessedName(value);
    const owner = this.#declarationOf(value.expression, path);
    if (key === undefined || owner === undefined || !isEnumDeclaration(owner.node)) return undefined;
    return this.#enumerated(owner.node, owner.path).get(key);
  }

  #enumerated(declaration: EnumDeclaration, path: string): ReadonlyMap<string, Constant> {
    const known = this.#enums.get(declaration);
    if (known !== undefined) return known;
    const values = new Map<string, Constant>();
    this.#enums.set(declaration, values);
    let next: number | undefined = 0;
    for (const { name, initializer } of declaration.members) {
      const value: Member | undefined = initializer ? this.constantOf(initializer, path)?.value : next;
      const key = nameText(name);
      if (key !== undefined && value !== undefined)
        values.set(key, { value, written: key, group: `${declaration.name.text}.${key}` });
      next = typeof value === "number" ? value + 1 : undefined;
    }
    return values;
  }

  #held(access: AccessExpression, path: string): Declared | undefined {
    const key = accessedName(access);
    const holder = key === undefined ? undefined : this.#declarationOf(access.expression, path);
    const initial = holder && initialOf(holder.node);
    const object = initial && strip(initial);
    if (holder === undefined || object === undefined || !isObjectLiteralExpression(object)) return undefined;
    const node = object.properties.filter(isPropertyAssignment).find(({ name }) => nameText(name) === key);
    return node && { path: holder.path, node, holder };
  }

  #declarationOf(node: Node, path: string): Declared | undefined {
    const value = strip(node);
    if (isPropertyAccessExpression(value)) return this.#namespaced(value, path) ?? this.#held(value, path);
    if (isElementAccessExpression(value)) return this.#held(value, path);
    if (!isIdentifier(value)) return undefined;
    const binding = this.#bindingOf(value.text, value, path);
    if (binding !== undefined) return binding.name === NAMESPACE ? undefined : this.#follow(path, binding);
    const local = findLocal(value, value.text);
    return local && this.#local(local, path);
  }

  #namespaced({ expression, name }: PropertyAccessExpression, path: string): Declared | undefined {
    const binding = isIdentifier(expression) ? this.#bindingOf(expression.text, expression, path) : undefined;
    if (binding === undefined) return undefined;
    if (binding.name === NAMESPACE) return this.#follow(path, { ...binding, name: name.text });
    const target = this.#locate(path, binding.reference);
    if (target === undefined) return undefined;
    const forwarded = this.#facts(target).exports.get(binding.name);
    return forwarded?.name === NAMESPACE ? this.#follow(target, { ...forwarded, name: name.text }) : undefined;
  }

  #bindingOf(name: string, at: Node, path: string): Binding | undefined {
    const local = findLocal(at, name);
    if (local === undefined || isImportEqualsDeclaration(local)) return this.#imports(path).get(name);
    return requireBinding(local);
  }

  #local(node: Node, path: string): Declared | undefined {
    if (isEnumDeclaration(node)) return { path, node };
    if (!isVariableDeclaration(node) || (node.parent.flags & NodeFlags.Const) === 0) return undefined;
    return this.#aliased(node, path) ?? { path, node };
  }

  #aliased(node: VariableDeclaration, path: string): Declared | undefined {
    const value = node.initializer && strip(node.initializer);
    if (value === undefined || !(isIdentifier(value) || isAccessExpression(value))) return undefined;
    if (this.#following.has(node)) return undefined;
    this.#following.add(node);
    const target = this.#declarationOf(value, path);
    this.#following.delete(node);
    return target;
  }

  #follow(path: string, { reference, name }: Binding, seen = new Set<string>()): Declared | undefined {
    const target = this.#locate(path, reference);
    const key = JSON.stringify([target, name]);
    if (target === undefined || seen.has(key)) return undefined;
    seen.add(key);
    return this.exported(target, name, seen);
  }

  exported(path: string, name: string, seen = new Set<string>()): Declared | undefined {
    const { exports, stars } = this.#facts(path);
    const reexported = exports.get(name);
    if (reexported !== undefined) return this.#follow(path, reexported, seen);
    const { statements } = this.source(path);
    const [, value] = statements.flatMap(exportedValues).find(([exported]) => exported === name) ?? [];
    if (value !== undefined) return this.#valueOf(value, path);
    if (!exports.has(name)) return this.#starred(path, name, stars, seen);
    const local = declaredIn(this.source(path), name);
    return local && this.#local(local, path);
  }

  #valueOf(value: Node, path: string): Declared | undefined {
    if (isIdentifier(value)) return this.#declarationOf(value, path);
    return isVariableDeclaration(value) ? this.#local(value, path) : { path, node: value };
  }

  #starred(path: string, name: string, stars: readonly Reference[], seen: Set<string>): Declared | undefined {
    for (const reference of stars) {
      const found = this.#follow(path, { reference, name }, seen);
      if (found !== undefined) return found;
    }
    return undefined;
  }
}

export function idOf({ path, node }: Declared): string {
  return `${path}:${node.pos}`;
}

export function single(constant: Constant): Collection {
  return { kind: "array", values: new Map([[constant.value, constant]]), heads: [], chain: constant.chain ?? [] };
}

export function merge(parts: readonly Collection[]): Collection {
  return {
    kind: "array",
    values: new Map(parts.flatMap(({ values }) => [...values])),
    heads: parts.flatMap(({ heads }) => heads),
    chain: parts.flatMap(({ chain }) => chain),
  };
}

export function readLiteral(node: Node): Constant | undefined {
  if (isStringLiteralLikeNode(node)) return { value: node.text, written: node.text };
  if (isNumericLiteral(node)) return { value: Number(node.text), written: node.getText() };
  if (!isPrefixUnaryExpression(node) || node.operator !== SyntaxKind.MinusToken) return undefined;
  const { operand } = node;
  return isNumericLiteral(operand) ? { value: -Number(operand.text), written: node.getText() } : undefined;
}

function chainOf(declared: Declared): readonly Declared[] {
  return declared.holder ? [declared, ...chainOf(declared.holder)] : [declared];
}

function initialOf(node: Node): Node | undefined {
  return isVariableDeclaration(node) || isPropertyAssignment(node) ? node.initializer : node;
}

function fromHolder({ node, holder }: Declared, constant: Constant): Constant {
  if (!holder) return constant;
  const held = { ...constant, chain: [...chainOf(holder), ...(constant.chain ?? [])] };
  if (typeof held.value !== "number" || !isPropertyAssignment(node) || !isVariableDeclaration(holder.node)) return held;
  return { ...held, group: [nameText(holder.node.name), nameText(node.name)].join(".") };
}
