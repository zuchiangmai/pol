// What 在地传输 hands to its view: the history of what was sent and received,
// kept on this device only, newest first; and the nearby transport, which
// says what it waits for.

import { start } from "@pol/app-kit/testing";
import { LOCAL_KEEP, type LocalApi } from "@pol/app-kit/views/local";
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
