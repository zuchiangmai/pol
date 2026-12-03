import { mkdtempSync, rmSync } from "node:fs";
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

  test("fails over from exhausted primary provider (402) to secondary provider and marks primary empty", async () => {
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

    const answer = await hub.chat({
      messages: [{ role: "user", content: "Summarize event" }],
    });

    expect(answer.text).toBe("fallback succeeded");
    expect(answer.provider).toBe("OpenRouter");
    expect(hub.providerSnapshot("deepseek").status).toBe("empty");
    expect(hub.providerSnapshot("openrouter").status).toBe("ok");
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
});
