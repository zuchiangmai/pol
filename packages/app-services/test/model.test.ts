import { unwrapOutcome } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { identityOf, openKeyringKv, type Source } from "@pol/device";
import { profiles } from "@pol/profiles";
import { randomSecretKey } from "@pol/zu";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ServicesModel } from "../src/model.ts";

let app: App;

const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

const offline: Layer = {
  source: "test",
  patches: [
    { op: "disabled", id: "host", disabled: true },
    { op: "insert", row: { id: "offline", name: "test-offline" } },
  ],
};

const fetched = vi.fn<typeof fetch>(() => Promise.reject(new TypeError("Failed to fetch")));

beforeEach(async () => {
  vi.stubGlobal("fetch", fetched);
  app = await boot(profiles.device, [offline], {
    modules: { ...deviceModules, "test-offline": async () => OFFLINE, "@pol/app-services": () => import("../src/index.ts") },
  });
  app.ctx.on("registration/ask", async () => "there" as const);
  app.ctx.get("keys")?.load(identityOf("did:zu:owner", randomSecretKey()));
});

afterEach(async () => {
  await app.dispose();
  vi.unstubAllGlobals();
  fetched.mockClear();
});

function model(): ServicesModel {
  const provided = app.ctx.get("model.services");
  if (!provided) throw new Error("no model.services");
  return provided;
}

const table = () => model().sources.services.getSnapshot();

function source(id: string, kind: Source["kind"]): Source {
  return { id, kind, label: id, bridge: { name: "llm", spec: undefined as never, description: undefined, call: async () => ({}) } };
}

const offers = (...from: Source[]) => ({
  name: "offers",
  inject: ["services"],
  apply(ctx: Context) {
    for (const s of from) ctx.services.offer("llm", s);
  },
});

test("AI usage reads the authenticated city account without forwarding a target or calling a personal source", async () => {
  const calls: string[] = [];
  const services = app.ctx.get("services");
  await app.ctx.use({
    name: "usage",
    inject: ["services"],
    apply(ctx: Context) {
      for (const id of ["city", "app"] as const) {
        ctx.services.offer("quota", {
          id,
          kind: id,
          label: id,
          bridge: {
            ...source(id, id).bridge,
            name: "quota",
            async call(name, input) {
              calls.push([id, name, ...Object.keys(input)].join(" "));
              return {
                now: 4,
                month: 1,
                renews: 6,
                monthSpent: 0,
                balance: { spent: 0, held: 0, pending: 0, available: 42 },
                groups: [],
                entries: [],
              };
            },
          },
        });
      }
    },
  });
  await services?.settled();
  const api = model().commands;
  expect(await api.aiUsage.run({ group: "task" })).toMatchObject({
    ok: true,
    data: { offered: true, usage: { balance: { available: 42 } } },
  });
  expect(calls).toEqual(["city ai-usage group"]);
  await unwrapOutcome(api.choose.run({ service: "quota", source: "app" }));
  await services?.settled();
  expect((await api.aiUsage.run({})).ok).toBe(false);
  expect(calls).toHaveLength(1);
});

test("each service shows who provides it, and a choice goes to the kernel", async () => {
  const services = app.ctx.get("services");
  await app.ctx.use(offers(source("city", "city"), source("ollama", "local")));
  await services?.settled();
  let heard = 0;
  const off = model().sources.services.subscribe(() => void heard++);
  expect(table().rows[0]).toMatchObject({ name: "llm", active: "city" });

  await unwrapOutcome(model().commands.choose.run({ service: "llm", source: "ollama" }));
  expect(services?.list()[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(table().rows[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(heard).toBeGreaterThan(0);
  expect(table().cards.map((c) => [c.source.id, c.services])).toEqual([
    ["city", ["llm"]],
    ["ollama", ["llm"]],
  ]);
  await unwrapOutcome(model().commands.choose.run({ service: "llm" }));
  expect(table().rows[0]).toMatchObject({ chosen: undefined, active: "city" });
  off();
});

test("a service that comes once the section is up is read when it is provided, with nothing asked of the section", async () => {
  expect(table().rows).toEqual([]);
  let heard = 0;
  const off = model().sources.services.subscribe(() => void heard++);
  await app.ctx.use(offers(source("city", "city")));
  await vi.waitFor(() => expect(table().rows[0]).toMatchObject({ name: "llm", active: "city" }));
  expect(heard).toBeGreaterThan(0);
  off();
});

test("a key is on the card of the source that may use it; one no source uses yet is listed on its own; a secret is never read back", async () => {
  const services = app.ctx.get("services");
  const env = app.ctx.get("env");
  await app.ctx.use(offers(source("deepseek", "app")));
  await services?.settled();
  env?.set("DEEPSEEK_API_KEY", "sk-secret", { secret: true, hosts: ["api.deepseek.com"] });
  env?.grant("deepseek", ["DEEPSEEK_API_KEY"]);
  expect((await unwrapOutcome(model().commands.importEnv.run({ text: "GITHUB_TOKEN=ghp_x\nMODEL=llama3.2" }))).imported).toBe(2);
  const card = table().cards.find((c) => c.source.id === "deepseek");
  expect(card?.keys).toEqual([{ name: "DEEPSEEK_API_KEY", secret: true, value: undefined, set: true, hosts: ["api.deepseek.com"] }]);
  expect(table().loose.map((k) => [k.name, k.secret, k.set])).toEqual([
    ["GITHUB_TOKEN", true, true],
    ["MODEL", true, true],
  ]);
  await unwrapOutcome(model().commands.setKey.run({ name: "DEEPSEEK_API_KEY", value: "sk-new" }));
  expect(env?.list().find((v) => v.name === "DEEPSEEK_API_KEY")?.hosts).toEqual(["api.deepseek.com"]);
  expect(JSON.stringify(table())).not.toContain("sk-new");
  expect(JSON.stringify(table())).not.toContain("ghp_x");

  await unwrapOutcome(model().commands.deleteKey.run({ name: "GITHUB_TOKEN" }));
  expect(table().loose.map((k) => k.name)).toEqual(["MODEL"]);
  await unwrapOutcome(model().commands.deleteKey.run({ name: "DEEPSEEK_API_KEY" }));
  expect(table().cards.find((c) => c.source.id === "deepseek")?.keys).toEqual([]);
});

test("between two changes the table is the same; a change keeps the parts it did not touch", async () => {
  const services = app.ctx.get("services");
  await app.ctx.use(offers(source("city", "city")));
  await services?.settled();
  app.ctx.get("env")?.set("OLLAMA_MODEL", "llama3.2", { secret: false });
  const off = model().sources.services.subscribe(() => {});
  const before = table();
  expect(before.loose).toMatchObject([{ name: "OLLAMA_MODEL", value: "llama3.2" }]);
  model().sources.services.subscribe(() => {})();
  expect(table()).toBe(before);
  await unwrapOutcome(model().commands.setKey.run({ name: "OLLAMA_MODEL", value: "qwen3" }));
  const after = table();
  expect(after).not.toBe(before);
  expect(after.rows).toBe(before.rows);
  expect(after.cards).toBe(before.cards);
  expect(after.loose).toMatchObject([{ name: "OLLAMA_MODEL", value: "qwen3" }]);
  off();
});

test("with no way to the city's host the table is read and written on this device, and nothing goes out", async () => {
  await app.ctx.use(offers(source("ollama", "local")));
  await app.ctx.get("services")?.settled();
  expect(table().rows[0]).toMatchObject({ name: "llm", active: "ollama" });
  await unwrapOutcome(model().commands.choose.run({ service: "llm" }));
  expect((await unwrapOutcome(model().commands.importEnv.run({ text: "OLLAMA_MODEL=llama3.2" }))).imported).toBe(1);
  await unwrapOutcome(model().commands.setKey.run({ name: "OLLAMA_MODEL", value: "qwen3" }));
  expect(table().loose).toEqual([{ name: "OLLAMA_MODEL", secret: true, value: undefined, set: true, hosts: [] }]);
  await unwrapOutcome(model().commands.deleteKey.run({ name: "OLLAMA_MODEL" }));
  expect(table().loose).toEqual([]);
  expect(fetched).not.toHaveBeenCalled();
});

test("unloading the plugin takes its model away", async () => {
  expect(app.ctx.get("model.services")).toBeDefined();
  await app.loader.update("app-services", { disabled: true });
  await vi.waitFor(() => expect(app.ctx.get("model.services")).toBeUndefined());
  await app.loader.update("app-services", { disabled: false });
  await vi.waitFor(() => expect(app.ctx.get("model.services")).toBeDefined());
});

test("personal BYOK / Ollama AI source offers svc.ai offline with host-scoped key and overrides city default (Own > City)", async () => {
  const seen: { url: string; auth: string | null; body: string }[] = [];
  fetched.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    seen.push({
      url: String(input),
      auth: headers.get("authorization"),
      body: String(init?.body ?? ""),
    });
    return new Response(
      JSON.stringify({
        model: "qwen3:8b",
        choices: [{ message: { content: "local answer" }, finish_reason: "stop" }],
        usage: { total_tokens: 18 },
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  });

  await app.ctx.use({
    name: "city-ai-stub",
    inject: ["services"],
    apply(ctx: Context) {
      ctx.services.offer("ai", {
        id: "city",
        kind: "city",
        label: "city-host",
        bridge: { name: "ai", spec: undefined as never, description: undefined, call: async () => ({ text: "city" }) },
      });
    },
  });
  await app.ctx.get("services")?.settled();
  expect(table().rows.find((r) => r.name === "ai")?.active).toBe("city");

  await unwrapOutcome(
    model().commands.configurePersonalAi.run({
      label: "本机 Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:8b",
      key: "sk-local-only",
      activate: true,
    }),
  );

  expect(table().personalAi).toEqual({
    label: "本机 Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen3:8b",
    hasKey: true,
  });
  expect(table().rows.find((r) => r.name === "ai")?.active).toBe("personal-ai");
  expect(JSON.stringify(table())).not.toContain("sk-local-only");

  const ai = app.ctx.get("svc.ai") as { call(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> };
  const out = await ai.call("chat", { messages: [{ role: "user", content: "hello" }] });
  expect(out).toMatchObject({ text: "local answer", model: "qwen3:8b", tokens: 18, cut: false });
  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toBe("http://127.0.0.1:11434/v1/chat/completions");
  expect(seen[0]?.auth).toBe("Bearer sk-local-only");

  await unwrapOutcome(model().commands.clearPersonalAi.run({}));
  expect(table().personalAi).toBeUndefined();
  expect(table().rows.find((r) => r.name === "ai")?.active).toBe("city");
});

test("personal OpenAI uses the same Luna tool and output settings as the city adapter", async () => {
  const bodies: Record<string, unknown>[] = [];
  fetched.mockImplementation(async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push(JSON.parse(String(init?.body)));
    return Response.json({ choices: [{ message: { content: "done" }, finish_reason: "stop" }], usage: { total_tokens: 42 } });
  });
  await unwrapOutcome(
    model().commands.configurePersonalAi.run({
      label: "OpenAI",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-6-luna",
      activate: true,
    }),
  );
  const ai = app.ctx.get("svc.ai") as { call(name: string, input: Record<string, unknown>): Promise<Record<string, unknown>> };
  await ai.call("chat", {
    messages: [{ role: "user", content: "Read" }],
    max: 640,
    tools: [{ type: "function", function: { name: "inspect" } }],
  });
  expect(bodies).toMatchObject([{ max_completion_tokens: 640, reasoning_effort: "none" }]);
  expect(bodies[0]?.max_tokens).toBeUndefined();
});

test("saving a personal AI key without opting in does not replace the city source", async () => {
  await app.ctx.use({
    name: "city-ai-stub",
    inject: ["services"],
    apply(ctx: Context) {
      ctx.services.offer("ai", {
        id: "city",
        kind: "city",
        label: "city-host",
        bridge: { name: "ai", spec: undefined as never, description: undefined, call: async () => ({ text: "city" }) },
      });
    },
  });
  await app.ctx.get("services")?.settled();
  await unwrapOutcome(
    model().commands.configurePersonalAi.run({
      label: "本机 Ollama",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen3:8b",
      activate: false,
    }),
  );
  expect(table().personalAi?.model).toBe("qwen3:8b");
  expect(table().rows.find((r) => r.name === "ai")).toMatchObject({ chosen: undefined, active: "city" });
});

test("the device restores the active account on a delayed web unlock and after reloading Services", async () => {
  const kv = openKeyringKv("memory");
  app.ctx.on("keys/keyring", () => kv);
  const owner = identityOf("did:zu:first", randomSecretKey());
  const other = identityOf("did:zu:second", randomSecretKey());
  const keys = app.ctx.get("keys");
  if (!keys) throw new Error("Missing keys");
  keys.load(owner);
  await unwrapOutcome(
    model().commands.configurePersonalAi.run({
      label: "Local",
      baseUrl: "https://example.invalid/v1",
      model: "first-model",
      activate: true,
    }),
  );
  const old = app.ctx.get("svc.ai");
  if (!old) throw new Error("Missing provider");
  keys.load(other);
  expect(table().personalAi).toBeUndefined();
  await expect(old.call("state", {})).rejects.toThrow("Account changed.");
  await unwrapOutcome(model().commands.choose.run({ service: "other", source: "second" }));
  keys.load(owner);
  await vi.waitFor(() => expect(table().personalAi?.model).toBe("first-model"));
  expect(table().rows.some((row) => row.name === "other")).toBe(false);
  keys.unload();
  expect(table().personalAi).toBeUndefined();
  await app.loader.update("app-services", { disabled: true });
  await vi.waitFor(() => expect(app.ctx.get("model.services")).toBeUndefined());
  keys.load(owner);
  await app.loader.update("app-services", { disabled: false });
  await vi.waitFor(() => expect(app.ctx.get("model.services")?.sources.services.getSnapshot().personalAi?.model).toBe("first-model"));
  expect(app.ctx.get("svc.ai")).toBeDefined();
  await unwrapOutcome(
    model().commands.configurePersonalAi.run({
      label: "Local",
      baseUrl: "https://example.invalid/v1",
      model: "first-model",
      activate: false,
    }),
  );
  expect(table().rows.find((r) => r.name === "ai")?.chosen).toBeUndefined();
  expect(JSON.stringify(fetched.mock.calls)).not.toMatch(/first-model|example\.invalid/);
});

test("surfaces service directory discovery and auth status when host directory updates arrive", async () => {
  const services = app.ctx.get("services");
  expect(table().directory).toMatchObject({
    phase: "discovering",
    authState: "authenticating",
    did: "did:zu:owner",
  });
  services?.updateDirectory({
    phase: "ready",
    directoryMode: "authenticated",
    authState: "authenticated",
    did: "did:zu:owner",
    city: "did:zu:city",
    services: ["ai", "x"],
  });
  await services?.settled();
  expect(table().directory).toMatchObject({
    phase: "ready",
    directoryMode: "authenticated",
    authState: "authenticated",
    did: "did:zu:owner",
    city: "did:zu:city",
    services: ["ai", "x"],
    updatedAt: expect.any(Number),
  });
  expect(model().sources.directory?.getSnapshot().phase).toBe("ready");
  expect(await unwrapOutcome(model().commands.status.run({}))).toMatchObject({
    directory: {
      phase: "ready",
      authState: "authenticated",
      services: ["ai", "x"],
    },
  });
});
