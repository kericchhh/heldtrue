import { ALL_BUT_DEFAULT, NAMESPACE } from "../compiler/compiler.ts";
import type { Binding } from "../compiler/compiler.ts";
import type { Modules, Target } from "./modules.ts";

export interface Stop {
  readonly target: Target;
  readonly name: string;
  readonly isUnclear: boolean;
}

export function followReexports(
  modules: Modules,
  start: Target,
  names: readonly string[],
  isStop: (target: Target) => boolean,
): readonly Stop[] {
  const seen = new Set<string>();

  const enter = (file: string, { reference, name, isUnclear = false }: Binding, isDoubtful: boolean): readonly Stop[] =>
    reach(modules.resolve(file, reference), name, isUnclear || isDoubtful);

  const reach = (target: Target, name: string, isUnclear: boolean): readonly Stop[] =>
    isStop(target) ? [{ target, name, isUnclear }] : visit(target, name, isUnclear);

  const visit = ({ file }: Target, name: string, isUnclear: boolean): readonly Stop[] => {
    const key = JSON.stringify([file, name, isUnclear]);
    if (file === undefined || seen.has(key)) return [];
    seen.add(key);
    const isWhole = name === NAMESPACE || name === ALL_BUT_DEFAULT;
    return [
      ...(isWhole ? visitAll(file, name, isUnclear) : visitName(file, name, isUnclear)),
      ...modules.read(file).required.flatMap((reference) => enter(file, { reference, name: NAMESPACE }, true)),
    ];
  };

  const visitAll = (file: string, name: string, isUnclear: boolean): readonly Stop[] => {
    const { exports, stars } = modules.read(file);
    const bindings = [...exports]
      .filter(([exported]) => name === NAMESPACE || exported !== "default")
      .flatMap(([, binding]) => binding ?? []);
    return [...bindings, ...stars.map((reference) => ({ reference, name: ALL_BUT_DEFAULT }))].flatMap((binding) =>
      enter(file, binding, isUnclear),
    );
  };

  const visitName = (file: string, name: string, isUnclear: boolean): readonly Stop[] => {
    const { exports, hasUnknownNames } = modules.read(file);
    const binding = exports.get(name);
    if (binding !== undefined) return enter(file, binding, isUnclear);
    if (exports.has(name) || name === "default") return [];
    const { providers, opaque } = modules.starred(file);
    const targets = providers.get(name);
    if (targets !== undefined) return targets.flatMap((target) => reach(target, name, isUnclear));
    const isDoubtful = isUnclear || opaque.length + (hasUnknownNames ? 1 : 0) > 1;
    return opaque.flatMap((target) => reach(target, name, isDoubtful));
  };

  return dropDoubted(names.flatMap((name) => visit(start, name, false)));
}

function dropDoubted(stops: readonly Stop[]): readonly Stop[] {
  const certain = new Set(
    stops.filter(({ isUnclear }) => !isUnclear).map(({ target }) => target.file ?? target.specifier),
  );
  return stops.filter(({ target, isUnclear }) => !isUnclear || !certain.has(target.file ?? target.specifier));
}
