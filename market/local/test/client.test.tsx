// @vitest-environment happy-dom

import type { AppServices } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { createLocalFace } from "../src/client/bridge.ts";
import * as client from "../src/client/index.ts";
import { type Head, pack, unpack } from "../src/frame.ts";
import * as local from "../src/index.ts";
import { LOCAL_MAX_MB, type LocalModel } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const ME = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:q4cm5j2xk7hvn3oaz6t2wbob";
const BOB_AT = "bb".repeat(32);
const AT = Date.UTC(2026, 10, 18, 4);

let root: Context | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  Reflect.deleteProperty(navigator, "geolocation");
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

type NearOpen = Parameters<AppServices["near"]["open"]>;

function fakeNear({ sends = "direct" as string | Error, openError }: { readonly sends?: string | Error; readonly openError?: Error } = {}) {
  const opened: NearOpen[] = [];
  const placed: { code: string; cell: string }[] = [];
  const sent: { endpoint: string; data: Uint8Array }[] = [];
  let closed = 0;
  const near: AppServices["near"] = {
    open: async (...args) => {
      opened.push(args);
      if (openError) throw openError;
      return {
        place: async (where) => void placed.push({ code: where?.code ?? "", cell: where?.cell ?? "" }),
        send: async (endpoint, data) => {
          const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
          sent.push({ endpoint, data: bytes });
          if (sends instanceof Error) throw sends;
          return sends;
        },
        close: async () => {
          closed += 1;
        },
      };
    },
  };
  return {
    near,
    opened,
    placed,
    sent,
    closed: () => closed,
    how: () => opened.at(-1)?.[1],
  };
}

async function up(m: LocalModel, me?: string) {
  root = new Context();
  root.provide("keys", { did: () => me });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "local")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.local", m) }, "local"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "local")).toBe(true));
  const { box } = frame;
  frame.open("local");
  await vi.waitFor(() => expect(box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".city-line")).not.toBeNull();
  return { app, box };
}

test("the plugin comes up with the app's model, draws the page in main, puts it on 同网 while shown, and goes with the app", async () => {
  const fake = fakeNear();
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  const { app, box } = await up(model, ME);
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["local"]);
  await vi.waitFor(() => expect(box.querySelector("[data-people]")?.textContent).toBe("同一网络中暂无他人"));
  expect(fake.opened.map(([, how]) => how?.topic)).toEqual(["local"]);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ld")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "local")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "local")).toBe(false);
  expect(fake.closed()).toBe(1);
  device.dispose();
});

test("a person with no identity is not put on 同网; once they have one, the page open goes on it", async () => {
  const fake = fakeNear();
  const device = start(local, { me: "", now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  const { box } = await up(model);
  await flush();
  expect(fake.opened).toEqual([]);
  expect(box.querySelector(".ld-fork")).not.toBeNull();
  device.as(ME);
  await vi.waitFor(() => expect(fake.opened).toHaveLength(1));
  device.dispose();
});

test("the hold is on 同网 only while someone looks: it opens with the first and closes with the last, and opens again", async () => {
  const fake = fakeNear();
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  const { face, dispose } = createLocalFace(model);
  expect(fake.opened).toEqual([]);
  const one = face.hooks.nearby.subscribe(() => {});
  const two = face.hooks.nearby.subscribe(() => {});
  await flush();
  expect(fake.opened).toHaveLength(1);
  expect(face.hooks.nearby.getSnapshot().state).toBe("open");
  expect(fake.placed).toEqual([{ code: "", cell: "" }]);
  one();
  expect(fake.closed()).toBe(0);
  two();
  expect(fake.closed()).toBe(1);
  expect(face.hooks.nearby.getSnapshot().state).toBe("opening");
  const three = face.hooks.nearby.subscribe(() => {});
  await flush();
  expect(fake.opened).toHaveLength(2);
  device.dispose();
  dispose();
  expect(fake.closed()).toBe(2);
  three();
  face.hooks.nearby.subscribe(() => {})();
  await flush();
  expect(fake.opened).toHaveLength(2);
});

test("a network the city's host holds as many devices on as may see one another: the hold says it is crowded", async () => {
  const fake = fakeNear({ openError: Object.assign(new Error("too many devices on this network"), { word: "crowded" }) });
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { face, dispose } = createLocalFace(model);
  const off = face.hooks.nearby.subscribe(() => {});
  await flush();
  expect(face.hooks.nearby.getSnapshot().state).toBe("crowded");
  off();
  dispose();
  device.dispose();
});

test("a device without 同网: the hold says so, and asks again only when the page is opened again", async () => {
  const fake = fakeNear({ openError: new Error("a nearby transport is not given to apps yet") });
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { face, dispose } = createLocalFace(model);
  const off = face.hooks.nearby.subscribe(() => {});
  await flush();
  expect(face.hooks.nearby.getSnapshot().state).toBe("none");
  expect(fake.opened).toHaveLength(1);
  off();
  const off2 = face.hooks.nearby.subscribe(() => {});
  await flush();
  expect(fake.opened).toHaveLength(2);
  off2();
  dispose();
  device.dispose();
});

test("a code asks where the device is and tells 同网 only its cell; taking the code away stops asking", async () => {
  const fake = fakeNear();
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  const cleared: number[] = [];
  Object.defineProperty(navigator, "geolocation", {
    configurable: true,
    value: {
      watchPosition: (found: (p: { coords: { latitude: number; longitude: number } }) => void) => {
        found({ coords: { latitude: 13.7563, longitude: 100.5018 } });
        return 7;
      },
      clearWatch: (id: number) => void cleared.push(id),
    },
  });
  const { face, dispose } = createLocalFace(model);
  const off = face.hooks.nearby.subscribe(() => {});
  await flush();
  face.setCode("1234");
  await flush();
  expect(face.hooks.nearby.getSnapshot()).toMatchObject({ code: "1234", spot: "on" });
  expect(fake.placed.at(-1)).toEqual({ code: "1234", cell: "w4rqqbr" });
  face.setCode("");
  await flush();
  expect(cleared).toEqual([7]);
  expect(face.hooks.nearby.getSnapshot()).toMatchObject({ code: "", spot: "" });
  expect(fake.placed.at(-1)).toEqual({ code: "", cell: "" });
  off();
  dispose();
  device.dispose();
});

test("what comes in is unframed and kept as received; a picture is shown from its bytes, saved while the page holds it", async () => {
  const fake = fakeNear();
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:picture");
  const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const clicked: [string, string][] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push([this.download, this.href]);
  });
  const { face, dispose } = createLocalFace(model);
  const off = face.hooks.nearby.subscribe(() => {});
  await flush();
  const how = fake.how();
  how?.onGot?.({ who: BOB, name: "Bob", endpoint: BOB_AT, data: pack({ kind: "text" }, new TextEncoder().encode("你好")), via: "relay" });
  how?.onGot?.({
    who: BOB,
    name: "Bob",
    endpoint: BOB_AT,
    data: pack({ kind: "file", name: "猫.png", type: "image/png" }, new Uint8Array([1, 2])),
    via: "direct",
  });
  how?.onGot?.({ who: BOB, name: "Bob", endpoint: BOB_AT, data: new Uint8Array([0, 0, 0, 99, 1]), via: "direct" });
  await device.settle();
  await flush();

  const entries = model.sources.history.getSnapshot();
  expect(entries).toHaveLength(2);
  const picEntry = entries.find((e) => e.kind === "file");
  const textEntry = entries.find((e) => e.kind === "text");
  expect(textEntry).toMatchObject({ dir: "in", who: BOB, name: "Bob", via: "relay", kind: "text", size: 6, text: "你好" });
  expect(picEntry).toMatchObject({
    dir: "in",
    who: BOB,
    name: "Bob",
    via: "direct",
    kind: "file",
    file: "猫.png",
    type: "image/png",
    size: 2,
  });
  const picId = picEntry?.id ?? "";
  expect(face.hooks.nearby.getSnapshot().thumbs).toEqual({ [picId]: "blob:picture" });
  expect(await face.save(picId)).toBe(true);
  expect(clicked).toEqual([["猫.png", "blob:picture"]]);
  expect(await face.save("e0")).toBe(false);
  off();
  dispose();
  expect(revoked).toHaveBeenCalledWith("blob:picture");
  expect(await face.save(picId)).toBe(false);
  device.dispose();
});

test("a text and a file go framed to the person and are kept as sent; one too big is refused before it is read", async () => {
  const fake = fakeNear();
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  const { face, dispose } = createLocalFace(model);
  expect(await face.sendText(BOB_AT, "你好")).toBe("closed");
  const off = face.hooks.nearby.subscribe(() => {});
  await flush();
  fake.how()?.onPeers?.([{ who: BOB, name: "Bob", endpoint: BOB_AT, role: "take", topic: "local", how: "net" }]);
  expect(await face.sendText(BOB_AT, "你好")).toBe("sent");
  expect(face.hooks.nearby.getSnapshot().busy).toEqual({ [BOB_AT]: "direct" });
  const file = new File([new Uint8Array([1, 2, 3])], "a.bin", { type: "application/octet-stream" });
  expect(await face.sendFile(BOB_AT, file)).toBe("sent");
  const frames = fake.sent.map((s) => {
    const { head, body } = unpack(s.data);
    return [s.endpoint, head, [...body]] as [string, Head, number[]];
  });
  expect(frames).toEqual([
    [BOB_AT, { kind: "text" }, [...new TextEncoder().encode("你好")]],
    [BOB_AT, { kind: "file", name: "a.bin", type: "application/octet-stream" }, [1, 2, 3]],
  ]);
  await device.settle();
  const out = model.sources.history.getSnapshot();
  expect(out).toHaveLength(2);
  expect(out[0]).toMatchObject({ dir: "out", who: BOB, name: "Bob", via: "direct", kind: "file", file: "a.bin", size: 3 });
  expect(out[1]).toMatchObject({ dir: "out", who: BOB, name: "Bob", via: "direct", kind: "text", size: 6, text: "你好" });
  const big = {
    name: "big.bin",
    type: "",
    size: LOCAL_MAX_MB * 1e6 + 1,
    arrayBuffer: () => Promise.reject(new Error("read")),
  } as unknown as File;
  expect(await face.sendFile(BOB_AT, big)).toBe("big");
  expect(fake.sent).toHaveLength(2);
  off();
  dispose();
  device.dispose();
});

test("one that fails is said, kept nowhere, and nothing stays beside the person", async () => {
  const fake = fakeNear({ sends: new Error("unreachable") });
  const device = start(local, { me: ME, now: AT, near: fake.near });
  const model = device.model<LocalModel>("local");
  const { face, dispose } = createLocalFace(model);
  const off = face.hooks.nearby.subscribe(() => {});
  await flush();
  fake.how()?.onPeers?.([{ who: BOB, name: "Bob", endpoint: BOB_AT, role: "take", topic: "local", how: "net" }]);
  expect(await face.sendText(BOB_AT, "你好")).toBe("failed");
  expect(face.hooks.nearby.getSnapshot().busy).toEqual({});
  expect(model.sources.history.getSnapshot()).toEqual([]);
  off();
  dispose();
  device.dispose();
});

test("with no network, the page opens on the app's own model, lists what this device kept, and keeps more", async () => {
  const device = start(local, { me: ME, now: AT, offline: true });
  const model = device.model<LocalModel>("local");
  await model.note({ dir: "in", who: BOB, name: "Bob", kind: "text", file: "", type: "", size: 6, text: "上次的", via: "direct" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { box } = await up(model, ME);
  await vi.waitFor(() => expect(box.querySelector("[data-people]")?.textContent).toBe("同网服务未开启"));
  expect([...box.querySelectorAll(".ld-got .ld-text")].map((e) => e.textContent)).toEqual(["上次的"]);
  await model.note({ dir: "in", who: BOB, name: "Bob", kind: "text", file: "", type: "", size: 6, text: "这次的", via: "direct" });
  await vi.waitFor(() => expect([...box.querySelectorAll(".ld-got .ld-text")].map((e) => e.textContent)).toEqual(["这次的", "上次的"]));
  device.dispose();
});
