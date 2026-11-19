// ai: the provider for zu-svc with a fake model, DeepSeek's request and
// answer with a fake fetch, and who may call it. No call leaves this process.

import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type AiOptions, aiProvider, type Completer, Config, deepseek } from "../src/plugins/ai.ts";
import { fileKeys, KeyState, type KeyStore, probeKey, type Who } from "../src/plugins/svc-kit.ts";
import { SvcFailure } from "../src/svc.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const BEN = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb";
const COORD = "did:zu:dddddddddddddddddddddddd";

const config = (over: Partial<Config> = {}): Config => {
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

function provider(over: Partial<AiOptions> = {}, conf: Partial<Config> = {}) {
  return aiProvider({ config: config(conf), city: CITY, keys: new KeyState("sk-test"), completer: fake(), is, ...over });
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

test("limits: messages, characters, tokens, a day's allowance per person and for the city", async () => {
  let t = 0;
  const p = provider({ now: () => t }, { perDay: 2, cityPerDay: 3, maxChars: 10, maxMessages: 2 });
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
  expect(await words(p.call("chat", hi, { asker: COORD, to: CITY }))).toBe("full"); // the city's three are used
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
  expect(keys.get()).toEqual({ key: "ok", at: 5, from: "host" });

  const refused = await p.call("chat", hi, { asker: COORD, to: CITY }).catch((e: SvcFailure) => e);
  expect(refused).toBeInstanceOf(SvcFailure);
  expect((refused as SvcFailure).word).toBe("busy");
  expect((refused as SvcFailure).message).toContain("refused this city's key (401)");
  expect((refused as SvcFailure).message).not.toContain("sk-secret");
  expect(keys.get().key).toBe("invalid");

  const down = await p.call("chat", hi, { asker: COORD, to: CITY }).catch((e: SvcFailure) => e);
  expect((down as SvcFailure).message).toBe("cannot reach DeepSeek");
});

test("the config's defaults are V0.2's provider and model", () => {
  const c = config();
  expect([c.base, c.model, c.keyEnv, c.who, c.perDay, c.cityPerDay]).toEqual([
    "https://api.deepseek.com",
    "deepseek-flash",
    "DEEPSEEK_API_KEY",
    "resident",
    30,
    200,
  ]);
  expect(() => config({ who: "mayor" as Who })).toThrow();
});

/** Keys kept in memory, as fileKeys keeps them on disk. */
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
  // A resident who holds no coordinator's office cannot, and nothing is kept.
  expect(await words(p.call("key", { key: "sk-ana" }, { asker: ANA, to: CITY }))).toBe("deny");
  expect(store.kept.size).toBe(0);

  const answer = await p.call("key", { key: " sk-city " }, { asker: COORD, to: CITY });
  expect(answer).toMatchObject({ key: "ok", from: "city", provider: "Fake" });
  expect(JSON.stringify(answer)).not.toContain("sk-city");
  expect(store.kept.get("ai")).toBe("sk-city");
  expect(probed).toBe(1);
  expect(noted).toEqual([[COORD, true]]);
  // Residents can use the service now, with the city's key.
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
  // A host that keeps no keys for the city says so.
  expect(await words(provider().call("key", { key: "sk-x" }, { asker: COORD, to: CITY }))).toBe("busy");
});

test("the city's keys are kept in a file only the host reads, and a key is tried with a request that costs nothing", async () => {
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

  const asked: [string, string][] = [];
  const answers = [new Response("{}", { status: 200 }), new Response("{}", { status: 401 }), new Response("{}", { status: 500 })];
  const fetcher = (async (url: string, init: RequestInit) => {
    asked.push([url, new Headers(init.headers).get("authorization") ?? ""]);
    return answers.shift() as Response;
  }) as typeof fetch;
  const keys = new KeyState("sk-probe", () => 9);
  await probeKey(keys, "DeepSeek", "https://api.deepseek.com/models", fetcher, 1000);
  expect(keys.get()).toMatchObject({ key: "ok", at: 9 });
  await probeKey(keys, "DeepSeek", "https://api.deepseek.com/models", fetcher, 1000);
  expect(keys.get().key).toBe("invalid");
  // An answer that says nothing about the key leaves what was known.
  await probeKey(keys, "DeepSeek", "https://api.deepseek.com/models", fetcher, 1000);
  expect(keys.get().key).toBe("invalid");
  expect(asked[0]).toEqual(["https://api.deepseek.com/models", "Bearer sk-probe"]);
});
