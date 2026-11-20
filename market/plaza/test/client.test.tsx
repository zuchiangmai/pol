// @vitest-environment happy-dom
//
// 广场's interface plugin on dsh's registry (client/index.ts): it comes up
// once the app hands its model, registers the app's page under its name in
// `main`, draws the sheet of choosing at /plaza/pick and closes it on Esc,
// gives the page the minute, and goes with the app, its registration, its
// timer and its listener with it. With no network the page opens on the
// app's own model, shows what this device holds, and a curator's choice is
// kept on this device and followed by the wall.

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { UiService } from "@pol/ui";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { type Framed, framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { PlazaFace } from "../src/client/page.tsx";
import * as plaza from "../src/index.ts";
import type { Band, Plaza, PlazaModel } from "../src/model.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const NOW = Date.UTC(2026, 10, 18, 12);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

let root: Context | undefined;
afterEach(async () => {
  vi.useRealTimers();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const band = (id: string, title: string, shown: boolean): Band => ({
  id,
  title,
  start: NOW - DAY,
  end: NOW - DAY + 2 * HOUR,
  tz: "",
  place: "",
  state: "",
  href: `/events/${id}`,
  count: 0,
  mats: [],
  shown,
});

/** A model as 广场 hands it over, kept in memory, saying what it was asked to show. */
function modelOf(mine = true) {
  const source = cell<Plaza>({
    city: { id: CITY, name: "测试城", count: 3 },
    coming: [],
    bands: [band(`${HOST}~stars`, "观星夜", true), band(`${HOST}~books`, "读书会", false)],
    mine,
  });
  const shows: [string, boolean][] = [];
  const model: PlazaModel = {
    sources: { plaza: source },
    async show(id, on) {
      shows.push([id, on]);
      const was = source.getSnapshot();
      source.set({ ...was, bands: was.bands.map((b) => (b.id === id ? { ...b, shown: on } : b)) });
      return true;
    },
  };
  return { model, shows };
}

/** The page's layer, the app handing `m` through the door, and the plugin. */
async function up(m: PlazaModel): Promise<{ app: ReturnType<Context["plugin"]>; frame: Framed; face: () => PlazaFace }> {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("plaza")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("plaza", m) }, "plaza"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("plaza")).toBe(true));
  const face = (): PlazaFace => {
    const [entry] = root?.slots.entriesOfSlot("main").filter((e) => e.options.key === "plaza") ?? [];
    return entry?.inject?.() as unknown as PlazaFace;
  };
  return { app, frame, face };
}

const texts = (box: HTMLElement, selector: string): string[] => [...box.querySelectorAll(selector)].map((e) => e.textContent ?? "");

test("the plugin comes up with the app's model, draws the page in main under plaza, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  // Beside the shell's own pages (shell.*), the app's page under its name.
  expect(root?.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual(["plaza"]);
  const { box } = frame;
  frame.open("plaza");
  await vi.waitFor(() => expect(box.querySelector(".pz-bar .pz-city")?.textContent).toBe("测试城"), { timeout: 5000 });
  expect(texts(box, ".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜"]);
  expect(box.querySelector(".pz-curate span")?.textContent).toBe("已呈现 1 场");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".pz")).toBeNull());
  expect(root?.ui.has("plaza")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "plaza")).toBe(false);
});

test("at /plaza/pick a curator chooses through the model, and Esc closes the sheet only while it is open", async () => {
  const { model, shows } = modelOf();
  const { frame } = await up(model);
  const { box } = frame;
  const listened = vi.spyOn(window, "addEventListener");
  const unlistened = vi.spyOn(window, "removeEventListener");
  frame.open("plaza", "pick");
  await vi.waitFor(() => expect(texts(box, ".pz-cands b")).toEqual(["观星夜", "读书会"]), { timeout: 5000 });
  expect(listened.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
  const key = box.querySelector(".pz-cands li:last-child button") as HTMLElement;
  expect(key.textContent).toBe("呈现");
  await act(async () => key.click());
  expect(shows).toEqual([[`${HOST}~books`, true]]);
  await vi.waitFor(() => expect(box.querySelector(".pz-curate span")?.textContent).toBe("已呈现 2 场"));

  // Esc goes back to the wall: the layout is asked for /plaza, and the sheet's listener is taken off as it closes.
  const went = vi.spyOn(root?.layout as { go(path: string): void }, "go");
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(went).toHaveBeenCalledWith("/plaza");
  frame.open("plaza");
  await vi.waitFor(() => expect(box.querySelector(".pz-pick")).toBeNull());
  expect(unlistened.mock.calls.filter(([type]) => type === "keydown")).toHaveLength(1);
});

test("the page is given the minute: it moves on while the app is up, and stops with it", async () => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
  vi.setSystemTime(NOW);
  const { model } = modelOf(false);
  const { app, face } = await up(model);
  const now = face().hooks.now;
  expect(now.getSnapshot()).toBe(NOW);
  vi.advanceTimersByTime(60_000);
  expect(now.getSnapshot()).toBe(NOW + 60_000);
  await app.dispose();
  expect(vi.getTimerCount()).toBe(0);
});

test("with no network, the page opens on the app's own model, shows what this device holds, and a curator's choice is kept", async () => {
  const device = start(plaza, { me: HOST, roles: ["curator"], residents: [HOST], now: NOW, offline: true });
  device.seed(HOST, {
    type: "ev/event",
    key: "stars",
    to: CITY,
    body: { title: "观星夜", start: NOW - DAY, end: NOW - DAY + 2 * HOUR, place: "天台", about: "" },
  });
  device.seed(HOST, {
    type: "ev/event",
    key: "books",
    to: CITY,
    body: { title: "读书会", start: NOW - 3 * DAY, end: NOW - 3 * DAY + 2 * HOUR, place: "", about: "" },
  });
  device.seed(HOST, { type: "arc/item", key: "n1", to: CITY, body: { kind: "note", title: "观后感", text: "", event: `${HOST}~stars` } });
  device.seed(HOST, { type: "arc/item", key: "n2", to: CITY, body: { kind: "note", title: "读书笔记", text: "", event: `${HOST}~books` } });
  const model = device.model<PlazaModel>("plaza");
  await device.settle();
  const { frame } = await up(model);
  const { box } = frame;
  frame.open("plaza", "pick");
  await vi.waitFor(() => expect(texts(box, ".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜", "读书会"]), { timeout: 5000 });

  // Nothing chosen yet, every band is presented: taking one off chooses the others, on this device.
  const key = [...box.querySelectorAll(".pz-cands li")]
    .find((li) => li.querySelector("b")?.textContent === "读书会")
    ?.querySelector("button");
  await act(async () => key?.click());
  await vi.waitFor(() => expect(texts(box, ".pz-band:not(.pz-gauge) h3")).toEqual(["观星夜"]));
  expect(box.querySelector(".pz-curate span")?.textContent).toBe("已呈现 1 场");
});
