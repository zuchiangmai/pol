// @vitest-environment happy-dom
//
// 在地传输's interface plugin (client/index.ts) and its hold on the device's
// 同网 (client/nearby.ts). On dsh's registry the plugin comes up with the
// app's model, draws the page in `main`, puts the page on 同网 while it is
// shown, and goes with the app, taking the page off. The hold, on the page's
// side: the channel is open only while someone looks, never for a person with
// no identity; a code asks where the device is and tells 同网 only its cell;
// what comes in is unframed and kept by the model, its bytes held while the
// page is; what is sent goes framed and is kept too. With no network the page
// opens on the app's own model, lists what this device kept, and keeps more.

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { type Head, pack, unpack } from "../src/client/frame.ts";
import * as client from "../src/client/index.ts";
import { MAX_MB, nearbyOf } from "../src/client/nearby.ts";
import * as local from "../src/index.ts";
import type { LocalEntry, LocalModel, LocalOpen, LocalSession } from "../src/model.ts";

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

/** Lets what the channel answered reach the hold. */
const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** A model as 在地传输 hands it over, kept in memory, its 同网 a made-up one saying what it was asked. */
function modelOf({ sends = "direct" as string | Error } = {}) {
  const history = cell<readonly LocalEntry[]>([]);
  const noted: Omit<LocalEntry, "id" | "at">[] = [];
  const placed: { code: string; cell: string }[] = [];
  const sent: { endpoint: string; data: Uint8Array }[] = [];
  const asked: LocalOpen[] = [];
  let closed = 0;
  const session: LocalSession = {
    place: async (where) => void placed.push({ ...where }),
    send: async (endpoint, data) => {
      sent.push({ endpoint, data });
      if (sends instanceof Error) throw sends;
      return sends;
    },
    close: () => {
      closed += 1;
    },
  };
  const model: LocalModel = {
    sources: { history },
    note: async (given) => {
      noted.push(given);
      const entry: LocalEntry = { ...given, id: `e${noted.length}`, at: AT };
      history.set([entry, ...history.getSnapshot()]);
      return entry;
    },
    open: async (how) => {
      asked.push(how);
      return session;
    },
  };
  return { model, noted, placed, sent, asked, closed: () => closed, how: () => asked.at(-1) as LocalOpen };
}

/** The page's layer with `keys` saying who is on this device, the app handing `m` through the door, and the plugin. */
async function up(m: LocalModel, keys: { did(): string | undefined }) {
  root = new Context();
  root.provide("keys", keys);
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("local")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("local", m) }, "local"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("local")).toBe(true));
  const { box } = frame;
  frame.open("local");
  await vi.waitFor(() => expect(box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".city-line")).not.toBeNull();
  return { app, box };
}

test("the plugin comes up with the app's model, draws the page in main, puts it on 同网 while shown, and goes with the app", async () => {
  const fake = modelOf();
  const { app, box } = await up(fake.model, { did: () => ME });
  // Beside the shell's own pages (shell.*), the app's page under its name.
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["local"]);
  await vi.waitFor(() => expect(box.querySelector("[data-people]")?.textContent).toBe("同一网络中暂无他人"));
  expect(fake.asked.map((how) => how.topic)).toEqual(["local"]);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ld")).toBeNull());
  expect(root?.ui.has("local")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "local")).toBe(false);
  expect(fake.closed()).toBe(1);
});

test("a person with no identity is not put on 同网; once they have one, the page open goes on it", async () => {
  const fake = modelOf();
  let me: string | undefined;
  const { box } = await up(fake.model, { did: () => me });
  await flush();
  expect(fake.asked).toEqual([]);
  expect(box.querySelector(".ld-fork")).not.toBeNull();
  me = ME;
  root?.emit("keys/loaded", ME);
  await vi.waitFor(() => expect(fake.asked).toHaveLength(1));
});

test("the hold is on 同网 only while someone looks: it opens with the first and closes with the last, and opens again", async () => {
  const fake = modelOf();
  const hold = nearbyOf(fake.model, () => ME);
  expect(fake.asked).toEqual([]);
  const one = hold.source.subscribe(() => {});
  const two = hold.source.subscribe(() => {});
  await flush();
  expect(fake.asked).toHaveLength(1);
  expect(hold.source.getSnapshot().state).toBe("open");
  expect(fake.placed).toEqual([{ code: "", cell: "" }]);
  one();
  expect(fake.closed()).toBe(0);
  two();
  expect(fake.closed()).toBe(1);
  expect(hold.source.getSnapshot().state).toBe("opening");
  const three = hold.source.subscribe(() => {});
  await flush();
  expect(fake.asked).toHaveLength(2);
  hold.dispose();
  expect(fake.closed()).toBe(2);
  three();
  // Off for good: looking again opens nothing.
  hold.source.subscribe(() => {})();
  await flush();
  expect(fake.asked).toHaveLength(2);
});

test("a network the city's host holds as many devices on as may see one another: the hold says it is crowded", async () => {
  const fake = modelOf();
  const model: LocalModel = {
    ...fake.model,
    open: async () => {
      throw Object.assign(new Error("too many devices on this network"), { word: "crowded" });
    },
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const hold = nearbyOf(model, () => ME);
  hold.source.subscribe(() => {});
  await flush();
  expect(hold.source.getSnapshot().state).toBe("crowded");
  hold.dispose();
});

test("a device without 同网: the hold says so, and asks again only when the page is opened again", async () => {
  const fake = modelOf();
  let tried = 0;
  const model: LocalModel = {
    ...fake.model,
    open: async () => {
      tried += 1;
      throw new Error("a nearby transport is not given to apps yet");
    },
  };
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const hold = nearbyOf(model, () => ME);
  const off = hold.source.subscribe(() => {});
  await flush();
  expect(hold.source.getSnapshot().state).toBe("none");
  expect(tried).toBe(1);
  off();
  hold.source.subscribe(() => {});
  await flush();
  expect(tried).toBe(2);
  hold.dispose();
});

test("a code asks where the device is and tells 同网 only its cell; taking the code away stops asking", async () => {
  const fake = modelOf();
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
  const hold = nearbyOf(fake.model, () => ME);
  hold.source.subscribe(() => {});
  await flush();
  hold.setCode("1234");
  expect(hold.source.getSnapshot()).toMatchObject({ code: "1234", spot: "on" });
  expect(fake.placed.at(-1)).toEqual({ code: "1234", cell: "w4rqqbr" });
  hold.setCode("");
  expect(cleared).toEqual([7]);
  expect(hold.source.getSnapshot()).toMatchObject({ code: "", spot: "" });
  expect(fake.placed.at(-1)).toEqual({ code: "", cell: "" });
  hold.dispose();
});

test("what comes in is unframed and kept as received; a picture is shown from its bytes, saved while the page holds it", async () => {
  const fake = modelOf();
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:picture");
  const revoked = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
  const clicked: [string, string][] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push([this.download, this.href]);
  });
  const hold = nearbyOf(fake.model, () => ME);
  hold.source.subscribe(() => {});
  await flush();
  const how = fake.how();
  how.onGot({ who: BOB, name: "Bob", data: pack({ kind: "text" }, new TextEncoder().encode("你好")), via: "relay" });
  how.onGot({
    who: BOB,
    name: "Bob",
    data: pack({ kind: "file", name: "猫.png", type: "image/png" }, new Uint8Array([1, 2])),
    via: "direct",
  });
  // Not a frame: nothing is kept.
  how.onGot({ who: BOB, name: "Bob", data: new Uint8Array([0, 0, 0, 99, 1]), via: "direct" });
  await flush();
  expect(fake.noted).toEqual([
    { dir: "in", who: BOB, name: "Bob", via: "relay", kind: "text", file: "", type: "", size: 6, text: "你好" },
    { dir: "in", who: BOB, name: "Bob", via: "direct", kind: "file", file: "猫.png", type: "image/png", size: 2, text: "" },
  ]);
  expect(hold.source.getSnapshot().thumbs).toEqual({ e2: "blob:picture" });
  expect(hold.save("e2")).toBe(true);
  expect(clicked).toEqual([["猫.png", "blob:picture"]]);
  // Kept by an earlier page: its bytes went with it.
  expect(hold.save("e0")).toBe(false);
  hold.dispose();
  expect(revoked).toHaveBeenCalledWith("blob:picture");
  expect(hold.save("e2")).toBe(false);
});

test("a text and a file go framed to the person and are kept as sent; one too big is refused before it is read", async () => {
  const fake = modelOf();
  const hold = nearbyOf(fake.model, () => ME);
  expect(await hold.sendText(BOB_AT, "你好")).toBe("closed");
  hold.source.subscribe(() => {});
  await flush();
  fake.how().onPeers([{ who: BOB, name: "Bob", endpoint: BOB_AT }]);
  expect(await hold.sendText(BOB_AT, "你好")).toBe("sent");
  expect(hold.source.getSnapshot().busy).toEqual({ [BOB_AT]: "direct" });
  const file = new File([new Uint8Array([1, 2, 3])], "a.bin", { type: "application/octet-stream" });
  expect(await hold.sendFile(BOB_AT, file)).toBe("sent");
  const frames = fake.sent.map((s) => {
    const { head, body } = unpack(s.data);
    return [s.endpoint, head, [...body]] as [string, Head, number[]];
  });
  expect(frames).toEqual([
    [BOB_AT, { kind: "text" }, [...new TextEncoder().encode("你好")]],
    [BOB_AT, { kind: "file", name: "a.bin", type: "application/octet-stream" }, [1, 2, 3]],
  ]);
  await flush();
  expect(fake.noted).toEqual([
    { dir: "out", who: BOB, name: "Bob", via: "direct", kind: "text", file: "", type: "", size: 6, text: "你好" },
    { dir: "out", who: BOB, name: "Bob", via: "direct", kind: "file", file: "a.bin", type: "application/octet-stream", size: 3, text: "" },
  ]);
  const big = {
    name: "big.bin",
    type: "",
    size: MAX_MB * 1e6 + 1,
    arrayBuffer: () => Promise.reject(new Error("read")),
  } as unknown as File;
  expect(await hold.sendFile(BOB_AT, big)).toBe("big");
  expect(fake.sent).toHaveLength(2);
  hold.dispose();
});

test("one that fails is said, kept nowhere, and nothing stays beside the person", async () => {
  const fake = modelOf({ sends: new Error("unreachable") });
  const hold = nearbyOf(fake.model, () => ME);
  hold.source.subscribe(() => {});
  await flush();
  fake.how().onPeers([{ who: BOB, name: "Bob", endpoint: BOB_AT }]);
  expect(await hold.sendText(BOB_AT, "你好")).toBe("failed");
  expect(hold.source.getSnapshot().busy).toEqual({});
  expect(fake.noted).toEqual([]);
  hold.dispose();
});

test("with no network, the page opens on the app's own model, lists what this device kept, and keeps more", async () => {
  const device = start(local, { me: ME, now: AT, offline: true });
  const model = device.model<LocalModel>("local");
  await model.note({ dir: "in", who: BOB, name: "Bob", kind: "text", file: "", type: "", size: 6, text: "上次的", via: "direct" });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const { box } = await up(model, { did: () => ME });
  // The test device has no 同网.
  await vi.waitFor(() => expect(box.querySelector("[data-people]")?.textContent).toBe("同网服务未开启"));
  expect([...box.querySelectorAll(".ld-got .ld-text")].map((e) => e.textContent)).toEqual(["上次的"]);
  await model.note({ dir: "in", who: BOB, name: "Bob", kind: "text", file: "", type: "", size: 6, text: "这次的", via: "direct" });
  await vi.waitFor(() => expect([...box.querySelectorAll(".ld-got .ld-text")].map((e) => e.textContent)).toEqual(["这次的", "上次的"]));
});
