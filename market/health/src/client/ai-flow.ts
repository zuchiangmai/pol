import { type AiClient, AiError } from "./ai-client.ts";
import type { CallRequest, Delta, Receipt, Turn } from "./lib/ai/call.ts";
import { type AiPage, type Extracted, extractRequest, markUnverified, mergeExtracts, readExtract } from "./lib/ai/extract.ts";
import { type CheckAsk, checkRequest, type MapAsk, mapRequest, readChecks, readPicks } from "./lib/ai/map.ts";
import type { AiFailCode, ChannelInfo, Step } from "./lib/ai/protocol.ts";
import { type Check, PHALA } from "./lib/ai/trust.ts";
import { turnImg } from "./lib/ai/turn.ts";
import type { Img } from "./lib/health/ocr/types.ts";

/** Tokens and cost spent in a month, counted on this device. */
export interface AiUsage {
  month: string;
  prompt: number;
  completion: number;
  cost: number;
  calls: number;
}

/** Which step of verifying a key failed. */
export type VerifyStep = "channel" | "call" | "receipt";
/** What verifying a key found. */
export type VerifyResult =
  | { ok: true; info: ChannelInfo }
  | { ok: false; step: VerifyStep; code: AiFailCode | "receipt"; detail: string; checks: Check[] }
  | { ok: false; step: "save"; code: "save"; detail: string; checks: Check[] };

/** A page to recognize: an image, or the text of a PDF page. */
export type ReadPage = { img: Img } | { text: string };

/** AI for the page: settings, the key, verified calls. */
export interface AiService {
  client: Pick<AiClient, "channel" | "last" | "close">;
  key(): Promise<{ key: string; model: string } | null>;
  /** Verifies the service and the key with a real encrypted call and its receipt; saves the key only if all pass. */
  saveKey(key: string, onStep?: (s: VerifyStep) => void): Promise<VerifyResult>;
  removeKey(): Promise<void>;
  /** The person's own key, else the shared limit this version ships, else null. */
  usable(): Promise<{ key: string; model: string; shared?: true } | null>;
  /** Whether this version ships a shared limit. */
  hasShared(): Promise<boolean>;
  /** One verified call; a reply whose receipt fails throws, so nothing unverified is used. */
  call(
    req: CallRequest,
    o?: { onDelta?: (d: Delta) => void; onStep?: (s: Step) => void; signal?: AbortSignal },
  ): Promise<{ turn: Turn; receipt: Receipt }>;
  /** Reads a report's pages through the verified channel. */
  read(pages: readonly ReadPage[], o?: { signal?: AbortSignal; onSending?: () => void; onStep?: (s: Step) => void }): Promise<Extracted>;
  /** Has the verified model name report rows from their candidates; each answer is a candidate code or null. */
  map(asks: readonly MapAsk[], report: readonly string[], o?: { signal?: AbortSignal }): Promise<(string | null)[]>;
  /** A focused yes or no check of each proposed code against its row, through the verified call. */
  check(asks: readonly CheckAsk[], o?: { signal?: AbortSignal }): Promise<boolean[]>;
  usage(): Promise<AiUsage>;
}

interface AiDeps {
  client: AiClient;
  scratch: { get(key: string): Promise<unknown>; set(key: string, value: unknown): Promise<unknown> };
  db: {
    aiKey(a: { vendor: string }): Promise<{ key: string; model: string } | null>;
    aiSetKey(a: { vendor: string; key: string | null; model: string }): Promise<void>;
  };
  now(): number;
  shared?: () => Promise<string | null>;
}

const VENDOR = "phala";
const SHARED_REFUSALS: ReadonlySet<AiFailCode> = new Set(["auth", "quota", "rate"]);
const K_USAGE = "ai:usage";
const IMAGE_MAX = 2000;
const READ_TIMEOUT_MS = 180_000;
const MAP_TIMEOUT_MS = 90_000;
const MAP_BATCH = 25;
const CUT_OFF = "the answer was cut off at its length limit";

const monthOf = (ms: number) => new Date(ms).toISOString().slice(0, 7);
const detailOf = (e: unknown) => (e instanceof Error ? e.message : String(e));

const PROBE: CallRequest = {
  messages: [{ role: "user", content: "Call the ping tool once with ok set to true." }],
  tools: [
    {
      type: "function",
      function: {
        name: "ping",
        description: "Connectivity check.",
        parameters: { type: "object", properties: { ok: { type: "boolean" } }, required: ["ok"] },
      },
    },
  ],
  max_tokens: 200,
};

export function createAiService(d: AiDeps): AiService {
  let counting: Promise<void> = Promise.resolve();
  const count = (u: Turn["usage"]): Promise<void> => {
    counting = counting.then(() => add(u)).catch(() => {});
    return counting;
  };
  const add = async (u: Turn["usage"]) => {
    if (!u) return;
    const month = monthOf(d.now());
    const was = (await d.scratch.get(K_USAGE)) as AiUsage | undefined;
    const base = was && was.month === month ? was : { month, prompt: 0, completion: 0, cost: 0, calls: 0 };
    await d.scratch.set(K_USAGE, {
      month,
      prompt: base.prompt + u.prompt,
      completion: base.completion + u.completion,
      cost: base.cost + (u.cost ?? 0),
      calls: base.calls + 1,
    });
  };
  const key = () => d.db.aiKey({ vendor: VENDOR });
  let opened: Promise<string | null> | null = null;
  const shared = () => {
    opened ??= (d.shared ?? (() => Promise.resolve(null)))().catch(() => null);
    return opened;
  };
  const usable: AiService["usable"] = async () => {
    const own = await key();
    if (own) return own;
    const k = await shared();
    return k ? { key: k, model: PHALA.model, shared: true } : null;
  };
  const call: AiService["call"] = async (req, o = {}) => {
    const k = await usable();
    if (!k) throw new AiError("auth", "AI is off or has no key");
    const r = await d.client.complete(k.key, req, o).catch((e: unknown) => {
      if (k.shared && e instanceof AiError && SHARED_REFUSALS.has(e.code)) throw new AiError("shared", e.message);
      throw e;
    });
    void count(r.turn.usage);
    if (!r.receipt.ok) throw new AiError("e2ee", "the reply's receipt did not verify", r.receipt.checks);
    return r;
  };
  async function batched<A, R>(
    asks: readonly A[],
    signal: AbortSignal | undefined,
    request: (part: readonly A[]) => CallRequest,
    read: (content: string, part: readonly A[]) => R[],
  ): Promise<R[]> {
    const out: R[] = [];
    for (let i = 0; i < asks.length; i += MAP_BATCH) {
      const part = asks.slice(i, i + MAP_BATCH);
      const timer = new AbortController();
      const stop = setTimeout(() => timer.abort(), MAP_TIMEOUT_MS);
      try {
        const r = await call(request(part), { signal: signal ? AbortSignal.any([signal, timer.signal]) : timer.signal });
        if (r.turn.finish === "length") throw new AiError("http", CUT_OFF);
        out.push(...read(r.turn.content, part));
      } catch (e) {
        if (timer.signal.aborted && !signal?.aborted) throw new AiError("network", `no answer within ${MAP_TIMEOUT_MS / 1000} s`);
        throw e;
      } finally {
        clearTimeout(stop);
      }
    }
    return out;
  }
  return {
    client: d.client,
    key,
    hasShared: async () => !!(await shared()),
    async saveKey(raw, onStep) {
      const k = raw.trim();
      onStep?.("channel");
      let info: ChannelInfo;
      try {
        info = await d.client.channel(true);
      } catch (e) {
        return {
          ok: false,
          step: "channel",
          code: e instanceof AiError ? e.code : "crash",
          detail: detailOf(e),
          checks: e instanceof AiError ? e.checks : [],
        };
      }
      onStep?.("call");
      let r: Awaited<ReturnType<AiClient["complete"]>>;
      try {
        r = await d.client.complete(k, PROBE);
      } catch (e) {
        return {
          ok: false,
          step: "call",
          code: e instanceof AiError ? e.code : "crash",
          detail: detailOf(e),
          checks: e instanceof AiError ? e.checks : [],
        };
      }
      onStep?.("receipt");
      if (!r.receipt.ok) return { ok: false, step: "receipt", code: "receipt", detail: "", checks: r.receipt.checks };
      try {
        await d.db.aiSetKey({ vendor: VENDOR, key: k, model: PHALA.model });
      } catch (e) {
        return { ok: false, step: "save", code: "save", detail: detailOf(e), checks: [] };
      }
      return { ok: true, info: r.info };
    },
    async removeKey() {
      await d.db.aiSetKey({ vendor: VENDOR, key: null, model: PHALA.model });
    },
    usable,
    call,
    async read(pages, o = {}) {
      const once = async (list: readonly ReadPage[], first: number): Promise<Extracted> => {
        const images = list.some((p) => "img" in p);
        const fallback = list.map((p) => ("text" in p ? p.text : "")).join("\n");
        const ai: AiPage[] = [];
        for (const p of list) ai.push("img" in p ? { image: await d.client.jpeg(p.img, IMAGE_MAX) } : { lines: p.text.split("\n") });
        const timer = new AbortController();
        const stop = setTimeout(() => timer.abort(), READ_TIMEOUT_MS);
        const signal = o.signal ? AbortSignal.any([o.signal, timer.signal]) : timer.signal;
        let r: Awaited<ReturnType<AiService["call"]>>;
        try {
          r = await call(extractRequest(ai, images, first), { signal, ...(o.onStep ? { onStep: o.onStep } : {}) });
        } catch (e) {
          if (timer.signal.aborted && !o.signal?.aborted) throw new AiError("network", `no answer within ${READ_TIMEOUT_MS / 1000} s`);
          throw e;
        } finally {
          clearTimeout(stop);
        }
        if (r.turn.finish === "length") throw new AiError("http", CUT_OFF);
        try {
          return readExtract(r.turn.content, fallback);
        } catch (e) {
          throw new AiError("http", `unreadable answer: ${detailOf(e)}`);
        }
      };
      o.onSending?.();
      const cutOff = (e: unknown) => e instanceof AiError && e.message === `http: ${CUT_OFF}`;
      const halves = async (list: readonly ReadPage[], first: number): Promise<Extracted[]> => {
        const half = Math.ceil(list.length / 2);
        return [...(await span(list.slice(0, half), first)), ...(await span(list.slice(half), first + half))];
      };
      const span = async (list: readonly ReadPage[], first: number): Promise<Extracted[]> => {
        const texts = list.map((p) => ("text" in p ? p.text : null));
        let got: Extracted;
        try {
          got = await once(list, first);
        } catch (e) {
          if (!cutOff(e) || list.length < 2) throw e;
          return halves(list, first);
        }
        let n = 0;
        const turned = list.map((p) => {
          if (!("img" in p)) return p;
          const img = turnImg(p.img, got.turns[n++] ?? 0);
          return img === p.img ? p : { img };
        });
        if (!turned.some((p, i) => p !== list[i])) return [markUnverified(got, texts, first)];
        try {
          return [markUnverified(await once(turned, first), texts, first)];
        } catch (e) {
          if (!cutOff(e) || list.length < 2) throw e;
          return halves(turned, first);
        }
      };
      return mergeExtracts(await span(pages, 1));
    },
    map(asks, report, o = {}) {
      return batched(asks, o.signal, (part) => mapRequest(part, report), readPicks);
    },
    check(asks, o = {}) {
      return batched(asks, o.signal, checkRequest, readChecks);
    },
    async usage() {
      await counting;
      const month = monthOf(d.now());
      const v = (await d.scratch.get(K_USAGE)) as AiUsage | undefined;
      return v && v.month === month ? v : { month, prompt: 0, completion: 0, cost: 0, calls: 0 };
    },
  };
}
