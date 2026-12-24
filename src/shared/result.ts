export interface SourceError {
  readonly line: number;
  readonly message: string;
}

const LINE_BREAKS = /[\n\r\v\f\u0085\u2028\u2029]+/gu;

export type Result<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: SourceError };

export function succeed<T>(value: T): Result<T> {
  return { ok: true, value };
}

export function fail(line: number, message: string): Result<never> {
  return { ok: false, error: { line, message } };
}

export function mapValue<T, U>(result: Result<T>, transform: (value: T) => U): Result<U> {
  return result.ok ? succeed(transform(result.value)) : result;
}

export function formatSourceError(file: string, { line, message }: SourceError): string {
  return `${file}:${line}: ${message}`.replaceAll(LINE_BREAKS, " ");
}
