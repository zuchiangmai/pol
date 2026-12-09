import { type AppServices, unwrapOutcome } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { expect, test } from "vitest";
import { localCommands } from "../src/commands.ts";
import { pack } from "../src/frame.ts";
import { historyOf } from "../src/history.ts";
import * as local from "../src/index.ts";
import { LOCAL_KEEP, type LocalModel } from "../src/model.ts";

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
  expect(Object.keys(model.sources)).toEqual(["history", "nearby"]);
  expect(local.grants).toEqual({ data: { read: ["local/history"], write: ["local/history"] }, near: { topics: ["local"] } });
  expect(local.inject).toEqual({ required: ["city", "clock", "data", "random"], optional: ["near"] });
});

test("what was sent and received is kept on this device, newest first, and read again next time", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");
  await device.settle();
  const empty = model.sources.history.getSnapshot();
  expect(empty).toEqual([]);
  let heard = 0;
  model.sources.history.subscribe(() => heard++);

  await unwrapOutcome(model.commands.open.run({}));
  const [, how] = fake.opened[0] ?? [];
  const bob = "bb".repeat(32);
  how?.onPeers?.([{ endpoint: bob, who: "did:zu:bob", name: "Bob", role: "take", topic: "local", how: "net" }]);
  how?.onGot?.({
    who: "did:zu:bob",
    name: "Bob",
    endpoint: bob,
    data: pack({ kind: "text" }, new TextEncoder().encode("你好")),
    via: "direct",
  });
  await device.settle();
  device.tick(1000);
  await unwrapOutcome(model.commands.send.run({ to: bob, kind: "file", name: "a.png", mime: "image/png", data: new Uint8Array(2048) }));
  await device.settle();
  expect(heard).toBe(2);
  const list = model.sources.history.getSnapshot();
  expect(list.map((e) => e.kind)).toEqual(["file", "text"]);
  expect(list[1]).toMatchObject({ ...text, at: NOW });
  expect(list[1]?.id).toMatch(/^[0-9a-f]{16}$/);
  expect(list[0]).toMatchObject({ ...file, via: "direct", at: NOW + 1000 });
  expect(model.sources.history.getSnapshot()).toBe(list);
  expect(device.records()).toHaveLength(0);
  expect([...device.kept.keys()]).toEqual(["local/history\u0000all"]);

  const next = historyOf(deviceWith(device, new Map(device.kept)) as never);
  await device.settle();
  expect(next.sources.history.getSnapshot()).toEqual(list);
});

test("at most LOCAL_KEEP are kept, and invalid sends are refused", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");
  await unwrapOutcome(model.commands.open.run({}));
  const [, how] = fake.opened[0] ?? [];
  const bob = "bb".repeat(32);
  how?.onPeers?.([{ endpoint: bob, who: "did:zu:bob", name: "Bob", role: "take", topic: "local", how: "net" }]);
  for (let i = 0; i < LOCAL_KEEP + 3; i++) {
    await unwrapOutcome(model.commands.send.run({ to: bob, kind: "text", text: `第 ${i} 条` }));
  }
  const list = model.sources.history.getSnapshot();
  expect(list).toHaveLength(LOCAL_KEEP);
  expect(list[0]?.text).toBe(`第 ${LOCAL_KEEP + 2} 条`);
  const emptyRes = await model.commands.send.run({ to: bob, kind: "text", text: "" });
  expect(emptyRes.ok).toBe(false);
  expect(model.sources.history.getSnapshot()).toBe(list);
});

test("offline, the history works as online, and the nearby transport reports unavailable", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW, offline: true });
  const model = device.model<LocalModel>("local");
  const openRes = await model.commands.open.run({});
  expect(openRes.ok).toBe(false);
  if (!openRes.ok) expect(openRes.error.code).toBe("unavailable");
  const persisted = { ...text, id: "0123456789abcdef", at: NOW };
  const kept = new Map<string, unknown>([["local/history\u0000all", { list: [persisted] }]]);
  const next = historyOf(deviceWith(device, kept) as never);
  await device.settle();
  expect(next.sources.history.getSnapshot()).toHaveLength(1);
});

type NearOpen = Parameters<AppServices["near"]["open"]>;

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

test("commands.open opens the device's 同网 for 在地传输, and hands peers, arrivals, place, sends, and close through", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");
  await unwrapOutcome(model.commands.open.run({}));
  expect(fake.opened).toHaveLength(1);
  const [role, how] = fake.opened[0] ?? [];
  expect(role).toBe("take");
  expect(how?.topic).toBe("local");

  const bob = "bb".repeat(32);
  how?.onPeers?.([{ endpoint: bob, who: "did:zu:bob", name: "Bob", role: "take", topic: "local", how: "geo" }]);
  expect((await unwrapOutcome(model.commands.peers.run({}))).peers).toEqual([
    { who: "did:zu:bob", name: "Bob", endpoint: bob, how: "geo" },
  ]);
  how?.onGot?.({
    who: "did:zu:bob",
    name: "Bob",
    endpoint: bob,
    data: pack({ kind: "text" }, new TextEncoder().encode("hi")),
    via: "relay",
  });
  await device.settle();
  expect((await unwrapOutcome(model.commands.receive.run({}))).items[0]).toMatchObject({
    who: "did:zu:bob",
    name: "Bob",
    text: "hi",
    via: "relay",
  });

  await unwrapOutcome(model.commands.place.run({ code: "1234", cell: "w4rqnzb" }));
  expect((await unwrapOutcome(model.commands.send.run({ to: bob, text: "hi" }))).via).toBe("direct");
  expect(fake.asked).toContainEqual(["place", { code: "1234", cell: "w4rqnzb" }]);
  await unwrapOutcome(model.commands.close.run({}));
  expect(fake.closed()).toBe(1);
});

test("on a device with 同网, a topic the app is not granted is refused", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  await expect(device.ctx.near?.open("take", { topic: "log", onPeers: () => {}, onGot: () => {} })).rejects.toThrow("not in its grants");
  expect(fake.opened).toHaveLength(0);
});

test("headless commands orchestrate open, place (with geohash), peers, send (text & Uint8Array), receive, history, and offline status", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");

  const st0 = await model.commands.status.run({});
  expect(st0.ok).toBe(true);
  if (st0.ok) expect(st0.data).toMatchObject({ available: true, peerCount: 0, historyCount: 0 });

  const opened = await model.commands.open.run({ code: "1234", lat: 13.7563, lng: 100.5018 });
  expect(opened.ok).toBe(true);
  if (opened.ok) {
    expect(opened.data.state).toBe("open");
    expect(opened.data.code).toBe("1234");
    expect(opened.data.cell).toBe("w4rqqbr");
  }

  const [, how] = fake.opened[0] ?? [];
  const bob = "bb".repeat(32);
  how?.onPeers?.([{ endpoint: bob, who: "did:zu:bob", name: "Bob", role: "take", topic: "local", how: "geo" }]);

  const peersRes = await model.commands.peers.run({});
  expect(peersRes.ok).toBe(true);
  if (peersRes.ok) expect(peersRes.data.peers).toHaveLength(1);

  const sentText = await model.commands.send.run({ to: "did:zu:bob", text: "Hello nearby" });
  expect(sentText.ok).toBe(true);
  if (sentText.ok) expect(sentText.data).toMatchObject({ via: "direct", kind: "text", endpoint: bob, who: "did:zu:bob" });

  const payload = new Uint8Array([1, 2, 3, 4]);
  const sentFile = await model.commands.send.run({
    to: "@bob",
    kind: "file",
    name: "a.bin",
    mime: "application/octet-stream",
    data: payload,
  });
  expect(sentFile.ok).toBe(true);
  if (sentFile.ok) expect(sentFile.data).toMatchObject({ via: "direct", kind: "file", size: 4, endpoint: bob });

  const { pack } = await import("../src/frame.ts");
  how?.onGot?.({
    who: "did:zu:bob",
    name: "Bob",
    endpoint: bob,
    data: pack({ kind: "file", name: "photo.png", type: "image/png" }, new Uint8Array([9, 8, 7])),
    via: "direct",
  });
  await device.settle();

  const received = await model.commands.receive.run({});
  expect(received.ok).toBe(true);
  if (received.ok) {
    expect(received.data.total).toBe(1);
    const firstId = received.data.items[0]?.id ?? "";
    expect(received.data.items[0]?.available).toBe(true);
    const fetched = await model.commands.receive.run({ id: firstId });
    expect(fetched.ok).toBe(true);
    if (fetched.ok) expect([...(fetched.data.bytes ?? [])]).toEqual([9, 8, 7]);
  }

  const closed = await model.commands.close.run({});
  expect(closed.ok).toBe(true);
  expect(fake.closed()).toBe(1);
});

test("cold-start commands await delayed ctx.data.read before returning persisted history", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW });
  const persisted = { ...text, id: "0123456789abcdef", at: NOW };
  const kept = new Map<string, unknown>([["local/history\u0000all", { list: [persisted] }]]);
  const base = deviceWith(device, kept);
  const delayed = {
    ...base,
    data: {
      ...base.data,
      read: async (type: string) => {
        await new Promise<void>((resolve) => setTimeout(resolve, 15));
        return base.data.read(type);
      },
    },
  };

  const cold = historyOf(delayed as never);
  const [status, listed, received] = await Promise.all([
    cold.commands.status.run({}),
    cold.commands.history.run({}),
    cold.commands.receive.run({}),
  ]);
  expect(status.ok).toBe(true);
  if (status.ok) expect(status.data).toMatchObject({ historyCount: 1, receivedCount: 1 });
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.total).toBe(1);
    expect(listed.data.entries[0]?.id).toBe(persisted.id);
  }
  expect(received.ok).toBe(true);
  if (received.ok) {
    expect(received.data.total).toBe(1);
    expect(received.data.items[0]?.id).toBe(persisted.id);
  }
});

test("local peers, history, and receive paginate with limit and cursor and enforce runtime ret validation", async () => {
  const fake = nearby();
  const device = start(local, { me: "did:zu:ada", now: NOW, near: fake.near });
  const model = device.model<LocalModel>("local");
  await unwrapOutcome(model.commands.open.run({}));

  const [, how] = fake.opened[0] ?? [];
  const ep1 = "11".repeat(32);
  const ep2 = "22".repeat(32);
  const ep3 = "33".repeat(32);
  how?.onPeers?.([
    { endpoint: ep1, who: "did:zu:p1", name: "P1", role: "take", topic: "local", how: "net" },
    { endpoint: ep2, who: "did:zu:p2", name: "P2", role: "take", topic: "local", how: "net" },
    { endpoint: ep3, who: "did:zu:p3", name: "P3", role: "take", topic: "local", how: "net" },
  ]);

  const p1 = await model.commands.peers.run({ limit: 2 });
  expect(p1.ok).toBe(true);
  if (!p1.ok) return;
  expect(p1.data.peers.map((p) => p.endpoint)).toEqual([ep1, ep2]);
  expect(p1.data.nextCursor).toBe(ep2);

  const p2 = await model.commands.peers.run({ limit: 2, cursor: p1.data.nextCursor ?? "" });
  expect(p2.ok).toBe(true);
  if (!p2.ok) return;
  expect(p2.data.peers.map((p) => p.endpoint)).toEqual([ep3]);
  expect(p2.data.nextCursor).toBeUndefined();

  for (const msg of ["m1", "m2", "m3"]) {
    how?.onGot?.({
      who: "did:zu:p1",
      name: "P1",
      endpoint: ep1,
      data: pack({ kind: "text" }, new TextEncoder().encode(msg)),
      via: "direct",
    });
  }
  await device.settle();

  const hAll = await model.commands.history.run({});
  expect(hAll.ok).toBe(true);
  if (!hAll.ok) return;
  expect(hAll.data.entries).toHaveLength(3);
  expect(hAll.data.nextCursor).toBeUndefined();
  const ids = hAll.data.entries.map((e) => e.id);

  const h1 = await model.commands.history.run({ limit: 2 });
  expect(h1.ok).toBe(true);
  if (!h1.ok) return;
  expect(h1.data.total).toBe(3);
  expect(h1.data.entries.map((e) => e.id)).toEqual(ids.slice(0, 2));
  expect(h1.data.nextCursor).toBe(ids[1]);

  const h2 = await model.commands.history.run({ limit: 2, cursor: h1.data.nextCursor ?? "" });
  expect(h2.ok).toBe(true);
  if (!h2.ok) return;
  expect(h2.data.entries.map((e) => e.id)).toEqual(ids.slice(2));
  expect(h2.data.nextCursor).toBeUndefined();

  const r1 = await model.commands.receive.run({ limit: 2 });
  expect(r1.ok).toBe(true);
  if (!r1.ok) return;
  expect(r1.data.items.map((e) => e.id)).toEqual(ids.slice(0, 2));
  expect(r1.data.nextCursor).toBe(ids[1]);

  const r2 = await model.commands.receive.run({ limit: 2, cursor: r1.data.nextCursor ?? "" });
  expect(r2.ok).toBe(true);
  if (!r2.ok) return;
  expect(r2.data.items.map((e) => e.id)).toEqual(ids.slice(2));
  expect(r2.data.nextCursor).toBeUndefined();

  const broken: ReturnType<typeof localCommands> = Reflect.apply(localCommands, undefined, [
    {
      readNearby: () => JSON.parse('{"state":"open","code":123,"spot":"","peers":[]}'),
    },
  ]);
  const rejected = await broken.peers.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
