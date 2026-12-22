export type ReadReason =
  | "has a name that is too long"
  | "is a directory"
  | "is outside the repository"
  | "is larger than 4 MiB"
  | "is not valid UTF-8"
  | "is not a regular file"
  | "has too many symbolic links"
  | "is not permitted to be read";

export class ReadError extends Error {
  readonly reason: ReadReason;

  constructor(reason: ReadReason) {
    super(reason);
    this.reason = reason;
  }
}

export function describeReadFailure(cause: unknown): string {
  const reason = cause instanceof ReadError ? cause.reason : "unexpected error";
  return `cannot be read (${reason})`;
}
