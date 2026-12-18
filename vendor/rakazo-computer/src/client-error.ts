// Modified from upstream elie222/rakazo@fd7a6689425773a401f03ec01935c7a895fab407:
// declared `kind` explicitly to satisfy TypeScript `erasableSyntaxOnly`.

/** The HTTP-level kind of an answer, named as its standard status is. */
export type ClientErrorKind =
  | "BAD_REQUEST"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "UNPROCESSABLE_CONTENT"
  | "TOO_MANY_REQUESTS"
  | "SERVICE_UNAVAILABLE";

/**
 * A failure the caller is told about because they can act on it.
 */
export class ClientError extends Error {
  readonly kind: ClientErrorKind;
  readonly code: string;
  readonly details?: Readonly<Record<string, unknown>>;

  constructor(
    kind: ClientErrorKind,
    message: string,
    code: string = kind,
    options?: ErrorOptions & { details?: Readonly<Record<string, unknown>> },
  ) {
    super(message, options);
    this.name = "ClientError";
    this.kind = kind;
    this.code = code;
    if (options?.details) this.details = options.details;
  }
}
