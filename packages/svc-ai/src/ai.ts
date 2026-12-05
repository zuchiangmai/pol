import { createHash } from "node:crypto";
import { field, fields } from "@pol/boot/config";
import { description } from "@pol/contract/svc/ai";
import type {} from "@pol/host";
import type {} from "@pol/host/quota";
import {
  asArray,
  asFailure,
  asObject,
  bearerProber,
  CityServiceHub,
  int,
  isWho,
  type KeyState,
  type KeyStore,
  keyCalls,
  keyWards,
  type Meter,
  type MeterSpec,
  operatedCity,
  type Prober,
  type Provider,
  ProviderError,
  probeMsField,
  provider,
  providerJson,
  Running,
  SvcFailure,
  timedFetch,
  type Who,
  watchKey,
  whoField,
} from "@pol/svc-kit";
import type { ValueMap } from "@pol/zu";
import type { Context } from "cordis";

export const name = "ai";
export const inject = ["svc", "cities", "records", "quota"];

export interface Config {
  /** The provider's API, OpenAI-compatible chat completions. */
  readonly base: string;
  readonly model: string;
  /** The environment variable that holds the provider's key. */
  readonly keyEnv: string;
  readonly who: Who;
  /** Tokens, asked and answered, a person may use a UTC day before grants; a coordinator may change it in 额度. */
  readonly tokensPerDay: number;
  /** Tokens the whole city may use a UTC day. */
  readonly cityTokensPerDay: number;
  /** What a million tokens cost at the provider, input and output together, in micro-dollars: its list price. */
  readonly microsPerMillionTokens: number;
  /** The most tokens one answer may have, and the default. */
  readonly maxTokens: number;
  readonly defaultTokens: number;
  /** The most characters all messages of one call may have together. */
  readonly maxChars: number;
  readonly maxMessages: number;
  /** Calls running at once for the whole city. */
  readonly running: number;
  readonly timeoutMs: number;
  /** How often the host asks DeepSeek about the key on its own; 0: only when a coordinator asks. */
  readonly probeMs: number;
}

export const Config = fields<Config>({
  base: field.string("https://api.deepseek.com"),
  model: field.string("deepseek-flash"),
  keyEnv: field.string("DEEPSEEK_API_KEY"),
  who: whoField("resident"),
  tokensPerDay: field.integer(0, 1_000_000_000, 500_000),
  cityTokensPerDay: field.integer(0, 10_000_000_000, 3_000_000),
  microsPerMillionTokens: field.integer(0, 1_000_000_000, 420_000),
  maxTokens: field.integer(1, 64_000, 16_000),
  defaultTokens: field.integer(1, 64_000, 4_000),
  maxChars: field.integer(1, 10_000_000, 80_000),
  maxMessages: field.integer(1, 1_000, 60),
  running: field.integer(1, 1_000, 4),
  timeoutMs: field.integer(1_000, 3_600_000, 300_000),
  probeMs: probeMsField(),
});

const ROLES: ReadonlySet<string> = new Set(["system", "user", "assistant", "tool"]);

export interface ChatMessage {
  role: string;
  content: string;
  tool_calls?: unknown;
  tool_call_id?: string;
}

export interface ChatRequest {
  messages: ChatMessage[];
  json: boolean;
  maxTokens: number;
  think: boolean;
  tools?: unknown[];
  /** Stands for the asker at the provider, without saying who it is. */
  user: string;
}

export interface ChatAnswer {
  text: string;
  calls?: unknown[];
  model: string;
  tokens: number;
  cut: boolean;
}

/** Who does the work: one chat completion. Throws ProviderError when the provider says no. */
export interface Completer {
  readonly provider: string;
  readonly model: string;
  chat(req: ChatRequest, key: string): Promise<ChatAnswer>;
}

/** DeepSeek's chat completions (OpenAI-compatible), as V0.2 called them. */
export function deepseek(base: string, model: string, timeoutMs: number, fetcher: typeof fetch = fetch): Completer {
  const provider = "DeepSeek";
  const post = async (body: Record<string, unknown>, key: string): Promise<unknown> => {
    const res = await timedFetch(
      provider,
      fetcher,
      `${base.replace(/\/$/, "")}/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${key}` },
        body: JSON.stringify(body),
      },
      timeoutMs,
    );
    return providerJson(provider, res);
  };
  return {
    provider,
    model,
    async chat(req, key) {
      const body: Record<string, unknown> = {
        model,
        messages: req.messages,
        max_tokens: req.maxTokens,
        user_id: req.user,
        ...(req.json ? { response_format: { type: "json_object" } } : {}),
        ...(req.tools ? { tools: req.tools, tool_choice: "auto" } : {}),
      };
      let answer: unknown;
      try {
        answer = await post(req.think ? body : { ...body, thinking: { type: "disabled" } }, key);
      } catch (err) {
        if (req.think || !(err instanceof ProviderError) || err.status !== 400) throw err;
        answer = await post({ ...body, reasoning_effort: "low" }, key);
      }
      const choice = asObject(asArray(asObject(answer)?.choices)?.[0]);
      const message = asObject(choice?.message);
      if (!message) throw new ProviderError(provider, 502, "the answer has no message");
      const rawCalls = asArray(message.tool_calls);
      const calls = rawCalls && rawCalls.length > 0 ? rawCalls : undefined;
      return {
        text: typeof message.content === "string" ? message.content : "",
        ...(calls ? { calls } : {}),
        model: typeof asObject(answer)?.model === "string" ? String(asObject(answer)?.model) : model,
        tokens: int(asObject(asObject(answer)?.usage)?.total_tokens),
        cut: choice?.finish_reason === "length",
      };
    },
  };
}

/** DeepSeek's balance (GET <base>/user/balance): is_available false is empty; the first balance with its currency. */
export function deepseekProber(base: string, fetcher: typeof fetch = fetch): Prober {
  return bearerProber("DeepSeek", `${base.replace(/\/$/, "")}/user/balance`, fetcher, (answer) => {
    const o = asObject(answer);
    const info = asObject(asArray(o?.balance_infos)?.[0]);
    return {
      ...(o?.is_available === false ? { empty: true } : {}),
      ...(info && typeof info.total_balance === "string" ? { balance: info.total_balance } : {}),
      ...(info && typeof info.currency === "string" ? { currency: info.currency } : {}),
    };
  });
}

export interface AiOptions {
  config: Config;
  city: string;
  keys: KeyState;
  completer: Completer;
  /** Optional multi-provider router backing `chat` when configured via `@pol/svc-config`. */
  hub?: CityServiceHub;
  /** The person's and the city's tokens of the day, in the city's quota ledger. */
  meter: Meter;
  /** Whether the asker is `who` in the city. */
  is(asker: string | undefined, who: Who): boolean;
  /** Where the city's own key is kept; without one, the `key` call is refused. */
  store?: KeyStore;
  /** Asks the provider about the key in use (svc-kit.ts KeyProbe). */
  probe?: () => Promise<void>;
  /** Says who changed the city's key, for the city's log. */
  noted?: (by: string, on: boolean) => void;
}

function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? Number(x) : x)));
}

/** About four characters a token, for an answer whose provider did not say how many it used. */
export function estimateTokens(messages: readonly ChatMessage[], text: string): number {
  let chars = text.length;
  for (const m of messages) chars += m.content.length;
  return Math.max(1, Math.ceil(chars / 4));
}

/** The meter of the ai service: tokens a day, for a person and for the city. */
export function aiMeter(config: Config): MeterSpec {
  return {
    service: name,
    id: "tokens",
    label: "AI chat",
    unit: "tokens",
    window: "day",
    perPerson: config.tokensPerDay,
    perCity: config.cityTokensPerDay,
    costMicrosPerUnit: config.microsPerMillionTokens / 1_000_000,
  };
}

export function messagesOf(input: ValueMap, config: Config): ChatMessage[] {
  const list = input.messages as ValueMap[];
  if (list.length === 0) throw new SvcFailure("bad", "give at least one message");
  if (list.length > config.maxMessages) throw new SvcFailure("big", `at most ${config.maxMessages} messages`);
  let chars = 0;
  const out: ChatMessage[] = [];
  for (const m of list) {
    const role = m.role as string;
    if (!ROLES.has(role)) throw new SvcFailure("bad", `a message's role is system, user, assistant or tool, not ${role}`);
    const content = typeof m.content === "string" ? m.content : "";
    chars += content.length;
    const msg: ChatMessage = { role, content };
    if (m.tool_calls !== undefined) msg.tool_calls = plain(m.tool_calls);
    if (typeof m.tool_call_id === "string") msg.tool_call_id = m.tool_call_id;
    out.push(msg);
  }
  if (chars > config.maxChars) throw new SvcFailure("big", `the messages have more than ${config.maxChars} characters`);
  return out;
}

/** The ai service as a provider for zu-svc. */
export function aiProvider(opts: AiOptions): Provider {
  const { config, city, keys, completer, hub, is } = opts;
  const running = new Running(config.running);
  const useHub = (): boolean => hub !== undefined && hub.aiChain("main").length > 0;
  return provider(
    description,
    {
      ...keyCalls({
        service: "ai",
        keys,
        store: opts.store,
        provider: completer.provider,
        model: completer.model,
        is,
        ...(opts.probe ? { probe: opts.probe } : {}),
        ...(opts.noted ? { noted: opts.noted } : {}),
      }),
      async chat(input, ctx) {
        const routed = useHub();
        const key = routed ? "" : keys.need(completer.provider);
        const asker = ctx.asker ?? "";
        const messages = messagesOf(input, config);
        const max = input.max === undefined ? config.defaultTokens : Number(input.max);
        if (max < 1 || max > config.maxTokens) throw new SvcFailure("bad", `max is from 1 to ${config.maxTokens}`);
        const tools = Array.isArray(input.tools) ? asArray(plain(input.tools)) : undefined;
        return running.run(asker, async () => {
          opts.meter.check(asker, 1);
          const user = createHash("sha256").update(`${city}${asker}`).digest("hex").slice(0, 16);
          try {
            const answer =
              routed && hub
                ? await hub.chat({
                    messages,
                    slot: "main",
                    json: input.json === true,
                    maxTokens: max,
                    think: input.think === true,
                    ...(tools ? { tools } : {}),
                    user,
                  })
                : await completer.chat(
                    {
                      messages,
                      json: input.json === true,
                      maxTokens: max,
                      think: input.think === true,
                      ...(tools ? { tools } : {}),
                      user,
                    },
                    key,
                  );
            if (!routed) keys.worked();
            opts.meter.add(asker, answer.tokens > 0 ? answer.tokens : estimateTokens(messages, answer.text));
            return {
              text: answer.text,
              model: answer.model,
              tokens: answer.tokens,
              cut: answer.cut,
              ...(answer.calls ? { calls: answer.calls as ValueMap[] } : {}),
            };
          } catch (err) {
            throw asFailure(err, routed ? undefined : keys);
          }
        });
      },
    },
    (asker) => (keys.key === undefined && !useHub() ? is(asker, "coordinator") : is(asker, config.who)),
    keyWards(is),
  );
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const root = ctx.records.storage.root;
  const { keys, store, probe } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: deepseekProber(config.base),
    root,
    city,
  });
  const hub = new CityServiceHub({ root, city, timeoutMs: config.timeoutMs });
  hub.bindContext(ctx);
  const meter = ctx.quota.meter(aiMeter(config));
  ctx.svc.provide(
    city,
    aiProvider({
      config,
      city,
      keys,
      hub,
      meter,
      completer: deepseek(config.base, config.model, config.timeoutMs),
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    }),
  );
}

export { description };
