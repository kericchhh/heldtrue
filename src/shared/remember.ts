export function remember<Args extends readonly unknown[], Value>(read: (...args: Args) => Value) {
  const values = new Map<string, { readonly value: Value }>();
  return (...args: Args): Value => {
    const key = JSON.stringify(args);
    const known = values.get(key) ?? { value: read(...args) };
    values.set(key, known);
    return known.value;
  };
}
