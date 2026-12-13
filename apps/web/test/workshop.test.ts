import type { AppsService } from "@pol/apps";
import { boot, type ModuleTable, type Profile } from "@pol/boot";
import { WorkerSandbox } from "@pol/boot/sandbox";
import { workshopModules } from "@pol/bundle-device/modules";
import type { AppCommandBus } from "@pol/contract/app";
import { deviceModules } from "@pol/device";
import type { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

import { city, manifest, signListing } from "./workshop-fixture.ts";

const listing = await signListing(3);
const publisher = listing.publisher;

const profile: Profile = {
  name: "workshop-modules",
  kind: "device",
  layers: [
    {
      source: "test",
      patches: [
        { op: "insert", row: { id: "views", name: "@pol/views", config: { open: ["app.page"] } } },
        { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "" } } },
      ],
    },
  ],
};

let stop: (() => Promise<void>) | undefined;
afterEach(async () => {
  await stop?.();
  stop = undefined;
  vi.restoreAllMocks();
});

async function setup(modules: ModuleTable = {}) {
  const running = await boot(profile, [], {
    modules: {
      ...deviceModules,
      "@pol/apps": async () => (await import("@pol/apps")).AppsService,
      "@pol/views": async () => (await import("@pol/views")).ViewService,
      ...workshopModules(import.meta.glob("./workshop/*/*/index.ts")),
      ...modules,
    },
  });
  stop = running.dispose;
  await running.loader.await();
  return {
    ...running,
    apps: running.ctx.get("apps") as AppsService,
    bus: running.ctx.get("commandBus") as AppCommandBus,
  };
}

test("a reviewed browser module mounts under its exact installed identity and shares the live model across the view and command bus", async () => {
  const sandbox = vi.spyOn(WorkerSandbox, "evaluate");
  const { apps, bus, ctx, loader } = await setup();
  const row = `app-${listing.id}`;
  expect(await bus.listApps()).toEqual([]);
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)?.error).toBeUndefined();
  expect(sandbox).not.toHaveBeenCalled();
  expect(loader.store[row]?.options.intercept).toEqual(listing.grants);
  expect(loader.store[row]?.innerFiber?.name).toBe(`@app/${listing.id}/ledger`);
  expect(loader.store[row]?.innerFiber?.ctx.get("model.ledger", false)).toBeDefined();
  expect(ctx.get("model.ledger", false)).toBeUndefined();
  expect((await bus.listApps()).map(({ app }) => app)).toEqual(["ledger"]);
  expect((await bus.describeApp(`${publisher}/ledger`))?.commands.add).toMatchObject({ effect: "write", confirm: true });
  expect(await bus.invoke("ledger", "add", { amount: 1 })).toMatchObject({ ok: false, error: { code: "needs_approval" } });
  expect(await bus.invoke("ledger", "add", { amount: "1" }, { confirmed: true })).toMatchObject({ ok: false, error: { code: "invalid" } });
  expect(await bus.invoke(listing.id, "add", { amount: 2 }, { confirmed: true })).toEqual({ ok: true, data: { count: 2 } });
  expect(ctx.views.drawOne("app.page", "ledger")).toBe("Ledger total 2");
  await apps.setEnabled(listing.id, false);
  expect(ctx.views.drawOne("app.page", "ledger")).toBeUndefined();
  expect(await bus.invoke(listing.id, "add", { amount: 1 }, { confirmed: true })).toMatchObject({
    ok: false,
    error: { code: "forbidden" },
  });
  await apps.setEnabled(listing.id, true);
  expect(ctx.views.drawOne("app.page", "ledger")).toBe("Ledger total 0");
  const update = await signListing(3, "2.0.0", { slots: ["extra"] });
  expect(apps.holdUpdate(update)).toBeDefined();
  expect(await bus.describeApp("ledger")).toBeUndefined();
  expect(await bus.invoke("ledger", "add", { amount: 1 }, { confirmed: true })).toMatchObject({
    ok: false,
    error: { code: "needs_approval" },
  });
  await apps.update(listing.id);
  expect(ctx.views.drawOne("app.page", "ledger")).toBeUndefined();
  expect(sandbox).toHaveBeenCalledOnce();
  expect(loader.store[row]?.innerFiber?.ctx.get("model.ledger", false)).toBeDefined();
  expect(await bus.invoke("ledger", "source")).toEqual({ ok: true, data: "factory" });
  await apps.uninstall(listing.id);
  expect(loader.store[row]).toBeUndefined();
  expect(await bus.listApps()).toEqual([]);
});

test("same-name installs cannot select another publisher's module, UI, or commands", async () => {
  const second = await signListing(7);
  const { apps, bus, ctx } = await setup({
    [`@pol-market/${second.id}/${second.cid}`]: async () => ({
      ...manifest,
      inject: ["views"],
      apply(ctx: Context) {
        ctx.provide("model.ledger", {
          sources: {},
          commands: {
            source: { doc: "Read the source.", effect: "read", args: { type: "map" }, run: async () => ({ ok: true, data: "second" }) },
          },
        });
        ctx.views.register("app.page", () => "second");
      },
    }),
  });
  await apps.install(listing, city, {});
  await apps.install(second, city, {});
  expect((await bus.listApps()).map(({ app }) => app).sort()).toEqual([listing.id, second.id].sort());
  expect(await bus.invoke("ledger", "source")).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(await bus.invoke(second.id, "source")).toEqual({ ok: true, data: "second" });
  expect((await bus.describeApp(listing.id))?.commands.add).toBeDefined();
  expect(ctx.views.drawOne("app.page", "ledger", {}, second.id)).toBe("second");
  expect(ctx.views.drawOne("app.page", "ledger", {}, listing.id)).toBe("Ledger total 0");
  await apps.uninstall(second.id);
  expect((await bus.describeApp("ledger"))?.commands.add).toBeDefined();
  expect(ctx.views.drawOne("app.page", "ledger", {}, second.id)).toBeUndefined();
});

test("a stale listing cannot replace a different publisher's installed ID or borrow its module", async () => {
  const { apps, bus } = await setup();
  await apps.install(listing, city, listing.grants);
  const another = await signListing(6);
  await expect(apps.install({ ...another, id: listing.id, cid: listing.cid }, city, {})).rejects.toThrow(/identity/);
  expect(apps.installed(listing.id)?.publisher).toBe(publisher);
  expect((await bus.describeApp(listing.id))?.commands.add).toBeDefined();
});

test.each([
  { reason: "version", override: { version: "2.1.0" } },
  { reason: "name", override: { name: "other" } },
  { reason: "grants", override: { grants: { keys: { types: ["other/sign"] } } } },
  { reason: "services", override: { inject: { optional: ["svc.extra"] } } },
])("a browser module with mismatched $reason is not activated", async ({ override }) => {
  const apply = vi.fn();
  const { apps } = await setup({
    [`@pol-market/${listing.id}/${listing.cid}`]: async () => ({ ...manifest, ...override, apply }),
  });
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)?.error).toBeDefined();
  expect(apply).not.toHaveBeenCalled();
});

test("native modules can only provide their own model and domain, and only fill granted slots", async () => {
  const { apps, ctx } = await setup({
    [`@pol-market/${listing.id}/${listing.cid}`]: async () => ({
      ...manifest,
      inject: ["views"],
      apply(ctx: Context) {
        expect(() => ctx.provide("model.vault", { sources: {} })).toThrow(/model.ledger/);
        expect(() => ctx.provide("domain.events", { count: { getSnapshot: () => 0, subscribe: () => () => {} } })).toThrow(/domain.ledger/);
        expect(() => ctx.views.fill("events.extra", "test")).toThrow(/not granted/);
        expect(() => ctx.get("keys")).toThrow(/did not inject/);
        ctx.provide("model.ledger", { sources: {} });
      },
    }),
  });
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)?.error).toBeUndefined();
  expect(ctx.get("domain.events", false)).toBeUndefined();
  expect(ctx.get("model.vault", false)).toBeUndefined();
});

test.each([
  { id: "app-future", name: "@pol/app-future" },
  { id: "future", name: "@pol/future/device" },
])("new system rows like $name contribute commands without a second name list", async ({ id, name }) => {
  const { apps, bus, loader } = await setup({
    [name]: async () => ({
      name: "future",
      apply(ctx: Context) {
        ctx.provide("model.future", {
          sources: {},
          commands: {
            read: { doc: "Read this value.", effect: "read", args: { type: "map" }, run: async () => ({ ok: true, data: "future" }) },
          },
        });
      },
    }),
  });
  await loader.create({ id, name });
  await loader.await();
  expect(apps.isReservedAppName("future")).toBe(true);
  expect((await bus.listApps()).map(({ app }) => app)).toEqual(["future"]);
  expect(await bus.invoke("future", "read")).toEqual({ ok: true, data: "future" });
  await loader.update("apps", { disabled: true });
  await loader.await();
  expect(await bus.listApps()).toEqual([]);
  expect(await bus.invoke("future", "read")).toMatchObject({ ok: false, error: { code: "unavailable" } });
  await loader.remove(id);
  expect(await bus.describeApp("future")).toBeUndefined();
});

test("disposing an installed native plugin awaits its asynchronous effect cleanup", async () => {
  let done = false;
  const { apps } = await setup({
    [`@pol-market/${listing.id}/${listing.cid}`]: async () => ({
      ...manifest,
      apply(ctx: Context) {
        ctx.effect(() => async () => {
          await new Promise((resolve) => setTimeout(resolve, 20));
          done = true;
        });
      },
    }),
  });
  await apps.install(listing, city, listing.grants);
  await apps.uninstall(listing.id);
  expect(done).toBe(true);
});

test("uninstall cancels a queued write before it reaches the old model", async () => {
  const { apps, bus } = await setup();
  await apps.install(listing, city, listing.grants);
  const queued = bus.invoke("ledger", "add", { amount: 20 }, { confirmed: true, idempotencyKey: "queued" });
  await apps.uninstall(listing.id);
  expect(await queued).toMatchObject({ ok: false, error: { code: "unavailable" } });
  await apps.install(listing, city, listing.grants);
  expect(await bus.invoke("ledger", "add", { amount: 3 }, { confirmed: true, idempotencyKey: "queued" })).toEqual({
    ok: true,
    data: { count: 3 },
  });
});

async function installSlots(ctx: Context) {
  await ctx.use(await import("@pol/ui/renderer"));
  ctx.slots.register(
    {
      name: "root",
      inject: () => ({}),
      children: { main: { kind: "keyed", scope: "root" }, "desk.widget": { kind: "list", scope: "root" } },
    },
    ({ renderSlot }: import("@pol/ui").EntryProps<"root", object, "main" | "desk.widget">) =>
      renderSlot("main", { sub: "" }, { entryKey: listing.id }),
  );
}

test("the browser client glob resolves a separate Cordis row with the same observable as its CLI model", async () => {
  const clients = workshopModules(import.meta.glob("./workshop/*/*/client/index.ts"));
  const { apps, bus, ctx, loader } = await setup(clients);
  await installSlots(ctx);
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)?.error).toBeUndefined();
  const ui = loader.store[`app-${listing.id}-ui`]?.innerFiber;
  expect(ui?.name).toBe(`@app/${listing.id}/ledger/client`);
  expect(ui?.ctx.get("model.ledger")).toBe(apps.modelOf(listing.id));
  const page = ctx.slots.entriesOfSlot("main").find((entry) => entry.options.key === listing.id);
  if (!page?.inject) throw new Error("Missing Ledger page");
  const count = (page.inject().hooks as { count: { getSnapshot(): number } }).count;
  expect(count.getSnapshot()).toBe(0);
  await bus.invoke(listing.id, "add", { amount: 5 }, { confirmed: true });
  expect(count.getSnapshot()).toBe(5);
  await apps.uninstall(listing.id);
  expect(ctx.slots.entriesOfSlot("main")).toHaveLength(0);
});

test("paired clients mount with their own model and page key, even with identical short names", async () => {
  const second = await signListing(7, manifest.version, { slots: ["desk.widget"] });
  const firstPath = `@pol-market/${listing.id}/${listing.cid}`;
  const secondPath = `@pol-market/${second.id}/${second.cid}`;
  const client = (widget: boolean) => ({
    ...manifest,
    inject: ["slots", "model.ledger"],
    apply(ctx: Context & { readonly "model.ledger": { sources: { count: { getSnapshot(): number } } } }) {
      const model = ctx["model.ledger"];
      const value = () => model.sources.count.getSnapshot();
      const slot = ctx.slots;
      slot.inject("main", () => slot.register({ name: "main", key: "ledger" }, value));
      const card = () => slot.inject("desk.widget", () => slot.register({ name: "desk.widget", id: "ledger/count" }, value));
      if (widget) card();
      else expect(card).toThrow(/desk.widget/);
      expect(() => slot.register({ name: "main", key: "vault" }, value)).toThrow(/ledger/);
      expect(ctx.keys).toBeUndefined();
      expect(ctx.provide).toBeUndefined();
    },
  });
  const firstUI = vi.fn(async () => client(false));
  const { apps, bus, ctx, loader } = await setup({
    [`${firstPath}/client`]: firstUI,
    [secondPath]: async () => ({
      ...manifest,
      apply(ctx: Context) {
        ctx.provide("model.ledger", { sources: { count: { getSnapshot: () => 88, subscribe: () => () => {} } } });
      },
    }),
    [`${secondPath}/client`]: async () => client(true),
  });
  await installSlots(ctx);
  const pages = () => new Map(ctx.slots.entriesOfSlot("main").map((e) => [e.options.key, e.component as () => number]));
  const widgets = () => new Set(ctx.slots.entriesOfSlot("desk.widget").map((e) => e.options.id));
  await apps.install(listing, city, listing.grants);
  await apps.install(second, city, second.grants);
  expect(apps.installed(listing.id)?.error).toBeUndefined();
  expect(apps.installed(second.id)?.error).toBeUndefined();
  expect(firstUI).toHaveBeenCalled();
  expect(apps.installed(listing.id)).toMatchObject({ client: true, uiKey: listing.id });
  expect(pages().get(listing.id)?.()).toBe(0);
  expect(pages().get(second.id)?.()).toBe(88);
  expect(widgets()).toEqual(new Set([`${second.id}/count`]));
  expect(ctx.get("model.ledger", false)).toBeUndefined();
  expect(await bus.invoke(listing.id, "add", { amount: 5 }, { confirmed: true })).toMatchObject({ ok: true });
  expect(pages().get(listing.id)?.()).toBe(5);
  expect(pages().get(second.id)?.()).toBe(88);
  await apps.uninstall(second.id);
  expect(widgets().size).toBe(0);
  expect([...pages().keys()]).toEqual([listing.id]);
  await apps.setEnabled(listing.id, false);
  expect(pages().size).toBe(0);
  expect(loader.store[`app-${listing.id}-ui`]).toBeUndefined();
});

test("a client with a mismatched listing cannot activate or obtain additional slots", async () => {
  const apply = vi.fn();
  const { apps } = await setup({
    [`@pol-market/${listing.id}/${listing.cid}/client`]: async () => ({ ...manifest, grants: { slots: ["desk.widget"] }, apply }),
  });
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)?.error).toMatch(/more access/);
  expect(apply).not.toHaveBeenCalled();
});

test("retrying an offline page preserves its live commands and existing model state", async () => {
  let offline = true;
  const { apps, bus, ctx } = await setup({
    [`@pol-market/${listing.id}/${listing.cid}/client`]: async () => {
      if (offline) throw new Error("Offline page");
      return { ...manifest, inject: ["slots", "model.ledger"], apply() {} };
    },
  });
  await ctx.use(await import("@pol/ui/renderer"));
  await apps.install(listing, city, listing.grants);
  expect(apps.installed(listing.id)?.error).toContain("Offline page");
  const model = apps.modelOf(listing.id);
  expect(model).toBeDefined();
  expect.soft(await bus.invoke(listing.id, "add", { amount: 3 }, { confirmed: true })).toEqual({ ok: true, data: { count: 3 } });
  offline = false;
  await apps.activateTarget(listing.id, { withClient: true });
  expect(apps.installed(listing.id)?.error).toBeUndefined();
  expect.soft(apps.modelOf(listing.id)).toBe(model);
  expect(await bus.invoke(listing.id, "add", { amount: 4 }, { confirmed: true })).toEqual({ ok: true, data: { count: 7 } });
});
