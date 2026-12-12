import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import type { Source } from "@pol/device";
import { profiles } from "@pol/profiles";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { servicesCommands } from "../src/commands.ts";
import type { ServicesModel } from "../src/model.ts";

let app: App | undefined;

const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

const offlineLayer: Layer = {
  source: "test",
  patches: [
    { op: "disabled", id: "host", disabled: true },
    { op: "insert", row: { id: "offline", name: "test-offline" } },
  ],
};

function stubSource(id: string, kind: Source["kind"]): Source {
  return { id, kind, label: id, bridge: { name: "llm", spec: undefined as never, description: undefined, call: async () => ({}) } };
}

afterEach(async () => {
  await app?.dispose();
  app = undefined;
  vi.unstubAllGlobals();
});

async function startModel(): Promise<ServicesModel> {
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
  app = await boot(profiles.device, [offlineLayer], {
    modules: { ...deviceModules, "test-offline": async () => OFFLINE, "@pol/app-services": () => import("../src/index.ts") },
  });
  const model = app.ctx.get("model.services");
  if (!model) throw new Error("missing model.services");
  return model;
}

test("services commands pass checkCommandSchemas and checkCommandsOffline", async () => {
  const model = await startModel();
  expect(checkCommandSchemas("services", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("services", model.commands)).toEqual([]);
  expect(await model.commands.aiUsage.run({})).toEqual({ ok: true, data: { offered: false } });
});

test("services commands list, choose, manage keys, and configure personal AI with structured errors", async () => {
  const model = await startModel();
  await app?.ctx.use({
    name: "offers",
    inject: ["services"],
    apply(ctx: Context) {
      ctx.services.offer("llm", stubSource("city", "city"));
      ctx.services.offer("llm", stubSource("ollama", "local"));
    },
  });
  await app?.ctx.get("services")?.settled();

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.data.rows.find((r) => r.name === "llm")?.active).toBe("city");

  const chosen = await model.commands.choose.run({ service: "llm", source: "ollama" });
  expect(chosen).toEqual({ ok: true, data: { service: "llm", source: "ollama" } });

  const filtered = await model.commands.list.run({ service: "llm" });
  expect(filtered.ok && filtered.data.rows[0]?.active).toBe("ollama");

  const imported = await model.commands.importEnv.run({ text: "FOO=bar\nBAZ=qux" });
  expect(imported).toEqual({ ok: true, data: { imported: 2 } });

  expect(await model.commands.setKey.run({ name: "FOO", value: "updated" })).toEqual({ ok: true, data: { name: "FOO", set: true } });
  expect(await model.commands.deleteKey.run({ name: "FOO" })).toEqual({ ok: true, data: { name: "FOO", deleted: true } });

  const badUrl = await model.commands.configurePersonalAi.run({ label: "Local", baseUrl: "not-a-url", model: "qwen3:8b" });
  expect(badUrl.ok).toBe(false);
  if (!badUrl.ok) {
    expect(badUrl.error.code).toBe("invalid");
    expect(badUrl.error.field).toBe("baseUrl");
    expect(badUrl.error.messageKey).toBe("Enter a valid http:// or https:// address.");
    expect(badUrl.error.nextStep).toBeTruthy();
  }
  for (const baseUrl of [
    "file:///tmp",
    "https://user@example.invalid",
    "https://example.invalid?key=example",
    "https://example.invalid#key",
  ]) {
    const invalid = await model.commands.configurePersonalAi.run({ label: "Local", baseUrl, model: "qwen3:8b" });
    expect(invalid).toMatchObject({ ok: false, error: { code: "invalid", field: "baseUrl" } });
  }

  const configured = await model.commands.configurePersonalAi.run({
    label: "Local Ollama",
    baseUrl: "http://127.0.0.1:11434/v1",
    model: "qwen3:8b",
  });
  expect(configured.ok).toBe(true);

  const status = await model.commands.status.run({});
  expect(status.ok && status.data.personalAi?.model).toBe("qwen3:8b");

  expect(await model.commands.clearPersonalAi.run({})).toEqual({ ok: true, data: { cleared: true } });
});

test("services commands declare ret schemas, enforce runtime ret validation, and paginate list and status", async () => {
  const model = await startModel();
  for (const spec of Object.values(model.commands)) {
    expect(spec.ret?.type).toBe("map");
  }

  await app?.ctx.use({
    name: "multi-offers",
    inject: ["services"],
    apply(ctx: Context) {
      ctx.services.offer("ai", stubSource("city-ai", "city"));
      ctx.services.offer("link", stubSource("city-link", "city"));
      ctx.services.offer("stt", stubSource("city-stt", "city"));
    },
  });
  await app?.ctx.get("services")?.settled();

  const all = await model.commands.list.run({});
  expect(all.ok).toBe(true);
  if (!all.ok) return;
  const names = all.data.rows.map((r) => r.name);
  expect(names.length).toBeGreaterThanOrEqual(3);

  const l1 = await model.commands.list.run({ limit: 2 });
  expect(l1.ok).toBe(true);
  if (!l1.ok) return;
  expect(l1.data.rows.map((r) => r.name)).toEqual(names.slice(0, 2));
  expect(l1.data.nextCursor).toBe(names[1]);

  const l2 = await model.commands.list.run({ limit: 2, cursor: l1.data.nextCursor ?? "" });
  expect(l2.ok).toBe(true);
  if (!l2.ok) return;
  expect(l2.data.rows.map((r) => r.name)).toEqual(names.slice(2, 4));

  const st1 = await model.commands.status.run({ limit: 2 });
  expect(st1.ok).toBe(true);
  if (!st1.ok) return;
  expect(st1.data.rows).toHaveLength(2);
  expect(st1.data.nextCursor).toBe("2");

  const st2 = await model.commands.status.run({ limit: 10, cursor: st1.data.nextCursor ?? "" });
  expect(st2.ok).toBe(true);
  if (!st2.ok) return;
  expect(st2.data.rows.map((r) => r.name)).toEqual(names.slice(2));
  expect(st2.data.nextCursor).toBeUndefined();

  const broken: ReturnType<typeof servicesCommands> = Reflect.apply(servicesCommands, undefined, [
    {
      snapshot: () => JSON.parse('{"rows":"not-array","cards":[],"loose":[]}'),
    },
  ]);
  const rejected = await broken.status.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
