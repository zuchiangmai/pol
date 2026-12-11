import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import fc from "fast-check";
import { afterEach, describe, expect, test } from "vitest";
import {
  CityServiceHub,
  canonicalProviderId,
  defaultCityRoutes,
  PROVIDER_CATALOG,
  resolveAiChain,
  resolveArtChain,
  resolveSttChain,
} from "../src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-hub-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("Provider catalog & Hermes auto-chain routing", () => {
  test("canonicalProviderId normalizes legacy service and echo key names", () => {
    expect(canonicalProviderId("ai")).toBe("deepseek");
    expect(canonicalProviderId("stt")).toBe("soniox");
    expect(canonicalProviderId("farcaster")).toBe("neynar");
    expect(canonicalProviderId("farcaster.apiKey")).toBe("neynar");
    expect(canonicalProviderId("echo.neynar")).toBe("neynar");
    expect(canonicalProviderId("echo.brave")).toBe("brave");
    expect(canonicalProviderId("echo.ai")).toBe("deepseek");
    expect(canonicalProviderId("openrouter")).toBe("openrouter");
  });

  test("auto-chain lights up AI, Art, and Echo when only OpenRouter key is configured", () => {
    const routes = defaultCityRoutes();
    const hasKey = (p: string) => p === "openrouter";

    const mainChain = resolveAiChain(routes, "main", hasKey);
    expect(mainChain.length).toBeGreaterThan(0);
    expect(mainChain[0]).toEqual({ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true });

    const fastChain = resolveAiChain(routes, "fast", hasKey);
    expect(fastChain[0]?.provider).toBe("openrouter");

    const visionChain = resolveAiChain(routes, "vision", hasKey);
    expect(visionChain[0]?.provider).toBe("openrouter");

    const artChain = resolveArtChain(routes, hasKey);
    expect(artChain).toEqual([{ provider: "openrouter", model: "google/gemini-2.5-flash-image" }]);
  });

  test("vision slot skips text-only DeepSeek main target and falls through to multimodal provider", () => {
    const routes = defaultCityRoutes();
    const hasKey = (p: string) => p === "deepseek" || p === "gemini";
    const visionChain = resolveAiChain(routes, "vision", hasKey);
    expect(visionChain.every((t) => t.provider !== "deepseek")).toBe(true);
    expect(visionChain[0]?.provider).toBe("gemini");
  });

  test("property: resolveAiChain never emits duplicate targets or unkeyed providers", () => {
    const ids = PROVIDER_CATALOG.map((p) => p.id);
    fc.assert(
      fc.property(fc.constantFrom("main" as const, "fast" as const, "vision" as const), fc.subarray(ids), (slot, enabledList) => {
        const enabled = new Set<string>(enabledList);
        const chain = resolveAiChain(defaultCityRoutes(), slot, (p) => enabled.has(p));
        const sigs = new Set<string>();
        for (const item of chain) {
          expect(enabled.has(item.provider)).toBe(true);
          const sig = `${item.provider}:${item.model}`;
          expect(sigs.has(sig)).toBe(false);
          sigs.add(sig);
        }
      }),
    );
  });

  test("resolveSttChain orders configured STT provider ahead of Whisper fallbacks", () => {
    const chain = resolveSttChain(defaultCityRoutes(), (p) => p === "groq" || p === "soniox");
    expect(chain.map((c) => c.provider)).toEqual(["soniox", "groq"]);
  });
});

describe("CityServiceHub unified vault & multi-provider failover", () => {
  test("unifies Neynar credential across Farcaster publishing and Echo discovery", async () => {
    const root = makeTempDir();
    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: {},
    });

    await hub.setCredentials("neynar", { key: "neynar-secret-1" });
    expect(hub.keyOf("neynar")).toBe("neynar-secret-1");
    expect(hub.keyStore.read("farcaster.apiKey")).toBe("neynar-secret-1");
    expect(hub.keyStore.read("echo.neynar")).toBe("neynar-secret-1");

    const snap = hub.providerSnapshot("neynar");
    expect(snap.status).toBe("unknown");
    expect(snap.from).toBe("city");
    expect(snap.powers).toEqual(["social", "echo"]);
  });

  test("default routes never silently cross-bill OpenRouter when DeepSeek is keyed and fails", async () => {
    const root = makeTempDir();
    const calls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("api.deepseek.com/chat/completions")) {
        return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402 });
      }
      if (url.includes("api.deepseek.com/user/balance")) {
        return new Response(JSON.stringify({ is_available: false, balance_infos: [{ total_balance: "0.00", currency: "CNY" }] }), {
          status: 200,
        });
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:zuchiangmai",
      env: {
        DEEPSEEK_API_KEY: "ds-host-key",
        OPENROUTER_API_KEY: "or-badge-key",
      },
      fetcher: fakeFetch,
    });

    expect(hub.aiChain("main")).toEqual([{ provider: "deepseek", model: "deepseek-flash" }]);
    await expect(hub.chat({ messages: [{ role: "user", content: "Summarize" }] })).rejects.toThrow();
    expect(hub.providerSnapshot("deepseek").status).toBe("empty");
    expect(hub.hasUsableKey("deepseek")).toBe(false);
    expect(hub.hasConfiguredKey("deepseek")).toBe(true);
    expect(hub.aiChain("main")).toEqual([]);
    await expect(hub.chat({ messages: [{ role: "user", content: "Retry" }] })).rejects.toThrow(/no balance/i);
    expect(calls.some((u) => u.includes("openrouter.ai"))).toBe(false);
  });

  test("fails over from exhausted primary provider (402) when coordinator explicitly configures a fallback", async () => {
    const root = makeTempDir();
    const calls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      calls.push(url);
      if (url.includes("api.deepseek.com/chat/completions")) {
        return new Response(JSON.stringify({ error: { message: "Insufficient Balance" } }), { status: 402 });
      }
      if (url.includes("openrouter.ai/api/v1/chat/completions")) {
        return new Response(
          JSON.stringify({
            model: "anthropic/claude-sonnet-4.6",
            choices: [{ message: { content: "fallback succeeded" }, finish_reason: "stop" }],
            usage: { total_tokens: 42 },
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: {
        DEEPSEEK_API_KEY: "ds-host-key",
        OPENROUTER_API_KEY: "or-host-key",
      },
      fetcher: fakeFetch,
    });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "deepseek", model: "deepseek-flash" },
        fallbacks: [{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }],
      },
    });

    const answer = await hub.chat({
      messages: [{ role: "user", content: "Summarize event" }],
    });

    expect(answer.text).toBe("fallback succeeded");
    expect(answer.provider).toBe("OpenRouter");
    expect(hub.providerSnapshot("deepseek").status).toBe("empty");
    expect(hub.providerSnapshot("openrouter").status).toBe("ok");
    expect(hub.aiChain("main")).toEqual([{ provider: "openrouter", model: "anthropic/claude-sonnet-4.6", zdr: true }]);
  });

  test("startProbes populates startup balances for configured providers and re-probes topped-up empty keys", async () => {
    const root = makeTempDir();
    let dsAvailable = false;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("api.deepseek.com/user/balance")) {
        return new Response(
          JSON.stringify({
            is_available: dsAvailable,
            balance_infos: [{ total_balance: dsAvailable ? "68.69" : "0.00", currency: "CNY" }],
          }),
          { status: 200 },
        );
      }
      if (url.includes("openrouter.ai/api/v1/key")) {
        return new Response(JSON.stringify({ data: { limit_remaining: 1.994392 } }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:zuchiangmai",
      probeMs: 60_000,
      env: {
        DEEPSEEK_API_KEY: "ds-host-key",
        OPENROUTER_API_KEY: "or-badge-key",
      },
      fetcher: fakeFetch,
    });

    const stop = hub.startProbes();
    try {
      await new Promise((r) => setTimeout(r, 30));
      expect(hub.providerSnapshot("deepseek")).toMatchObject({ status: "empty", balance: "0.00", currency: "CNY" });
      expect(hub.providerSnapshot("openrouter")).toMatchObject({ status: "ok", balance: "1.994392", currency: "USD" });
      expect(hub.hasUsableKey("deepseek")).toBe(false);

      dsAvailable = true;
      await hub.probe();
      expect(hub.providerSnapshot("deepseek")).toMatchObject({ status: "ok", balance: "68.69", currency: "CNY" });
      expect(hub.hasUsableKey("deepseek")).toBe(true);
    } finally {
      stop();
    }
  });

  test("sends DeepSeek user_id and retries with reasoning_effort=low on 400", async () => {
    const root = makeTempDir();
    const bodies: Array<Record<string, unknown>> = [];
    const fakeFetch: typeof fetch = async (_input, init) => {
      const parsed = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      bodies.push(parsed);
      if (bodies.length === 1) {
        return new Response(JSON.stringify({ error: { message: "unknown field thinking" } }), { status: 400 });
      }
      return new Response(
        JSON.stringify({
          model: "deepseek-flash",
          choices: [{ message: { content: "ok" }, finish_reason: "stop" }],
          usage: { total_tokens: 10 },
        }),
        { status: 200 },
      );
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:testcity",
      env: { DEEPSEEK_API_KEY: "ds-key" },
      fetcher: fakeFetch,
    });

    const ans = await hub.chat({ messages: [{ role: "user", content: "hi" }], user: "anon-hash-1" });
    expect(ans.text).toBe("ok");
    expect(bodies).toHaveLength(2);
    expect(bodies[0]?.user_id).toBe("anon-hash-1");
    expect(bodies[0]?.user).toBeUndefined();
    expect(bodies[0]?.thinking).toEqual({ type: "disabled" });
    expect(bodies[1]?.user_id).toBe("anon-hash-1");
    expect(bodies[1]?.reasoning_effort).toBe("low");
  });

  test("supports custom OpenAI-compatible endpoints persisted in routes without exposing raw keys", async () => {
    const root = makeTempDir();
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://gateway.example/v1/models") {
        return new Response(JSON.stringify({ data: [{ id: "qwen-max" }] }), { status: 200 });
      }
      if (url === "https://gateway.example/v1/chat/completions") {
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer custom-secret");
        return new Response(
          JSON.stringify({
            model: "qwen-max",
            choices: [{ message: { content: "custom ok" }, finish_reason: "stop" }],
            usage: { total_tokens: 15 },
          }),
          { status: 200 },
        );
      }
      return new Response("not found", { status: 404 });
    };

    const hub = new CityServiceHub({ root, city: "did:zu:testcity", env: {}, fetcher: fakeFetch });
    hub.saveRoutes({
      ...defaultCityRoutes(),
      ai: {
        main: { provider: "custom:gw", model: "qwen-max" },
        fallbacks: [],
      },
      customProviders: [{ id: "gw", label: "Self Gateway", baseUrl: "https://gateway.example/v1", models: ["qwen-max"] }],
    });

    const snap = await hub.setCredentials("custom:gw", { key: "custom-secret" });
    expect(snap.status).toBe("ok");
    expect(snap.custom).toBe(true);
    expect(JSON.stringify(snap)).not.toContain("custom-secret");

    const out = await hub.chat({ messages: [{ role: "user", content: "ping" }] });
    expect(out.text).toBe("custom ok");
    expect(out.provider).toBe("Self Gateway");
  });

  test("Instagram marks configured with Unified login configId reusing Facebook Meta app credentials", async () => {
    const root = makeTempDir();
    const hub = new CityServiceHub({ root, city: "did:zu:testcity", env: {} });

    expect(hub.providerSnapshot("ins").status).toBe("missing");
    await hub.setCredentials("ins", { configId: "cfg-ig-99" });
    expect(hub.providerSnapshot("ins").status).toBe("missing");

    await hub.setCredentials("fb", { appId: "fb-app-1", appSecret: "fb-sec-1" });
    expect(hub.providerSnapshot("ins").status).toBe("ok");
    expect(hub.hasConfiguredKey("ins")).toBe(true);

    await hub.setCredentials("ins", { appId: "ins-only-id" });
    expect(hub.providerSnapshot("ins").status).toBe("missing");

    await hub.setCredentials("ins", { appSecret: "ins-only-secret" });
    expect(hub.providerSnapshot("ins").status).toBe("ok");

    await hub.setCredentials("ins", { configId: "", appId: "", appSecret: "" });
    expect(hub.providerSnapshot("ins").status).toBe("ok");
    expect(hub.hasConfiguredKey("ins")).toBe(true);
  });

  test("exe.xyz sandbox credential stores under exe key and probes POST /exec", async () => {
    const root = makeTempDir();
    let seenAuth = "";
    let seenBody = "";
    let nextStatus = 200;
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url === "https://exe.dev/exec") {
        seenAuth = new Headers(init?.headers).get("authorization") ?? "";
        seenBody = typeof init?.body === "string" ? init.body : "";
        return new Response("vm-list\n", { status: nextStatus });
      }
      return new Response("not found", { status: 404 });
    };

    const hub = new CityServiceHub({ root, city: "did:zu:testcity", env: {}, fetcher: fakeFetch });
    expect(hub.providerSnapshot("exe").status).toBe("missing");

    writeFileSync(join(root, "exe-agent.token"), "exe1_disk_token\n", { mode: 0o600 });
    hub.reloadKeys();
    const diskSnap = hub.providerSnapshot("exe");
    expect(diskSnap.from).toBe("host");
    expect(diskSnap.fields[0]?.set).toBe(true);
    expect(hub.keyOf("exe")).toBe("exe1_disk_token");

    const okSnap = await hub.setCredentials("exe", { key: "exe1_embassy_token" });
    expect(okSnap.status).toBe("ok");
    expect(okSnap.from).toBe("city");
    expect(okSnap.powers).toEqual(["agent"]);
    expect(hub.keyStore.read("exe")).toBe("exe1_embassy_token");
    expect(seenAuth).toBe("Bearer exe1_embassy_token");
    expect(seenBody).toBe("ls");

    nextStatus = 401;
    const badSnap = await hub.setCredentials("exe", { key: "exe1_bad_token" });
    expect(badSnap.status).toBe("invalid");
  });

  test("DeepSeek balance probe selects funded CNY bucket when USD is listed first at 0.00", async () => {
    const root = makeTempDir();
    const fakeFetch: typeof fetch = async (input) => {
      if (String(input).includes("api.deepseek.com/user/balance")) {
        return new Response(
          JSON.stringify({
            is_available: true,
            balance_infos: [
              { currency: "USD", total_balance: "0.00", granted_balance: "0.00", topped_up_balance: "0.00" },
              { currency: "CNY", total_balance: "284.11", granted_balance: "0.00", topped_up_balance: "284.11" },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:zuchiangmai",
      env: { DEEPSEEK_API_KEY: "ds-cny-key" },
      fetcher: fakeFetch,
    });
    await hub.probe("deepseek");
    expect(hub.providerSnapshot("deepseek")).toMatchObject({
      status: "ok",
      balance: "284.11",
      currency: "CNY",
    });
  });
});
