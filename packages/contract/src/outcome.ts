import { stepOf } from "./link.ts";
import type { WordValues } from "./refusal.ts";

export type ActionErrorCode = "invalid" | "forbidden" | "not_found" | "conflict" | "offline" | "unavailable" | "external_failed";

/**
 * Why an action did not happen: `field` names the input at fault; `messageKey` is a source sentence (never raw error
 * text), said with `messageValues` for its placeholders.
 */
export interface ActionError<C extends ActionErrorCode = ActionErrorCode> {
  readonly code: C;
  readonly field?: string;
  readonly retryable: boolean;
  readonly messageKey: string;
  readonly messageValues?: WordValues;
}

/** What an action gives back instead of throwing: its data, or the error. */
export type ActionOutcome<T = void, E extends ActionError = ActionError> =
  | Readonly<{ ok: true; data: T }>
  | Readonly<{ ok: false; error: E }>;

const SAID: Readonly<Record<string, string>> = {
  offline: "You’re offline.",
  timeout: "The city’s server didn’t respond in time.",
  busy: "The city’s server is busy. It will try again automatically.",
  stale: "The city’s records just changed. Try again.",
  full: "You’ve used up your storage in this city.",
  big: "This is too large for the city to accept.",
  auth: "Sign in first.",
  unregistered: "This identity isn’t registered. Register it again first.",
  registering: "Registering with PLC. Try again in a moment.",
  bad: "This entry isn’t valid, so the city won’t accept it.",
  deny: "The city doesn’t accept this entry.",
  closed: "This city is closed and can only be viewed.",
  none: "The city doesn’t offer this.",
  broken: "Something went wrong here.",
};

const CODE: Readonly<Record<string, ActionErrorCode>> = {
  offline: "offline",
  timeout: "offline",
  busy: "unavailable",
  registering: "unavailable",
  stale: "conflict",
  full: "unavailable",
  big: "invalid",
  bad: "invalid",
  none: "not_found",
  broken: "unavailable",
};

const BROKEN = "Something went wrong here.";

const SERVICE_FULL = "This service has reached its usage limit. Try again later.";

const wordOf = (err: object): string | undefined => {
  const word = (err as { readonly word?: unknown }).word;
  return typeof word === "string" && word !== "" ? word : undefined;
};

const fromService = (err: object): boolean => typeof (err as { readonly service?: unknown }).service === "string";

const wordsOf = (err: object): { readonly s: string; readonly values?: WordValues } | undefined => {
  const words = (err as { readonly words?: unknown }).words;
  if (typeof words !== "object" || words === null) return undefined;
  const s = (words as { readonly s?: unknown }).s;
  const values = (words as { readonly values?: unknown }).values;
  if (typeof s !== "string" || s === "") return undefined;
  return typeof values === "object" && values !== null && Object.keys(values).length > 0 ? { s, values: values as WordValues } : { s };
};

/**
 * The error an action reports for something thrown under it. A host's word (`auth`, `deny`, `offline`…) keeps its step:
 * a refusal or sign-in is `forbidden` and not retried, as is a word the software does not know; no network or a busy
 * host may be retried. A `refusal` keeps its source sentence. Anything else is a fault, said in one sentence: raw error
 * text never becomes the message key.
 */
export function actionErrorOf(err: unknown): ActionError {
  if (typeof err === "object" && err !== null) {
    const word = wordOf(err);
    if (word !== undefined) {
      const step = stepOf(word);
      return {
        code: CODE[word] ?? "forbidden",
        retryable: step === "wait" || step === "again",
        messageKey: word === "full" && fromService(err) ? SERVICE_FULL : (SAID[word] ?? (SAID.deny as string)),
      };
    }
    const words = wordsOf(err);
    if (words) return { code: "conflict", retryable: false, messageKey: words.s, ...(words.values ? { messageValues: words.values } : {}) };
  }
  return { code: "unavailable", retryable: true, messageKey: BROKEN };
}
