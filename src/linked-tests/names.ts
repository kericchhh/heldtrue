export const PATH_SEPARATOR = " > ";

export function isNamed(path: readonly (string | undefined)[], name: string): boolean {
  return path.some((part, index) => part === name || path.slice(0, index + 1).join(PATH_SEPARATOR) === name);
}
