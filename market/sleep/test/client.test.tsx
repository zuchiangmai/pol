// @vitest-environment happy-dom
//
// 睡眠's interface plugin (client/index.ts) and its import (client/importer.ts).
// On dsh's registry the plugin comes up with the app's model, draws the page
// in `main` under the layout's frame, and goes with the app, taking the page
// off. The import, on the page's side: a worker reads the file, its progress
// is the source `job`, the nights it finds are kept by the model, and what
// went wrong is said in V0.2's words; one import at a time. With no network
// the page opens on the app's own model, shows the nights this device kept,
// and a share is written and marked as not sent.

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { UiService } from "@pol/ui";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { type ImportWorker, importerOf, type Said } from "../src/client/importer.ts";
import * as client from "../src/client/index.ts";
import * as sleep from "../src/index.ts";
import type { SleepFeed, SleepMine, SleepModel, SleepNight } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const EMPTY: SleepMine = { loaded: true, broken: false, meta: null, days: [], nights: new Map() };

/** A model as 睡眠 hands it over, kept in memory, saying what it was asked. */
function modelOf() {
  const kept: { kind: string; nights: readonly SleepNight[] }[] = [];
  const model: SleepModel = {
    sources: { mine: cell(EMPTY), feed: cell<SleepFeed>({ city: "", shares: [] }) },
    keep: async (kind, nights) => {
      kept.push({ kind, nights });
      return nights.length;
    },
    wipe: async () => {},
    share: async () => {
      throw new Error("仅本城居民可分享");
    },
    say: async () => false,
    off: async () => false,
  };
  return { model, kept };
}

/** The page's layer (in `city`, as `held` holds it, when given), the app handing `m` through the door, and the plugin. */
async function up(m: SleepModel, held?: { readonly did: string; readonly city: unknown }) {
  root = new Context();
  root.provide("keys", { did: () => data.ME });
  if (held) root.provide("city", held.city);
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, held ? { city: held.did, label: data.CITY_NAME } : {});
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("sleep")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("sleep", m) }, "sleep"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("sleep")).toBe(true));
  const { box } = frame;
  frame.open("sleep");
  await vi.waitFor(() => expect(box.querySelector(".sl-top")).not.toBeNull(), { timeout: 5000 });
  return { app, box, frame };
}

test("the plugin comes up with the app's model, draws the page in main, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, box } = await up(model);
  // Beside the shell's own pages (shell.*), the app's page under its name.
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["sleep"]);
  expect(box.querySelector(".sl-say-one")?.textContent).toBe("暂无睡眠数据");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".sl")).toBeNull());
  expect(root?.ui.has("sleep")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "sleep")).toBe(false);
});

/** A worker as the importer drives one, answering as the test tells it. */
function workerOf() {
  const asked: Blob[] = [];
  let terminated = 0;
  const w: ImportWorker & { say(said: Said): void; fail(): void } = {
    onmessage: null,
    onerror: null,
    postMessage: ({ file }) => void asked.push(file),
    terminate: () => {
      terminated += 1;
    },
    say: (said) => w.onmessage?.({ data: said } as MessageEvent<Said>),
    fail: () => w.onerror?.({ message: "boom" } as ErrorEvent),
  };
  return { w, asked, terminated: () => terminated };
}

test("an import reads the file in a worker, says how far it got, and hands the nights it found to the model", async () => {
  const { model, kept } = modelOf();
  const fake = workerOf();
  const importer = importerOf(model, () => fake.w);
  const file = new Blob(["<?xml"]);
  const said: (number | null)[] = [];
  importer.job.subscribe(() => said.push(importer.job.getSnapshot()?.p ?? null));

  const done = importer.importFile(file);
  expect(fake.asked).toEqual([file]);
  expect(importer.job.getSnapshot()).toEqual({ p: 0 });
  // One at a time: another file while this one is read is not read.
  expect(await importer.importFile(new Blob(["x"]))).toBeNull();
  fake.w.say({ p: 0.5 });
  fake.w.say({ done: { kind: "apple", nights: [data.NIGHTS[0] as SleepNight, data.NIGHTS[1] as SleepNight] } });
  expect(await done).toBe(2);
  expect(kept.map((k) => [k.kind, k.nights.map((n) => n.day)])).toEqual([["apple", ["2026-11-08", "2026-11-09"]]]);
  expect(said).toEqual([0, 0.5, null]);
  expect(fake.terminated()).toBe(1);
});

test("what the worker could not read, and nights that could not be kept, are said in V0.2's words", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { model } = modelOf();
  const cases: [(w: ReturnType<typeof workerOf>["w"]) => void, string][] = [
    [(w) => w.say({ err: "nosleep" }), "文件中没有睡眠数据"],
    [(w) => w.say({ err: "broken" }), "文件已损坏，请重新导出"],
    [(w) => w.say({ err: "unknown" }), "无法识别此文件"],
    [(w) => w.fail(), "无法识别此文件"],
  ];
  for (const [then, words] of cases) {
    const fake = workerOf();
    const importer = importerOf(model, () => fake.w);
    const done = importer.importFile(new Blob(["x"]));
    then(fake.w);
    await expect(done).rejects.toThrow(words);
    expect(importer.job.getSnapshot()).toBeNull();
    expect(fake.terminated()).toBe(1);
  }
  const full = workerOf();
  const importer = importerOf({ keep: () => Promise.reject(new Error("QuotaExceededError")) }, () => full.w);
  const done = importer.importFile(new Blob(["x"]));
  full.w.say({ done: { kind: "hc", nights: [data.NIGHTS[0] as SleepNight] } });
  await expect(done).rejects.toThrow("存储空间不足");

  // The page goes while a file is read: the worker is stopped.
  const left = workerOf();
  const gone = importerOf(model, () => left.w);
  void gone.importFile(new Blob(["x"]));
  gone.dispose();
  expect(left.terminated()).toBe(1);
  expect(gone.job.getSnapshot()).toBeNull();
});

test("with no network, the page opens on the app's own model, shows the nights kept, and a share is kept and marked unsent", async () => {
  const device = start(sleep, { me: data.ME, offline: true, now: data.NOW });
  const model = device.model<SleepModel>("sleep");
  await device.settle();
  await model.keep("apple", data.NIGHTS as SleepNight[]);
  const { box, frame } = await up(model, { did: "did:zu:city", city: device.ctx.city });
  await vi.waitFor(() => expect(box.querySelector(".sl-dur")?.textContent).toBe("7 小时 37 分"));
  expect(box.querySelector(".sl-import .meta")?.textContent).toContain("Apple 健康");
  expect(box.querySelector(".sl-to")?.textContent).toBe(`发送至「${data.CITY_NAME}」`);

  // The person lives in the city: the night is shared, written on this device first.
  await act(async () => (box.querySelector(".sl-share .btn.primary") as HTMLButtonElement).click());
  await device.settle();
  expect(device.records("sleep/share").map((r) => r.header.key)).toEqual(["2026-11-18"]);
  await vi.waitFor(() => expect(box.querySelector(".sl-share .chip.ok")?.textContent).toBe("已分享"));
  frame.open("sleep", "city");
  await vi.waitFor(() => expect(box.querySelector(".sl")?.getAttribute("data-tab")).toBe("city"));
  expect(box.querySelector(".sl-feed .sl-row .unsent")).not.toBeNull();
});
