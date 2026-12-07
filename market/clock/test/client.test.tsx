// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { takeOnce } from "../src/client/browser.ts";
import * as client from "../src/client/index.ts";
import type { ClockFace } from "../src/client/page.tsx";
import { type ClockProbeOutput, clockCommands } from "../src/commands.ts";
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

const AT = Date.UTC(2026, 10, 18);

function model(entries: ClockEntry[] = [], options: { readonly failProbe?: Error } = {}) {
  const log = cell<readonly ClockEntry[]>(entries);
  const probing = cell(false);
  const added: ClockEntry[] = [];
  const add = async (entry: ClockEntry): Promise<boolean> => {
    if (entry.kind === "boot" && log.getSnapshot().some((e) => e.kind === "boot" && e.at === entry.at)) return false;
    added.push(entry);
    log.set([...log.getSnapshot(), entry]);
    return true;
  };
  const clear = async (): Promise<void> => {
    log.set([]);
  };
  const commands = clockCommands({
    readLog: async () => log.getSnapshot(),
    isProbing: () => probing.getSnapshot(),
    now: () => AT,
    city: () => ({ id: "did:zu:city", name: "City", loaded: true }),
    async recordEntry(entry) {
      const recorded = await add(entry);
      return { recorded, total: log.getSnapshot().length };
    },
    async runProbe(rounds): Promise<ClockProbeOutput> {
      probing.set(true);
      try {
        if (options.failProbe) throw options.failProbe;
        const entry: ClockEntry = { kind: "probe", at: AT, rtt: 24, rate: 512 };
        await add(entry);
        return { at: AT, rtt: 24, rate: 512, rounds, boardMs: 5, boardBytes: 128, noticeCount: 1, cityDid: "did:zu:city" };
      } finally {
        probing.set(false);
      }
    },
    async clearLog() {
      const prev = log.getSnapshot().length;
      await clear();
      return prev;
    },
  });
  const m: ClockModel = {
    sources: { log, probing },
    commands,
    add,
    clear,
  };
  return { model: m, added };
}

async function up(m: ClockModel): Promise<ClockFace> {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.clock", m) }, "clock"));
  await root.use(client);
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "clock")).toBe(true));
  const entry = root.slots.entriesOfSlot("main").find((e) => e.options.key === "clock");
  return entry?.inject?.() as unknown as ClockFace;
}

test("this opening is taken once the loading page is gone, and only once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  performance.mark("pol:landed");
  const { model: m, added } = model();
  const at = Math.round(performance.timeOrigin);
  const recordBoot = (payloadJson: string, bootAt: number) => m.commands.record.run({ kind: "boot", at: bootAt, payloadJson });
  const stop = takeOnce(m.sources.log, recordBoot);
  await vi.advanceTimersByTimeAsync(6000);
  expect(added).toHaveLength(1);
  expect(added[0]).toMatchObject({ kind: "boot", at });
  stop();
  takeOnce(m.sources.log, recordBoot)();
  const again = takeOnce(m.sources.log, recordBoot);
  await vi.advanceTimersByTimeAsync(6000);
  again();
  expect(added).toHaveLength(1);
});

test("a network test runs through model.commands.probe and reports probing state transitions", async () => {
  const { model: m, added } = model();
  const face = await up(m);
  const busy: boolean[] = [];
  face.hooks.probing.subscribe(() => busy.push(face.hooks.probing.getSnapshot()));
  const res = await face.probe();
  expect(res.ok).toBe(true);
  expect(busy).toEqual([true, false]);
  expect(added.at(-1)).toMatchObject({ kind: "probe", rtt: 24 });
});

test("a network test that fails returns an error outcome and clears probing state", async () => {
  const { model: m, added } = model([], { failProbe: new TypeError("Failed to fetch") });
  const face = await up(m);
  const res = await face.probe();
  expect(res.ok).toBe(false);
  if (!res.ok) expect(res.error.messageKey).not.toBe("");
  expect(face.hooks.probing.getSnapshot()).toBe(false);
  expect(added.filter((e) => e.kind === "probe")).toEqual([]);
});

test("an export downloads a file; in a frame it is handed back to be shown", async () => {
  const { model: m } = model([{ kind: "probe", at: AT, rtt: 42 }]);
  const face = await up(m);
  const clicked: string[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push(this.download);
  });
  expect(await face.exportJson()).toBeUndefined();
  expect(await face.exportCsv()).toBeUndefined();
  expect(clicked.map((name) => name.replace(/\d+/, "N"))).toEqual(["sibian-clock-N.json", "sibian-clock-N.csv"]);

  vi.stubGlobal("top", {});
  const dump = await face.exportCsv();
  expect(dump?.text.split("\n")[0]).toMatch(/^at,kind,cold,sw,connect_ms/);
  expect(dump?.text).toContain("2026-11-18T00:00:00.000Z,probe,,,");
});

test("registers ClockPage with defineStore and renders city.bar and city.line in the frame", async () => {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  const { model: m } = model([{ kind: "probe", at: AT, rtt: 42 }]);
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.clock", m) }, "clock"));
  await root.use(client);
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "clock")).toBe(true));
  frame.open("clock");
  await vi.waitFor(() => expect(frame.box.querySelector(".v2bar")).not.toBeNull(), { timeout: 5000 });
  expect(frame.box.querySelector(".city-line")).not.toBeNull();
  const clearBtn = frame.box.querySelector(".ck-data .danger") as HTMLElement | null;
  expect(clearBtn?.textContent).toBe("清空");
  clearBtn?.click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet-title")?.textContent).toBe("清空本机记录？"));
});
