// @vitest-environment happy-dom
//
// 策展's interface plugin on dsh's registry (client/index.ts): it comes up
// once the app hands its model, registers the app's page under its name in
// `main` with the four places it leaves for other apps, says what an action
// throws in the person's words (here English), puts its lines into the places
// 活动 and 大使馆 leave for it once they are there, and goes, its entries and
// what fills its places with it, when the app unloads. What it does on the
// page's side (apply): the address it copies for others is the city's, as
// its door last told this device.

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { CurateFace } from "../src/client/kit.ts";
import type { CurateModel, CurateSnap } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  localStorage.removeItem("sibian:site");
  document.body.replaceChildren();
});

const PLACES = ["curate.review", "curate.row", "curate.place", "curate.section"];

/** A model as 策展 hands it over, kept in memory; every step is refused, as the app refuses one not in office. */
function modelOf(): CurateModel {
  const snap: CurateSnap = {
    loaded: true,
    me: data.ME,
    city: data.CITY_OF,
    office: "curator",
    world: new Map(data.EVENTS.map((e) => [e.id, e])),
    log: data.LOG,
    online: true,
  };
  const no = async (): Promise<never> => {
    throw new Error("仅协调者和策展人可访问");
  };
  return {
    sources: { curate: cell(snap) },
    tile: cell({ waiting: 3, label: "3 场待审核" }),
    pass: no,
    decline: no,
    bin: no,
    setHosts: no,
    addPlace: no,
    removePlace: no,
    setAllowVisitors: no,
  };
}

/** The page's layer, the app handing `m` through the door, and the plugin. */
async function up(m: CurateModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("curate")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("curate", m) }, "curate"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("curate")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "curate");
  return { app, frame, face: entry?.inject?.() as unknown as CurateFace };
}

test("the plugin comes up with the app's model, draws 策展 in main, says a refusal in the person's words, and goes with the app", async () => {
  const { app, face, frame } = await up(modelOf());
  const { box } = frame;
  frame.open("curate", `${data.CITY}/inbox`);
  await vi.waitFor(() => expect(box.querySelector(".cu-rail")).not.toBeNull(), { timeout: 5000 });
  expect(box.querySelector(".cu-rail .cu-standing b")?.textContent).toBe(data.CITY_NAME);
  const search = box.querySelector(".cu-find input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "夜跑");
  search.dispatchEvent(new Event("input", { bubbles: true }));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".cu")).toBeNull());
  frame.open("curate", `${data.CITY}/inbox`);
  await vi.waitFor(() => expect((box.querySelector(".cu-find input") as HTMLInputElement | null)?.value).toBe("夜跑"));
  await expect(face.pass([data.READING])).rejects.toThrow(/^Only coordinators and curators can/);
  // The tile's count is the model's, on the desktop's tile while the app hands it and the desktop draws the tile.
  root?.ui.tile("curate").subscribe(() => {});
  expect(root?.ui.tile("curate").getSnapshot()?.waiting).toBe(3);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".cu")).toBeNull());
  expect(root?.ui.has("curate")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "curate")).toBe(false);
  expect(root?.ui.tile("curate").getSnapshot()).toBeUndefined();
});

/** A registry another app fills 策展's places with, and declares its own in. */
interface AnyPlace {
  register(options: object, component: unknown): () => void;
  inject(name: string, callback: () => () => void): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const TestBlock = ({ sub }: { readonly sub: string }): ReactNode => createElement("p", null, sub);
const EmptyPage = (): ReactNode => null;

test("another app's block goes into each place 策展 leaves once 策展's page is there, and leaves with it", async () => {
  const { app } = await up(modelOf());
  const slots = root?.slots as unknown as AnyPlace;
  for (const name of PLACES) slots.inject(name, () => slots.register({ name, id: "other" }, TestBlock));
  for (const name of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(name).map((e) => e.options.id)).toEqual(["other"]));
  await app.dispose();
  for (const name of PLACES) await vi.waitFor(() => expect(slots.entriesOfSlot(name)).toEqual([]));
});

test("策展's lines go into 活动's and 大使馆's places once their pages declare them, and leave with 策展", async () => {
  const { app } = await up(modelOf());
  const slots = root?.slots as unknown as AnyPlace;
  expect(slots.entriesOfSlot("events.curate")).toEqual([]);
  // The pages of 活动 and 大使馆, as each registers in main with the places it leaves.
  slots.register(
    { name: "main", key: "events", children: { "events.curate": { kind: "list", scope: "root" } }, inject: () => ({}) },
    EmptyPage,
  );
  slots.register(
    { name: "main", key: "embassy", children: { "embassy.today": { kind: "list", scope: "root" } }, inject: () => ({}) },
    EmptyPage,
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.curate").map((e) => e.options.id)).toEqual(["curate"]));
  await vi.waitFor(() => expect(slots.entriesOfSlot("embassy.today").map((e) => e.options.id)).toEqual(["curate"]));
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.curate")).toEqual([]));
  expect(slots.entriesOfSlot("embassy.today")).toEqual([]);
});

test("the address copied for others is the city's, as its door last told this device", async () => {
  const { face } = await up(modelOf());
  expect(face.publicUrl(`/events/${data.READING.id}`)).toBe(new URL(`/events/${data.READING.id}`, `${location.origin}/`).href);
  localStorage.setItem("sibian:site", JSON.stringify({ at: location.origin, canonical: "https://city.example", aliases: [] }));
  expect(face.publicUrl(`/events/${data.READING.id}`)).toBe(`https://city.example/events/${encodeURI(data.READING.id)}`);
  // Another site's word for this one is not taken.
  localStorage.setItem("sibian:site", JSON.stringify({ at: "https://elsewhere.example", canonical: "https://city.example", aliases: [] }));
  expect(face.publicUrl("/events/x")).toBe(`${location.origin}/events/x`);
});
