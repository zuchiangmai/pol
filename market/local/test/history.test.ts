// What 在地传输 hands to its view: the history of what was sent and received,
// kept on this device only, newest first; and the nearby transport, the
// device's 同网 opened as V0.2's local opened it, which says what it waits for
// on a device without one.

import type { AppServices } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { LOCAL_KEEP, type LocalApi, type LocalArrival, type LocalPeer } from "@pol/app-kit/views/local";
import { expect, test } from "vitest";
import { historyOf } from "../src/history.ts";
import * as local from "../src/index.ts";

const NOW = Date.UTC(2026, 10, 18, 12, 0);

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

const apiOn = (device: ReturnType<typeof start>): LocalApi => {
  const shown = device.shown();
  expect(shown?.view).toBe("local");
  return shown?.api as LocalApi;
};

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

test("what was sent and received is kept on this device, newest first, and read again next time", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW });
  const api = apiOn(device);
  await settle();
  expect(api.history()).toEqual([]);
  let heard = 0;
  api.subscribe(() => heard++);
  const first = await api.note(text);
  device.tick(1000);
  await api.note(file);
  expect(heard).toBe(2);
  expect(first).toMatchObject({ ...text, at: NOW });
  expect(first.id).toMatch(/^[0-9a-f]{16}$/);
  expect(api.history().map((e) => e.kind)).toEqual(["file", "text"]);
  expect(api.history()[0]).toMatchObject({ ...file, at: NOW + 1000 });
  // Kept with ctx.data only: nothing signed, nothing sent.
  expect(device.records()).toHaveLength(0);
  expect([...device.kept.keys()]).toEqual(["local/history\u0000all"]);

  const kept = new Map(device.kept);
  const next = historyOf({
    ...device.ctx,
    data: {
      read: async (type: string) =>
        [...kept]
          .filter(([path]) => path.startsWith(`${type}\u0000`))
          .map(([path, value]) => ({ key: path.slice(type.length + 1), value })),
      write: async () => {},
      remove: async () => {},
    },
    effect: (fn: () => () => void) => fn,
  } as never);
  await settle();
  expect(next.history()).toEqual(api.history());
});

test("at most LOCAL_KEEP are kept, and what is not one is refused", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW });
  const api = apiOn(device);
  for (let i = 0; i < LOCAL_KEEP + 3; i++) await api.note({ ...text, text: `第 ${i} 条` });
  expect(api.history()).toHaveLength(LOCAL_KEEP);
  expect(api.history()[0]?.text).toBe(`第 ${LOCAL_KEEP + 2} 条`);
  await expect(api.note({ ...text, dir: "up" as never })).rejects.toThrow("not a thing sent or received");
});

test("the nearby transport says what it waits for, offline as online", async () => {
  const device = start(local, { me: "did:zu:ada", now: NOW, offline: true });
  const api = apiOn(device);
  await expect(api.open({ topic: "local", onPeers: () => {}, onGot: () => {} })).rejects.toThrow("a nearby transport");
  // Offline, the history on this device still works.
  await api.note(text);
  expect(api.history()).toHaveLength(1);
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
  const api = apiOn(device);
  const peers: (readonly LocalPeer[])[] = [];
  const got: LocalArrival[] = [];
  const session = await api.open({ topic: "local", onPeers: (list) => peers.push(list), onGot: (x) => got.push(x) });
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
  const api = apiOn(device);
  await expect(api.open({ topic: "log", onPeers: () => {}, onGot: () => {} })).rejects.toThrow("not in its grants");
  expect(fake.opened).toHaveLength(0);
});
