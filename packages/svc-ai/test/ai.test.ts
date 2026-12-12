import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SvcFailure } from "@pol/host";
import { type AiOptions, aiMeter, aiProvider, type Completer, Config, deepseek, estimateTokens } from "@pol/svc-ai";
import { fileKeys, KeyState, type KeyStore, memoryLimits, memoryQuota, Quota, QuotaLedger, type Who } from "@pol/svc-kit";
import { expect, onTestFinished, test } from "vitest";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD = "did:zu:dddddddddddddddddddddddd";

const config = (over: Record<string, unknown> = {}): Config => {
  const read = Config["~standard"].validate(over);
  if ("issues" in read && read.issues) throw new Error(String(read.issues[0]?.message));
  return (read as { value: Config }).value;
};

const roles: Record<string, Who[]> = { [ANA]: ["resident"], [COORD]: ["resident", "coordinator"] };
const is = (asker: string | undefined, who: Who) => who === "anyone" || (asker !== undefined && (roles[asker] ?? []).includes(who));

function fake(answer: (key: string) => Promise<void> | void = () => {}): Completer & { seen: unknown[] } {
  const seen: unknown[] = [];
  return {
    provider: "Fake",
    model: "fake-1",
    seen,
    async chat(req, key) {
      seen.push(req);
      await answer(key);
      return { text: `you said ${req.messages.at(-1)?.content}`, model: "fake-1", tokens: 7, cut: false };
    },
  };
}

function provider(over: Partial<AiOptions> = {}, conf: Record<string, unknown> = {}, now: () => number = Date.now) {
  const c = config(conf);
  const { meter } = memoryQuota(now).register(aiMeter(c));
  return aiProvider({ config: c, city: CITY, keys: new KeyState("sk-test"), completer: fake(), is, meter, ...over });
}

const words = (p: Promise<unknown>) =>
  p.then(
    () => "ok",
    (e: unknown) => (e instanceof SvcFailure ? e.word : String(e)),
  );
const hi = { messages: [{ role: "user", content: "hi" }] };

test("a resident gets the model's answer; the provider hears a stand-in for the asker, never the DID", async () => {
  const completer = fake();
  const p = provider({ completer });
  expect(p.allows?.(ANA)).toBe(true);
  expect(p.allows?.(BEN)).toBe(false);
  expect(p.allows?.(undefined)).toBe(false);
  expect(await p.call("chat", hi, { asker: ANA, to: CITY })).toEqual({ text: "you said hi", model: "fake-1", tokens: 7, cut: false });
  const req = completer.seen[0] as { user: string; maxTokens: number; json: boolean };
  expect(req.user).toMatch(/^[0-9a-f]{16}$/);
  expect(JSON.stringify(req)).not.toContain(ANA);
  expect(req.maxTokens).toBe(4000);
});

test("limits: messages, characters, tokens, a day's tokens per person and for the city, counted from each answer", async () => {
  let t = 0;
  const p = provider({}, { tokensPerDay: 14, cityTokensPerDay: 21, maxChars: 10, maxMessages: 2 }, () => t);
  const as = { asker: ANA, to: CITY };
  expect(await words(p.call("chat", { messages: [] }, as))).toBe("bad");
  expect(await words(p.call("chat", { messages: [{ role: "x", content: "" }] }, as))).toBe("bad");
  expect(await words(p.call("chat", { messages: [{ role: "user", content: "x".repeat(11) }] }, as))).toBe("big");
  expect(await words(p.call("chat", { messages: [hi.messages[0], hi.messages[0], hi.messages[0]] } as never, as))).toBe("big");
  expect(await words(p.call("chat", { ...hi, max: 999_999 }, as))).toBe("bad");
  expect(await words(p.call("chat", hi, as))).toBe("ok");
  expect(await words(p.call("chat", hi, as))).toBe("ok");
  expect(await words(p.call("chat", hi, as))).toBe("full");
  expect(await words(p.call("chat", hi, { asker: COORD, to: CITY }))).toBe("ok");
  expect(await words(p.call("chat", hi, { asker: COORD, to: CITY }))).toBe("full");
  t = 86_400_000;
  expect(await words(p.call("chat", hi, as))).toBe("ok");
});

test("one call at a time for each person", async () => {
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  const p = provider({ completer: fake(() => gate) });
  const first = p.call("chat", hi, { asker: ANA, to: CITY });
  expect(await words(p.call("chat", hi, { asker: ANA, to: CITY }))).toBe("busy");
  release();
  await first;
});

test("without a key: listed only for coordinators, state says missing, a call says busy", async () => {
  const p = provider({ keys: new KeyState(undefined) });
  expect(p.allows?.(ANA)).toBe(false);
  expect(p.allows?.(COORD)).toBe(true);
  expect(await p.call("state", {}, { asker: COORD, to: CITY })).toEqual({
    key: "missing",
    at: 0,
    from: "",
    probed: 0,
    provider: "Fake",
    model: "fake-1",
  });
  await expect(p.call("chat", hi, { asker: COORD, to: CITY })).rejects.toThrow(/no Fake key is configured/);
  expect(await words(p.call("state", {}, { asker: ANA, to: CITY }))).toBe("deny");
});

test("DeepSeek: the request V0.2 sent, the answer read back, a refused key marked invalid and never repeated", async () => {
  const sent: { url: string; body: Record<string, unknown>; auth: string }[] = [];
  const answers: Response[] = [
    new Response(JSON.stringify({ error: { message: "thinking is not supported" } }), { status: 400 }),
    new Response(
      JSON.stringify({
        model: "deepseek-flash",
        choices: [{ message: { content: '{"a":1}' }, finish_reason: "length" }],
        usage: { total_tokens: 42 },
      }),
    ),
    new Response(JSON.stringify({ error: { message: "Authentication Fails" } }), { status: 401 }),
  ];
  const fetcher = (async (url: string, init: RequestInit) => {
    sent.push({ url, body: JSON.parse(String(init.body)), auth: new Headers(init.headers).get("authorization") ?? "" });
    const next = answers.shift();
    if (!next) throw new TypeError("network down");
    return next;
  }) as typeof fetch;
  const keys = new KeyState("sk-secret", () => 5);
  const p = provider({ keys, completer: deepseek("https://api.deepseek.com/", "deepseek-flash", 1000, fetcher) });
  const out = await p.call("chat", { ...hi, json: true, max: 100 }, { asker: ANA, to: CITY });
  expect(out).toEqual({ text: '{"a":1}', model: "deepseek-flash", tokens: 42, cut: true });
  expect(sent[0]?.url).toBe("https://api.deepseek.com/chat/completions");
  expect(sent[0]?.auth).toBe("Bearer sk-secret");
  expect(sent[0]?.body).toMatchObject({
    model: "deepseek-flash",
    max_tokens: 100,
    response_format: { type: "json_object" },
    thinking: { type: "disabled" },
  });
  expect(sent[1]?.body).toMatchObject({ reasoning_effort: "low" });
  expect(sent[1]?.body.thinking).toBeUndefined();
  expect(keys.get()).toEqual({ key: "ok", at: 5, from: "host", probed: 0 });

  const refused = await p.call("chat", hi, { asker: COORD, to: CITY }).catch((e: SvcFailure) => e);
  expect(refused).toBeInstanceOf(SvcFailure);
  expect((refused as SvcFailure).word).toBe("busy");
  expect((refused as SvcFailure).message).toContain("refused this city's key (401)");
  expect((refused as SvcFailure).message).not.toContain("sk-secret");
  expect(keys.get().key).toBe("invalid");
  expect(keys.get().failed).toEqual({ word: "busy", status: 401, at: 5 });

  const down = await p.call("chat", hi, { asker: COORD, to: CITY }).catch((e: SvcFailure) => e);
  expect((down as SvcFailure).message).toBe("cannot reach DeepSeek");
});

test("the config's defaults are V0.2's provider and model", () => {
  const c = config();
  expect([c.base, c.model.get(), c.keyEnv, c.who.get(), c.tokensPerDay.get(), c.cityTokensPerDay.get()]).toEqual([
    "https://api.deepseek.com",
    "deepseek-flash",
    "DEEPSEEK_API_KEY",
    "resident",
    500_000,
    3_000_000,
  ]);
  expect(() => config({ who: "mayor" as Who })).toThrow();
});

function memoryKeys(): KeyStore & { kept: Map<string, string> } {
  const kept = new Map<string, string>();
  return { kept, read: (s) => kept.get(s), write: (s, k) => void (k === undefined ? kept.delete(s) : kept.set(s, k)) };
}

test("a coordinator sets the city's own key: the host keeps it, uses it instead of its own, tries it, and never says it", async () => {
  const keys = new KeyState(undefined);
  const store = memoryKeys();
  const noted: [string, boolean][] = [];
  const used: string[] = [];
  const completer = fake((key) => void used.push(key));
  let probed = 0;
  const p = provider({
    keys,
    store,
    completer,
    probe: async () => {
      probed++;
      keys.worked();
    },
    noted: (by, on) => void noted.push([by, on]),
  });
  expect(await words(p.call("key", { key: "sk-ana" }, { asker: ANA, to: CITY }))).toBe("deny");
  expect(store.kept.size).toBe(0);

  const answer = await p.call("key", { key: " sk-city " }, { asker: COORD, to: CITY });
  expect(answer).toMatchObject({ key: "ok", from: "city", provider: "Fake" });
  expect(JSON.stringify(answer)).not.toContain("sk-city");
  expect(store.kept.get("ai")).toBe("sk-city");
  expect(probed).toBe(1);
  expect(noted).toEqual([[COORD, true]]);
  expect(p.allows?.(ANA)).toBe(true);
  await p.call("chat", hi, { asker: ANA, to: CITY });
  expect(used).toEqual(["sk-city"]);

  expect(await words(p.call("key", { key: "has space" }, { asker: COORD, to: CITY }))).toBe("bad");
  expect(store.kept.get("ai")).toBe("sk-city");
});

test("an empty key goes back to the host's own, and the state says where the key in use comes from", async () => {
  const keys = new KeyState("sk-host");
  const store = memoryKeys();
  const p = provider({ keys, store });
  expect(await p.call("state", {}, { asker: COORD, to: CITY })).toMatchObject({ key: "unknown", from: "host" });
  await p.call("key", { key: "sk-city" }, { asker: COORD, to: CITY });
  expect(keys.key).toBe("sk-city");
  expect(await p.call("key", { key: "" }, { asker: COORD, to: CITY })).toMatchObject({ key: "unknown", from: "host" });
  expect(keys.key).toBe("sk-host");
  expect(store.kept.has("ai")).toBe(false);
  expect(await words(provider().call("key", { key: "sk-x" }, { asker: COORD, to: CITY }))).toBe("busy");
});

test("the city's keys are kept in a file only the host reads", () => {
  const dir = mkdtempSync(join(tmpdir(), "pol-keys-"));
  try {
    const store = fileKeys(join(dir, "svc-keys"), CITY);
    store.write("ai", "sk-file");
    store.write("stt", "snx-file");
    store.write("stt", undefined);
    const file = join(dir, "svc-keys", `${CITY.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ ai: "sk-file" });
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(fileKeys(join(dir, "svc-keys"), CITY).read("ai")).toBe("sk-file");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an answer without a token count is counted at about four characters a token, and priced at the list price", async () => {
  const silent: Completer = {
    provider: "Fake",
    model: "fake-1",
    async chat() {
      return { text: "x".repeat(38), model: "fake-1", tokens: 0, cut: false };
    },
  };
  const c = config({ microsPerMillionTokens: 1_000_000 });
  const quota = memoryQuota();
  const { meter } = quota.register(aiMeter(c));
  const p = aiProvider({ config: c, city: CITY, keys: new KeyState("sk-test"), completer: silent, is, meter });
  await p.call("chat", hi, { asker: ANA, to: CITY });
  expect(estimateTokens([{ role: "user", content: "hi" }], "x".repeat(38))).toBe(10);
  expect(meter.used(ANA)).toBe(10);
  expect(quota.overview().monthMicros).toBe(10);
});

function sharedAccount(amount: number) {
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => ["resident"], aliases: () => new Map() },
  });
  onTestFinished(() => quota.ledger.close());
  const ledger = quota.ai;
  if (!ledger) throw new Error("Missing AI account");
  ledger.configure({ key: ANA, by: CITY, amount, revision: 0 });
  const { meter } = quota.register(aiMeter(config()));
  return { ledger, meter, quota };
}

test("the direct chat service and a bot share the same account without duplicating legacy charges", async () => {
  const { ledger, meter, quota } = sharedAccount(40_000);
  let sent = 0;
  const fetcher: typeof fetch = async () => {
    sent++;
    expect(ledger.balance(ANA).held).toBeGreaterThan(0);
    return Response.json({
      id: "actual",
      choices: [{ message: { content: "ok" } }],
      usage: { prompt_tokens: 20, completion_tokens: 15, cost_usd: 0.0023 },
    });
  };
  const service = provider({ ledger, meter, completer: deepseek("https://api.deepseek.com", "deepseek-flash", 1000, fetcher) });
  const answer = await service.call("chat", hi, { asker: ANA, to: CITY });
  expect(answer.tokens).toBe(35);
  expect(ledger.balance(ANA).spent).toBe(2300);
  expect(ledger.history(ANA).items[0]).toMatchObject({ service: "ai", purpose: "chat", source: "provider" });
  expect(quota.overview().monthMicros).toBe(2300);
  expect(ledger.balance(CITY).spent).toBe(0);
  ledger.reserve({ id: "other", payer: ANA, service: "agent", purpose: "repair", provider: "mock", ceiling: 37_700 });
  await expect(service.call("chat", hi, { asker: ANA, to: CITY })).rejects.toMatchObject({ word: "full" });
  expect(sent).toBe(1);
});

test("a custom completer honors the budget before invocation and a configured tariff after", async () => {
  const { ledger, meter, quota } = sharedAccount(50_000);
  const custom = fake();
  const service = provider({ ledger, meter, completer: custom }, { microsPerMillionTokens: 1_000_000 });
  await service.call("chat", hi, { asker: ANA, to: CITY });
  expect(ledger.balance(ANA).spent).toBe(7);
  expect(quota.overview().monthMicros).toBe(7);
  ledger.configure({ key: ANA, amount: 0, by: CITY, revision: 1 });
  await expect(service.call("chat", hi, { asker: ANA, to: CITY })).rejects.toMatchObject({ word: "full" });
  expect(custom.seen.length).toBe(1);
});
