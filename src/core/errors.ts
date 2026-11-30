export type ErrorCode =
  | "not_initialized"
  | "already_initialized"
  | "corrupt_log"
  | "truncated_log"
  | "not_found"
  | "ambiguous_id"
  | "invalid"
  | "conflict"
  | "lock_timeout"
  | "usage"
  | "forbidden";

export class AskpadError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "AskpadError";
  }
}
