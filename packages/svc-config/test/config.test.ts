import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AI_QUERYABLE_PLUGINS, CityServiceHub, narrowAiCapabilityUses, SvcFailure } from "@pol/svc-kit";
import { afterEach, describe, expect, test } from "vitest";
import { configProvider } from "../src/index.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pol-svc-config-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d) rmSync(d, { recursive: true, force: true });
  }
});

describe("@pol/svc-config control plane", () => {
  test("denies non-coordinators on every call", async () => {
    const hub = new CityServiceHub({ root: makeTempDir(), city: "did:zu:city1", env: {} });
    const svc = configProvider({
      hub,
      is: (asker, who) => who === "coordinator" && asker === "did:zu:coord",
    });

    await expect(svc.call("state", {}, { asker: "did:zu:resident", to: "did:zu:city1" })).rejects.toMatchObject({
      word: "deny",
    });
    await expect(
      svc.call("set-key", { provider: "openrouter", values: { key: "sk-1" } }, { asker: "did:zu:resident", to: "did:zu:city1" }),
    ).rejects.toMatchObject({ word: "deny" });
    await expect(svc.call("set-routes", {}, { to: "did:zu:city1" })).rejects.toMatchObject({
      word: "deny",
    });
  });

  test("sets keys, records key-free audit notes, updates routes, and manages custom endpoints", async () => {
    const root = makeTempDir();
    const noted: Array<{ provider: string; by: string; on: boolean }> = [];
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.includes("openrouter.ai/api/v1/key")) {
        return new Response(JSON.stringify({ data: { limit_remaining: 15.5 } }), { status: 200 });
      }
      if (url.includes("ollama.local/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "qwen3:32b" }] }), { status: 200 });
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({ root, city: "did:zu:city1", env: {}, fetcher: fakeFetch });
    const svc = configProvider({
      hub,
      is: (asker, who) => who === "coordinator" && asker === "did:zu:coord",
      noted: (provider, by, on) => noted.push({ provider, by, on }),
    });

    const afterKey = await svc.call(
      "set-key",
      { provider: "openrouter", values: { key: "or-secret-999" } },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );
    expect(JSON.stringify(afterKey)).not.toContain("or-secret-999");
    expect(noted).toEqual([{ provider: "openrouter", by: "did:zu:coord", on: true }]);
    const orProv = (afterKey.providers as Array<Record<string, unknown>>).find((p) => p.id === "openrouter");
    expect(orProv?.status).toBe("ok");
    expect(orProv?.balance).toBe("15.5");
    expect(orProv?.currency).toBe("USD");
    const resolved = afterKey.resolved as Record<string, Array<{ provider: string; model: string }>>;
    expect(resolved.aiMain?.[0]?.provider).toBe("openrouter");
    expect(resolved.art?.[0]?.provider).toBe("openrouter");

    const afterCustom = await svc.call(
      "save-custom",
      {
        id: "local-gw",
        label: "Local Ollama",
        baseUrl: "http://ollama.local/v1",
        models: ["qwen3:32b"],
        key: "ollama-tok",
      },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );
    const customList = (afterCustom.routes as { customProviders: Array<{ id: string }> }).customProviders;
    expect(customList).toHaveLength(1);
    expect(customList[0]?.id).toBe("local-gw");

    const afterRoute = await svc.call(
      "set-routes",
      {
        aiMain: { provider: "custom:local-gw", model: "qwen3:32b" },
        aiFast: { provider: "openrouter", model: "google/gemini-2.5-flash", zdr: true },
        art: { provider: "openrouter", model: "black-forest-labs/flux.2-pro" },
      },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );
    const r2 = afterRoute.resolved as Record<string, Array<{ provider: string; model: string }>>;
    expect(r2.aiMain?.[0]).toEqual({ provider: "custom:local-gw", model: "qwen3:32b" });
    expect(r2.aiFast?.[0]).toEqual({ provider: "openrouter", model: "google/gemini-2.5-flash", zdr: true });
    expect(r2.art?.[0]).toEqual({ provider: "openrouter", model: "black-forest-labs/flux.2-pro" });

    const afterRemove = await svc.call("remove-custom", { id: "local-gw" }, { asker: "did:zu:coord", to: "did:zu:city1" });
    const r3 = afterRemove.routes as { customProviders: unknown[]; ai: { main: { provider: string } } };
    expect(r3.customProviders).toHaveLength(0);
    expect(r3.ai.main.provider).toBe("deepseek");
  });

  test("rejects invalid custom provider inputs with bad error", async () => {
    const hub = new CityServiceHub({ root: makeTempDir(), city: "did:zu:city1", env: {} });
    const svc = configProvider({ hub, is: () => true });
    await expect(
      svc.call(
        "save-custom",
        { id: "x", label: "Bad", baseUrl: "ftp://invalid", models: ["m"] },
        { asker: "did:zu:c", to: "did:zu:city1" },
      ),
    ).rejects.toBeInstanceOf(SvcFailure);
  });

  test("persists dedicated writing route, clamps profile policies to ceilings, and translates Anthropic tool calls", async () => {
    const root = makeTempDir();
    let capturedAnthropicBody: Record<string, unknown> | undefined;
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("anthropic.com/v1/models")) {
        return new Response(JSON.stringify({ data: [{ id: "claude-opus-4-6" }] }), { status: 200 });
      }
      if (url.includes("anthropic.com/v1/messages")) {
        capturedAnthropicBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            model: "claude-opus-4-6",
            stop_reason: "tool_use",
            usage: { input_tokens: 120, output_tokens: 80 },
            content: [
              { type: "text", text: "Drafting article." },
              {
                type: "tool_use",
                id: "toolu_1",
                name: "deliver_draft",
                input: {
                  kind: "post_article",
                  title: "Rest & Cognition",
                  summary: "Recap",
                  body: { title: "Rest & Cognition", blocks: [] },
                },
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 200 });
    };

    const hub = new CityServiceHub({
      root,
      city: "did:zu:city1",
      env: { DEEPSEEK_API_KEY: "ds-key", ANTHROPIC_API_KEY: "ant-key" },
      fetcher: fakeFetch,
    });
    const svc = configProvider({ hub, is: () => true });

    const updated = await svc.call(
      "set-routes",
      {
        aiMain: { provider: "deepseek", model: "deepseek-chat" },
        aiWriting: { provider: "anthropic", model: "claude-opus-4-6" },
        profiles: {
          writing: {
            who: "curator",
            think: true,
            capabilities: ["records", "blobs", "vision"],
            plugins: ["events", "archive", "who", "spaces"],
          },
        },
      },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );

    const resolved = updated.resolved as Record<string, Array<{ provider: string; model: string }>>;
    expect(resolved.aiMain?.[0]).toEqual({ provider: "deepseek", model: "deepseek-chat" });
    expect(resolved.aiWriting?.[0]).toEqual({ provider: "anthropic", model: "claude-opus-4-6" });

    const writingProfile = hub.capabilityProfile("writing");
    expect(writingProfile.who).toBe("curator");
    expect(writingProfile.think).toBe(true);
    expect(writingProfile.capabilities).toEqual(["records", "blobs", "vision"]);
    expect(writingProfile.plugins).toEqual(["events", "archive", "who"]);

    const narrowed = narrowAiCapabilityUses(writingProfile, ["records", "blobs", "art", "sandbox"], ["events", "who", "embassy"]);
    expect(narrowed.capabilities).toEqual(["records", "blobs"]);
    expect(narrowed.plugins).toEqual(["events", "who"]);

    const chatRes = await hub.chat({
      slot: "writing",
      maxTokens: 16_384,
      think: true,
      timeoutMs: 180_000,
      tools: [
        {
          type: "function",
          function: {
            name: "deliver_draft",
            description: "Deliver structured draft",
            parameters: { type: "object", properties: { kind: { type: "string" } } },
          },
        },
      ],
      messages: [
        { role: "system", content: "You are an editor." },
        { role: "user", content: "Polish this talk." },
      ],
    });
    expect(chatRes.provider).toBe("Anthropic");
    expect(chatRes.model).toBe("claude-opus-4-6");
    expect(chatRes.calls).toHaveLength(1);
    expect(Array.isArray(capturedAnthropicBody?.tools)).toBe(true);
  });

  test("assistant profile policy narrows uses and pins its own model slot", async () => {
    const root = makeTempDir();
    let seenModel = "";
    const fetcher: typeof fetch = async (_input, init) => {
      const body = init?.body ? (JSON.parse(String(init.body)) as { model?: string }) : {};
      seenModel = body.model ?? "";
      return new Response(JSON.stringify({ model: body.model, choices: [{ message: { content: "ok" } }], usage: { total_tokens: 3 } }), {
        status: 200,
      });
    };
    const hub = new CityServiceHub({
      root,
      city: "did:zu:city1",
      env: { DEEPSEEK_API_KEY: "ds-key" },
      fetcher,
    });
    const svc = configProvider({ hub, is: () => true });
    await svc.call(
      "set-routes",
      {
        aiMain: { provider: "deepseek", model: "deepseek-chat" },
        aiAssistant: { provider: "deepseek", model: "deepseek-reasoner" },
        profiles: {
          assistant: {
            who: "resident",
            think: false,
            capabilities: ["records"],
            plugins: ["events", "not-a-plugin"],
          },
        },
      },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );
    const assistant = hub.capabilityProfile("assistant");
    expect(assistant.slot).toBe("assistant");
    expect(assistant.capabilities).toEqual(["records"]);
    expect(assistant.plugins).toEqual(["events"]);
    expect(hub.aiChain("assistant")[0]).toEqual({ provider: "deepseek", model: "deepseek-reasoner" });
    await hub.chat({ slot: "assistant", maxTokens: 32, messages: [{ role: "user", content: "hi" }] });
    expect(seenModel).toBe("deepseek-reasoner");

    expect(hub.capabilityProfile("curation").capabilities).toContain("web");
    expect(hub.capabilityProfile("operations").capabilities).toEqual(["records", "blobs"]);
    await svc.call(
      "set-routes",
      {
        profiles: {
          operations: {
            capabilities: ["records", "blobs", "web"],
          },
        },
      },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );
    expect(hub.capabilityProfile("operations").capabilities).toEqual(["records", "blobs", "web"]);

    await svc.call(
      "set-routes",
      {
        profiles: {
          assistant: {
            plugins: [...AI_QUERYABLE_PLUGINS],
          },
        },
      },
      { asker: "did:zu:coord", to: "did:zu:city1" },
    );
    expect(hub.routes().profiles?.assistant?.plugins).toBeUndefined();
    expect(hub.capabilityProfile("assistant").plugins).toEqual(AI_QUERYABLE_PLUGINS);
  });
});
