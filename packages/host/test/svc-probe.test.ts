// Probing a provider's key (svc-kit.ts KeyProbe, Prober): the one state shape
// every keyed service answers, each provider's probe read from a fake fetch,
// when the host asks (on load, on a change of key, on demand, on the timer),
// and that nothing is left running or said that holds the key.

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { retOf, valueProblem } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Config as AiConfig, description as aiDescription, aiProvider, deepseekProber } from "../src/plugins/ai.ts";
import { Config as SttConfig, sonioxProber, description as sttDescription, sttProvider } from "../src/plugins/stt.ts";
import {
  balanceOf,
  cityKeys,
  KeyProbe,
  KeyState,
  type Prober,
  ProviderError,
  probeMsField,
  type Who,
  watchKey,
} from "../src/plugins/svc-kit.ts";
import type { SvcFailure } from "../src/svc.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ANA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const COORD = "did:zu:dddddddddddddddddddddddd";
const roles: Record<string, Who[]> = { [ANA]: ["resident"], [COORD]: ["resident", "coordinator"] };
const is = (asker: string | undefined, who: Who) => who === "anyone" || (asker !== undefined && (roles[asker] ?? []).includes(who));

function valid<T>(schema: { "~standard": { validate(v: unknown): unknown } }, over: Record<string, unknown> = {}): T {
  const read = schema["~standard"].validate(over) as { value?: T; issues?: { message: string }[] };
  if (read.issues) throw new Error(read.issues[0]?.message);
  return read.value as T;
}

/** A fetch that answers from a list, and notes what was asked and with which key. */
function fakeFetch(answers: (Response | Error)[]): typeof fetch & { asked: [string, string][] } {
  const asked: [string, string][] = [];
  const f = (async (url: string, init: RequestInit) => {
    asked.push([url, new Headers(init.headers).get("authorization") ?? ""]);
    const next = answers.shift();
    if (!next || next instanceof Error) throw next ?? new TypeError("network down");
    return next;
  }) as typeof fetch & { asked: [string, string][] };
  f.asked = asked;
  return f;
}
const json = (v: unknown, status = 200) => new Response(JSON.stringify(v), { status });

test("ai and stt answer state in the one shape their description allows: balance, currency, probed, failed; never the key", async () => {
  let t = 1_000;
  const keys = new KeyState("sk-secret-ai", () => t);
  const fetcher = fakeFetch([
    json({ is_available: true, balance_infos: [{ currency: "CNY", total_balance: "110.00", granted_balance: "10.00" }] }),
  ]);
  const probe = new KeyProbe(keys, deepseekProber("https://api.deepseek.com/", fetcher), { probeMs: 0 });
  const ai = aiProvider({
    config: valid<AiConfig>(AiConfig),
    city: CITY,
    keys,
    is,
    probe: () => probe.now(),
    completer: { provider: "DeepSeek", model: "deepseek-flash", chat: async () => ({ text: "", model: "m", tokens: 0, cut: false }) },
  });
  const state = await ai.call("state", { check: true }, { asker: COORD, to: CITY });
  expect(state).toEqual({
    key: "ok",
    at: 1_000,
    from: "host",
    probed: 1_000,
    balance: "110.00",
    currency: "CNY",
    provider: "DeepSeek",
    model: "deepseek-flash",
  });
  expect(valueProblem(retOf(aiDescription, "state"), state, "output")).toBeUndefined();
  expect(fetcher.asked).toEqual([["https://api.deepseek.com/user/balance", "Bearer sk-secret-ai"]]);

  t = 2_000;
  const sttKeys = new KeyState("snx-secret", () => t);
  const sttProbe = new KeyProbe(sttKeys, sonioxProber("https://api.soniox.com", fakeFetch([new TypeError("down")])), { probeMs: 0 });
  const stt = sttProvider({
    config: valid<SttConfig>(SttConfig),
    keys: sttKeys,
    is,
    read: async () => undefined,
    probe: () => sttProbe.now(),
    transcriber: { provider: "Soniox", model: "stt-async-v5", transcribe: async () => [] },
  });
  const sttState = await stt.call("state", { check: true }, { asker: COORD, to: CITY });
  expect(sttState).toEqual({
    key: "unreachable",
    at: 2_000,
    from: "host",
    probed: 2_000,
    failed: { word: "busy", status: 0, at: 2_000 },
    provider: "Soniox",
    model: "stt-async-v5",
  });
  expect(valueProblem(retOf(sttDescription, "state"), sttState, "output")).toBeUndefined();
  for (const out of [state, sttState]) expect(JSON.stringify(out)).not.toMatch(/secret|sk-|snx-/);

  // Residents do not read a key's state, and asking for a check does not let them.
  for (const p of [ai, stt]) {
    const said = await p.call("state", { check: true }, { asker: ANA, to: CITY }).catch((e: SvcFailure) => e.word);
    expect(said).toBe("deny");
  }
});

test("DeepSeek's probe: is_available false is empty, 401 invalid, 402 empty; not reached keeps invalid invalid", async () => {
  const keys = new KeyState("sk-x", () => 7);
  const fetcher = fakeFetch([
    json({ is_available: false, balance_infos: [{ currency: "USD", total_balance: "0.00" }] }),
    json({ error: { message: "Authentication Fails" } }, 401),
    new TypeError("down"),
    json({ error: { message: "Insufficient Balance" } }, 402),
  ]);
  const probe = new KeyProbe(keys, deepseekProber("https://api.deepseek.com", fetcher), { probeMs: 0 });
  await probe.now();
  expect(keys.get()).toMatchObject({ key: "empty", balance: "0.00", currency: "USD" });
  await probe.now();
  expect(keys.get()).toMatchObject({ key: "invalid", failed: { word: "busy", status: 401 } });
  await probe.now();
  expect(keys.get()).toMatchObject({ key: "invalid", failed: { status: 0 } });
  await probe.now();
  expect(keys.get().key).toBe("empty");
});

test("an unreachable provider does not make a good key invalid; a real call that works makes it ok again", async () => {
  let t = 1;
  const keys = new KeyState("sk-x", () => t);
  const answers: (Response | Error)[] = [new Response("{}"), new TypeError("down"), new Response("{}", { status: 500 })];
  const probe = new KeyProbe(keys, sonioxProber("https://api.soniox.com", fakeFetch(answers)), { probeMs: 0 });
  await probe.now();
  expect(keys.get()).toEqual({ key: "ok", at: 1, from: "host", probed: 1 });
  t = 2;
  await probe.now();
  expect(keys.get()).toMatchObject({ key: "unreachable", at: 2, failed: { status: 0, at: 2 } });
  t = 3;
  await probe.now();
  // A 500 says nothing about the key: the standing stays, the failure is noted.
  expect(keys.get()).toMatchObject({ key: "unreachable", at: 2, failed: { status: 500, at: 3 } });
  keys.worked();
  expect(keys.get()).toMatchObject({ key: "ok", at: 3 });
});

test("a probe at a time; an answer about a key changed meanwhile is dropped; a new key starts over", async () => {
  let release!: () => void;
  let asked = 0;
  const prober: Prober = {
    provider: "Fake",
    async probe() {
      asked++;
      await new Promise<void>((r) => (release = r));
      return { balance: "5", currency: "usd" };
    },
  };
  const keys = new KeyState("k1");
  const probe = new KeyProbe(keys, prober, { probeMs: 0 });
  const a = probe.now();
  const b = probe.now();
  expect(asked).toBe(1);
  release();
  await Promise.all([a, b]);
  expect(keys.get()).toMatchObject({ key: "ok", balance: "5", currency: "USD" });

  const c = probe.now();
  keys.setOwn("k2");
  release();
  await c;
  expect(keys.get()).toEqual({ key: "unknown", at: 0, from: "city", probed: 0 });
});

test("the timer: at once, then every probeMs with a tenth of jitter; changed asks again; stopping leaves no timer", async () => {
  vi.useFakeTimers();
  try {
    const keys = new KeyState("k");
    let asked = 0;
    const probe = new KeyProbe(
      keys,
      {
        provider: "Fake",
        probe: async () => {
          asked++;
          return {};
        },
      },
      { probeMs: 60_000, random: () => 1 },
    );
    const stop = probe.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(1);
    // random() 1 is the most jitter: 66 s.
    await vi.advanceTimersByTimeAsync(65_999);
    expect(asked).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(asked).toBe(2);
    probe.changed();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(3);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(asked).toBe(3);

    // probeMs 0: nothing on its own, a coordinator's check still asks.
    const off = new KeyProbe(
      keys,
      {
        provider: "Fake",
        probe: async () => {
          asked++;
          return {};
        },
      },
      { probeMs: 0 },
    );
    off.start();
    off.changed();
    expect(vi.getTimerCount()).toBe(0);
    await off.now();
    expect(asked).toBe(4);
  } finally {
    vi.useRealTimers();
  }
});

let dir: string;
let root: Context;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "pol-svc-probe-"));
  root = new Context();
});
afterEach(async () => {
  await root.fiber.dispose();
  rmSync(dir, { recursive: true, force: true });
  vi.useRealTimers();
});

test("watchKey in a plugin: probes on load and when another plugin changes the key; unloaded, it stops and says no key", async () => {
  vi.useFakeTimers();
  const seen: string[] = [];
  const prober: Prober = {
    provider: "Fake",
    async probe(key) {
      seen.push(key);
      throw new ProviderError("Fake", key === "sk-city-new" ? 401 : 0, `echo ${key}`);
    },
  };
  const store = cityKeys(dir, CITY);
  store.write("ai", "sk-city-old");
  let keys: KeyState | undefined;
  const fiber = await root.plugin({
    name: "keyed",
    apply(ctx: Context) {
      keys = watchKey(ctx, "ai", { keyEnv: "POL_TEST_NO_SUCH_KEY", probeMs: 3_600_000, prober, root: dir, city: CITY }).keys;
    },
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual(["sk-city-old"]);
  expect(keys?.get()).toMatchObject({ key: "unreachable", from: "city" });

  store.write("ai", "sk-city-new");
  root.emit("svc/key", "ai");
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toEqual(["sk-city-old", "sk-city-new"]);
  expect(keys?.get().key).toBe("invalid");
  const said = root.logger.buffer.map((m) => JSON.stringify(m.args)).join("\n");
  expect(said).toContain("Fake answered 401 when asked about the key");
  expect(said).not.toContain("sk-");

  await fiber.dispose();
  expect(vi.getTimerCount()).toBe(0);
  store.write("ai", "sk-later");
  root.emit("svc/key", "ai");
  await vi.advanceTimersByTimeAsync(7_200_000);
  expect(seen).toHaveLength(2);
});

test("probeMs is 0 or at least a minute, checked when the row loads; balances are kept as decimals", () => {
  const read = probeMsField();
  expect(read(undefined)).toBe(3_600_000);
  expect(read(0)).toBe(0);
  expect(() => read(5_000)).toThrow(/at least 60000/);
  expect(() => valid(AiConfig, { probeMs: 5_000 })).toThrow();
  expect(() => valid(SttConfig, { probeMs: -1 })).toThrow();
  expect([balanceOf("110.00"), balanceOf(12.5), balanceOf(0.1 + 0.2), balanceOf("1e9"), balanceOf(Number.NaN)]).toEqual([
    "110.00",
    "12.5",
    "0.3",
    undefined,
    undefined,
  ]);
});
