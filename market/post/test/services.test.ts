// City services that come or go while `@pol-market/post` is open: the device says so with `services/changed`, and the
// platform (or the AI buttons) is read again, so the connect dialog offers the platform once the city turns it on and
// stops offering it once the city turns it off, without the app being opened again. Offline, a platform the city does
// not offer stays "not offered" and nothing fails.

import { type FakeService, start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import * as postApp from "../src/index.ts";
import type { PlatformStatus, PostModel } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 27, 4, 0, 0);
const ADA = "did:zu:ada";

/** The city's X service before anyone connected an account: it answers, with no account. */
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
  const model = device.model<PostModel>("post");
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false, known: false });

  device.serve("x", x);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: true, known: true, connected: false, authKind: "oauth" });
  expect(device.calls.filter((c) => c.service === "x").map((c) => c.call)).toEqual(["state", "queue"]);
  // Only X was read again.
  expect(device.calls.some((c) => c.service !== "x")).toBe(false);
  expect(platform(model, "ins")).toMatchObject({ available: false });

  device.serve("x", undefined);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false, known: false });
});

test("X turned on and off again before its state comes back: it is not offered", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = device.model<PostModel>("post");
  await device.settle();
  device.serve("x", x);
  device.serve("x", undefined);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: false, known: false });
});

test("the city turns AI on and off while Post is open: the AI buttons follow", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = device.model<PostModel>("post");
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
  const model = device.model<PostModel>("post");
  await device.settle();

  // A service the device never had, said to have changed: nothing is offered, nothing is called.
  device.serve("bsky", undefined);
  await device.settle();
  expect(platform(model, "bsky")).toMatchObject({ available: false, known: false });
  expect(device.calls).toEqual([]);

  device.serve("x", x);
  await device.settle();
  expect(platform(model, "x")).toMatchObject({ available: true, known: false, connected: false });

  // A draft is still written on the device.
  const id = await model.createDraft("hello");
  expect(model.sources.studio.getSnapshot().drafts.some((d) => d.id === id)).toBe(true);
});

test("an app that unloads stops hearing which services changed", async () => {
  const device = start(postApp, { me: ADA, now: NOW, services: {} });
  const model = device.model<PostModel>("post");
  await device.settle();
  device.dispose();
  device.serve("x", x);
  await device.settle();
  expect(device.calls).toEqual([]);
  expect(platform(model, "x")).toMatchObject({ available: false });
});
