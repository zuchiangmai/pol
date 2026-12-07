import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import type { AppStatus } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import * as workshop from "../src/index.ts";
import type { WorkshopModel } from "../src/model.ts";
import * as data from "./screens/data.ts";

const CITY = data.CITY;
const contexts: Context[] = [];

afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

async function setup() {
  const ctx = new Context();
  contexts.push(ctx);
  await ctx.use(KeyService);
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.use(ProjectionService);

  const installedApps = new Map<string, AppStatus>();
  const shippedListings: readonly Listing[] = [data.NOTES];

  ctx.provide("apps");
  ctx.set("apps", {
    list: () => [...installedApps.values()],
    shipped: () => [],
    catalog: () => ({ listings: shippedListings, defaults: new Set<string>(), catalogued: new Set<string>(), optional: new Map() }),
    retire: () => {},
    follow: async () => {},
    applyDefaults: async () => {},
    installed: (id: string) => installedApps.get(id),
    install: async (l: Listing, city: string, grants: Readonly<Record<string, unknown>>, byDefault = false) => {
      installedApps.set(l.id, {
        id: l.id,
        name: l.name,
        title: l.title,
        version: l.version,
        publisher: l.publisher,
        city,
        icon: l.icon,
        color: l.color,
        byDefault,
        enabled: true,
        grants,
        services: l.services,
        code: l.code,
        error: undefined,
        waiting: undefined,
        client: false,
        listing: l.cid,
      });
      ctx.emit("apps/changed");
    },
    uninstall: async (id: string) => {
      installedApps.delete(id);
      ctx.emit("apps/changed");
    },
    setEnabled: async (id: string, on: boolean) => {
      const prev = installedApps.get(id);
      if (prev) installedApps.set(id, { ...prev, enabled: on });
      ctx.emit("apps/changed");
    },
    update: async () => {},
  } as never);

  ctx.provide("services");
  ctx.set("services", {
    list: () => [{ name: "ai", active: { version: "1" } }],
  } as never);

  await ctx.use(workshop, { city: CITY, label: "ZuChiangMai" });
  const model = ctx.get("model.workshop") as WorkshopModel;
  await model.open();
  return { ctx, model, installedApps };
}

test("workshop commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  const { model } = await setup();
  expect(checkCommandSchemas("workshop", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("workshop", model.commands)).toEqual([]);
});

test("workshop commands support list, search, short-name install/disable/enable/remove, and structured not_found errors", async () => {
  const { model } = await setup();

  const listed = await model.commands.list.run({ search: "notes" });
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.apps.map((a) => a.name)).toEqual(["notes"]);
    expect(listed.data.apps[0]?.installed).toBe(false);
  }

  const inst = await model.commands.install.run({ app: "notes" });
  expect(inst).toEqual({ ok: true, data: { id: data.NOTES.id, name: "notes", installed: true } });

  const dev = await model.commands.installed.run({});
  expect(dev.ok).toBe(true);
  if (dev.ok) {
    expect(dev.data.apps.map((a) => ({ name: a.name, enabled: a.enabled }))).toEqual([{ name: "notes", enabled: true }]);
    expect(dev.data.services).toEqual(["ai"]);
  }

  const disabled = await model.commands.disable.run({ app: "notes" });
  expect(disabled).toEqual({ ok: true, data: { id: data.NOTES.id, enabled: false } });

  const enabledOnly = await model.commands.installed.run({ enabledOnly: true });
  expect(enabledOnly.ok).toBe(true);
  if (enabledOnly.ok) expect(enabledOnly.data.apps).toEqual([]);

  const enabled = await model.commands.enable.run({ app: "notes" });
  expect(enabled).toEqual({ ok: true, data: { id: data.NOTES.id, enabled: true } });

  const missingInstall = await model.commands.install.run({ app: "does-not-exist" });
  expect(missingInstall.ok).toBe(false);
  if (!missingInstall.ok) {
    expect(missingInstall.error.code).toBe("not_found");
    expect(missingInstall.error.nextStep).toBeTruthy();
  }

  expect(model.commands.remove.confirm).toBe(true);
  expect(model.commands.setDown.confirm).toBe(true);
  const removed = await model.commands.remove.run({ app: "notes" });
  expect(removed).toEqual({ ok: true, data: { id: data.NOTES.id, removed: true } });

  const afterRemove = await model.commands.installed.run({});
  expect(afterRemove.ok).toBe(true);
  if (afterRemove.ok) expect(afterRemove.data.apps).toEqual([]);
});
