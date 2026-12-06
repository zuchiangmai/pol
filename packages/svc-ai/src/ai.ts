import { createHash } from "node:crypto";
import { field, fields, type Live, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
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
  readonly base: string;
  readonly model: Volatile<string>;
  readonly keyEnv: string;
  readonly who: Volatile<Who>;
  readonly tokensPerDay: Volatile<number>;
  readonly cityTokensPerDay: Volatile<number>;
  readonly microsPerMillionTokens: Volatile<number>;
  readonly maxTokens: Volatile<number>;
  readonly defaultTokens: Volatile<number>;
  readonly maxChars: Volatile<number>;
  readonly maxMessages: Volatile<number>;
  readonly running: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly probeMs: Volatile<number>;
}

export const Config = fields<Config>({
  base: field.string("https://api.deepseek.com"),
  model: field.volatile(field.string("deepseek-flash")),
  keyEnv: field.string("DEEPSEEK_API_KEY"),
  who: field.volatile(whoField("resident")),
  tokensPerDay: field.volatile(field.integer(0, 1_000_000_000, 500_000)),
  cityTokensPerDay: field.volatile(field.integer(0, 10_000_000_000, 3_000_000)),
  microsPerMillionTokens: field.volatile(field.integer(0, 1_000_000_000, 420_000)),
  maxTokens: field.volatile(field.integer(1, 64_000, 16_000)),
  defaultTokens: field.volatile(field.integer(1, 64_000, 4_000)),
  maxChars: field.volatile(field.integer(1, 10_000_000, 80_000)),
  maxMessages: field.volatile(field.integer(1, 1_000, 60)),
  running: field.volatile(field.integer(1, 1_000, 4)),
  timeoutMs: field.volatile(field.integer(1_000, 3_600_000, 300_000)),
  probeMs: field.volatile(probeMsField()),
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
  user: string;
}

export interface ChatAnswer {
  text: string;
  calls?: unknown[];
  model: string;
  tokens: number;
  cut: boolean;
}

export interface Completer {
  readonly provider: string;
  readonly model: string;
  chat(req: ChatRequest, key: string): Promise<ChatAnswer>;
}

export function deepseek(base: string, model: Live<string>, timeoutMs: Live<number>, fetcher: typeof fetch = fetch): Completer {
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
      readLive(timeoutMs),
    );
    return providerJson(provider, res);
  };
  return {
    provider,
    get model() {
      return readLive(model);
    },
    async chat(req, key) {
      const currentModel = readLive(model);
      const body: Record<string, unknown> = {
        model: currentModel,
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
        model: typeof asObject(answer)?.model === "string" ? String(asObject(answer)?.model) : currentModel,
        tokens: int(asObject(asObject(answer)?.usage)?.total_tokens),
        cut: choice?.finish_reason === "length",
      };
    },
  };
}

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
  config: LiveFields<Config>;
  city: string;
  keys: KeyState;
  completer: Completer;
  hub?: CityServiceHub;
  meter: Meter;
  is(asker: string | undefined, who: Who): boolean;
  store?: KeyStore;
  probe?: () => Promise<void>;
  noted?: (by: string, on: boolean) => void;
}

function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? Number(x) : x)));
}

export function estimateTokens(messages: readonly ChatMessage[], text: string): number {
  let chars = text.length;
  for (const m of messages) chars += m.content.length;
  return Math.max(1, Math.ceil(chars / 4));
}

export function aiMeter(config: LiveFields<Config>): MeterSpec {
  return {
    service: name,
    id: "tokens",
    label: "AI chat",
    unit: "tokens",
    window: "day",
    perPerson: config.tokensPerDay,
    perCity: config.cityTokensPerDay,
    costMicrosPerUnit: () => readLive(config.microsPerMillionTokens) / 1_000_000,
  };
}

export function messagesOf(input: ValueMap, config: LiveFields<Config>): ChatMessage[] {
  const list = input.messages as ValueMap[];
  const maxMessages = readLive(config.maxMessages);
  const maxChars = readLive(config.maxChars);
  if (list.length === 0) throw new SvcFailure("bad", "give at least one message");
  if (list.length > maxMessages) throw new SvcFailure("big", `at most ${maxMessages} messages`);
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
  if (chars > maxChars) throw new SvcFailure("big", `the messages have more than ${maxChars} characters`);
  return out;
}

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
        model: () => completer.model,
        is,
        ...(opts.probe ? { probe: opts.probe } : {}),
        ...(opts.noted ? { noted: opts.noted } : {}),
      }),
      async chat(input, ctx) {
        const routed = useHub();
        const key = routed ? "" : keys.need(completer.provider);
        const asker = ctx.asker ?? "";
        const messages = messagesOf(input, config);
        const maxTokens = readLive(config.maxTokens);
        const max = input.max === undefined ? readLive(config.defaultTokens) : Number(input.max);
        if (max < 1 || max > maxTokens) throw new SvcFailure("bad", `max is from 1 to ${maxTokens}`);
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
    (asker) => (keys.key === undefined && !useHub() ? is(asker, "coordinator") : is(asker, readLive(config.who))),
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
