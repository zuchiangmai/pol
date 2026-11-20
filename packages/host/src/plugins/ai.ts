// ai: a language model for the city's apps (ARCHITECTURE.md "能力的先后顺序"
// 5). An app sends a conversation and gets the model's next message back. The
// provider is DeepSeek's chat completions, as in V0.2, behind `Completer`, so
// a city can be given another one and tests use a fake. The key is read from
// the host's environment (svc-kit.ts); limits are V0.2's: 30 calls a person a
// day, 200 a city a day, one call at a time for each person, four in all.
//
// The key is probed with DeepSeek's balance, which costs nothing:
// GET <base>/user/balance → { is_available, balance_infos: [{ currency,
// total_balance, … }] } (https://api-docs.deepseek.com/api/get-user-balance).
//
//   ai/chat   { messages, json?, max?, think?, tools? } → { text, calls?, model, tokens, cut }
//   ai/state  { check? } → svc-kit.ts STATE_CALL            (coordinators)
//   ai/key    { key } → as ai/state                         (coordinators: the city's own key, svc-kit.ts)

import { createHash } from "node:crypto";
import { field, fields } from "@pol/boot/config";
import { type FieldShape, service, type ValueMap } from "@pol/zu";
import type { Context } from "cordis";
import { type Provider, provider, SvcFailure } from "../svc.ts";
import {
  Allowance,
  asFailure,
  asObject,
  bearerProber,
  int,
  isWho,
  KEY_CALL,
  type KeyState,
  type KeyStore,
  keyCalls,
  operatedCity,
  type Prober,
  ProviderError,
  probeMsField,
  providerJson,
  Running,
  STATE_CALL,
  timedFetch,
  type Who,
  watchKey,
  whoField,
} from "./svc-kit.ts";

export const name = "ai";
export const inject = ["svc", "cities", "records"];

export interface Config {
  /** The provider's API, OpenAI-compatible chat completions. */
  readonly base: string;
  readonly model: string;
  /** The environment variable that holds the provider's key. */
  readonly keyEnv: string;
  readonly who: Who;
  /** Calls a person may make a day. */
  readonly perDay: number;
  /** Calls the whole city may make a day. */
  readonly cityPerDay: number;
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
  perDay: field.integer(0, 100_000, 30),
  cityPerDay: field.integer(0, 1_000_000, 200),
  maxTokens: field.integer(1, 64_000, 16_000),
  defaultTokens: field.integer(1, 64_000, 4_000),
  maxChars: field.integer(1, 10_000_000, 80_000),
  maxMessages: field.integer(1, 1_000, 60),
  running: field.integer(1, 1_000, 4),
  timeoutMs: field.integer(1_000, 3_600_000, 300_000),
  probeMs: probeMsField(),
});

const MESSAGE = {
  type: "map",
  req: ["role"],
  fields: {
    role: { type: "string", doc: "system, user, assistant or tool." },
    content: { type: "string" },
    tool_calls: { type: "any", doc: "An assistant message's tool calls, as the last answer gave them in `calls`." },
    tool_call_id: { type: "string", doc: "A tool message: the call it answers." },
  },
} as const satisfies FieldShape;

export const description = service({
  $type: "svc",
  v: 1,
  name: "ai",
  doc: "A language model: takes a conversation and gives the model's next message.",
  calls: {
    chat: {
      doc: "Gives the model's answer to a conversation.",
      args: {
        type: "map",
        req: ["messages"],
        fields: {
          messages: { type: "list", items: MESSAGE },
          json: { type: "boolean", doc: "The answer is one JSON object; say so in the messages too." },
          max: { type: "integer", doc: "The most tokens the answer may have." },
          think: { type: "boolean", doc: "Let the model reason before it answers; slower. Default false." },
          tools: { type: "list", items: { type: "any" }, doc: "Functions the model may call, in the OpenAI tools form." },
        },
      },
      ret: {
        type: "map",
        req: ["text", "model", "tokens", "cut"],
        fields: {
          text: { type: "string" },
          calls: { type: "list", items: { type: "any" }, doc: "The tools the model calls, in the OpenAI tool_calls form." },
          model: { type: "string" },
          tokens: { type: "integer", doc: "Tokens used, question and answer." },
          cut: { type: "boolean", doc: "The answer stopped at the most tokens it may have." },
        },
      },
    },
    state: STATE_CALL,
    key: KEY_CALL,
  },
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
        // V0.2: a model that takes no `thinking` answers 400; ask once more with the least reasoning instead.
        if (req.think || !(err instanceof ProviderError) || err.status !== 400) throw err;
        answer = await post({ ...body, reasoning_effort: "low" }, key);
      }
      const choice = asObject((asObject(answer)?.choices as unknown[] | undefined)?.[0]);
      const message = asObject(choice?.message);
      if (!message) throw new ProviderError(provider, 502, "the answer has no message");
      const calls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0 ? (message.tool_calls as unknown[]) : undefined;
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
    const info = asObject((o?.balance_infos as unknown[] | undefined)?.[0]);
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
  /** Whether the asker is `who` in the city. */
  is(asker: string | undefined, who: Who): boolean;
  now?: () => number;
  /** Where the city's own key is kept; without one, the `key` call is refused. */
  store?: KeyStore;
  /** Asks the provider about the key in use (svc-kit.ts KeyProbe). */
  probe?: () => Promise<void>;
  /** Says who changed the city's key, for the city's log. */
  noted?: (by: string, on: boolean) => void;
}

/** A tool or a tool call, as plain data for the provider: DRISL values with no bytes or links. */
function plain(v: unknown): unknown {
  return JSON.parse(JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? Number(x) : x))) as unknown;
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
  const { config, city, keys, completer, is } = opts;
  const now = opts.now ?? Date.now;
  const day = new Allowance(86_400_000, now);
  const running = new Running(config.running);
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
        const key = keys.need(completer.provider);
        const asker = ctx.asker ?? "";
        const messages = messagesOf(input, config);
        const max = input.max === undefined ? config.defaultTokens : Number(input.max);
        if (max < 1 || max > config.maxTokens) throw new SvcFailure("bad", `max is from 1 to ${config.maxTokens}`);
        const tools = Array.isArray(input.tools) ? (plain(input.tools) as unknown[]) : undefined;
        return running.run(asker, async () => {
          day.take([`p:${asker}`, config.perDay], ["city", config.cityPerDay]);
          try {
            const answer = await completer.chat(
              {
                messages,
                json: input.json === true,
                maxTokens: max,
                think: input.think === true,
                ...(tools ? { tools } : {}),
                user: createHash("sha256").update(`${city}${asker}`).digest("hex").slice(0, 16),
              },
              key,
            );
            keys.worked();
            return {
              text: answer.text,
              model: answer.model,
              tokens: answer.tokens,
              cut: answer.cut,
              ...(answer.calls ? { calls: answer.calls as ValueMap[] } : {}),
            };
          } catch (err) {
            throw asFailure(err, keys);
          }
        });
      },
    },
    // Without a key only coordinators see the service, so they can ask for its state.
    (asker) => (keys.key === undefined ? is(asker, "coordinator") : is(asker, config.who)),
  );
}

export function apply(ctx: Context, config: Config): void {
  const city = operatedCity(ctx, name);
  const { keys, store, probe } = watchKey(ctx, name, {
    keyEnv: config.keyEnv,
    probeMs: config.probeMs,
    prober: deepseekProber(config.base),
    root: ctx.records.storage.root,
    city,
  });
  ctx.svc.provide(
    city,
    aiProvider({
      config,
      city,
      keys,
      completer: deepseek(config.base, config.model, config.timeoutMs),
      is: (asker, who) => isWho(ctx, city, asker, who),
      store,
      probe: () => probe.now(),
      noted: (by, on) => void ctx.cities.put("pol/keys", name, { by, on }),
    }),
  );
}
