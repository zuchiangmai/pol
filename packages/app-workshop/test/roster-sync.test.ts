import { cell, unwrapOutcome } from "@pol/app-kit";
import { AppsService } from "@pol/apps";
import * as roster from "@pol/apps/roster";
import { PolLoader } from "@pol/boot";
import { appId, SEALED_TYPE, ServiceTable } from "@pol/device";
import type { Context } from "cordis";
import { expect, test, vi } from "vitest";
import { CITY, rig } from "../../device/test/rig.ts";
import * as workshop from "../src/index.ts";
import type { WorkshopModel } from "../src/model.ts";

async function device(ctx: Context, version: string) {
  const files = new Set<string>();
  const local = (name: string) => `${name}@${version}`;
  const prefetch = vi.fn(async (name: string) => {
    files.add(local(name));
  });
  const remove = async (name: string) => {
    files.delete(local(name));
  };
  const evaluate = vi.fn(async () => ({
    apply(context: Context) {
      context.provide("model.events", { sources: {} });
    },
  }));
  await ctx.use(PolLoader, { modules: { "@pol/apps/files": async () => ({ prefetch, remove }), "@pol-market/events": evaluate } });
  await ctx.use(ServiceTable);
  ctx.provide("layout", { panelInfo: cell({ activePanelId: "workshop", app: null, path: "/workshop" }) });
  const listing = {
    name: "events",
    title: "Events",
    summary: "Community events",
    version,
    cid: local("events"),
    grants: {},
    services: [],
    category: "Events",
    icon: "a-cal",
    color: "blue",
    default: false,
    for: [],
    desk: true,
  };
  await ctx.use(AppsService, { key: "", shipped: [listing], target: "", lazy: false });
  await ctx.intercept("keys", { types: [SEALED_TYPE] }).use(roster, { part: CITY });
  await ctx.use(workshop, { city: CITY, label: "Zuzalu" });
  const model = ctx.get("model.workshop") as WorkshopModel;
  await model.open();
  return { files, prefetch, evaluate, apps: ctx.apps, model, commands: model.commands };
}

test("two devices share sealed install choices while fetching and removing their own release files", async () => {
  const host = await rig({ offline: true });
  try {
    const phone = await device(host.device, "1.0.0");
    const laptop = await device(await host.another(), "1.1.0");
    const id = appId("pol", "events");
    const target = { app: id };

    await unwrapOutcome(phone.commands.install.run(target));
    expect(phone.files).toEqual(new Set(["events@1.0.0"]));
    expect(laptop.files.size).toBe(0);
    expect(laptop.apps.installed(id)).toBeUndefined();

    laptop.prefetch.mockRejectedValueOnce(new Error("Local download interrupted"));
    host.online(true);
    await vi.waitFor(() => expect(laptop.model.sources.market.getSnapshot().error).toContain("Local download interrupted"), {
      timeout: 5000,
    });
    expect(laptop.apps.choices()[id]).toEqual(phone.apps.choices()[id]);
    expect(laptop.files.size).toBe(0);
    expect(laptop.apps.installed(id)).toBeUndefined();
    await laptop.model.open();
    expect(laptop.files).toEqual(new Set(["events@1.1.0"]));
    expect(laptop.apps.installed(id)?.version).toBe("1.1.0");
    expect(phone.apps.installed(id)?.version).toBe("1.0.0");
    expect(phone.evaluate).not.toHaveBeenCalled();
    expect(laptop.evaluate).not.toHaveBeenCalled();

    await unwrapOutcome(laptop.commands.disable.run(target));
    await vi.waitFor(() => expect(phone.apps.installed(id)?.enabled).toBe(false), { timeout: 5000 });
    expect(phone.files.size).toBe(1);
    expect(laptop.files.size).toBe(1);
    await unwrapOutcome(phone.commands.enable.run(target));
    await vi.waitFor(() => expect(laptop.apps.installed(id)?.enabled).toBe(true), { timeout: 5000 });

    host.online(false);
    await laptop.apps.activate(id);
    expect(laptop.evaluate).toHaveBeenCalledOnce();
    expect(laptop.apps.modelOf(id)).toBeDefined();
    expect(phone.evaluate).not.toHaveBeenCalled();

    await unwrapOutcome(phone.commands.remove.run(target));
    expect(phone.files.size).toBe(0);
    expect(laptop.files.size).toBe(1);
    host.online(true);
    await vi.waitFor(() => expect(laptop.files.size).toBe(0), { timeout: 5000 });
    expect(laptop.apps.installed(id)).toBeUndefined();
    expect(laptop.apps.modelOf(id)).toBeUndefined();
    expect(laptop.apps.choices()[id]).toEqual(phone.apps.choices()[id]);
  } finally {
    await host.stop();
  }
}, 25000);
