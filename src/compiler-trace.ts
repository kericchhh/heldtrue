import {
  isAccessExpression,
  isAssignmentOperator,
  isAwaitExpression,
  isBinaryExpression,
  isBindingElement,
  isCallExpression,
  isExportAssignment,
  isForOfStatement,
  isIdentifier,
  isPropertyAccessExpression,
  isShorthandPropertyAssignment,
  isVariableDeclaration,
  SyntaxKind,
} from "typescript/ast";
import type { AccessExpression, BindingElement, CallExpression, Node } from "typescript/ast";
import { SymbolFlags, TypeFlags } from "typescript/sync";
import type { Checker, Symbol, Type } from "typescript/sync";
import { readImport } from "./compiler-facts.ts";
import type { Reference } from "./compiler-facts.ts";
import { accessedName, isNamed, isWrapper, nameText } from "./compiler-syntax.ts";
import { changedTargets, MUTATING_METHODS, rootOf, touchedObjects } from "./compiler-touches.ts";

export type Locate = (path: string, reference: Reference) => string | undefined;

interface Value {
  readonly type: Type;
  readonly owned: "whole" | "copy" | undefined;
  readonly isUnclear: boolean;
}

const LIST_METHODS: ReadonlyMap<string, "whole" | "copy"> = new Map([
  ["at", "whole"],
  ["get", "whole"],
  ["find", "whole"],
  ["findLast", "whole"],
  ["slice", "copy"],
  ["filter", "copy"],
  ["values", "copy"],
  ["entries", "copy"],
]);
const COLLECTION = /^(Readonly|Weak)?(Map|Set)$|Array$/u;
const LIBRARY_FILE = /\/lib\.[^/]+\.d\.ts$/u;

export class Tracer {
  readonly #checker: Checker;
  readonly #variable: Symbol;
  readonly #locate: Locate;
  readonly #symbols = new Map<Node, Symbol | undefined>();
  readonly #values = new Map<number, Value | undefined>();

  constructor(checker: Checker, variable: Symbol, locate: Locate) {
    this.#checker = checker;
    this.#variable = variable;
    this.#locate = locate;
  }

  findChanged(nodes: readonly Node[]): readonly { readonly node: Node; readonly isUnclear: boolean }[] {
    const roots = nodes.flatMap(touchedObjects).map(rootOf).filter(isIdentifier);
    const found = this.#checker.getSymbolAtLocation(roots);
    for (const [index, root] of roots.entries()) this.#symbols.set(root, found[index]);
    return nodes.flatMap((node) => {
      const changed = this.#changedValues(node).filter((value) => value?.owned === "whole");
      return changed.length === 0 ? [] : [{ node, isUnclear: changed.every((value) => value?.isUnclear === true) }];
    });
  }

  #changedValues(node: Node): readonly (Value | undefined)[] {
    if (isCallExpression(node) && isAccessExpression(node.expression)) {
      return [this.#traceChangingCall(node.expression, touchedObjects(node)[0])];
    }
    return changedTargets(node).map((target) => {
      const parent = this.#trace(target.expression);
      return parent?.owned ? parent : parent && this.#trace(target);
    });
  }

  #traceChangingCall(callee: AccessExpression, object: Node | undefined): Value | undefined {
    const value = object && this.#trace(object);
    if (value?.owned !== "whole" || object !== callee.expression) return value;
    const method = accessedName(callee);
    if (method !== undefined && this.#isBuiltIn(value.type, method)) return value;
    return this.#mayMutate(value.type, method) && !this.#isElement(callee) ? { ...value, isUnclear: true } : undefined;
  }

  #mayMutate(type: Type, method: string | undefined): boolean {
    return (
      isUntyped(type) || (method === undefined && [...MUTATING_METHODS].some((name) => this.#isBuiltIn(type, name)))
    );
  }

  #isElement(callee: AccessExpression): boolean {
    if (isPropertyAccessExpression(callee)) return false;
    const { flags } = this.#checker.getTypeAtLocation(callee.argumentExpression);
    return (flags & (TypeFlags.NumberLike | TypeFlags.ESSymbolLike)) !== 0;
  }

  #trace(node: Node): Value | undefined {
    const value = this.#follow(node);
    if (value === undefined) return undefined;
    const type = this.#checker.getTypeAtLocation(node);
    return isUntyped(type) ? value : { ...value, type };
  }

  #follow(node: Node): Value | undefined {
    if (isWrapper(node)) return this.#trace(node.expression);
    if (isIdentifier(node)) {
      return this.#traceSymbol(
        this.#symbols.has(node) ? this.#symbols.get(node) : this.#checker.getSymbolAtLocation(node),
      );
    }
    if (isAccessExpression(node)) return this.#member(this.#trace(node.expression), accessedName(node));
    const reference = readImport(isAwaitExpression(node) ? node.expression : node)?.reference;
    if (reference !== undefined) {
      const path = this.#locate(node.getSourceFile().fileName, reference);
      return this.#traceSymbol(path === undefined ? undefined : this.#checker.getSymbolOfSourceFile(path));
    }
    return isCallExpression(node) ? this.#traceListCall(node) : undefined;
  }

  #traceListCall({ expression: callee, arguments: [argument] }: CallExpression): Value | undefined {
    if (!isAccessExpression(callee)) return undefined;
    const method = accessedName(callee) ?? "";
    const owned = LIST_METHODS.get(method);
    if (owned === undefined) return undefined;
    const isObject = owned === "copy" && isNamed(callee.expression, "Object");
    const list = isObject ? argument && this.#trace(argument) : this.#traceBuiltIn(callee.expression, method);
    return list?.owned && { ...list, owned, type: this.#checker.getAnyType() };
  }

  #traceBuiltIn(object: Node, method: string): Value | undefined {
    const value = this.#trace(object);
    return value?.owned && this.#isBuiltIn(value.type, method) ? value : undefined;
  }

  #member(parent: Value | undefined, name: string | undefined): Value | undefined {
    const property = parent && name !== undefined ? this.#checker.getPropertyOfType(parent.type, name) : undefined;
    if (!parent?.owned) return this.#traceSymbol(property);
    const isComputed = property?.declarations.some(
      ({ kind, path }) => kind === SyntaxKind.GetAccessor && !path.includes("/node_modules/"),
    );
    return {
      owned: "whole",
      type: property ? this.#checker.getTypeOfSymbol(property) : this.#checker.getAnyType(),
      isUnclear: parent.isUnclear || isComputed === true,
    };
  }

  #traceSymbol(symbol: Symbol | undefined): Value | undefined {
    if (symbol === undefined || this.#values.has(symbol.id)) return symbol && this.#values.get(symbol.id);
    this.#values.set(symbol.id, undefined);
    const isOwned = symbol.id === this.#variable.id;
    const value =
      isOwned || symbol.flags & SymbolFlags.ValueModule
        ? this.#valueOf(symbol, isOwned ? "whole" : undefined)
        : this.#traceDeclaration(symbol);
    this.#values.set(symbol.id, value);
    return value;
  }

  #valueOf(symbol: Symbol, owned: "whole" | undefined): Value {
    return { type: this.#checker.getTypeOfSymbol(symbol), owned, isUnclear: false };
  }

  #traceDeclaration(symbol: Symbol): Value | undefined {
    const declaration = declarationOf(symbol);
    if (declaration === undefined) return undefined;
    if (isExportAssignment(declaration)) return this.#trace(declaration.expression);
    if (isBinaryExpression(declaration)) return this.#traceAssigned(symbol, declaration.right);
    if (isShorthandPropertyAssignment(declaration)) {
      return this.#traceSymbol(this.#checker.getShorthandAssignmentValueSymbol(declaration));
    }
    if (symbol.flags & SymbolFlags.Alias) return this.#traceSymbol(this.#checker.getImmediateAliasedSymbol(symbol));
    const value = this.#traceVariable(declaration);
    return value?.owned && this.#isReassigned(symbol, declaration) ? { ...value, isUnclear: true } : value;
  }

  #traceAssigned(symbol: Symbol, assigned: Node): Value | undefined {
    const value = this.#trace(assigned);
    return value === undefined && symbol.name === "export=" ? this.#valueOf(symbol, undefined) : value;
  }

  #traceVariable(declaration: Node): Value | undefined {
    if (isBindingElement(declaration)) return this.#traceElement(declaration);
    if (!isVariableDeclaration(declaration)) return undefined;
    const loop = declaration.parent.parent;
    if (isForOfStatement(loop)) return this.#member(this.#trace(loop.expression), undefined);
    return declaration.initializer && this.#trace(declaration.initializer);
  }

  #traceElement({
    parent: pattern,
    dotDotDotToken,
    propertyName,
    name,
    initializer,
  }: BindingElement): Value | undefined {
    const parent = this.#traceVariable(pattern.parent);
    if (dotDotDotToken !== undefined) return parent?.owned && { ...parent, owned: "copy" };
    const value = this.#member(parent, nameText(propertyName ?? name));
    return value && initializer && this.#mayBeMissing(value.type) ? { ...value, isUnclear: true } : value;
  }

  #mayBeMissing(type: Type): boolean {
    return isUntyped(type) || this.#checker.getNonNullableType(type).id !== type.id;
  }

  #isReassigned(symbol: Symbol, declaration: Node): boolean {
    const references = this.#checker.getReferencesToSymbolInFile(declaration.getSourceFile().fileName, symbol);
    return references.some((reference) => {
      const node = reference.resolve();
      return (
        node !== undefined &&
        isBinaryExpression(node.parent) &&
        node.parent.left === node &&
        isAssignmentOperator(node.parent.operatorToken.kind)
      );
    });
  }

  #isBuiltIn(type: Type, method: string): boolean {
    const property = this.#checker.getPropertyOfType(this.#checker.getNonNullableType(type), method);
    if (property === undefined) return false;
    return this.#checker
      .getRootSymbols(property)
      .some(
        (root) =>
          COLLECTION.test(root.getParent()?.name ?? "") &&
          root.declarations.some(({ path }) => LIBRARY_FILE.test(path)),
      );
  }
}

function isUntyped({ flags }: Type): boolean {
  return (flags & TypeFlags.AnyOrUnknown) !== 0;
}

function declarationOf({ valueDeclaration, declarations }: Symbol): Node | undefined {
  return (valueDeclaration ?? declarations[0])?.resolve();
}
