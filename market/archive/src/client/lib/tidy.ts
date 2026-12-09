export type TidyItem = {
  id: string;
  kind: "image" | "video" | "audio" | "file" | "link" | "text";
  title: string;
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
  orig?: string;
};

const TIDY_BATCH = 40;
const TIDY_MAX = {
  title: 300,
  desc: 400,
  site: 80,
  host: 100,
  text: 600,
} as const;
const TIDY_TR = 120;
const TIDY_TITLE = 60;

type TidyPayloadItem = {
  id: string;
  kind: "link" | "file";
  title: string;
  desc?: string;
  site?: string;
  host?: string;
  text?: string;
};
type TidyPayload = {
  v: 1;
  mode: "tidy";
  polis: string;
  lang: string;
  items: TidyPayloadItem[];
};
type TidyRequest = { payload: TidyPayload; ids: Record<string, string> };
type TidyOut = { id: string; tr?: string; generic?: true; title?: string };
export type TidyResult = { ids: string[]; items: TidyOut[] };

type Sent = TidyItem & { kind: "link" | "file" };
const sendable = (x: TidyItem): x is Sent => x.kind === "link" || x.kind === "file";
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const own = (o: object, k: string) => Object.hasOwn(o, k);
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
const without = <T extends object>(x: T, keys: readonly string[]): T =>
  Object.fromEntries(Object.entries(x).filter(([k]) => !keys.includes(k))) as T;

export function tidyTodo<T extends TidyItem>(items: readonly T[], done: ReadonlySet<string>): T[] {
  return items.filter((x) => sendable(x) && !x.skip && !x.dup && !x.loading && !x.busy && !done.has(x.id));
}

function tidyPayload(
  items: readonly TidyItem[],
  {
    polis,
    lang,
    texts = {},
  }: {
    polis: string;
    lang: string;
    texts?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
  },
): TidyRequest[] {
  const textOf = (id: string) => (texts instanceof Map ? texts.get(id) : own(texts, id) ? (texts as Record<string, string>)[id] : "");
  const pick = items.filter(sendable);
  const out: TidyRequest[] = [];
  for (let b = 0; b * TIDY_BATCH < pick.length; b++) {
    const ids: Record<string, string> = {};
    const list = pick.slice(b * TIDY_BATCH, (b + 1) * TIDY_BATCH).map((x, i) => {
      const id = `i${i + 1}`;
      ids[id] = x.id;
      const y: TidyPayloadItem = {
        id,
        kind: x.kind,
        title: clip(x.edited ? x.title : (x.orig ?? x.title), TIDY_MAX.title),
      };
      const more = {
        desc: clip(x.desc, TIDY_MAX.desc),
        site: clip(x.site, TIDY_MAX.site),
        host: clip(hostOf(x.url), TIDY_MAX.host),
        text: x.kind === "file" ? clip(textOf(x.id), TIDY_MAX.text) : "",
      };
      for (const [k, v] of Object.entries(more)) if (v) y[k as keyof typeof more] = v;
      return y;
    });
    out.push({
      ids,
      payload: { v: 1, mode: "tidy", polis, lang, items: list },
    });
  }
  return out;
}

function tidyText(v: unknown, n: number): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim();
  return s && chars(s).length <= n && !/[<>]/.test(s) && !/\p{Cc}/u.test(s) ? s : null;
}

function cleanTidy(result: unknown, req: TidyRequest): TidyResult {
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

function joinTidy(results: readonly TidyResult[]): TidyResult {
  return {
    ids: results.flatMap((r) => r.ids),
    items: results.flatMap((r) => r.items),
  };
}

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

export function clearTidy<T extends TidyItem>(items: readonly T[]): T[] {
  return items.map((x) => {
    if (!TIDY_KEYS.some((k) => own(x, k)) && !own(x, "orig")) return x;
    const y = without(x, [...TIDY_KEYS, "orig"]);
    return x.orig !== undefined && !x.edited ? { ...y, title: x.orig } : y;
  });
}

export function tidyBusy<T extends TidyItem>(items: readonly T[], ids: Iterable<string>, busy = true): T[] {
  const on = new Set(ids);
  return items.map((x) => (!on.has(x.id) || !!x.busy === busy ? x : busy ? { ...x, busy: true } : without(x, ["busy"])));
}

interface TidyAsk {
  readonly design: (payload: unknown) => Promise<unknown>;
  readonly polis: string;
  readonly lang: string;
  readonly items: readonly TidyItem[];
  readonly texts?: Readonly<Record<string, string>> | ReadonlyMap<string, string>;
  readonly ok?: () => boolean;
}

export async function askTidy({ design, polis, lang, items, texts, ok = () => true }: TidyAsk): Promise<TidyResult | null> {
  try {
    const reqs = tidyPayload(items, {
      polis,
      lang,
      ...(texts ? { texts } : {}),
    });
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
