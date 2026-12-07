import { type FakeService, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PlatformStatus, PostModel } from "../src/model.ts";
import { drivePost } from "./cmd-driver.ts";

const NOW = Date.UTC(2026, 10, 27, 4, 0, 0);
const ADA = "did:zu:ada";

const x: FakeService = async (call) => {
  if (call === "state") return { on: false, broken: false, authKind: "oauth", queued: 0, accounts: [] };
  if (call === "queue") return { jobs: [] };
  return {};
};

const ai: FakeService = async () => ({ text: "" });

const platform = (model: PostModel, name: string): PlatformStatus | undefined =>
  model.sources.studio.getSnapshot().platforms.find((p) => p.platform === name);

test("the city turns X on while Post is open: X is offered and its state read; turned off, it is not offered again", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false, known: false });

  device.serve("x", x);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: true, known: true, connected: false, authKind: "oauth" });
  expect(device.calls.filter((c) => c.service === "x").map((c) => c.call)).toEqual(["state", "queue"]);
  expect(device.calls.some((c) => c.service !== "x")).toBe(false);
  expect(platform(model, "ins")).toMatchObject({ available: false });

  device.serve("x", undefined);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false, known: false });
});

test("X turned on and off again before its state comes back: it is not offered", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  device.serve("x", x);
  device.serve("x", undefined);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false, known: false });
});

test("the city turns AI on and off while Post is open: the AI buttons follow", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  expect(model.sources.studio.getSnapshot().aiAvailable).toBe(false);

  device.serve("ai", ai);
  await device.settle();
  expect(model.sources.studio.getSnapshot().aiAvailable).toBe(true);

  device.serve("ai", undefined);
  await device.settle();
  expect(model.sources.studio.getSnapshot().aiAvailable).toBe(false);
});

test("offline: a platform the city does not offer stays not offered; one it turns on is offered, its state unknown, nothing fails", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {}, offline: true });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();

  device.serve("bsky", undefined);
  await device.settle();
  expect(platform(model, "bsky")).toMatchObject({ available: false, known: false });
  expect(device.calls).toEqual([]);

  device.serve("x", x);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: true, known: false, connected: false });

  const id = await model.createDraft("hello");
  expect(model.sources.studio.getSnapshot().drafts.some((d) => d.id === id)).toBe(true);
});

test("an app that unloads stops hearing which services changed", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  device.dispose();
  device.serve("x", x);
  await device.settle();
  expect(device.calls).toEqual([]);
  expect(platform(model, "x")).toMatchObject({ available: false });
});

test("refreshConnections forces city refresh when social bridges are absent so late-allowed services appear", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = drivePost(device.model<PostModel>("post"));
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false });

  let forced = 0;
  const origRefresh = device.ctx.city.refresh.bind(device.ctx.city);
  device.ctx.city.refresh = async (opts) => {
    if (opts?.force) {
      forced += 1;
      device.serve("x", x);
    }
    return origRefresh(opts);
  };

  await model.refreshConnections();
  await device.settle();
  expect(forced).toBe(1);
  expect(platform(model, "x")).toMatchObject({ available: true, known: true, authKind: "oauth" });
});
