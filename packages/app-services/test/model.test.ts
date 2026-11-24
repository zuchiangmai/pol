// 「服务」's model in the shipped device profile, booted through the loader
// with the device's module table: the plugin provides `model.services`, its
// table a source over the kernel's service table and variable store. Choosing
// a source and importing a .env go to the kernel; each source is a card with
// the API keys it may use, and a key no source may use yet is listed on its
// own. All of it is on this device: with no way to the city's host it reads
// and writes the same. Unloaded, the model is gone.

import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import type { Source } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ServicesModel } from "../src/model.ts";

let app: App;

/** The way out to the city's host goes nowhere, as in a browser with no network. */
const OFFLINE = {
  name: "offline",
  apply(ctx: Context) {
    ctx.on("link/fetch", () => Promise.reject(new TypeError("Failed to fetch")));
  },
};

// No host in this test: the host row is off, and the way to the city's host fails.
const offline: Layer = {
  source: "test",
  patches: [
    { op: "disabled", id: "host", disabled: true },
    { op: "insert", row: { id: "offline", name: "test-offline" } },
  ],
};

const fetched = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));

beforeEach(async () => {
  vi.stubGlobal("fetch", fetched);
  app = await boot(profiles.device, [offline], {
    modules: { ...deviceModules, "test-offline": async () => OFFLINE, "@pol/app-services": () => import("../src/index.ts") },
  });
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

/** A plugin that offers `llm` from each of these sources, for as long as it stays loaded. */
const offers = (...from: Source[]) => ({
  name: "offers",
  inject: ["services"],
  apply(ctx: Context) {
    for (const s of from) ctx.services.offer("llm", s);
  },
});

test("each service shows who provides it, and a choice goes to the kernel", async () => {
  const services = app.ctx.get("services");
  await app.ctx.plugin(offers(source("city", "city"), source("ollama", "local")));
  await services?.settled();
  let heard = 0;
  const off = model().sources.services.subscribe(() => void heard++);
  expect(table().rows[0]).toMatchObject({ name: "llm", active: "city" });

  await model().choose("llm", "ollama");
  expect(services?.list()[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(table().rows[0]).toMatchObject({ chosen: "ollama", active: "ollama" });
  expect(heard).toBeGreaterThan(0);
  expect(table().cards.map((c) => [c.source.id, c.services])).toEqual([
    ["city", ["llm"]],
    ["ollama", ["llm"]],
  ]);
  // Back to the default: the city's.
  await model().choose("llm", undefined);
  expect(table().rows[0]).toMatchObject({ chosen: undefined, active: "city" });
  off();
});

test("a service that comes once the section is up is read when it is provided, with nothing asked of the section", async () => {
  expect(table().rows).toEqual([]);
  let heard = 0;
  const off = model().sources.services.subscribe(() => void heard++);
  await app.ctx.plugin(offers(source("city", "city")));
  await vi.waitFor(() => expect(table().rows[0]).toMatchObject({ name: "llm", active: "city" }));
  expect(heard).toBeGreaterThan(0);
  off();
});

test("a key is on the card of the source that may use it; one no source uses yet is listed on its own; a secret is never read back", async () => {
  const services = app.ctx.get("services");
  const env = app.ctx.get("env");
  await app.ctx.plugin(offers(source("deepseek", "app")));
  await services?.settled();
  env?.set("DEEPSEEK_API_KEY", "sk-secret", { secret: true, hosts: ["api.deepseek.com"] });
  env?.grant("deepseek", ["DEEPSEEK_API_KEY"]);
  expect(await model().importEnv("GITHUB_TOKEN=ghp_x\nMODEL=llama3.2")).toBe(2);
  const card = table().cards.find((c) => c.source.id === "deepseek");
  expect(card?.keys).toEqual([{ name: "DEEPSEEK_API_KEY", secret: true, value: undefined, set: true, hosts: ["api.deepseek.com"] }]);
  expect(table().loose.map((k) => [k.name, k.secret, k.set])).toEqual([
    ["GITHUB_TOKEN", true, true],
    ["MODEL", true, true],
  ]);
  await model().setKey("DEEPSEEK_API_KEY", "sk-new");
  expect(env?.list().find((v) => v.name === "DEEPSEEK_API_KEY")?.hosts).toEqual(["api.deepseek.com"]);
  expect(JSON.stringify(table())).not.toContain("sk-new");
  expect(JSON.stringify(table())).not.toContain("ghp_x");

  // Deleting a key removes it from both the device store and the snapshot.
  await model().deleteKey("GITHUB_TOKEN");
  expect(table().loose.map((k) => k.name)).toEqual(["MODEL"]);
  await model().deleteKey("DEEPSEEK_API_KEY");
  expect(table().cards.find((c) => c.source.id === "deepseek")?.keys).toEqual([]);
});

test("between two changes the table is the same; a change keeps the parts it did not touch", async () => {
  const services = app.ctx.get("services");
  await app.ctx.plugin(offers(source("city", "city")));
  await services?.settled();
  // A model's name is no secret: its value is shown.
  app.ctx.get("env")?.set("OLLAMA_MODEL", "llama3.2", { secret: false });
  const off = model().sources.services.subscribe(() => {});
  const before = table();
  expect(before.loose).toMatchObject([{ name: "OLLAMA_MODEL", value: "llama3.2" }]);
  // Read again as another component starts listening, with nothing changed: the same table.
  model().sources.services.subscribe(() => {})();
  expect(table()).toBe(before);
  await model().setKey("OLLAMA_MODEL", "qwen3");
  const after = table();
  expect(after).not.toBe(before);
  expect(after.rows).toBe(before.rows);
  expect(after.cards).toBe(before.cards);
  expect(after.loose).toMatchObject([{ name: "OLLAMA_MODEL", value: "qwen3" }]);
  off();
});

test("with no way to the city's host the table is read and written on this device, and nothing goes out", async () => {
  await app.ctx.plugin(offers(source("ollama", "local")));
  await app.ctx.get("services")?.settled();
  expect(table().rows[0]).toMatchObject({ name: "llm", active: "ollama" });
  await model().choose("llm", undefined);
  expect(await model().importEnv("OLLAMA_MODEL=llama3.2")).toBe(1);
  await model().setKey("OLLAMA_MODEL", "qwen3");
  expect(table().loose).toEqual([{ name: "OLLAMA_MODEL", secret: true, value: undefined, set: true, hosts: [] }]);
  await model().deleteKey("OLLAMA_MODEL");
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
