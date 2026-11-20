// 在地传输's model, driven as its interface plugin drives it: the history of
// what was sent and received, kept on this device only, newest first, at most
// LOCAL_KEEP, its source the same list until it changes and read again on the
// next run; and the nearby transport, the device's 同网 opened as V0.2's local
// opened it, through the app's grant, saying what it waits for on a device
// without one. Offline, all of it works as online.

import type { AppServices } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { historyOf } from "../src/history.ts";
import * as local from "../src/index.ts";
import { LOCAL_KEEP, type LocalArrival, type LocalModel, type LocalPeer } from "../src/model.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);

const text = { dir: "in", who: "did:zu:bob", name: "Bob", kind: "text", file: "", type: "", size: 6, text: "你好", via: "direct" } as const;
const file = {
  dir: "out",
  who: "did:zu:bob",
  name: "Bob",
  kind: "file",
  file: "a.png",
  type: "image/png",
  size: 2048,
  text: "",
  via: "relay",
} as const;

/** A device's ctx.data that already holds `kept`, for a run of the app that reads what an earlier one left. */
const deviceWith = (device: ReturnType<typeof start>, kept: Map<string, unknown>) => ({
  ...device.ctx,
  data: {
    read: async (type: string) =>
      [...kept].filter(([path]) => path.startsWith(`${type}\u0000`)).map(([path, value]) => ({ key: path.slice(type.length + 1), value })),
    write: async () => {},
    remove: async () => {},
  },
});

test("the app hands the page its model under its name, opens 同网 only for its own topic, and keeps its history only", () => {
  const device = start(local, { me: "did:zu:ada" });
  expect(device.allShown().map((s) => s.view)).toEqual(["local"]);
  const model = device.model<LocalModel>("local");
  expect(Object.keys(model.sources)).toEqual(["history"]);
  expect(local.grants).toEqual({ data: { read: ["local/history"], write: ["local/history"] }, near: { topics: ["local"] } });
  expect(local.inject).toEqual({ required: ["views", "clock", "data", "random"], optional: ["near"] });
});

test("what was sent and received is kept on this device, newest first, and read again next time", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW });
  const model = device.model<LocalModel>("local");
  await device.settle();
  const empty = model.sources.history.getSnapshot();
  expect(empty).toEqual([]);
  let heard = 0;
  model.sources.history.subscribe(() => heard++);
  const first = await model.note(text);
  device.tick(1000);
  await model.note(file);
  expect(heard).toBe(2);
  expect(first).toMatchObject({ ...text, at: NOW });
  expect(first.id).toMatch(/^[0-9a-f]{16}$/);
  const list = model.sources.history.getSnapshot();
  expect(list.map((e) => e.kind)).toEqual(["file", "text"]);
  expect(list[0]).toMatchObject({ ...file, at: NOW + 1000 });
  // The same list until it changes.
  expect(model.sources.history.getSnapshot()).toBe(list);
  // Kept with ctx.data only: nothing signed, nothing sent.
  expect(device.records()).toHaveLength(0);
  expect([...device.kept.keys()]).toEqual(["local/history\u0000all"]);

  const next = historyOf(deviceWith(device, new Map(device.kept)) as never);
  await device.settle();
  expect(next.sources.history.getSnapshot()).toEqual(list);
});

test("at most LOCAL_KEEP are kept, and what is not one is refused", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW });
  const model = device.model<LocalModel>("local");
  for (let i = 0; i < LOCAL_KEEP + 3; i++) await model.note({ ...text, text: `第 ${i} 条` });
  const list = model.sources.history.getSnapshot();
  expect(list).toHaveLength(LOCAL_KEEP);
  expect(list[0]?.text).toBe(`第 ${LOCAL_KEEP + 2} 条`);
  await expect(model.note({ ...text, dir: "up" as never })).rejects.toThrow("not a thing sent or received");
  expect(model.sources.history.getSnapshot()).toBe(list);
});

test("offline, the history works as online, and the nearby transport says what it waits for", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW, offline: true });
  const model = device.model<LocalModel>("local");
  await expect(model.open({ topic: "local", onPeers: () => {}, onGot: () => {} })).rejects.toThrow("a nearby transport");
  await model.note(text);
  expect(model.sources.history.getSnapshot()).toHaveLength(1);
  // Read again by the next run, still offline.
  const next = historyOf(deviceWith(device, new Map(device.kept)) as never);
  await device.settle();
  expect(next.sources.history.getSnapshot()).toHaveLength(1);
});

type NearOpen = Parameters<AppServices["near"]["open"]>;

/** A device's 同网 as the test plays it: what the app asked of it, and the callbacks it gave. */
function nearby() {
  const opened: NearOpen[] = [];
  const asked: unknown[][] = [];
  let closed = 0;
  const near: AppServices["near"] = {
    open: async (...args) => {
      opened.push(args);
      return {
        place: async (where) => void asked.push(["place", where]),
        send: async (to, data) => {
          asked.push(["send", to, data]);
          return "direct";
        },
        close: async () => {
          closed += 1;
        },
      };
    },
  };
  return { near, opened, asked, closed: () => closed };
}

test("open opens the device's 同网 for 在地传输, as V0.2's local did, and hands peers, arrivals and sends through", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");
  const peers: (readonly LocalPeer[])[] = [];
  const got: LocalArrival[] = [];
  const session = await model.open({ topic: "local", onPeers: (list) => peers.push(list), onGot: (x) => got.push(x) });
  expect(fake.opened).toHaveLength(1);
  const [role, how] = fake.opened[0] ?? [];
  expect(role).toBe("take");
  expect(how?.topic).toBe("local");

  const bob = "bb".repeat(32);
  how?.onPeers?.([{ endpoint: bob, who: "did:zu:bob", name: "Bob", role: "take", topic: "local", how: "geo" }]);
  expect(peers).toEqual([[{ who: "did:zu:bob", name: "Bob", endpoint: bob, how: "geo" }]]);
  const data = new TextEncoder().encode("hi");
  how?.onGot?.({ who: "did:zu:bob", name: "Bob", endpoint: bob, data, via: "relay" });
  expect(got).toEqual([{ who: "did:zu:bob", name: "Bob", data, via: "relay" }]);

  await session.place({ code: "1234", cell: "w4rqnzb" });
  expect(await session.send(bob, data)).toBe("direct");
  expect(fake.asked).toEqual([
    ["place", { code: "1234", cell: "w4rqnzb" }],
    ["send", bob, data],
  ]);
  session.close();
  expect(fake.closed()).toBe(1);
});

test("on a device with 同网, a topic the app is not granted is refused", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");
  await expect(model.open({ topic: "log", onPeers: () => {}, onGot: () => {} })).rejects.toThrow("not in its grants");
  expect(fake.opened).toHaveLength(0);
});
