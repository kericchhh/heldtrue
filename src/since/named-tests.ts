import type { SourceFile } from "typescript/ast";
import { isNamed } from "../linked-tests/names.ts";
import { readTests } from "../linked-tests/test-calls.ts";
import type { NamedTest, Statements, TestCall } from "../linked-tests/test-calls.ts";
import { joinKept } from "./kept-text.ts";
import type { Range } from "./kept-text.ts";

export interface Selection {
  readonly text: string | undefined;
  readonly cut: readonly Range[];
  readonly linked: readonly NamedTest[];
  readonly others: readonly NamedTest[];
}

const ENVIRONMENT = /@(?:vitest|jest)-environment.*/gu;
export const NOTHING_SELECTED: Selection = { text: undefined, cut: [], linked: [], others: [] };

export function selectTests(source: SourceFile, fragment: string): Selection | undefined {
  const lists: Statements[] = [];
  const linked: TestCall[] = [];
  const others: TestCall[] = [];
  const pending = [readTests(source)];
  for (const scope of pending) {
    lists.push(...scope.lists);
    for (const call of scope.calls) {
      if (isNamed(call.path, fragment)) linked.push(call);
      else if (isOther(call, fragment)) others.push(call);
      else pending.push(call.scope);
    }
  }
  const kept = joinKept(source, lists, new Set(others.flatMap(({ statement }) => statement ?? [])));
  const environment = source.text.match(ENVIRONMENT) ?? [];
  const text = [...environment, kept.text].join("\n");
  return linked.length === 0 ? undefined : { text, cut: kept.cut, linked, others: others.flatMap(flatten) };
}

function isOther({ path, scope }: TestCall, fragment: string): boolean {
  return (
    !path.includes(undefined) && !isNamed(path, fragment) && scope.calls.every((inner) => isOther(inner, fragment))
  );
}

function flatten(call: TestCall): readonly NamedTest[] {
  return call.isGroup ? call.scope.calls.flatMap(flatten) : [call];
}
