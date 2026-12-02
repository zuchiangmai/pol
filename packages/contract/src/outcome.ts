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
  offline: "没有联网。",
  timeout: "本城的主机没有及时回答。",
  busy: "本城的主机现在忙，稍后会自动再试。",
  stale: "城的记录刚刚变了，请再试一次。",
  full: "你在本城的空间用完了。",
  big: "内容太大，本城不收。",
  auth: "要先登录。",
  unregistered: "身份未注册。这一步要先重新注册。",
  registering: "正在 PLC 注册，请稍后再试。",
  bad: "这一条不合格，本城不收。",
  deny: "本城不接受这一条。",
  closed: "这座城已关闭，只能查看。",
  none: "本城没有这一项。",
  broken: "这里出了问题。",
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

const BROKEN = "这里出了问题。";

const wordOf = (err: object): string | undefined => {
  const word = (err as { readonly word?: unknown }).word;
  return typeof word === "string" && word !== "" ? word : undefined;
};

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
        messageKey: SAID[word] ?? (SAID.deny as string),
      };
    }
    const words = wordsOf(err);
    if (words) return { code: "conflict", retryable: false, messageKey: words.s, ...(words.values ? { messageValues: words.values } : {}) };
  }
  return { code: "unavailable", retryable: true, messageKey: BROKEN };
}
