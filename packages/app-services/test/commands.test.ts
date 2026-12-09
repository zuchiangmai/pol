import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import type { Source } from "@pol/device";
import { profiles } from "@pol/profiles";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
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
    expect(badUrl.error.nextStep).toBeTruthy();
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
