// @vitest-environment happy-dom
//
// What 水钟's interface plugin does with the browser, in its `apply`
// (client/index.ts): this opening is taken once the loading page is gone, and
// only once; a network test asks the page's own host and keeps what it
// measured, and says what went wrong; an export downloads, or in a frame is
// handed back to be shown. On dsh's registry the plugin comes up with the
// app's model, draws in `main`, and goes with the app.

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { takeOnce } from "../src/client/measure.ts";
import type { ClockFace } from "../src/client/page.tsx";
import type { ClockEntry, ClockModel } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

/** A model as 水钟 hands it over, kept in memory, saying what it was asked. */
function model(entries: ClockEntry[] = []) {
  const log = cell<readonly ClockEntry[]>(entries);
  const added: ClockEntry[] = [];
  const m: ClockModel = {
    sources: { log },
    async add(entry) {
      if (entry.kind === "boot" && log.getSnapshot().some((e) => e.kind === "boot" && e.at === entry.at)) return false;
      added.push(entry);
      log.set([...log.getSnapshot(), entry]);
      return true;
    },
    async clear() {
      log.set([]);
    },
  };
  return { model: m, added };
}

/** The page's layer, the app handing `m` through the door, and the plugin; answers the face the plugin registered. */
async function up(m: ClockModel): Promise<ClockFace> {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  await framed(root);
  await root.plugin(UiService);
  await root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("clock", m) }, "clock"));
  await root.plugin(client);
  await vi.waitFor(() => expect(root?.ui.has("clock")).toBe(true));
  const entry = root.slots.entriesOfSlot("main").find((e) => e.options.key === "clock");
  return entry?.inject?.() as unknown as ClockFace;
}

test("this opening is taken once the loading page is gone, and only once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  performance.mark("pol:landed");
  const { model: m, added } = model();
  const at = Math.round(performance.timeOrigin);
  const stop = takeOnce(m);
  await vi.advanceTimersByTimeAsync(6000);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({ kind: "boot", at });
  stop();
  // The same page again: counted already, nothing more.
  takeOnce(m)();
  const again = takeOnce(m);
  await vi.advanceTimersByTimeAsync(6000);
  again();
  expect(added).toHaveLength(1);
});

test("a network test asks the page's own host, and keeps what it measured; the page hears it is under way", async () => {
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    asked.push(url);
    return new Response("ok");
  });
  const { model: m, added } = model();
  const face = await up(m);
  const busy: boolean[] = [];
  face.hooks.probing.subscribe(() => busy.push(face.hooks.probing.getSnapshot()));
  await face.probe();
  expect(busy).toEqual([true, false]);
  expect(asked.filter((u) => u.startsWith("/.well-known/pol-city?probe="))).toHaveLength(3);
  expect(asked.some((u) => u.startsWith("/?probe="))).toBe(true);
  expect(asked.some((u) => u.startsWith("/.well-known/zu-recs?type=notice%2Fpost"))).toBe(true);
  expect(added.at(-1)).toMatchObject({ kind: "probe", html: { bytes: 2 } });
});

test("a network test that fails rejects, for the page to say so, and is not under way any more", async () => {
  vi.stubGlobal("fetch", async () => {
    throw new TypeError("Failed to fetch");
  });
  const { model: m, added } = model();
  const face = await up(m);
  await expect(face.probe()).rejects.toThrow("Failed to fetch");
  expect(face.hooks.probing.getSnapshot()).toBe(false);
  expect(added.filter((e) => e.kind === "probe")).toEqual([]);
});

test("an export downloads a file; in a frame it is handed back to be shown", async () => {
  const { model: m } = model([{ kind: "probe", at: Date.UTC(2026, 10, 18), rtt: 42 }]);
  const face = await up(m);
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.download);
  });
  expect(face.exportJson()).toBeUndefined();
  expect(face.exportCsv()).toBeUndefined();
  expect(clicked.map((name) => name.replace(/\d+/, "N"))).toEqual(["sibian-clock-N.json", "sibian-clock-N.csv"]);

  vi.stubGlobal("top", {});
  const dump = face.exportCsv();
  expect(dump?.text.split("\n")[0]).toMatch(/^at,kind,cold,sw,connect_ms/);
  expect(dump?.text).toContain("2026-11-18T00:00:00.000Z,probe,,,");
});

test("registers ClockPage with defineStore and renders city.bar and city.line in the frame", async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  const { model: m } = model([{ kind: "probe", at: Date.UTC(2026, 10, 18), rtt: 42 }]);
  await root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("clock", m) }, "clock"));
  await root.plugin(client);
  await vi.waitFor(() => expect(root?.ui.has("clock")).toBe(true));
  frame.open("clock");
  await vi.waitFor(() => expect(frame.box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector(".city-line")).not.toBeNull();
  const clearBtn = frame.box.querySelector(".ck-data .danger") as HTMLElement | null;
  expect(clearBtn?.textContent).toBe("清空");
  clearBtn?.click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("清空本机记录？"));
});
