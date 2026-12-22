import type { Words } from "@pol/contract/refusal";
import { domain, format, lang, SOURCE, sourceLang } from "../locale/i18n.ts";

const tS = domain("pol-said");
const tOs = domain("os");

/**
 * pol's own sentences an error may carry: what the kernel says when the city's host does not take something
 * (packages/device link.ts sentenceOf, records.ts), and app-kit's NOT_YET. Written out here so that their
 * translations are made (scripts/shell-words.ts reads them); each is said through `tS`.
 */
export const POL_SAID = (): readonly string[] => [
  tS("This action isn’t supported yet."),
  tS("The content isn’t in the right format."),
  tS("You’re offline."),
  tS("The city’s server didn’t respond in time."),
  tS("The city’s server is busy. It will try again automatically."),
  tS("The city’s records just changed. Try again."),
  tS("Idempotency key already used with different input."),
  tS("You’ve used up your storage in this city."),
  tS("This service has reached its usage limit. Try again later."),
  tS("This is too large for the city to accept."),
  tS("Sign in first."),
  tS("This entry isn’t valid, so the city won’t accept it."),
  tS("The city doesn’t accept this entry."),
  tS("This city is closed and can only be viewed."),
  tS("The city doesn’t offer this."),
  tS("Something went wrong here."),
  tS("Can’t connect to the city. This step needs an internet connection."),
  tS("This identity isn’t registered. Register it again first."),
  tS("Registering with PLC. Try again in a moment."),
  tS("Can’t connect to PLC. This step needs an internet connection."),
  tS("The recovery key doesn’t match."),
  tS("Transfer in person isn’t supported yet. Use export and import instead."),
  tOs("Connecting…"),
  tOs("Verifying account…"),
  tOs("Reconnecting…"),
  tOs("Sign in again to continue."),
  tOs("You don’t have access to this service."),
  tOs("Service is temporarily unavailable."),
  tOs("This city hasn’t enabled this service."),
  tOs("Sign in again"),
  tOs("No permission"),
  tOs("Service temporarily unavailable"),
  tOs("Message not sent"),
  tOs("Checking delivery…"),
  tOs("Delivered · Working…"),
  tOs("Sending…"),
];

const wordsOf = (err: object): Words | undefined => {
  const w = (err as { words?: Partial<Words> }).words;
  return w !== null && typeof w === "object" && typeof w.s === "string" ? (w as Words) : undefined;
};

/** A sentence in source words, said in the person's language by the first domain that knows it. */
export function sentence(app: string, s: string, values?: Words["values"]): string {
  let plain: string;
  try {
    plain = format(s, values, sourceLang(s));
  } catch {
    plain = s;
  }
  if (sourceLang(s) === SOURCE && lang() === SOURCE) return domain(app)(s, values);
  for (const t of [domain(app), tOs]) {
    const said = t(s, values);
    if (said !== plain) return said;
  }
  return tS(s, values);
}

/** The error with its message in the person's words; the same error, so what else it carries stays. */
export function sayError(app: string, err: unknown): unknown {
  if (err === null || typeof err !== "object" || typeof (err as { message?: unknown }).message !== "string") return err;
  const words = wordsOf(err);
  const before = (err as { message: string }).message;
  const message = words ? sentence(app, words.s, words.values) : sentence(app, before);
  if (message === before) return err;
  try {
    Object.defineProperty(err, "message", { value: message, writable: true, configurable: true, enumerable: false });
    return err;
  } catch {
    return Object.assign(new Error(message), { ...err, message });
  }
}

function settle(app: string, out: unknown): unknown {
  if (out === null || (typeof out !== "object" && typeof out !== "function")) return out;
  const then = (out as { then?: unknown }).then;
  if (typeof then !== "function") return out;
  return (out as Promise<unknown>).then(undefined, (err: unknown) => {
    throw sayError(app, err);
  });
}

/**
 * The api an app hands its view, as the view is to see it: every method of it says what it throws or rejects with
 * in the person's words. Reading a field (a getter such as `me`) reads the app's object; a method read twice is the
 * same function, so a view may keep one (`also: [api.onChange]`).
 */
export function withSaid<T extends object>(api: T, app: string): T {
  const made = new Map<PropertyKey, { readonly of: unknown; readonly fn: unknown }>();
  return new Proxy(api, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== "function") return value;
      const own = Object.getOwnPropertyDescriptor(target, key);
      if (own && !own.configurable && !own.writable) return value;
      const kept = made.get(key);
      if (kept?.of === value) return kept.fn;
      const fn = (...args: unknown[]): unknown => {
        try {
          return settle(app, Reflect.apply(value, target, args));
        } catch (err) {
          throw sayError(app, err);
        }
      };
      made.set(key, { of: value, fn });
      return fn;
    },
  });
}
