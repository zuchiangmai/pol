import type { ModelRequest } from "@pol/srv-demos";
import { memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import { describe, expect, it } from "vitest";
import { agentMeter, billedModels, payerOf } from "../src/usage.ts";

const CITY = "did:zu:city";
type Answer = Awaited<ReturnType<Parameters<ReturnType<typeof billedModels>>[1]>>;

function setup(limits: { perPerson?: number; perCity?: number } = {}) {
  const quota = new Quota({
    ledger: new QuotaLedger(":memory:"),
    limits: memoryLimits(),
    ai: { city: CITY, roles: () => ["resident"], aliases: () => new Map() },
  });
  const { meter } = quota.register(
    agentMeter({
      tokensPerDay: limits.perPerson ?? 1_000,
      cityTokensPerDay: limits.perCity ?? 10_000,
      microsPerMillionTokens: 1_000_000,
    }),
  );
  const { ai } = quota;
  if (!ai) throw new Error("no ledger");
  for (const [revision, key] of ["did:zu:alice", "did:zu:bob", CITY].entries())
    ai.configure({ by: "test", key, revision, amount: 1_000_000 });
  const ask = billedModels({ city: CITY, meter, ledger: ai, microsPerMillionTokens: () => 1_000_000 });
  return { quota, meter, ai, ask };
}

function request(ownerId: string, askerId: string): ModelRequest {
  return {
    scope: { ownerId, askerId, botId: "demos", threadId: "thread-1", isSubagent: false } as ModelRequest["scope"],
    provider: "unlisted",
    model: "unlisted",
    context: { messages: [{ role: "user", content: "Hello", timestamp: 0 }] },
  };
}

function answer(tokens: number, more: Partial<Answer> = {}): Answer {
  return {
    role: "assistant",
    content: [{ type: "text", text: "Hello." }],
    api: "test",
    provider: "unlisted",
    model: "unlisted",
    usage: {
      input: tokens,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: tokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    },
    stopReason: "stop",
    timestamp: 0,
    ...more,
  };
}

describe("what the assistant uses", () => {
  it("is paid by the city for the city's own Bots, else by whoever wrote", () => {
    expect(payerOf(CITY, { ownerId: CITY, askerId: "did:zu:alice" })).toBe(CITY);
    expect(payerOf(CITY, { ownerId: "did:zu:alice", askerId: "did:zu:bob" })).toBe("did:zu:bob");
  });

  it("counts the tokens and the cost of an answer once", async () => {
    const { meter, ai, ask, quota } = setup();
    const given = answer(700);
    expect(await ask(request("did:zu:alice", "did:zu:alice"), async () => given)).toBe(given);
    expect(meter.used("did:zu:alice")).toBe(700);
    expect(ai.balance("did:zu:alice")).toMatchObject({ spent: 700, held: 0, pending: 0 });
    expect(quota.overview().meters.find((m) => m.key === "demos.tokens")).toMatchObject({ cityUsed: 700, unit: "tokens", window: "day" });
  });

  it("refuses the next request once the allowance is used up, and does not send it", async () => {
    const { ask } = setup({ perPerson: 500 });
    await ask(request("did:zu:alice", "did:zu:alice"), async () => answer(500));
    let sent = false;
    const next = ask(request("did:zu:alice", "did:zu:alice"), async () => {
      sent = true;
      return answer(1);
    });
    await expect(next).rejects.toThrow("the allowance for this period is used up");
    expect(sent).toBe(false);
    await expect(ask(request(CITY, "did:zu:alice"), async () => answer(1))).resolves.toBeDefined();
  });

  it("charges nothing for a request that the provider turned down, and passes its answer on", async () => {
    const { meter, ai, ask } = setup();
    const refused = answer(0, { content: [], stopReason: "error", errorMessage: "401 invalid key" });
    expect(await ask(request("did:zu:alice", "did:zu:alice"), async () => refused)).toBe(refused);
    expect(meter.used("did:zu:alice")).toBe(0);
    expect(ai.balance("did:zu:alice")).toMatchObject({ spent: 0, held: 0, pending: 0 });
  });

  it("keeps the money of a request with an unknown end aside, and estimates an answer cut off half-way", async () => {
    const { meter, ai, ask } = setup();
    await ask(request("did:zu:alice", "did:zu:alice"), async () =>
      answer(0, { content: [], stopReason: "error", errorMessage: "socket hang up" }),
    );
    const lost = ai.balance("did:zu:alice");
    expect(lost.pending).toBeGreaterThan(0);
    expect(meter.used("did:zu:alice")).toBe(0);
    await ask(request("did:zu:bob", "did:zu:bob"), async () => answer(0, { stopReason: "aborted" }));
    expect(meter.used("did:zu:bob")).toBeGreaterThan(0);
  });

  it("records reasoning tokens, cache read/write totals, and marks pi-ai catalog fallback as catalog rather than provider", async () => {
    const { meter, ai, ask } = setup({ perPerson: 50_000 });
    await ask(request("did:zu:alice", "did:zu:alice"), async () =>
      answer(1_500, {
        usage: {
          input: 400,
          output: 300,
          cacheRead: 700,
          cacheWrite: 100,
          reasoning: 180,
          totalTokens: 1_500,
          cost: { input: 0.0004, output: 0.0009, cacheRead: 0.00007, cacheWrite: 0.00013, total: 0.0015 },
        },
      }),
    );
    expect(meter.used("did:zu:alice")).toBe(1_500);
    const catalogEntry = ai.history("did:zu:alice").items[0];
    expect(catalogEntry).toMatchObject({
      source: "catalog",
      cost: 1_500,
      input: 1_200,
      output: 300,
      read: 700,
      write: 100,
      reasoning: 180,
      estimated: true,
    });

    await ask(request("did:zu:bob", "did:zu:bob"), async () =>
      answer(1_000, {
        usage: {
          input: 600,
          output: 400,
          cacheRead: 0,
          cacheWrite: 0,
          totalTokens: 1_000,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.0025, totalFromProvider: true },
        },
      }),
    );
    const providerEntry = ai.history("did:zu:bob").items[0];
    expect(providerEntry).toMatchObject({
      source: "provider",
      cost: 2_500,
      estimated: false,
    });
  });

  it("bills city public bots to the city ledger and forwards maxTokens caps into pre-request quotes", async () => {
    const { meter, ai, ask } = setup({ perPerson: 50_000, perCity: 100_000 });
    const req: ModelRequest = {
      ...request(CITY, "did:zu:alice"),
      provider: "deepseek",
      model: "deepseek-flash",
      maxTokens: 4_096,
    };
    await ask(req, async () =>
      answer(0, {
        usage: {
          input: 500,
          output: 200,
          cacheRead: 800,
          cacheWrite: 0,
          reasoning: 120,
          totalTokens: 0,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
        },
      }),
    );
    expect(meter.used(CITY)).toBe(1_500);
    expect(meter.used("did:zu:alice")).toBe(0);
    const cityEntry = ai.history(CITY).items[0];
    expect(cityEntry).toMatchObject({
      source: "catalog",
      input: 1_300,
      output: 200,
      read: 800,
      reasoning: 120,
    });
  });
});
