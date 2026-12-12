import { randomUUID } from "node:crypto";
import { ConfigIssue, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description, ECHO_CHANNELS, ECHO_PROVIDERS, type EchoChannelId, type EchoProviderId } from "@pol/contract/svc/echo";
import type { Storage } from "@pol/host";
import type {} from "@pol/host/cities";
import type {} from "@pol/host/quota";
import type {} from "@pol/host/records";
import type {} from "@pol/host/registry";
import {
  type AiBilling,
  type AiBudget,
  Allowance,
  CityServiceHub,
  callOpenAiCompatible,
  cityKeys,
  isWho,
  type KeyStore,
  operatedCity,
  type Provider,
  ProviderError,
  provider,
  type RoutedChatRequest,
  readKey,
  runBillable,
  SvcFailure,
  type Who,
  ward,
  whoField,
} from "@pol/svc-kit";
import { decode, resolvePath, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import {
  accountFetchSupported,
  activeProviderFor,
  CHANNEL_CATALOG,
  type EchoAdapterEnv,
  fetchAccountPosts,
  inspectExternalUrl,
  refineUncertainWithAi,
  searchChannel,
  synthesizeEventDraft,
} from "./adapters.ts";
import { assignCreatorReplies, deduplicateCandidates, evaluateCandidateEvidence, type NormalizedCandidate } from "./normalize.ts";
import { type EchoJobChannelState, type EchoJobRecord, type EchoStateStore, fileEchoStateStore } from "./store.ts";

export const name = "echo";
export const inject = ["svc", "cities", "records", "quota"];

export interface Config {
  readonly who: Volatile<Who>;
  readonly timeoutMs: Volatile<number>;
  readonly inspectPerMinute: Volatile<number>;
  readonly perEvent: Volatile<number>;
  readonly perMonth: Volatile<number>;
  readonly aiBase: string;
  readonly aiModel: Volatile<string>;
  readonly searchMicros: Volatile<Partial<Record<EchoProviderId, number>>>;
  readonly twitterApiKeyEnv: string;
  readonly socialDataKeyEnv: string;
  readonly neynarKeyEnv: string;
  readonly youtubeKeyEnv: string;
  readonly githubKeyEnv: string;
  readonly justOneKeyEnv: string;
  readonly tikhubKeyEnv: string;
  readonly zhipuKeyEnv: string;
  readonly bochaKeyEnv: string;
  readonly braveKeyEnv: string;
  readonly tavilyKeyEnv: string;
  readonly exaKeyEnv: string;
  readonly aiKeyEnv: string;
}

export const Config = fields<Config>({
  who: field.volatile(whoField("resident")),
  timeoutMs: field.volatile(field.integer(1_000, 120_000, 20_000)),
  inspectPerMinute: field.volatile(field.integer(1, 10_000, 30)),
  perEvent: field.volatile(field.integer(1, 500, 40)),
  perMonth: field.volatile(field.integer(1, 50_000, 400)),
  searchMicros: field.volatile((value) => {
    if (value === undefined) return {};
    if (value === null || typeof value !== "object" || Array.isArray(value))
      throw new ConfigIssue("Use an object of prices per request in microdollars.");
    const prices: Partial<Record<EchoProviderId, number>> = {};
    for (const [provider, cost] of Object.entries(value)) {
      if (!isProvider(provider) || provider === "ai") throw new ConfigIssue("Unknown discovery provider.");
      prices[provider] = field.integer(0, 1_000_000_000)(cost);
    }
    return prices;
  }),
  aiBase: field.string("https://api.deepseek.com"),
  aiModel: field.volatile(field.string("deepseek-chat")),
  twitterApiKeyEnv: field.string("TWITTERAPI_KEY"),
  socialDataKeyEnv: field.string("SOCIALDATA_API_KEY"),
  neynarKeyEnv: field.string("NEYNAR_API_KEY"),
  youtubeKeyEnv: field.string("YOUTUBE_API_KEY"),
  githubKeyEnv: field.string("GITHUB_TOKEN"),
  justOneKeyEnv: field.string("JUSTONEAPI_KEY"),
  tikhubKeyEnv: field.string("TIKHUB_API_KEY"),
  zhipuKeyEnv: field.string("ZHIPU_API_KEY"),
  bochaKeyEnv: field.string("BOCHA_API_KEY"),
  braveKeyEnv: field.string("BRAVE_API_KEY"),
  tavilyKeyEnv: field.string("TAVILY_API_KEY"),
  exaKeyEnv: field.string("EXA_API_KEY"),
  aiKeyEnv: field.string("DEEPSEEK_API_KEY"),
});

const DAY = 86_400_000;
const MINUTE = 60_000;
const MAX_SNAPS = 8;

const isChannel = (x: string): x is EchoChannelId => (ECHO_CHANNELS as readonly string[]).includes(x);

interface AccountRef {
  readonly pf?: EchoChannelId;
  readonly handle: string;
}

function parseAccountRef(raw: string): AccountRef {
  const m = /^([a-z]{1,10}):(.+)$/i.exec(raw);
  const pf = m?.[1]?.toLowerCase();
  if (m && pf && isChannel(pf)) return { pf, handle: (m[2] as string).replace(/^@/, "") };
  return { handle: raw };
}
const isProvider = (x: string): x is EchoProviderId => (ECHO_PROVIDERS as readonly string[]).includes(x);

function monthKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

function envNameOf(config: LiveFields<Config>, p: EchoProviderId): string {
  switch (p) {
    case "twitterapi":
      return config.twitterApiKeyEnv;
    case "socialdata":
      return config.socialDataKeyEnv;
    case "neynar":
      return config.neynarKeyEnv;
    case "youtube":
      return config.youtubeKeyEnv;
    case "github":
      return config.githubKeyEnv;
    case "justoneapi":
      return config.justOneKeyEnv;
    case "tikhub":
      return config.tikhubKeyEnv;
    case "zhipu":
      return config.zhipuKeyEnv;
    case "bocha":
      return config.bochaKeyEnv;
    case "brave":
      return config.braveKeyEnv;
    case "tavily":
      return config.tavilyKeyEnv;
    case "exa":
      return config.exaKeyEnv;
    case "ai":
      return config.aiKeyEnv;
  }
}

function candidateToValue(c: NormalizedCandidate) {
  return {
    key: c.key,
    url: c.url,
    pf: c.pf,
    ...(c.at !== undefined ? { at: Math.round(c.at) } : {}),
    ...(c.author ? { author: c.author } : {}),
    ...(c.role ? { role: c.role } : {}),
    ...(c.title ? { title: c.title } : {}),
    ...(c.text ? { text: c.text } : {}),
    ...(c.quote ? { quote: c.quote } : {}),
    ...(c.q ? { q: c.q } : {}),
    ...(c.ai ? { ai: c.ai } : {}),
    ...(c.stance ? { stance: c.stance } : {}),
    ...(c.step ? { step: c.step } : {}),
    ...(c.topic ? { topic: c.topic } : {}),
    ...(c.replyTo ? { replyTo: c.replyTo } : {}),
    ...(c.metrics && c.metrics.length > 0 ? { metrics: c.metrics.map((m) => ({ kind: m.kind, count: Math.round(m.count) })) } : {}),
    ...(c.views !== undefined ? { views: Math.round(c.views) } : {}),
    ...(c.floor ? { floor: true } : {}),
    ...(c.gone ? { gone: true } : {}),
  };
}

function jobToValue(job: EchoJobRecord) {
  return {
    event: job.event,
    state: job.state,
    at: Math.round(job.at),
    ...(job.finishedAt !== undefined ? { done: Math.round(job.finishedAt) } : {}),
    calls: Math.round(job.calls),
    max: Math.round(job.maxCalls),
    found: Math.round(job.found),
    kept: Math.round(job.kept),
    unsure: Math.round(job.unsure),
    excluded: Math.round(job.excluded),
    ...(job.error ? { error: job.error } : {}),
    channels: job.channels.map((ch) => ({
      id: ch.id,
      status: ch.status,
      found: Math.round(ch.found),
      ...(ch.why ? { why: ch.why } : {}),
    })),
    items: job.items.map(candidateToValue),
  };
}

interface StoredSnap {
  readonly at: number;
  readonly n?: readonly (readonly [string, number])[];
  readonly views?: number;
  readonly floor?: boolean;
  readonly gone?: boolean;
}

export function mergeSnapshots(existing: readonly StoredSnap[], fresh: StoredSnap): ValueMap[] {
  const MIN_GAP = 10 * MINUTE;
  const list = [...existing];
  const last = list.at(-1);
  if (last && Math.abs(fresh.at - last.at) < MIN_GAP && Boolean(last.gone) === Boolean(fresh.gone)) {
    list[list.length - 1] = fresh;
  } else {
    list.push(fresh);
  }
  const sorted = list.sort((a, b) => a.at - b.at);
  const trimmed = sorted.length <= MAX_SNAPS ? sorted : [sorted[0] as StoredSnap, ...sorted.slice(-(MAX_SNAPS - 1))];
  return trimmed.map((s) => ({
    at: Math.round(s.at),
    ...(s.n && s.n.length > 0 ? { n: s.n.map(([k, v]) => [k, Math.round(v)]) } : {}),
    ...(s.views !== undefined ? { views: Math.round(s.views) } : {}),
    ...(s.floor ? { floor: true } : {}),
    ...(s.gone ? { gone: true } : {}),
  }));
}

function readExistingCityMention(storage: Storage | undefined, city: string, key: string): Record<string, unknown> | undefined {
  const store = storage?.existing(city);
  if (!store) return undefined;
  const top = resolvePath(store.atPath("echo/mention", key), storage?.lookup ?? (() => undefined)).refersTo;
  if (!top || top.header.to !== city || top.header.body === null) return undefined;
  const bytes = store.getBody(top.header.body);
  const body = bytes && decode(bytes);
  return body && typeof body === "object" && !Array.isArray(body) && !(body instanceof Uint8Array)
    ? (body as Record<string, unknown>)
    : undefined;
}

function parseStoredSnaps(raw: unknown): StoredSnap[] {
  if (!Array.isArray(raw)) return [];
  const out: StoredSnap[] = [];
  for (const x of raw) {
    if (!x || typeof x !== "object" || Array.isArray(x)) continue;
    const obj = x as Record<string, unknown>;
    const at = typeof obj.at === "number" ? obj.at : typeof obj.at === "bigint" ? Number(obj.at) : 0;
    if (at <= 0) continue;
    const pairs: [string, number][] = [];
    if (Array.isArray(obj.n)) {
      for (const p of obj.n) {
        if (Array.isArray(p) && typeof p[0] === "string" && (typeof p[1] === "number" || typeof p[1] === "bigint")) {
          pairs.push([p[0], Number(p[1])]);
        }
      }
    }
    const views = typeof obj.views === "number" ? obj.views : typeof obj.views === "bigint" ? Number(obj.views) : undefined;
    out.push({
      at,
      ...(pairs.length > 0 ? { n: pairs } : {}),
      ...(views !== undefined ? { views } : {}),
      ...(obj.floor === true ? { floor: true } : {}),
      ...(obj.gone === true ? { gone: true } : {}),
    });
  }
  return out;
}

export interface EchoProviderOptions {
  readonly city: string;
  readonly config: LiveFields<Config>;
  readonly keyStore: KeyStore;
  readonly stateStore: EchoStateStore;
  readonly is: (asker: string | undefined, who: Who) => boolean;
  readonly signCityMention?: (key: string, body: ValueMap) => Promise<void>;
  readonly signCityDraft?: (watchKey: string, body: ValueMap) => Promise<void>;
  readonly readCityMention?: (key: string) => Record<string, unknown> | undefined;
  readonly fetcher?: typeof fetch;
  readonly checkHostPublic?: (hostname: string) => Promise<boolean>;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly hub?: CityServiceHub;
  readonly ledger?: AiBudget | undefined;
  readonly onKeyChanged?: (keyName: string) => void;
}

export function echoProvider(opts: EchoProviderOptions): Provider & { stopAll(): void } {
  const { config, keyStore, stateStore, is } = opts;
  const fetcher = opts.fetcher ?? fetch;
  const procEnv = opts.env ?? process.env;
  const now = opts.now ?? Date.now;
  const inspectAllowance = new Allowance(MINUTE, now);
  const activeStops = new Map<string, { cancelled: boolean }>();

  const resolveProviderKey = (p: EchoProviderId): { key: string | undefined; from: "city" | "host" | "" } => {
    const cityKey =
      keyStore.read(`echo.${p}`)?.trim() ||
      (p === "ai" ? keyStore.read("ai")?.trim() || keyStore.read("openrouter")?.trim() : undefined) ||
      (p === "neynar" ? keyStore.read("farcaster.apiKey")?.trim() || keyStore.read("neynar")?.trim() : undefined) ||
      keyStore.read(p)?.trim();
    if (cityKey) return { key: cityKey, from: "city" };
    const hostKey = readKey(envNameOf(config, p), procEnv) ?? (p === "ai" ? readKey("OPENROUTER_API_KEY", procEnv) : undefined);
    if (hostKey) return { key: hostKey, from: "host" };
    return { key: undefined, from: "" };
  };

  const keyOf = (p: EchoProviderId) => resolveProviderKey(p).key;
  function adapters(asker: string | undefined, task: string, onDispatch?: () => void): EchoAdapterEnv {
    const ledger = opts.ledger;
    const billing = (purpose: string): AiBilling | undefined =>
      ledger ? { ledger, payer: ledger.servicePayer(asker ?? ""), service: name, purpose, task } : undefined;
    const paidFetch =
      (id: EchoProviderId): typeof fetch =>
      async (input, init) => {
        const price = readLive(config.searchMicros)[id];
        return runBillable(
          billing("search"),
          { provider: id, ceiling: price, price: price === undefined ? "unknown" : `micros/request=${price}` },
          async () => {
            onDispatch?.();
            const res = await fetcher(input, init);
            if (!res.ok) {
              await res.body?.cancel().catch(() => {});
              throw new ProviderError(id, res.status);
            }
            return res;
          },
          (response) => {
            if (price === undefined) return;
            const receipt = response.headers.get("x-request-id");
            return { source: "configured", cost: price, units: 1, estimated: true, ...(receipt ? { receipt } : {}) };
          },
        );
      };
    const chatJson: EchoAdapterEnv["chatJson"] =
      ledger || opts.hub || keyOf("ai")
        ? async (system, user, maxTokens, purpose) => {
            const bill = billing(purpose);
            const req: RoutedChatRequest = {
              slot: "fast",
              json: true,
              temperature: 0,
              maxTokens,
              messages: [
                { role: "system", content: system },
                { role: "user", content: user },
              ],
              ...(bill ? { billing: bill } : {}),
            };
            if (opts.hub) return (await opts.hub.chat(req)).text;
            const key = keyOf("ai");
            if (!key) throw new SvcFailure("busy", "AI is unavailable.");
            return (
              await callOpenAiCompatible({
                req,
                providerLabel: "DeepSeek",
                baseUrl: config.aiBase,
                model: readLive(config.aiModel),
                key,
                timeoutMs: readLive(config.timeoutMs),
                fetcher,
              })
            ).text;
          }
        : undefined;
    return {
      fetcher,
      get timeoutMs() {
        return readLive(config.timeoutMs);
      },
      aiBase: config.aiBase,
      get aiModel() {
        return readLive(config.aiModel);
      },
      keyOf,
      paidFetch,
      ...(opts.checkHostPublic ? { checkHostPublic: opts.checkHostPublic } : {}),
      ...(chatJson ? { chatJson } : {}),
    };
  }

  const listProviders = () =>
    ECHO_PROVIDERS.map((id) => {
      const { key, from } = resolveProviderKey(id);
      const status = !key ? "missing" : stateStore.isProviderInvalid(id) ? "invalid" : "ok";
      return { id, status, from };
    });

  const listChannels = () =>
    CHANNEL_CATALOG.map((meta) => {
      const prov = activeProviderFor(meta.id, keyOf);
      return {
        id: meta.id,
        group: meta.group,
        free: meta.free,
        on: prov !== undefined,
        ...(prov && prov !== "open" ? { provider: prov } : {}),
      };
    });

  const persistCityMention = async (eventRef: string, item: NormalizedCandidate, capturedAt: number): Promise<void> => {
    if (!opts.signCityMention || (item.ai !== "y" && item.ai !== "u")) return;
    const prev = opts.readCityMention?.(item.key);
    const prevSnaps = parseStoredSnaps(prev?.snaps);
    const snap: StoredSnap = {
      at: capturedAt,
      ...(item.metrics && item.metrics.length > 0 ? { n: item.metrics.map((m) => [m.kind, m.count] as const) } : {}),
      ...(item.views !== undefined ? { views: item.views } : {}),
      ...(item.floor ? { floor: true } : {}),
      ...(item.gone ? { gone: true } : {}),
    };
    const snaps = mergeSnapshots(prevSnaps, snap);
    const body: ValueMap = {
      of: eventRef,
      url: item.url,
      pf: item.pf,
      ...(item.at !== undefined ? { at: Math.round(item.at) } : prev?.at !== undefined ? { at: Number(prev.at) } : {}),
      ...(item.author ? { author: item.author.slice(0, 80) } : {}),
      ...(item.role ? { role: item.role } : {}),
      ...(item.title ? { title: item.title.slice(0, 160) } : {}),
      ...(item.quote ? { quote: item.quote.slice(0, 200) } : item.text ? { quote: item.text.slice(0, 200) } : {}),
      via: "search",
      ...(item.q ? { q: item.q.slice(0, 80) } : {}),
      ...(item.ai ? { ai: item.ai } : {}),
      ...(item.stance ? { stance: item.stance } : {}),
      ...(item.step ? { step: item.step.slice(0, 32) } : {}),
      ...(item.topic ? { topic: item.topic.slice(0, 32) } : {}),
      ...(item.replyTo ? { replyTo: item.replyTo.slice(0, 200) } : {}),
      snaps,
    };
    await opts.signCityMention(item.key, body);
  };

  const residentWard = ward(is, [config.who, "coordinator"]);
  const coordWard = ward(is, ["coordinator"]);

  const built = provider(
    description,
    {
      async state() {
        const cur = stateStore.read();
        const m = monthKey(now());
        return {
          channels: listChannels(),
          providers: listProviders(),
          caps: { run: cur.settings.perEvent, month: cur.settings.perMonth },
          usage: { month: m, calls: cur.usage[m] ?? 0 },
        };
      },

      async key(input) {
        const p = String(input.provider).trim();
        if (!isProvider(p)) throw new SvcFailure("bad", `unknown provider ${p}`);
        const clean = String(input.key).trim();
        if (clean.length > 400) throw new SvcFailure("big", "key is too long");
        keyStore.write(`echo.${p}`, clean || undefined);
        if (p === "neynar") keyStore.write("farcaster.apiKey", clean || undefined);
        stateStore.markProviderInvalid(p, false);
        opts.onKeyChanged?.(`echo.${p}`);
        if (p === "neynar") opts.onKeyChanged?.("farcaster.apiKey");
        return {
          channels: listChannels(),
          providers: listProviders(),
        };
      },

      async caps(input) {
        const perEvent = Number(input.run);
        const perMonth = Number(input.month);
        if (!Number.isFinite(perEvent) || perEvent < 1 || perEvent > 500) {
          throw new SvcFailure("bad", "run cap must be between 1 and 500");
        }
        if (!Number.isFinite(perMonth) || perMonth < 1 || perMonth > 50_000) {
          throw new SvcFailure("bad", "month cap must be between 1 and 50000");
        }
        const settings = stateStore.writeSettings({ perEvent, perMonth });
        return { caps: { run: settings.perEvent, month: settings.perMonth } };
      },

      async inspect(input, callCtx) {
        const asker = callCtx.asker ?? "anon";
        inspectAllowance.take([asker, config.inspectPerMinute]);
        const item = await inspectExternalUrl(String(input.url), adapters(callCtx.asker, randomUUID()));
        return { item: candidateToValue(item) };
      },

      async revisit(input, callCtx) {
        const asker = callCtx.asker ?? "anon";
        if (input.items.length === 0) return { items: [] };
        if (input.items.length > 20) throw new SvcFailure("big", "revisit takes at most 20 items at once");
        inspectAllowance.take([asker, config.inspectPerMinute]);
        const out: ReturnType<typeof candidateToValue>[] = [];
        const adapterEnv = adapters(callCtx.asker, randomUUID());
        for (const reqItem of input.items) {
          try {
            const refreshed = await inspectExternalUrl(String(reqItem.url), adapterEnv);
            out.push(candidateToValue({ ...refreshed, key: String(reqItem.key), pf: String(reqItem.pf) }));
          } catch {}
        }
        return { items: out };
      },

      async start(input, callCtx) {
        let meteredCalls = 0;
        const adapterEnv = adapters(callCtx.asker, randomUUID(), () => {
          meteredCalls++;
        });
        const eventRef = String(input.event).trim();
        const title = String(input.title).trim();
        if (!eventRef || !title) throw new SvcFailure("bad", "event and title are required");
        if (activeStops.has(eventRef)) throw new SvcFailure("busy", "a discovery run for this event is already in progress");

        const cur = stateStore.read();
        const m = monthKey(now());
        const usedMonth = cur.usage[m] ?? 0;
        const remainingMonth = cur.settings.perMonth - usedMonth;
        const requestedMax = Math.max(1, Math.min(cur.settings.perEvent, Number(input.max) || cur.settings.perEvent));
        if (remainingMonth <= 0) {
          throw new SvcFailure("full", "monthly discovery call quota reached");
        }
        const hardCap = Math.min(requestedMax, remainingMonth);

        const requested = [...new Set(input.channels.map(String))].filter(isChannel);
        if (requested.length === 0) throw new SvcFailure("bad", "select at least one channel");
        const searchEngines = CHANNEL_CATALOG.filter(
          (c) => c.group === "web" && !requested.includes(c.id) && activeProviderFor(c.id, adapterEnv.keyOf),
        ).map((c) => c.id);
        const chosen = [...requested, ...searchEngines];

        const watchKind: "event" | "creator" = input.kind === "creator" ? "creator" : "event";
        const startMs = Number(input.start);
        const endMs = input.end !== undefined ? Number(input.end) : startMs;
        const fromMs = watchKind === "creator" ? now() - 90 * DAY : startMs - 7 * DAY;
        const toMs = watchKind === "creator" ? now() + DAY : Math.max(endMs, startMs) + 30 * DAY;

        const terms = input.terms
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 12);
        const exclude = (input.exclude ?? [])
          .map((t) => String(t).trim())
          .filter(Boolean)
          .slice(0, 16);
        const accountRefs = input.accounts
          .map((a) => String(a).trim().replace(/^@/, ""))
          .filter(Boolean)
          .slice(0, 16)
          .map(parseAccountRef);
        const accounts = accountRefs.map((r) => r.handle);
        const domains = (input.domains ?? [])
          .map((d) => String(d).trim())
          .filter(Boolean)
          .slice(0, 8);
        const links = input.links
          .map((l) => String(l).trim())
          .filter(Boolean)
          .slice(0, 8);
        const queries = input.queries
          .map((q) => String(q).trim())
          .filter(Boolean)
          .slice(0, 8);
        const speakers = (input.speakers ?? [])
          .map((s) => String(s).trim())
          .filter(Boolean)
          .slice(0, 8);
        const place = input.place ? String(input.place).trim() : "";
        const about = input.about ? String(input.about).trim().slice(0, 500) : "";

        const channelStates: EchoJobChannelState[] = chosen.map((id) => ({ id, status: "queued", found: 0 }));
        let jobRecord: EchoJobRecord = {
          event: eventRef,
          state: "running",
          at: now(),
          calls: 0,
          maxCalls: hardCap,
          found: 0,
          kept: 0,
          unsure: 0,
          excluded: 0,
          channels: channelStates,
          items: [],
        };
        stateStore.putJob(jobRecord);

        const token = { cancelled: false };
        activeStops.set(eventRef, token);

        const runAsync = async (): Promise<void> => {
          const collected: NormalizedCandidate[] = [];
          const accountKeys = new Set<string>();
          let callsUsed = 0;

          const updateJob = (patch: Partial<EchoJobRecord>): void => {
            jobRecord = { ...jobRecord, ...patch };
            stateStore.putJob(jobRecord);
          };

          const searchTerms =
            queries.length > 0
              ? queries
              : watchKind === "creator"
                ? [...terms, ...domains, ...accounts.map((a) => `@${a}`)].filter(Boolean)
                : terms.length > 0
                  ? terms
                  : [title];
          const evCtx = {
            kind: watchKind,
            title,
            start: startMs,
            end: endMs,
            place,
            speakers,
            terms,
            exclude,
            accounts,
            domains,
            links,
          };

          try {
            for (let idx = 0; idx < chosen.length; idx++) {
              const ch = chosen[idx] as EchoChannelId;
              if (token.cancelled || callsUsed >= hardCap) {
                channelStates[idx] = {
                  id: ch,
                  status: "skipped",
                  found: 0,
                  why: token.cancelled ? "stopped" : "quota cap reached",
                };
                updateJob({ channels: [...channelStates] });
                continue;
              }

              const prov = activeProviderFor(ch, adapterEnv.keyOf);
              if (!prov) {
                channelStates[idx] = { id: ch, status: "skipped", found: 0, why: "no key configured" };
                updateJob({ channels: [...channelStates] });
                continue;
              }

              channelStates[idx] = { id: ch, status: "running", found: 0 };
              updateJob({ channels: [...channelStates] });

              let chFound = 0;
              try {
                const chAccounts = accountRefs.filter((r) => r.pf === undefined || r.pf === ch).map((r) => r.handle);
                const chQueries =
                  ch === "bocha" || ch === "brave" || ch === "tavily" || ch === "exa" || ch === "sogou"
                    ? searchTerms.slice(0, 3)
                    : watchKind === "creator"
                      ? [...new Set([...chAccounts.slice(0, 4), ...terms.slice(0, 2)])].filter(Boolean)
                      : [...terms.slice(0, 2), ...accounts.slice(0, 1)].filter(Boolean);
                const effectiveQueries = chQueries.length > 0 ? chQueries : [title];

                if (watchKind === "creator" && accountFetchSupported(ch, adapterEnv.keyOf)) {
                  for (const ref of accountRefs.filter((r) => r.pf === ch)) {
                    if (token.cancelled || callsUsed + 2 > hardCap) break;
                    callsUsed += 2;

                    const own = await fetchAccountPosts(ch, ref.handle, { fromMs, toMs }, adapterEnv);
                    for (const post of own) accountKeys.add(post.key);
                    chFound += own.length;
                    collected.push(...own);
                    updateJob({ calls: callsUsed, found: collected.length });
                  }
                }

                for (let qi = 0; qi < effectiveQueries.length; qi++) {
                  if (token.cancelled || callsUsed >= hardCap) break;
                  const q = effectiveQueries[qi] as string;
                  callsUsed += 1;

                  const hits = await searchChannel(ch, { query: q, fromMs, toMs }, adapterEnv);
                  chFound += hits.length;
                  collected.push(...hits);
                  updateJob({ calls: callsUsed, found: collected.length });

                  if (qi === 0 && hits.length >= 10) {
                    const prelimHits = hits.filter((h) => evaluateCandidateEvidence(h, evCtx).ai !== "n").length;
                    if (prelimHits / hits.length < 0.1) break;
                  }
                }
                if (prov !== "open" && isProvider(prov)) stateStore.markProviderInvalid(prov, false);
                channelStates[idx] = { id: ch, status: "done", found: chFound };
              } catch (err) {
                if (err instanceof ProviderError && (err.status === 401 || err.status === 403) && prov !== "open" && isProvider(prov)) {
                  stateStore.markProviderInvalid(prov, true);
                }
                const why = err instanceof Error ? err.message.slice(0, 120) : "failed";
                channelStates[idx] = { id: ch, status: "failed", found: chFound, why };
              }
              updateJob({ calls: callsUsed, found: collected.length, channels: [...channelStates] });
            }

            if (meteredCalls > 0) stateStore.addUsage(monthKey(now()), meteredCalls);

            updateJob({ state: "judging" });
            const deduped = deduplicateCandidates(collected);
            const preJudged = deduped.map((c) =>
              accountKeys.has(c.key)
                ? { ...c, role: "own" as const, ai: "y" as const, stance: c.stance ?? ("support" as const) }
                : evaluateCandidateEvidence(c, evCtx),
            );

            const yes = preJudged.filter((c) => c.ai === "y");
            const no = preJudged.filter((c) => c.ai === "n");
            const rawUnsure = preJudged.filter((c) => c.ai === "u");

            const summaryText = `Title: ${title}\nLocation: ${place}\nSpeakers: ${speakers.join(", ")}\nKeywords: ${terms.join(", ")}\nAbout: ${about}`;
            const refinedUnsure = token.cancelled ? rawUnsure : await refineUncertainWithAi(rawUnsure, summaryText, adapterEnv);

            const rawFinalYes = [...yes, ...refinedUnsure.filter((c) => c.ai === "y")];
            const finalUnsure = refinedUnsure.filter((c) => c.ai === "u");
            const finalExcludedCount = no.length + refinedUnsure.filter((c) => c.ai === "n").length;

            let finalYes: readonly NormalizedCandidate[] = rawFinalYes;
            if (watchKind === "event" && rawFinalYes.length > 0) {
              const drafted = await synthesizeEventDraft(rawFinalYes, summaryText, startMs > 0 ? startMs : now(), adapterEnv);
              finalYes = drafted.items;
              if (opts.signCityDraft && (drafted.steps.length > 0 || drafted.viewpoints.length > 0)) {
                await opts.signCityDraft(eventRef, {
                  steps: drafted.steps.map((s) => ({
                    id: s.id,
                    date: s.date,
                    title: s.title,
                    ...(s.desc ? { desc: s.desc } : {}),
                  })),
                  viewpoints: drafted.viewpoints.map((v) => ({
                    id: v.id,
                    stance: v.stance,
                    title: v.title,
                    ...(v.desc ? { desc: v.desc } : {}),
                  })),
                });
              }
            } else if (watchKind === "creator" && rawFinalYes.length > 0) {
              const linked = assignCreatorReplies(rawFinalYes);
              const externalOnly = linked.filter((c) => c.role !== "own");
              if (externalOnly.length > 0) {
                const drafted = await synthesizeEventDraft(externalOnly, summaryText, now(), adapterEnv);
                const byKey = new Map(drafted.items.map((it) => [it.key, it]));
                finalYes = linked.map((it) => {
                  const hit = byKey.get(it.key);
                  return hit ? { ...it, ...(hit.stance ? { stance: hit.stance } : {}), ...(hit.topic ? { topic: hit.topic } : {}) } : it;
                });
                if (opts.signCityDraft && drafted.viewpoints.length > 0) {
                  await opts.signCityDraft(eventRef, {
                    viewpoints: drafted.viewpoints.map((v) => ({
                      id: v.id,
                      stance: v.stance,
                      title: v.title,
                      ...(v.desc ? { desc: v.desc } : {}),
                    })),
                  });
                }
              } else {
                finalYes = linked;
              }
            }

            const survivors = [...finalYes, ...finalUnsure];

            const capturedAt = now();
            for (const item of survivors) {
              await persistCityMention(eventRef, item, capturedAt);
            }

            updateJob({
              state: token.cancelled ? "stopped" : "done",
              finishedAt: capturedAt,
              calls: callsUsed,
              found: deduped.length,
              kept: finalYes.length,
              unsure: finalUnsure.length,
              excluded: finalExcludedCount,
              items: survivors,
            });
          } catch (err) {
            updateJob({
              state: "failed",
              finishedAt: now(),
              error: err instanceof Error ? err.message.slice(0, 200) : "discovery run failed",
            });
          } finally {
            activeStops.delete(eventRef);
          }
        };

        void runAsync();
        return { job: jobToValue(jobRecord) };
      },

      async job(input) {
        const eventRef = String(input.event).trim();
        const found = stateStore.getJob(eventRef);
        return found ? { job: jobToValue(found) } : {};
      },

      async stop(input) {
        const eventRef = String(input.event).trim();
        const active = activeStops.get(eventRef);
        if (active) active.cancelled = true;
        const found = stateStore.getJob(eventRef);
        return found ? { job: jobToValue(found) } : {};
      },
    },
    (asker) => is(asker, readLive(config.who)) || is(asker, "coordinator"),
    {
      state: residentWard,
      inspect: residentWard,
      revisit: residentWard,
      job: residentWard,
      key: coordWard,
      caps: coordWard,
      start: coordWard,
      stop: coordWard,
    },
  );

  return {
    ...built,
    stopAll() {
      for (const tok of activeStops.values()) tok.cancelled = true;
      activeStops.clear();
    },
  };
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const keyStore = cityKeys(root, city);
  const logger = ctx.logger(name);
  const stateStore = fileEchoStateStore(root, city, { perEvent: config.perEvent, perMonth: config.perMonth }, (m) => logger.warn(m));
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs, warn: (m) => logger.warn(m) });
  hub.bindContext(ctx);
  const svc = echoProvider({
    city,
    config,
    keyStore,
    stateStore,
    hub,
    ledger: ctx.quota.city.ai,
    onKeyChanged: (keyName) => ctx.emit("svc/key", keyName),
    is: (asker, who) => isWho(ctx, city, asker, who),
    signCityMention: async (key, body) => {
      await ctx.cities.put("echo/mention", key, body);
    },
    signCityDraft: async (watchKey, body) => {
      await ctx.cities.put("echo/draft", watchKey, body);
    },
    readCityMention: (key) => readExistingCityMention(ctx.records.storage, city, key),
  });
  ctx.svc.provide(city, svc);
  ctx.effect(() => () => svc.stopAll(), "echo jobs");
}
