export interface SourceError {
  readonly line: number;
  readonly message: string;
}

export type Result<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SourceError };

export function succeed<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail(line: number, message: string): Result<never> {
  return { ok: false, error: { line, message } };
}

export function mapValue<T, U>(result: Result<T>, transform: (value: T) => U): Result<U> {
  return result.ok ? succeed(transform(result.value)) : result;
}
