const MAX_TYPO_EDITS = 2;

export function suggestKey(typo: string, knownKeys: readonly string[]): string | undefined {
  const [closest] = knownKeys
    .filter((key) => Math.abs(key.length - typo.length) <= MAX_TYPO_EDITS)
    .map((key) => ({ key, edits: editDistance(typo, key) }))
    .filter(({ edits }) => edits <= MAX_TYPO_EDITS)
    .toSorted((a, b) => a.edits - b.edits);
  return closest?.key;
}

function editDistance(from: string, to: string): number {
  let previous = Array.from({ length: to.length + 1 }, (_, index) => index);
  for (const [row, fromUnit] of from.split("").entries()) {
    const current = [row + 1];
    for (const [column, toUnit] of to.split("").entries()) {
      const deletion = (previous[column + 1] ?? Infinity) + 1;
      const insertion = (current[column] ?? Infinity) + 1;
      const substitution = (previous[column] ?? Infinity) + (fromUnit === toUnit ? 0 : 1);
      current.push(Math.min(deletion, insertion, substitution));
    }
    previous = current;
  }
  return previous[to.length] ?? Infinity;
}
