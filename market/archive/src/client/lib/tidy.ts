/* 档案馆「添加素材」的 AI 整理（#491，spec #488「AI 整理」）：托盘里还没添加的链接和文件交给城的 DeepSeek 看一遍
   （server/ai.py 的 tidy 模式），回三样：外文标题译成看的人的语言的一句（tr）、
   标题只是网站的通用名称（generic，这一项标 ask 等人填）、文件照第一页的字起的名字（title）。
   不判哪几项内容相同（#497）：一次放进来的一串链接常是几家媒体报同一件事，都是要收的素材，一条一行。
   这里只有纯逻辑，不碰 DOM；请求交给模型的设计助手（askTidy，由界面插件排着队交，client/index.ts）：
     tidyTodo 挑哪几项交；tidyPayload 拼请求（40 项一批，按服务器的上限截好，编号换成短号）；
     cleanTidy 把回话再校验一遍（和服务器的 tidy_clean 同一套规则，两端谁都不信），换回托盘里的 id；joinTidy 几批并成一份；
     applyTidy 并进托盘；clearTidy 收起来（关掉开关、按了「不公开」）；tidyBusy 标、取「整理中」。
   都不改传进来的数组和对象，给回新的；没变的项原样给回。 */

/** 托盘里的一项（#489 的「添加素材」那张纸定的形状；这里按结构用，只碰下面这几样）。
 * busy、tr、ask、orig 由这里填：整理中、译的一句、要人处理、AI 换名之前的标题 */
export type TidyItem = {
  id: string;
  kind: "image" | "file" | "link" | "text";
  title: string;
  /** 人改过标题 */
  edited?: boolean;
  url?: string;
  site?: string;
  desc?: string;
  skip?: boolean;
  dup?: boolean;
  loading?: boolean;
  busy?: boolean;
  tr?: string;
  ask?: boolean;
  /** 文件被 AI 换了名：原来的标题（文件名），clearTidy 换回去 */
  orig?: string;
};

/** 服务器的上限（server/ai.py 的 TIDY_ITEMS、TIDY_MAX、TIDY_TR、TIDY_TITLE），按字（码点）数 */
export const TIDY_BATCH = 40;
export const TIDY_MAX = { title: 300, desc: 400, site: 80, host: 100, text: 600 } as const;
export const TIDY_TR = 120;
export const TIDY_TITLE = 60;

export type TidyPayloadItem = {
  id: string;
  kind: "link" | "file";
  title: string;
  desc?: string;
  site?: string;
  host?: string;
  text?: string;
};
/** 交给 /ai/ask 的 payload（签 arc/ask 时签的就是它的指纹） */
export type TidyPayload = { v: 1; mode: "tidy"; polis: string; lang: string; items: TidyPayloadItem[] };
/** 一批请求：payload 原样签、原样交；ids 是请求里的短编号 → 托盘里那一项的 id */
export type TidyRequest = { payload: TidyPayload; ids: Record<string, string> };
/** 一项的结果（托盘里的 id） */
export type TidyOut = { id: string; tr?: string; generic?: true; title?: string };
/** ids：这一次交过去的全部（有的没回什么，也算整理过了）；items：回来的 */
export type TidyResult = { ids: string[]; items: TidyOut[] };

type Sent = TidyItem & { kind: "link" | "file" };
const sendable = (x: TidyItem): x is Sent => x.kind === "link" || x.kind === "file";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: object, k: string) => Object.hasOwn(o, k);
/* 按字数：和服务器的 len() 一样数码点，截的时候也不把一个字（比如表情）切成两半 */
const chars = (s: string) => Array.from(s);
const clip = (v: unknown, n: number) =>
  chars(typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "")
    .slice(0, n)
    .join("");
const hostOf = (u?: string) => {
  try {
    const x = new URL(u || "");
    return x.protocol === "http:" || x.protocol === "https:" ? x.hostname.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
};
const TIDY_KEYS = ["busy", "tr", "ask"];
/* 去掉几样字段的一份新的（不用 delete，原来的不动） */
const without = <T extends object>(x: T, keys: readonly string[]): T =>
  Object.fromEntries(Object.entries(x).filter(([k]) => !keys.includes(k))) as T;

/** 该交的几项：链接和文件；不交不添加的（skip）、这个去处已有的（dup）、卡片还在读取的（loading）、正在整理的（busy）、整理过的（done 里有的） */
export function tidyTodo<T extends TidyItem>(items: readonly T[], done: ReadonlySet<string>): T[] {
  return items.filter((x) => sendable(x) && !x.skip && !x.dup && !x.loading && !x.busy && !done.has(x.id));
}

/** 拼请求：一批最多 40 项，编号换成短号（i1、i2…）；host 从网址取；texts 是文件那一项的 id → 第一页的字（只给文件）；
 * 各字段压掉换行、按服务器的上限截好，空的不写。人没改过、AI 换过名的文件交原来的文件名 */
export function tidyPayload(
  items: readonly TidyItem[],
  { polis, lang, texts = {} }: { polis: string; lang: string; texts?: Readonly<Record<string, string>> | ReadonlyMap<string, string> },
): TidyRequest[] {
  const textOf = (id: string) => (texts instanceof Map ? texts.get(id) : own(texts, id) ? (texts as Record<string, string>)[id] : "");
  const pick = items.filter(sendable);
  const out: TidyRequest[] = [];
  for (let b = 0; b * TIDY_BATCH < pick.length; b++) {
    const ids: Record<string, string> = {};
    const list = pick.slice(b * TIDY_BATCH, (b + 1) * TIDY_BATCH).map((x, i) => {
      const id = `i${i + 1}`;
      ids[id] = x.id;
      const y: TidyPayloadItem = { id, kind: x.kind, title: clip(x.edited ? x.title : (x.orig ?? x.title), TIDY_MAX.title) };
      const more = {
        desc: clip(x.desc, TIDY_MAX.desc),
        site: clip(x.site, TIDY_MAX.site),
        host: clip(hostOf(x.url), TIDY_MAX.host),
        text: x.kind === "file" ? clip(textOf(x.id), TIDY_MAX.text) : "",
      };
      for (const [k, v] of Object.entries(more)) if (v) y[k as keyof typeof more] = v;
      return y;
    });
    out.push({ ids, payload: { v: 1, mode: "tidy", polis, lang, items: list } });
  }
  return out;
}

/** 译的一句、起的名字：空白压成一个空格、去掉首尾的；不空、不带 < >、没有控制字符、不超过 n 个字。不合格的是 null */
export function tidyText(v: unknown, n: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && chars(s).length <= n && !/[<>]/.test(s) && !/\p{Cc}/u.test(s) ? s : null;
}

/** 服务器的回话再校验一遍：编号是这一批里有的（重复的只认第一次）；tr、title（只给文件）照 tidyText；generic 只认 true；
 * 别的字段（包括旧版的 same：不判内容相同，#497）、什么都不剩的项都丢掉。编号换回托盘里的 id */
export function cleanTidy(result: unknown, req: TidyRequest): TidyResult {
  const kinds = new Map(req.payload.items.filter((x) => own(req.ids, x.id)).map((x) => [x.id, x.kind]));
  const raw = isObj(result) && Array.isArray(result.items) ? result.items : [];
  const seen = new Set<string>();
  const out: TidyOut[] = [];
  for (const x of raw) {
    if (!isObj(x) || typeof x.id !== "string" || !kinds.has(x.id) || seen.has(x.id)) continue;
    seen.add(x.id);
    const y: TidyOut = { id: x.id };
    const tr = tidyText(x.tr, TIDY_TR);
    const title = kinds.get(x.id) === "file" ? tidyText(x.title, TIDY_TITLE) : null;
    if (tr) y.tr = tr;
    if (x.generic === true) y.generic = true;
    if (title) y.title = title;
    out.push(y);
  }
  return {
    ids: [...kinds.keys()].map((id) => req.ids[id] ?? id),
    items: out.map((y) => ({ ...y, id: req.ids[y.id] ?? y.id })).filter((y) => Object.keys(y).length > 1),
  };
}

/** 几批并成一份（编号已经换回托盘里的 id，直接接起来） */
export function joinTidy(results: readonly TidyResult[]): TidyResult {
  return { ids: results.flatMap((r) => r.ids), items: results.flatMap((r) => r.items) };
}

/** 并进托盘：交过去的那几项（result.ids）先收起上一回的结果、取下「整理中」，再照这一回的填：tr 照填；generic 的标 ask
 * （人改过标题的不标）；文件换上起的名字，原来的标题记在 orig（人改过的不动）；这一回没起名的换回原来的。没交的项不动 */
export function applyTidy<T extends TidyItem>(items: readonly T[], result: TidyResult): T[] {
  const sent = new Set(result.ids);
  const got = new Map(result.items.map((x) => [x.id, x]));
  return items.map((x) => {
    if (!sent.has(x.id)) return x;
    const o = got.get(x.id);
    const y = without(x, TIDY_KEYS);
    if (o?.tr) y.tr = o.tr;
    if (o?.generic && !x.edited) y.ask = true;
    if (x.kind === "file" && !x.edited) {
      if (o?.title) return { ...y, title: o.title, orig: x.orig ?? x.title };
      if (x.orig !== undefined) return { ...without(y, ["orig"]), title: x.orig };
    }
    return y;
  });
}

/** 收起来（关掉开关、按了「不公开」）：整理填的几样都去掉，AI 换过名的文件换回原来的标题（人后来改过的留着人的）。托盘回到没整理的样子 */
export function clearTidy<T extends TidyItem>(items: readonly T[]): T[] {
  return items.map((x) => {
    if (!TIDY_KEYS.some((k) => own(x, k)) && !own(x, "orig")) return x;
    const y = without(x, [...TIDY_KEYS, "orig"]);
    return x.orig !== undefined && !x.edited ? { ...y, title: x.orig } : y;
  });
}

/** 标上「整理中」（交之前），或者取下（busy 是 false：没成、不交了）。别的项原样给回 */
export function tidyBusy<T extends TidyItem>(items: readonly T[], ids: Iterable<string>, busy = true): T[] {
  const on = new Set(ids);
  return items.map((x) => (!on.has(x.id) || !!x.busy === busy ? x : busy ? { ...x, busy: true } : without(x, ["busy"])));
}

/** What a tidy is handed: the design assistant, where the items go, and what to send. */
export interface TidyAsk {
  /** The model's design assistant (svc.ai of the city): its answer, checked as V0.2's server checked it. */
  readonly design: (payload: unknown) => Promise<unknown>;
  /** The city of the place the items go to (the design assistant is on there for the person). */
  readonly polis: string;
  /** The person's language, BCP 47. */
  readonly lang: string;
  /** What to send (tidyTodo's pick; pictures and texts go nowhere). */
  readonly items: readonly TidyItem[];
  /** A file's first page, by its id in the tray. */
  readonly texts?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
  /** Whether to send still: asked once more before each batch (the person may have turned it off meanwhile). */
  readonly ok?: () => boolean;
}

/**
 * Hands the items to the city's design assistant, 40 at a time, a batch after another: the merged result, or null
 * when nothing came back. A batch that fails stops the ones after it. Nothing is said when it does not work: it is
 * work done in passing, not something the person pressed. pol signs no arc/ask for it (V0.2's proof): the device
 * signs who asks for the person.
 */
export async function askTidy({ design, polis, lang, items, texts, ok = () => true }: TidyAsk): Promise<TidyResult | null> {
  try {
    const reqs = tidyPayload(items, { polis, lang, ...(texts ? { texts } : {}) });
    if (!polis || !reqs.length) return null;
    const done: TidyResult[] = [];
    for (const req of reqs) {
      try {
        if (!ok()) break;
        done.push(cleanTidy(await design(req.payload), req));
      } catch {
        break;
      }
    }
    return done.length ? joinTidy(done) : null;
  } catch {
    return null;
  }
}
