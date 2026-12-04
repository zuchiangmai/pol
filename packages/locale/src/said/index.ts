import type { Words } from "@pol/contract/refusal";
import { domain, format, lang, SOURCE, sourceLang } from "../locale/i18n.ts";
import { said as serverSaid } from "./server.ts";

const tS = domain("pol-said");
const tOs = domain("os");

/**
 * pol's own sentences an error may carry: what the kernel says when the city's host does not take something
 * (packages/device link.ts sentenceOf, records.ts), and app-kit's NOT_YET. Written out here so that their
 * translations are made (scripts/shell-words.ts reads them); each is said through `tS`.
 */
export const POL_SAID = (): readonly string[] => [
  tS("暂不支持此操作"),
  tS("内容格式不正确"),
  tS("没有联网。"),
  tS("本城的主机没有及时回答。"),
  tS("本城的主机现在忙，稍后会自动再试。"),
  tS("城的记录刚刚变了，请再试一次。"),
  tS("你在本城的空间用完了。"),
  tS("内容太大，本城不收。"),
  tS("要先登录。"),
  tS("这一条不合格，本城不收。"),
  tS("本城不接受这一条。"),
  tS("这座城已关闭，只能查看。"),
  tS("本城没有这一项。"),
  tS("这里出了问题。"),
  tS("无法连接到本城。这一步需要联网。"),
  tS("身份未注册。这一步要先重新注册。"),
  tS("正在 PLC 注册，请稍后再试。"),
  tS("无法连接到 PLC。这一步需要联网。"),
  tS("恢复密钥不匹配"),
  tS("暂不支持当面传递，请使用导出和导入。"),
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
  const server = serverSaid(plain);
  if (server !== plain) return server;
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
