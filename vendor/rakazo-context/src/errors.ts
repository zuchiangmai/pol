import { redactSecrets, sanitizeSensitiveText } from "./redact-text.ts";

export { redactSecrets, sanitizeSensitiveText };

/** A model call failed for a reason that should clear on its own, such as an overloaded provider. */
export class TransientModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TransientModelError";
  }
}

/**
 * The model provider rejected the key, hit a credit or usage limit, or no longer serves
 * the model.
 */
export class ModelAccountError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelAccountError";
  }
}

/**
 * The model returned nothing usable: an empty reply, a malformed tool call, or output cut off
 * by its limit.
 */
export class ModelOutputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelOutputError";
  }
}

const MODEL_IMAGE_LIMIT_TEMPLATE =
  "This model's image limit is {limit}. Send fewer images or choose another model.";

/** Format the user-facing error when a request exceeds the selected model's image limit. */
export function modelImageLimitError(limit: number): string {
  return MODEL_IMAGE_LIMIT_TEMPLATE.replace("{limit}", String(limit));
}

const MODEL_IMAGE_LIMIT = new RegExp(
  `^${MODEL_IMAGE_LIMIT_TEMPLATE.replace(/[.*+?^$()|[\]\\]/g, "\\$&").replace("{limit}", "(\\d+)")}$`,
);

/** The images in one request outnumber or exceed what the selected model accepts. */
export class ModelImageLimitError extends Error {
  readonly limit: number | undefined;

  constructor(limitOrMessage: number | string) {
    super(
      typeof limitOrMessage === "number" ? modelImageLimitError(limitOrMessage) : limitOrMessage,
    );
    this.name = "ModelImageLimitError";
    this.limit = typeof limitOrMessage === "number" ? limitOrMessage : undefined;
  }
}

export const COMPUTER_RATE_LIMIT_ERROR = "Too many computer requests. Try again later.";
export const COMPUTER_ALLOWANCE_USED_ERROR = "No computer hours left.";
export const COMPUTER_PROVIDER_UNAVAILABLE_ERROR =
  "Computers are unavailable right now. Try again later.";
export const COMPUTER_UNRESPONSIVE_ERROR = "The computer stopped responding. Try again.";
export const COMPUTER_START_FAILED_ERROR = "The computer did not start. Try again.";
export const COMPUTER_DAMAGED_ERROR =
  "This computer's system is damaged. Recover the computer to rebuild it.";
export const COMPUTER_RECOVERY_REQUIRED_ERROR =
  "This computer stopped working. Recover the computer to rebuild it.";
export const COMPUTER_DISK_TOO_LARGE_ERROR =
  "This computer's files are too large for it to start. Recover the computer to start again from its last save.";

export function isComputerAllowanceUsed(message: string | null | undefined): boolean {
  return message?.startsWith(COMPUTER_ALLOWANCE_USED_ERROR) ?? false;
}

const STUCK_WORK_MESSAGES = [
  "Stopped. This stayed queued without starting.",
  "Stopped. This was still waiting for an answer.",
  "Stopped. This was still waiting for you on the screen.",
] as const;

export const RUN_ERROR_KINDS = [
  "key",
  "credit",
  "spending",
  "rate",
  "auth",
  "access",
  "model",
  "context",
  "output",
] as const;

export type RunErrorKind = (typeof RUN_ERROR_KINDS)[number];

const PROVIDER_QUOTA_MIN_RESET_MS = 60 * 60_000;
const MAX_DATE_TIMESTAMP_MS = 8_640_000_000_000_000;

/** Read reset fields from provider errors or headers copied by gateways. */
export function providerRateLimitResetAt(text: string, now = Date.now()): number | undefined {
  const epoch = text.match(
    /\b(?:x-ratelimit-reset|resets?_at)\\?"?\s*[:=]\s*\\?"?(\d{10,13})(?!\d)/i,
  )?.[1];
  const delay = text.match(
    /\b(?:retry-after|resets_in_seconds|reset_after_seconds)\\?"?\s*[:=]\s*\\?"?(\d+)(?![\d.])/i,
  )?.[1];
  const resetAt = epoch
    ? Number(epoch) * (epoch.length > 10 ? 1 : 1000)
    : delay
      ? now + Number(delay) * 1000
      : undefined;
  return resetAt !== undefined && Math.abs(resetAt) <= MAX_DATE_TIMESTAMP_MS && resetAt > now
    ? resetAt
    : undefined;
}

/** A retiring model server can request another instance without returning an HTTP status. */
export function isDrainingModelInstance(text: string): boolean {
  return /instance is draining[;,.:]? retry against the next instance/i.test(text);
}

export function providerQuotaResetAt(text: string, now = Date.now()): number | undefined {
  const resetAt = providerRateLimitResetAt(text, now);
  return resetAt !== undefined && resetAt - now > PROVIDER_QUOTA_MIN_RESET_MS ? resetAt : undefined;
}

function errorFacts(value: unknown): {
  readonly text: string;
  readonly rawTexts: readonly string[];
  readonly statuses: ReadonlySet<number>;
} {
  const rawTexts: string[] = [];
  const statuses = new Set<number>();
  const seen = new Set<object>();
  const visit = (item: unknown, depth: number) => {
    if (depth > 4 || item == null) return;
    if (typeof item === "string") {
      rawTexts.push(item);
      return;
    }
    if (typeof item !== "object" || seen.has(item)) return;
    seen.add(item);
    const record = item as Record<string, unknown>;
    for (const key of ["message", "errorMessage", "name", "code", "type", "said"]) {
      if (typeof record[key] === "string") rawTexts.push(record[key] as string);
    }
    for (const key of ["status", "statusCode", "httpStatus"]) {
      const code = record[key];
      if (typeof code === "number") {
        if (code >= 100 && code <= 599) statuses.add(code);
        else if (code === 0) rawTexts.push("unreachable");
      }
    }
    for (const key of ["response", "cause", "details", "diagnostics", "data", "error", "issue"]) {
      visit(record[key], depth + 1);
    }
    if (Array.isArray(item)) {
      for (const child of item) visit(child, depth + 1);
    }
  };
  visit(value, 0);
  for (const detail of rawTexts) {
    for (const match of detail.matchAll(
      /(?:\b(?:http(?:\s+status(?:\s+code)?)?|status(?:\s+code)?|error\s+code)\s*(?:[:=]\s*)?|\bapi error\s*\(\s*|^\s*)([45]\d{2})\b/gi,
    )) {
      statuses.add(Number(match[1]));
    }
    const polPrefix = /^[^\n():]{1,60}:\s*([45]\d{2})(?:\s+|$)/.exec(detail);
    if (polPrefix?.[1]) statuses.add(Number(polPrefix[1]));
    for (const match of detail.matchAll(
      /\b(?:failed|refused[^()\n]{0,40}|no balance|is busy)\s*\(\s*([45]\d{2})\s*\)/gi,
    )) {
      statuses.add(Number(match[1]));
    }
  }
  return { text: rawTexts.join(" ").toLowerCase(), rawTexts, statuses };
}

const EXHAUSTION_SIGNAL =
  /insufficient[ _](?:credits?|funds|balance|quota)|(?:out of|no (?:more|remaining)) (?:credits?|balance|quota)|credits? (?:have been |are |is )?(?:exhausted|depleted|used up)|(?:credit )?balance (?:is )?(?:too )?(?:low|empty|insufficient|exhausted|depleted)|(?:low|empty|insufficient|exhausted|depleted) (?:credit )?balance|(?:purchase|buy|add) more credits|(?:exceeded|exhausted|used up) your (?:current )?quota|quota (?:exceeded|exhausted)|(?:reached|hit) your (?:[a-z0-9()-]+ ){0,4}usage limit|usage limit (?:reached|exceeded)|out of budget/;

const NOT_EXHAUSTION =
  /not (?:yet )?(?:reached|hit)|unsupported parameter|invalid[ _](?:api[ _]key|parameter|param|input|argument|tool|schema|credential)|validation|must be|context[ _-](?:length|window)|too many tokens|model not found|bad request|unauthori[sz]ed|forbidden|access denied|permission (?:is )?(?:denied|refused|declined)|(?:expired|revoked|missing) (?:api )?(?:key|credential|token)|(?:api )?(?:key|credential|token) (?:expired|revoked|missing)|authentication (?:failed|failure|denied|expired|invalid)|abort|cancel|\bper[- ](?:second|minute)\b|\b(?:rpm|tpm)\b|concurrent/;

const OPENAI_CREDITS_EXHAUSTED = /\bcredit_balance_exhausted\b|\byou have no credits remaining\b/;

function isAccountExhaustion(text: string, statuses: ReadonlySet<number>): boolean {
  if (statuses.has(401)) return false;
  if (![400, 402, 403].some((status) => statuses.has(status))) return false;
  return EXHAUSTION_SIGNAL.test(text) && !NOT_EXHAUSTION.test(text);
}

/** Whether the provider refused the connection's own credential. */
export function isModelCredentialRejected(error: unknown): boolean {
  const { text, statuses } = errorFacts(error);
  if (statuses.has(401)) return true;
  return /authentication_error|invalid_api_key|invalid_grant|invalid (?:api[ -]key|credential|x-api-key)|incorrect api key|(?:expired|revoked) (?:api )?(?:key|credential|token)|(?:api )?(?:key|credential|token) (?:expired|revoked)|token (?:has been |was |is )?(?:revoked|expired|invalidated)|authentication (?:failed|failure|expired|invalid)|api key is not scoped to a workspace/.test(
    text,
  );
}

/** Whether a provider's sign-in service answered 400 `request_failed` asking the client to retry. */
export function isSignInRetryRequest(error: unknown): boolean {
  if (error instanceof Error && (error as { code?: unknown }).code === "request_failed") {
    return true;
  }
  return /"error"\s*:\s*"request_failed"/.test(
    error instanceof Error ? error.message : String(error),
  );
}

function isImageLimitFailure(
  error: unknown,
  rawTexts: readonly string[],
  text: string,
): boolean {
  if (error instanceof ModelImageLimitError) return true;
  for (const raw of rawTexts) {
    const trimmed = raw.trim();
    if (
      MODEL_IMAGE_LIMIT.test(trimmed) ||
      trimmed === MODEL_IMAGE_INPUT_ERROR ||
      trimmed === MODEL_IMAGE_INPUT_UNKNOWN
    ) {
      return true;
    }
  }
  return /\btoo[ _-]many[ _-]images\b|\bimage[ _-](?:limit|too[ _-]large)\b|\bmodel_image_input_unsupported\b/.test(
    text,
  );
}

/** Whether a provider failure is an availability failure that may advance a fallback chain. */
export function isRetryableProviderUnavailable(error: unknown): boolean {
  const { text, rawTexts, statuses } = errorFacts(error);
  if (isImageLimitFailure(error, rawTexts, text)) return false;
  if (statuses.has(401)) return false;
  if ([404, 410, 413, 422].some((status) => statuses.has(status))) return false;
  if (isAccountExhaustion(text, statuses)) return true;
  if (
    /\b(?:download\w*\b[^.]{0,40}\b(?:file|image|media|url)|(?:file|image|media|url)\w*\s+download\w*)\b[^.]{0,20}\btimed? ?out\b/.test(
      text,
    )
  ) {
    return true;
  }
  if (statuses.has(400)) return false;
  if (/you have hit your chatgpt usage limit/.test(text)) return true;
  if (statuses.size === 0 && OPENAI_CREDITS_EXHAUSTED.test(text) && !NOT_EXHAUSTION.test(text)) {
    return true;
  }
  if (
    [400, 401, 403].some((status) => statuses.has(status)) ||
    /\b(?:http(?:\s+status(?:\s+code)?)?|status(?:\s+code)?|error\s+code)\s*(?:[:=]\s*)?(?:400|401|403)\b/.test(
      text,
    )
  ) {
    return false;
  }
  if (
    statuses.size === 0 &&
    !/\babort(?:ed)?\b|\buser cancel|\bcaller cancel/.test(text) &&
    /err_http2_(?:invalid_session|stream_cancel|goaway_session)|session has been destroyed|pending stream has been canceled/.test(
      text,
    )
  ) {
    return true;
  }
  if (
    /\b(abort(?:ed)?|cancel(?:lation|led|ed)?|unauthori[sz]ed|forbidden|permission(?: is)? (?:denied|refused|declined)|access denied|consent(?: is)? (?:required|denied|refused|declined|not granted)|user (?:refused|declined)|invalid api key|invalid credential|(?:expired|revoked|missing) (?:api )?(?:key|credential|token)|(?:api )?(?:key|credential|token) (?:expired|revoked|missing)|authentication (?:failed|failure|denied|expired|invalid)|authorization (?:failed|failure|denied|expired|invalid)|bad request|invalid request|invalid input|invalid argument|context length|model not found|unsupported parameter)\b/.test(
      text,
    )
  ) {
    return false;
  }
  if (
    /\bheaders\.append: "[\s\S]*" is an invalid header value\.|\bcannot convert argument to a bytestring because\b/.test(
      text,
    )
  ) {
    return false;
  }
  const insufficientBalance = statuses.has(402) && /\binsufficient_balance_error\b/.test(text);
  if (
    /context[ _-](?:length|window)|too many (?:tokens|images)|maximum context|token limit|request too large|invalid_api_key|authentication_error|permission_error|bad_request/.test(
      text,
    ) ||
    (!insufficientBalance && /invalid_request/.test(text))
  ) {
    return false;
  }
  if (statuses.has(402)) {
    return /quota|billing|credit|payment limit|insufficient (?:funds|balance)|insufficient_balance_error/.test(
      text,
    );
  }
  if (
    [408, 429].some((status) => statuses.has(status)) ||
    [...statuses].some((status) => status >= 500 && status < 600)
  ) {
    return true;
  }
  if ([...statuses].some((status) => status >= 400 && status < 600)) return false;
  if (isDrainingModelInstance(text)) return true;
  return /rate.?limit|too many requests|resource.?exhausted|request limit reached|quota|overload|capacity|temporarily unavailable|service unavailable|retry[- ](?:after|delay)|server[ _]error|internal error during token generation|upstream error|an error occurred while processing your request|could not complete this request\. please retry|gateway timeout|timed? out|timeout|connection (?:error|reset|refused)|network[ _]error|max retries exceeded|stream ended (?:without (?:a )?finish[_ ]reason|before \w+)|json error injected into sse stream|stream interrupted|incomplete json segment at the end|\bterminated\b|fetch failed|socket hang up|econnreset|econnrefused|etimedout|ehostunreach|enetunreach|enotfound|getaddrinfo|eai_again|und_err_connect_timeout|\bunreachable\b|websocket closed|err_http2_(?:invalid_session|stream_cancel|goaway_session)|session has been destroyed|pending stream has been canceled/.test(
    text,
  );
}

/**
 * Overload, rate limit, 5xx, timeout, or dropped connection. Quota, billing, auth, and input
 * errors are permanent.
 */
export function isTransientModelError(error: unknown): boolean {
  if (error instanceof TransientModelError) return true;
  if (error instanceof ModelAccountError || error instanceof ModelImageLimitError) return false;
  const { text, rawTexts, statuses } = errorFacts(error);
  if (isImageLimitFailure(error, rawTexts, text)) return false;
  if (statuses.has(402)) return false;
  if (isAccountExhaustion(text, statuses)) return false;
  if (providerQuotaResetAt(text) !== undefined) return false;
  const shortWindow =
    /\bper[- ](?:second|minute)\b|\b(?:rpm|tpm)\b|retry[- ]after[: ]+\d+(?:\.\d+)?\s*(?:seconds?|secs?|s)\b/.test(
      text,
    );
  return (
    isRetryableProviderUnavailable(error) &&
    !/insufficient_quota|credit_balance_exhausted|no credits remaining|exceeded your current quota|quota exhausted|(?:chatgpt|5-hour|weekly(?: \(7-day\))?|monthly) usage limit|credit balance|insufficient (?:funds|balance|credits)|out of budget/.test(
      text,
    ) &&
    (shortWindow || !/billing|payment|usage limit/.test(text))
  );
}

export const MISSING_TOOL_FINAL_RESPONSE_ERROR =
  "The tools finished, but the model did not write a final answer. Rephrase the request and try again.";
export const APPROVED_ACTION_NOT_RUN_ERROR =
  "The model did not run the approved action. Try again.";
export const MODEL_OUTPUT_LIMIT_ERROR = "The model hit its output limit before writing a response.";
export const MODEL_OUTPUT_CUT_ERROR = "The model hit its output limit before finishing its reply.";
export const MODEL_CONTEXT_TOO_SMALL_ERROR =
  "This model's context window is too small. Choose another model.";
export const MODEL_REQUIRED_CONTEXT_ERROR =
  "This request is too large for the model. Send less content or choose a model with a larger context window.";
export const VERBATIM_TOOL_RESULT_TOO_LARGE_ERROR =
  "This server's tool result does not fit the model. Turn off Keep tool results whole for that server, or choose another model.";
export const MODEL_REQUEST_LIMIT_ERROR =
  "This connection's request limit is too small. Choose another model.";
export const MISSING_MODEL_RUN_ERROR = "Connect a model in Settings before running bots.";
export const MODEL_SIGN_IN_EXPIRED_ERROR =
  "The sign-in token expired or was revoked. Connect that model provider again.";
export const HOSTED_MODEL_CREDITS_REQUIRED_ERROR =
  "Connect your own API key in Models or choose hosted credits in Billing.";
export const MODEL_CREDITS_EXHAUSTED_ERROR =
  "Not enough model credits. Add credits in Billing or connect your own API key.";
export const MODEL_UNPRICED_FOR_CREDITS_ERROR =
  "This model has no reliable price. Connect your own API key to use it.";
export const MODEL_CREDIT_CAP_REACHED_ERROR = "Usage limit reached. Contact support to continue.";
export const MODEL_ACCESS_REQUIRED_RUN_ERROR = "Subscribe in Billing to keep running bots.";
export const RUN_ORIGIN_UNAUTHORIZED_ERROR =
  "The originating conversation no longer authorizes this task.";
export const MODEL_REQUIRED_SEND_ERROR = "Connect a model to start a run.";
export const MODEL_IMAGE_INPUT_UNKNOWN = "Image input is not configured for this model.";
export const MODEL_IMAGE_INPUT_ERROR =
  "This model cannot read images. Choose a model that supports images.";

export function isImageInputConfirmation(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const value = error as { status?: unknown; data?: { reason?: unknown } };
  return value.status === 409 && value.data?.reason === "model_image_input_unsupported";
}

export function isModelRequiredSendError(error: unknown): boolean {
  const message =
    typeof error === "string"
      ? error
      : error !== null && typeof error === "object" && "message" in error
        ? error.message
        : undefined;
  return typeof message === "string" && message.trim() === MODEL_REQUIRED_SEND_ERROR;
}

const INTERNAL_RUN_ERROR = "Internal server error";
const DATABASE_ERROR =
  /Invalid `[^`]*` invocation|Transaction API error|Transaction already closed|\b(?:Prisma\w*|DriverAdapter|Sqlite)Error\b|\bSQLITE_[A-Z_]+\b|\bDatabaseNotReachable\b|Can't reach database server|timeout exceeded when trying to connect|^Connection terminated(?: unexpectedly| due to connection timeout)?\.?$/m;
const STACK_FRAME = /^\s+at\s.*(?::\d+:\d+\)?|\((?:<anonymous>|native|index \d+)\))\s*$/;
const SERVER_FILE_PATH =
  /file:\/\/\S+|(?<![\w.:/-])\/(?:[\w.@+-]+\/)+[\w@+-]+\.[a-z]{1,5}\b(?::\d+){0,2}/gi;

/** Scrub stack frames, server file paths, and database diagnostics from a caught error. */
export function userRunError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  if (
    (error instanceof Error && /^(?:Prisma|DriverAdapter|SqliteError)/.test(error.name)) ||
    DATABASE_ERROR.test(message)
  ) {
    return INTERNAL_RUN_ERROR;
  }
  const cleaned = message
    .split("\n")
    .filter((line) => !STACK_FRAME.test(line))
    .join("\n")
    .replace(SERVER_FILE_PATH, "[path]")
    .trim();
  return cleaned || INTERNAL_RUN_ERROR;
}

const MODEL_OUTPUT_RUN_ERRORS = new Set<string>([
  MISSING_TOOL_FINAL_RESPONSE_ERROR,
  APPROVED_ACTION_NOT_RUN_ERROR,
]);

const MODEL_CONNECTION_RUN_ERRORS = new Set<string>([
  MISSING_MODEL_RUN_ERROR,
  MODEL_SIGN_IN_EXPIRED_ERROR,
  HOSTED_MODEL_CREDITS_REQUIRED_ERROR,
  MODEL_CREDITS_EXHAUSTED_ERROR,
  MODEL_UNPRICED_FOR_CREDITS_ERROR,
]);

const APP_RUN_ERRORS = new Set<string>([
  ...MODEL_OUTPUT_RUN_ERRORS,
  ...MODEL_CONNECTION_RUN_ERRORS,
  MODEL_ACCESS_REQUIRED_RUN_ERROR,
  MODEL_CREDIT_CAP_REACHED_ERROR,
  COMPUTER_RATE_LIMIT_ERROR,
  COMPUTER_PROVIDER_UNAVAILABLE_ERROR,
  COMPUTER_UNRESPONSIVE_ERROR,
  COMPUTER_START_FAILED_ERROR,
  COMPUTER_DAMAGED_ERROR,
  COMPUTER_DISK_TOO_LARGE_ERROR,
  COMPUTER_RECOVERY_REQUIRED_ERROR,
  RUN_ORIGIN_UNAUTHORIZED_ERROR,
  ...STUCK_WORK_MESSAGES,
]);

const SERVER_RUN_ERRORS = new Set<string>([
  INTERNAL_RUN_ERROR,
  COMPUTER_RATE_LIMIT_ERROR,
  COMPUTER_PROVIDER_UNAVAILABLE_ERROR,
  COMPUTER_UNRESPONSIVE_ERROR,
  COMPUTER_START_FAILED_ERROR,
  ...STUCK_WORK_MESSAGES,
]);

export function isServerRunError(error: string): boolean {
  return SERVER_RUN_ERRORS.has(error.trim());
}

export const RUN_ERROR_LIMIT_MESSAGES = {
  key: {
    none: "{provider} key hit its limit.",
    daily: "{provider} key hit its daily limit.",
    weekly: "{provider} key hit its weekly limit.",
    monthly: "{provider} key hit its monthly limit.",
  },
  credit: {
    none: "{provider} reached its credit limit.",
    daily: "{provider} reached its daily credit limit.",
    weekly: "{provider} reached its weekly credit limit.",
    monthly: "{provider} reached its monthly credit limit.",
  },
  spending: {
    none: "{provider} reached its spending limit.",
    daily: "{provider} reached its daily spending limit.",
    weekly: "{provider} reached its weekly spending limit.",
    monthly: "{provider} reached its monthly spending limit.",
  },
} as const;

export type RunErrorTranslator = (
  message: string,
  values?: Record<string, string | number>,
) => string;

const english: RunErrorTranslator = (message, values) =>
  message.replace(/\{(\w+)\}/g, (match, key: string) => String(values?.[key] ?? match));

export interface ModelBackupOutcome {
  readonly provider: string;
  readonly modelId: string;
  readonly status: "failed" | "skipped";
  readonly reason: string;
}

export function modelFallbackFailure(
  primaryError: string,
  backups: readonly ModelBackupOutcome[],
): string {
  return JSON.stringify({ modelFallbackVersion: 1, primaryError, backups });
}

export function parseModelFallbackFailure(
  details: string,
): { readonly primaryError: string; readonly backups: ModelBackupOutcome[] } | undefined {
  const record = asRecord(parseJson(details.trim()));
  if (
    record.modelFallbackVersion !== 1 ||
    typeof record.primaryError !== "string" ||
    !Array.isArray(record.backups) ||
    record.backups.length === 0
  ) {
    return undefined;
  }
  const backups: ModelBackupOutcome[] = [];
  for (const item of record.backups) {
    const { provider, modelId, reason, status } = asRecord(item);
    if (
      typeof provider !== "string" ||
      typeof modelId !== "string" ||
      typeof reason !== "string" ||
      (status !== "failed" && status !== "skipped")
    ) {
      return undefined;
    }
    backups.push({ provider, modelId, status, reason });
  }
  return { primaryError: record.primaryError, backups };
}

const MODEL_OUTPUT_FAILURE =
  /^(?:Provider (?:finish_reason|stopped with): |Unhandled stop reason: |Provider returned an empty response\b|[Tt]ool call validation failed\b|Parsing failed\. The model generated output that could not be parsed\b|Upstream request failed: \[api_error\] Upstream response was not valid JSON\b|The model refused to complete the request\b|(?:Codex error: )?This content was flagged for possible cybersecurity risk\b|Cyber safeguards flagged this message\b|This request triggered cyber-related safeguards\b|(?:SAFETY|BLOCKLIST|PROHIBITED_CONTENT|SPII|RECITATION|IMAGE_(?:SAFETY|PROHIBITED_CONTENT|RECITATION))$|This request (?:triggered restrictions on [^\n.]{1,80} and )?was blocked (?:under|as it seems to violate) Anthropic's |(?:[\w.]+Error: )?unexpected tokens remaining in message header:|(?:Input|Output)(?: text| image)? data may contain inappropriate content\b)/;

const MALFORMED_TOOL_CALL_ARGUMENTS =
  /^(?:Model returned invalid JSON arguments for (?:function|tool)\b|Invalid JSON arguments for function call\b|invalid function arguments json string\b|Failed to parse (?:tool|function) call arguments\b|Failed to parse function arguments\b)/i;

const PROVIDER_ERROR_PREFIX =
  /^(?:[^\n():]{1,60} (?:API )?error \(\d{3}\):\s*|[^\n():]{1,60} failed \(\d{3}\):\s*|(?!http\b)[^\n():]{1,60}:\s*\d{3}\s+|\d{3}(?:\s*:\s*|\s+))/i;

export function isMalformedToolCallArguments(details: string): boolean {
  const text = details.trim().replace(PROVIDER_ERROR_PREFIX, "");
  if (MALFORMED_TOOL_CALL_ARGUMENTS.test(text)) return true;
  const record = asRecord(parseJson(text));
  const message = asRecord(record.error).message ?? record.message;
  return typeof message === "string" && MALFORMED_TOOL_CALL_ARGUMENTS.test(message);
}

const MODEL_GARBLED_OUTPUT =
  /^(?:(?:Provider (?:finish_reason|stopped with)|Unhandled stop reason): (?:MALFORMED_(?:RESPONSE|FUNCTION_CALL)|(?:network_)?error)$|Provider returned an empty response\b|[Tt]ool call validation failed\b|Parsing failed\. The model generated output that could not be parsed\b|Upstream request failed: \[api_error\] Upstream response was not valid JSON\b|(?:[\w.]+Error: )?unexpected tokens remaining in message header:)/;

const MODEL_OUTPUT_LIMIT_REACHED = /\bcut ?off by max_(?:completion_|output_)?tokens\b/i;

const MALFORMED_KEY_HEADER =
  /^(?:TypeError: )?(?:Headers\.append: "[\s\S]*" is an invalid header value\.|Cannot convert argument to a ByteString because the character at index \d+ has a value of \d+ which is greater than 255\.)$/;

const MODEL_UNAVAILABLE =
  /^(?:unsupported|unknown|unrecognized)[ _-]model\b(?![ :]+(?:parameters?|fields?|options?|settings?)\b)|\bmodel\b(?:(?!\.\s)[\s\S]){0,80}?\b(?:not found|does not exist|unavailable|not available|not supported|isn['\u2019]t supported|(?:is|has been) deprecated|does(?: not|n['\u2019]t) support|requires the use of|requires [\w -]{1,30}\bregions?|is hosted outside\b|is not a chat model|only supports (?:the )?(?:\/|[\w ./-]{1,40}\b(?:endpoint|API)\b))|\bnot supported (?:with|by|for) (?:this|the) model\b|^feature 'tool calls' is not (?:currently )?supported\b|^Invalid inference request\. Check the model's supported parameters\b|\bDEGRADED function cannot be invoked\b/i;

const PROVIDER_CONTEXT_OVERFLOW =
  /context[_ -](?:length|size|window)|maximum context|exceeds the model context|prompt is too long|too many (?:tokens|images)|request too large/i;

const EXPLICIT_SIZE_REFUSAL =
  /^(?:context_(?:length|size|window)_(?:exceeded|overflow)|exceed_context_size_error|(?:input|prompt)_too_long|request_too_large|too_many_images)$/i;

const STATUSLESS_CONTEXT_REFUSAL = /^(?:the )?prompt is too long\b/i;

const PROVIDER_RATE_LIMIT =
  /rate[_ -]limit|too many requests|tokens? per (?:minute|second)|resource[_ ]?exhausted|request limit reached/i;

const PROVIDER_QUOTA_SIGNAL = /\b(?:quota|credits?|billing)\b|insufficient[_ ](?:quota|balance)/i;

export const PROVIDER_LIMIT_SUMMARIES = {
  request:
    "The model provider rejected the request as too large. Send less content or choose another model.",
  context:
    "This conversation is too long for the model. Retrying won't help. Start a new chat or shorten your message.",
  output: MODEL_CONTEXT_TOO_SMALL_ERROR,
} as const;

function isOutputLimitParam(value: unknown): boolean {
  return typeof value === "string" && /^max_(?:completion_|output_)?tokens$/.test(value);
}

export type RunErrorRecovery = "connection" | "model" | "plan";

export function runErrorOffersRetry(error: {
  readonly recovery?: RunErrorRecovery | undefined;
  readonly retryMayHelp?: true | undefined;
}): boolean {
  return !error.recovery || error.retryMayHelp === true;
}

export function isPausedModelEndpoint(
  status: number | undefined,
  message: string | undefined,
): boolean {
  return status === 409 && /\bendpoint is paused\b/i.test(message ?? "");
}

export interface NormalizedRunError {
  readonly summary: string;
  readonly details: string;
  readonly recovery?: RunErrorRecovery;
  readonly retryMayHelp?: true;
  readonly resetAt?: number;
  readonly kind?: RunErrorKind;
  readonly period?: "none" | "daily" | "weekly" | "monthly";
  readonly status?: number;
  readonly providerMessage?: string;
}

/** Keep provider diagnostics available without exposing raw payloads in the visible summary. */
export function normalizeRunError(
  details: string,
  translate: RunErrorTranslator = english,
  locale = "en-US",
  now = Date.now(),
): NormalizedRunError {
  const trimmed = details.trim();
  if ([MODEL_IMAGE_INPUT_ERROR, MODEL_IMAGE_INPUT_UNKNOWN].includes(trimmed)) {
    return {
      summary: translate(trimmed),
      details,
      recovery: "model",
      kind: "model",
    };
  }
  const imageLimit = MODEL_IMAGE_LIMIT.exec(trimmed)?.[1];
  if (imageLimit !== undefined) {
    return {
      summary: translate(MODEL_IMAGE_LIMIT_TEMPLATE, { limit: Number(imageLimit) }),
      details,
      recovery: "model",
      kind: "context",
    };
  }
  const fallback = parseModelFallbackFailure(trimmed);
  if (fallback) {
    const { providerMessage: _primaryMessage, ...primary } = normalizeRunError(
      fallback.primaryError,
      translate,
      locale,
      now,
    );
    const failed = fallback.backups.some((item) => item.status === "failed");
    const skipped = fallback.backups.some((item) => item.status === "skipped");
    const message = failed
      ? skipped
        ? "{summary} Backup models failed or were unavailable for this request."
        : "{summary} Your backup models also failed."
      : "{summary} No backup model was usable for this request.";
    return {
      ...primary,
      summary: translate(message, { summary: primary.summary }),
      details: [
        fallback.primaryError,
        ...fallback.backups.map((item) => `${item.provider} ${item.modelId}: ${item.reason}`),
      ].join("\n"),
    };
  }
  if (isComputerAllowanceUsed(trimmed)) return { summary: details, details, recovery: "plan" };
  if (APP_RUN_ERRORS.has(trimmed)) {
    return MODEL_OUTPUT_RUN_ERRORS.has(trimmed)
      ? { summary: details, details, kind: "output" }
      : MODEL_CONNECTION_RUN_ERRORS.has(trimmed)
        ? { summary: translate(trimmed), details, recovery: "connection" }
        : { summary: details, details };
  }
  if (trimmed === INTERNAL_RUN_ERROR) {
    return { summary: translate("Something went wrong. Try again."), details };
  }
  if (trimmed === MODEL_OUTPUT_CUT_ERROR) {
    return {
      summary: translate(MODEL_OUTPUT_CUT_ERROR),
      details,
      recovery: "model",
      kind: "output",
    };
  }
  if (
    trimmed === MODEL_CONTEXT_TOO_SMALL_ERROR ||
    trimmed === MODEL_REQUEST_LIMIT_ERROR ||
    trimmed === VERBATIM_TOOL_RESULT_TOO_LARGE_ERROR
  ) {
    return {
      summary: translate(trimmed),
      details,
      recovery: "model",
      kind: "context",
    };
  }
  if (
    trimmed === MODEL_REQUIRED_CONTEXT_ERROR ||
    trimmed === "Required context exceeds the model context budget"
  ) {
    return {
      summary: translate(MODEL_REQUIRED_CONTEXT_ERROR),
      details,
      recovery: "model",
      kind: "context",
    };
  }
  if (MALFORMED_KEY_HEADER.test(trimmed)) {
    return {
      summary: translate("{provider} rejected the API key. Check your connection settings.", {
        provider: translate("Your model provider"),
      }),
      details,
      recovery: "connection",
      kind: "auth",
    };
  }
  const parsed = readProviderError(trimmed);
  const { record, payload, message, status, providerHint, unreachablePrefix } = parsed;
  const limit = providerRequestLimit(parsed);
  if (limit !== undefined) {
    return {
      summary: translate(PROVIDER_LIMIT_SUMMARIES[limit]),
      details,
      recovery: "model",
      kind: "context",
      ...(status !== undefined ? { status } : {}),
      providerMessage: message,
    };
  }
  const malformedToolCall =
    isMalformedToolCallArguments(message) ||
    (message !== trimmed && isMalformedToolCallArguments(trimmed));
  if (
    trimmed === MODEL_OUTPUT_LIMIT_ERROR ||
    MODEL_OUTPUT_FAILURE.test(trimmed) ||
    MODEL_OUTPUT_FAILURE.test(message) ||
    malformedToolCall ||
    payload.code === "data_inspection_failed"
  ) {
    return {
      summary: translate("The model returned an unusable response. Try again."),
      details,
      recovery: "model",
      kind: "output",
      ...((malformedToolCall || MODEL_GARBLED_OUTPUT.test(message)) &&
      payload.code !== "data_inspection_failed" &&
      !MODEL_OUTPUT_LIMIT_REACHED.test(message)
        ? { retryMayHelp: true as const }
        : {}),
      ...(status !== undefined ? { status } : {}),
      providerMessage: message,
    };
  }
  const metadata = asRecord(payload.metadata ?? record.metadata);
  const signals = [
    message,
    diagnosticSignal(metadata),
    diagnosticSignal(payload.details),
    ...[payload.type, payload.code, payload.status, payload.param].filter(
      (value) => typeof value === "string" || typeof value === "number",
    ),
  ].join(" ");
  const providerSource = providerHint ? `${providerHint} ${signals}` : signals;
  const provider = /\bopenrouter\b|openrouter_/i.test(providerSource)
    ? translate("Your OpenRouter")
    : /\bopenai\b|openai_/i.test(providerSource)
      ? translate("Your OpenAI")
      : /\banthropic\b|anthropic_/i.test(providerSource)
        ? translate("Your Anthropic")
        : translate("Your model provider");

  let resetAt: number | undefined;
  let kind: RunErrorKind | undefined;
  let period: "none" | "daily" | "weekly" | "monthly" | undefined;
  let recovery: RunErrorRecovery | undefined;
  let retryMayHelp = false;
  let summary = translate("The model provider returned an error.");
  const financialQuota =
    /insufficient[_ ](?:quota|balance)|(?<![a-z])current[_ ]quota|credits?|funds|spend|budget|billing|openrouter_key_limit/i.test(
      signals,
    );
  const quotaResetAt = status === 429 ? providerQuotaResetAt(trimmed, now) : undefined;
  if (isPausedModelEndpoint(status, message)) {
    recovery = "model";
    kind = "model";
    summary = translate(
      "The model endpoint is paused. Resume it with your provider or choose another model.",
    );
  } else if (
    quotaResetAt === undefined &&
    (status === 429 || PROVIDER_RATE_LIMIT.test(signals)) &&
    (!financialQuota || /\b(?:rpm|tpm)\b/i.test(signals))
  ) {
    kind = "rate";
    summary = translate("{provider} is rate limiting requests. Try again shortly.", { provider });
  } else if (
    status === 402 ||
    quotaResetAt !== undefined ||
    /\b(?:daily|weekly|monthly|usage)[\s\S]{0,30}limit|(?<![a-z])current[_ ]quota|\b(?:quota|insufficient[_ ](?:quota|credits?|funds|balance)|credit[_ ]balance|(?:no|out of|more|any) credits?)\b|(?:key|credit|spend|spending|budget|billing)[\s\S]{0,40}(?:limit|exceed|exhaust|insufficient)|(?:limit|insufficient)[\s\S]{0,30}(?:credit|spend|budget)|\blimit exceeded\b[\s\S]{0,120}\bupgrade to a paid account\b/i.test(
      signals,
    )
  ) {
    const limitPeriod = message.match(
      /\b(daily|weekly|monthly)\b(?:\s+\w+){0,2}\s+(?:limit|quota|cap|budget)|\b(?:limit|quota)\b[^.]{0,20}?\b(daily|weekly|monthly)\b|\bper[ -](day)\b/i,
    );
    const limit = payload.limit ?? metadata.limit;
    const namedPeriod =
      typeof limit === "string" ? /^(daily|weekly|monthly)$/i.exec(limit)?.[1] : undefined;
    period = limitPeriod?.[3]
      ? "daily"
      : (((limitPeriod?.[1] ?? limitPeriod?.[2] ?? namedPeriod)?.toLowerCase() as
          | "daily"
          | "weekly"
          | "monthly"
          | undefined) ?? "none");
    const limitSource = typeof metadata.limit_source === "string" ? metadata.limit_source : "";
    kind = (
      limitSource
        ? /key_limit/.test(limitSource)
        : /key[_ ]limit|\bkey\b[^.]{0,30}\blimit\b/i.test(signals)
    )
      ? "key"
      : /credit|insufficient_quota|free[_ -]tier/i.test(signals)
        ? "credit"
        : "spending";
    recovery = kind === "key" ? "connection" : "model";
    summary = translate(RUN_ERROR_LIMIT_MESSAGES[kind][period], { provider });
    const reset =
      message.match(
        /\bresets?(?:\s+(?:at|on))?\s*(?:[:=]\s*)?(\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?)/i,
      )?.[1] ??
      metadata.reset_at ??
      metadata.reset ??
      payload.reset_at ??
      payload.reset;
    if (typeof reset === "string" && /^\d{4}-\d{2}-\d{2}(?:T[\d:.]+Z)?$/.test(reset)) {
      const date = new Date(reset);
      if (
        date.getUTCFullYear() === Number(reset.slice(0, 4)) &&
        date.getUTCMonth() + 1 === Number(reset.slice(5, 7)) &&
        date.getUTCDate() === Number(reset.slice(8, 10)) &&
        date.getTime() > now
      ) {
        resetAt = date.getTime();
      }
    }
    resetAt ??= quotaResetAt;
    if (resetAt !== undefined) {
      summary = translate("{summary} Resets {date}.", {
        summary,
        date: new Intl.DateTimeFormat(locale, {
          month: "short",
          day: "numeric",
          timeZone: "UTC",
        }).format(resetAt),
      });
    }
  } else if (isOutputLimitParam(payload.param)) {
    recovery = "model";
    kind = "context";
    summary = translate(PROVIDER_LIMIT_SUMMARIES.output);
  } else if (PROVIDER_CONTEXT_OVERFLOW.test(signals)) {
    recovery = "model";
    kind = "context";
    summary = translate(PROVIDER_LIMIT_SUMMARIES.context);
  } else if (status === 429) {
    kind = "rate";
    summary = translate("{provider} is rate limiting requests. Try again shortly.", { provider });
  } else if (
    status === 401 ||
    (!(status !== undefined && status >= 500) &&
      /\bpersonal access tokens are not supported\b/i.test(signals)) ||
    ((status === 403 ||
      /(?:invalid|incorrect)[_ -](?:api[_ -])?key|api[_ -]?key[_ -](?:invalid|expired)|authentication_error|\bauthentication token (?:has|is) expired\b|\binvalidated oauth token\b|\bapi key is not scoped to a workspace\b/i.test(
        signals,
      )) &&
      /auth|unauthorized|invalid|key/i.test(signals))
  ) {
    recovery = "connection";
    kind = "auth";
    summary = translate("{provider} rejected the API key. Check your connection settings.", {
      provider,
    });
  } else if (
    status === 403 ||
    payload.code === "model_terms_required" ||
    (status === 400 && /^Model \S+ (?:is not|isn['\u2019]t) included in /i.test(message)) ||
    (!(status !== undefined && status >= 500) &&
      /\b(?:trains?|training) on (?:request|prompt|user|your) data\b/i.test(message))
  ) {
    recovery = "model";
    kind = "access";
    summary = translate("{provider} denied access to this model.", { provider });
  } else if (
    status === 404 ||
    status === 410 ||
    payload.param === "model" ||
    /model[_ -]not[_ -](?:found|supported)/i.test(signals) ||
    (!(status !== undefined && status >= 500) && MODEL_UNAVAILABLE.test(message))
  ) {
    recovery = "model";
    kind = "model";
    summary = translate("{provider} can't run this model.", { provider });
  } else if (
    status === 502 ||
    status === 503 ||
    status === 529 ||
    (status === undefined && isDrainingModelInstance(signals)) ||
    /overload|over capacity|temporarily unavailable|service unavailable/i.test(signals)
  ) {
    recovery = "model";
    retryMayHelp = true;
    summary = translate("{provider} is overloaded right now. Try again in a moment.", { provider });
  } else if (
    /^connection error\.?$/i.test(message.trim()) ||
    UNREACHABLE_MODEL_SERVER.test(signals) ||
    (status === undefined && CONNECT_TIMEOUT.test(signals))
  ) {
    summary = translate("{provider} couldn't be reached. Check that it's running.", { provider });
  } else if (
    status === 408 ||
    status === 504 ||
    /timed?[_ -]?out|timeout|ETIMEDOUT|stream ended|\bterminated\b|socket hang up|ECONNRESET|connection reset|fetch failed|network error/i.test(
      signals,
    )
  ) {
    summary = translate("{provider} took too long to respond. Try again.", { provider });
  } else if (unreachablePrefix) {
    summary = translate("{provider} couldn't be reached. Check that it's running.", { provider });
  } else if (
    status === 400 &&
    payload.type === "invalid_request_error" &&
    /^Invalid effort level\b/i.test(message)
  ) {
    recovery = "model";
  } else if (
    status === 400 &&
    message === "Provider returned error" &&
    typeof metadata.provider_name === "string" &&
    metadata.provider_name.trim() !== ""
  ) {
    recovery = "model";
  } else if (MODEL_OUTPUT_LIMIT_REACHED.test(message)) {
    recovery = "model";
    kind = "output";
    summary = translate("The model returned an unusable response. Try again.");
  }
  return {
    summary,
    details,
    ...(kind ? { kind } : {}),
    ...(period ? { period } : {}),
    ...(recovery ? { recovery } : {}),
    ...(retryMayHelp ? { retryMayHelp: true as const } : {}),
    ...(resetAt !== undefined ? { resetAt } : {}),
    ...(status !== undefined ? { status } : {}),
    providerMessage: message,
  };
}

const UNREACHABLE_MODEL_SERVER =
  /ECONNREFUSED|connection refused|ENOTFOUND|getaddrinfo|EHOSTUNREACH|ENETUNREACH|EAI_AGAIN/i;
const CONNECT_TIMEOUT = /\bUND_ERR_CONNECT_TIMEOUT\b/;

export function isUnreachableModelServerError(message: string): boolean {
  return UNREACHABLE_MODEL_SERVER.test(message) || CONNECT_TIMEOUT.test(message);
}

export function providerRejection(details: string): {
  readonly status: number | undefined;
  readonly requestLimit: keyof typeof PROVIDER_LIMIT_SUMMARIES | undefined;
  readonly pausedEndpoint: boolean;
} {
  const parsed = readProviderError(details.trim());
  return {
    status: parsed.status,
    requestLimit: providerRequestLimit(parsed),
    pausedEndpoint: isPausedModelEndpoint(parsed.status, parsed.message),
  };
}

function providerRequestLimit({
  status,
  message,
  payload,
  record,
}: ReturnType<typeof readProviderError>): keyof typeof PROVIDER_LIMIT_SUMMARIES | undefined {
  if (status === 413) return "request";
  if (status !== undefined && status !== 400 && status !== 422) return undefined;

  const raw = asRecord(payload.metadata ?? record.metadata).raw;
  const upstream = asRecord(raw);
  const diagnostics = [payload, upstream, asRecord(upstream.error)];
  if (diagnostics.some(({ param }) => isOutputLimitParam(param))) return "output";

  const codes = diagnostics
    .flatMap(({ code, type }) => [code, type])
    .filter((value): value is string => typeof value === "string");
  if (codes.some((value) => EXPLICIT_SIZE_REFUSAL.test(value))) return "context";

  const messages = [message, raw, ...diagnostics.map((item) => item.message)].filter(
    (value): value is string => typeof value === "string",
  );
  if (
    messages.some((value) => MALFORMED_TOOL_CALL_ARGUMENTS.test(value)) ||
    [...codes, ...messages].some(
      (value) => PROVIDER_RATE_LIMIT.test(value) || PROVIDER_QUOTA_SIGNAL.test(value),
    )
  ) {
    return undefined;
  }
  const pattern = status === undefined ? STATUSLESS_CONTEXT_REFUSAL : PROVIDER_CONTEXT_OVERFLOW;
  if (messages.some((value) => pattern.test(value))) return "context";
  return undefined;
}

function readProviderError(trimmed: string): {
  readonly record: Record<string, unknown>;
  readonly payload: Record<string, unknown>;
  readonly message: string;
  readonly status: number | undefined;
  readonly providerHint: string | undefined;
  readonly unreachablePrefix: boolean;
} {
  let prefixLength = 0;
  let prefixStatus: string | undefined;
  let providerHint: string | undefined;
  let unreachablePrefix = false;

  const apiError = /^([^\n():]{1,60})\s+API error \((\d{3})\):\s*/i.exec(trimmed);
  if (apiError) {
    prefixLength = apiError[0].length;
    providerHint = apiError[1];
    prefixStatus = apiError[2];
  } else {
    const failedPrefix = /^([^\n():]{1,60})\s+failed\s*\(\s*(\d{3})\s*\)(?:\s*:\s*|\s+|$)/i.exec(
      trimmed,
    );
    if (failedPrefix) {
      prefixLength = failedPrefix[0].length;
      providerHint = failedPrefix[1];
      prefixStatus = failedPrefix[2];
    } else {
      const polColon = /^(?!http\b)([^\n():]{1,60}):\s*(\d{3})(?:\s+|$)/i.exec(trimmed);
      if (polColon) {
        prefixLength = polColon[0].length;
        providerHint = polColon[1];
        prefixStatus = polColon[2];
      } else {
        const polUnreachable = /^(?!http\b)([^\n():]{1,60}):\s*unreachable(?:\s+|$)/i.exec(trimmed);
        if (polUnreachable) {
          prefixLength = polUnreachable[0].length;
          providerHint = polUnreachable[1];
          unreachablePrefix = true;
        } else {
          const httpPrefix = /^(?:HTTP\s+)?(\d{3})(?:\s*:\s*|\s+|$)/i.exec(trimmed);
          if (httpPrefix) {
            prefixLength = httpPrefix[0].length;
            prefixStatus = httpPrefix[1];
          }
        }
      }
    }
  }

  const body = trimmed.slice(prefixLength);
  const record = asRecord(parseJson(body));
  const error = asRecord(record.error);
  let payload = Object.keys(error).length ? error : record;
  const wrapped =
    typeof payload.message === "string" ? asRecord(asRecord(parseJson(payload.message)).error) : {};
  if (Object.keys(wrapped).length) payload = wrapped;
  const message = typeof payload.message === "string" ? payload.message : body;
  const status =
    [
      prefixStatus,
      record.status,
      record.code,
      error.status,
      payload.status,
      payload.code,
      payload.httpCode,
    ]
      .filter((value) => typeof value === "string" || typeof value === "number")
      .map(Number)
      .find((value) => Number.isInteger(value) && value >= 100 && value <= 599) ??
    (/^AccessDeniedException\b/.test(trimmed) ? 403 : undefined);

  return { record, payload, message, status, providerHint, unreachablePrefix };
}

function diagnosticSignal(value: unknown): string {
  try {
    return JSON.stringify(value) ?? "";
  } catch (error) {
    if (error instanceof RangeError) return "";
    throw error;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

const KNOWN_PROVIDER_LABELS = [
  "Your model provider",
  "Your OpenRouter",
  "Your OpenAI",
  "Your Anthropic",
  "The AI service",
] as const;

const PROVIDER_SUMMARY_TEMPLATES = [
  "{provider} is rate limiting requests. Try again shortly.",
  "{provider} rejected the API key. Check your connection settings.",
  "{provider} denied access to this model.",
  "{provider} can't run this model.",
  "{provider} is overloaded right now. Try again in a moment.",
  "{provider} couldn't be reached. Check that it's running.",
  "{provider} took too long to respond. Try again.",
  ...Object.values(RUN_ERROR_LIMIT_MESSAGES).flatMap((group) => Object.values(group)),
] as const;

function buildKnownNormalizedRunSummaries(): ReadonlySet<string> {
  const summaries = new Set<string>([
    ...APP_RUN_ERRORS,
    COMPUTER_ALLOWANCE_USED_ERROR,
    MODEL_IMAGE_INPUT_ERROR,
    MODEL_IMAGE_INPUT_UNKNOWN,
    MODEL_OUTPUT_LIMIT_ERROR,
    MODEL_OUTPUT_CUT_ERROR,
    MODEL_CONTEXT_TOO_SMALL_ERROR,
    MODEL_REQUIRED_CONTEXT_ERROR,
    VERBATIM_TOOL_RESULT_TOO_LARGE_ERROR,
    MODEL_REQUEST_LIMIT_ERROR,
    PROVIDER_LIMIT_SUMMARIES.request,
    PROVIDER_LIMIT_SUMMARIES.context,
    PROVIDER_LIMIT_SUMMARIES.output,
    "Something went wrong. Try again.",
    "The model returned an unusable response. Try again.",
    "The model provider returned an error.",
    "The model endpoint is paused. Resume it with your provider or choose another model.",
    "The AI service rejected the request as too large. Shorten the message or send fewer attachments.",
    "The request includes too many or oversized images. Send fewer or smaller images.",
    "The AI service could not process this request. Check the input or model settings.",
    "The AI service rejected this request as invalid. Check the input or model settings.",
    "The requested AI model is unavailable. Ask a coordinator to check the model configuration.",
    "The AI service is overloaded right now. Try again in a moment.",
    "The AI service is overloaded right now. Try again later.",
    "The AI service took too long to respond. Try again.",
    "The AI service took too long to respond. Try again later.",
    "The AI service could not be reached. Try again later.",
    "The AI service returned an unusable response. Try again later.",
    "The AI service could not generate a response for this request. Rephrase the request and try again.",
  ]);
  for (const provider of KNOWN_PROVIDER_LABELS) {
    for (const template of PROVIDER_SUMMARY_TEMPLATES) {
      summaries.add(english(template, { provider }));
    }
  }
  return summaries;
}

export const KNOWN_NORMALIZED_RUN_SUMMARIES: ReadonlySet<string> =
  buildKnownNormalizedRunSummaries();

const BACKUP_SUFFIX_PATTERN =
  /^(.*) (?:Backup models failed or were unavailable for this request\.|Your backup models also failed\.|No backup model was usable for this request\.)$/;

const RESET_SUFFIX_PATTERN = /^(.*) Resets [A-Z][a-z]{2} \d{1,2}\.$/;

/**
 * Whether `text` is a curated user-facing normalized run summary rather than raw provider
 * or runtime diagnostic text.
 */
export function isKnownNormalizedRunSummary(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  if (KNOWN_NORMALIZED_RUN_SUMMARIES.has(trimmed)) return true;
  if (MODEL_IMAGE_LIMIT.test(trimmed)) return true;
  const backupMatch = BACKUP_SUFFIX_PATTERN.exec(trimmed);
  if (backupMatch?.[1] && isKnownNormalizedRunSummary(backupMatch[1])) return true;
  const resetMatch = RESET_SUFFIX_PATTERN.exec(trimmed);
  if (resetMatch?.[1] && KNOWN_NORMALIZED_RUN_SUMMARIES.has(resetMatch[1])) return true;
  return false;
}

export interface RetryableRunErrorContext {
  readonly trigger?: string | undefined;
  readonly fence?: number | undefined;
  readonly toolStarted?: boolean | undefined;
  readonly hasPartialReply?: boolean | undefined;
}

/**
 * Whether a failed run can safely start a fresh retry without repeating side effects or
 * re-sending a request that the provider will reject again.
 */
export function isRetryableRunError(
  error: unknown,
  context?: RetryableRunErrorContext,
): boolean {
  if (context) {
    if (context.trigger !== undefined && context.trigger !== "user") return false;
    if (context.fence !== undefined && context.fence !== 1) return false;
    if (context.toolStarted === true) return false;
    if (context.hasPartialReply === true) return false;
  }
  if (error instanceof ModelImageLimitError || error instanceof ModelAccountError) return false;
  if (error instanceof TransientModelError) return true;
  const message = userRunError(error);
  if (error instanceof ModelOutputError) {
    return normalizeRunError(message).retryMayHelp === true;
  }
  if (isTransientModelError(error)) return true;
  return normalizeRunError(message).retryMayHelp === true;
}
