import { toml } from "./repository.helpers.ts";

export const rule = (id: string, level: string, ...evidence: string[]) =>
  toml(`[${id}]`, 'promise = "p"', `level = "${level}"`, ...evidence);

export const approval = (at: string, change: string) =>
  `${at} needs approval: ${change} (fix: ask the user if this was on purpose)\n`;

export function edit(text: string, find: string, replacement: string): string {
  const [before, ...rest] = text.split(find);
  if (before === undefined || rest.length === 0) throw new Error(`nothing to edit: ${find}`);
  return [before, rest.join(find)].join(replacement);
}
