// 「服务」 in the shipped device profile, booted through the loader with the
// device's module table: it hands 设置's 服务 section an api. Choosing a source
// and importing a .env go to the kernel; each source is a card with the API
// keys it may use, and a key no source may use yet is listed on its own.

import type { ServicesApi } from "@pol/app-kit/views/services";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules, type Source } from "@pol/device";
import { afterEach, beforeEach, expect, test } from "vitest";

let app: App;

// No host in this test: the host row is off.
const offline: Layer = { source: "test", patches: [{ op: "disabled", id: "host", disabled: true }] };

beforeEach(async () => {
  app = await boot(profiles.device, [offline], { modules: { ...deviceModules, "@pol/app-services": () => import("../src/index.ts") } });
});

afterEach(async () => {
  await app.dispose();
});

function api(): ServicesApi {
  const shown = app.ctx
    .get("slots")
    ?.shown()
    .find((s) => s.view === "services.section");
  expect(shown?.plugin).toBe("app-services");
  return shown?.api as ServicesApi;
}

function source(id: string, kind: Source["kind"]): Source {
  return { id, kind, label: id, bridge: { name: "llm", spec: undefined as never, description: undefined, call: async () => ({}) } };
}

test("each service shows who provides it, and a choice goes to the kernel", async () => {
  const services = app.ctx.get("services");
  await app.ctx.plugin({
    name: "offers",
    inject: ["services"],
    apply(ctx) {
      ctx.services.offer("llm", source("city", "city"));
      ctx.services.offer("llm", source("ollama", "local"));
    },
  });
  await services?.settled();
  let heard = 0;
  api().watch(() => void heard++);
  expect(api().list()[0]).toMatchObject({ name: "llm", active: "city" });
  api().choose("llm", "ollama");
  await services?.settled();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(api().list()[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(heard).toBeGreaterThan(0);
  expect(
    api()
      .cards()
      .map((c) => [c.source.id, c.services]),
  ).toEqual([
    ["city", ["llm"]],
    ["ollama", ["llm"]],
  ]);
});

test("a key is on the card of the source that may use it; one no source uses yet is listed on its own; a secret is never read back", async () => {
  const services = app.ctx.get("services");
  const env = app.ctx.get("env");
  await app.ctx.plugin({
    name: "offers",
    inject: ["services"],
    apply(ctx) {
      ctx.services.offer("llm", source("deepseek", "app"));
    },
  });
  await services?.settled();
  env?.set("DEEPSEEK_API_KEY", "sk-secret", { secret: true, hosts: ["api.deepseek.com"] });
  env?.grant("deepseek", ["DEEPSEEK_API_KEY"]);
  expect(api().importEnv("GITHUB_TOKEN=ghp_x\nMODEL=llama3.2")).toBe(2);
  const card = api()
    .cards()
    .find((c) => c.source.id === "deepseek");
  expect(card?.keys).toEqual([{ name: "DEEPSEEK_API_KEY", secret: true, value: undefined, set: true, hosts: ["api.deepseek.com"] }]);
  expect(
    api()
      .loose()
      .map((k) => [k.name, k.secret, k.set]),
  ).toEqual([
    ["GITHUB_TOKEN", true, true],
    ["MODEL", true, true],
  ]);
  api().setKey("DEEPSEEK_API_KEY", "sk-new");
  expect(env?.list().find((v) => v.name === "DEEPSEEK_API_KEY")?.hosts).toEqual(["api.deepseek.com"]);
  expect(JSON.stringify(api().cards())).not.toContain("sk-new");
});
