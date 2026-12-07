// @vitest-environment happy-dom

import { cell, refusal } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { tilesOf } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { CurateFace } from "../src/client/kit.ts";
import { curateCommands } from "../src/commands.ts";
import type { CurateFormsSnap, CurateModel, CurateSnap } from "../src/model.ts";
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
    throw refusal("Only coordinators and curators can open this.");
  };
  const emptyForms: CurateFormsSnap = { loaded: true, online: true, defs: new Map(), feedback: [], applications: [], vetting: [] };
  const commands = curateCommands({
    readSnap: async () => snap,
    readForms: async () => emptyForms,
    pass: no,
    decline: no,
    bin: no,
    setHosts: no,
    addPlace: no,
    removePlace: no,
    setAllowVisitors: no,
    reviewEvent: no,
    reviewApplication: no,
    setFormOpen: no,
  });
  return {
    sources: { curate: cell(snap) },
    commands,
    tile: cell({ waiting: 3, label: "3 场待审核" }),
    pass: no,
    decline: no,
    bin: no,
    setHosts: no,
    addPlace: no,
    removePlace: no,
    setAllowVisitors: no,
    reviewEvent: no,
  };
}

async function up(m: CurateModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "curate")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.curate", m) }, "curate"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "curate")).toBe(true));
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
  const tiles = root ? tilesOf(root) : undefined;
  tiles?.("curate").subscribe(() => {});
  expect(tiles?.("curate").getSnapshot()?.waiting).toBe(3);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".cu")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "curate")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "curate")).toBe(false);
  expect(tiles?.("curate").getSnapshot()).toBeUndefined();
});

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

test("策展's review line and duty go into 活动's banner and duties, and its today row into 大使馆's, once their pages declare them, and leave with 策展", async () => {
  const { app } = await up(modelOf());
  const slots = root?.slots as unknown as AnyPlace;
  expect(slots.entriesOfSlot("events.banner")).toEqual([]);
  slots.register(
    {
      name: "main",
      key: "events",
      children: {
        "events.banner": { kind: "list", scope: "root" },
        "events.duties": { kind: "list", scope: "root" },
      },
      inject: () => ({}),
    },
    EmptyPage,
  );
  slots.register(
    { name: "main", key: "embassy", children: { "embassy.today": { kind: "list", scope: "root" } }, inject: () => ({}) },
    EmptyPage,
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.banner").map((e) => e.options.id)).toEqual(["curate"]));
  expect(slots.entriesOfSlot("events.duties").map((e) => e.options.id)).toEqual(["curate"]);
  await vi.waitFor(() => expect(slots.entriesOfSlot("embassy.today").map((e) => e.options.id)).toEqual(["curate"]));
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.banner")).toEqual([]));
  expect(slots.entriesOfSlot("events.duties")).toEqual([]);
  expect(slots.entriesOfSlot("embassy.today")).toEqual([]);
});

test("the address copied for others is the city's, as its door last told this device", async () => {
  const { face } = await up(modelOf());
  expect(face.publicUrl(`/events/${data.READING.id}`)).toBe(new URL(`/events/${data.READING.id}`, `${location.origin}/`).href);
  localStorage.setItem("sibian:site", JSON.stringify({ at: location.origin, canonical: "https://city.example", aliases: [] }));
  expect(face.publicUrl(`/events/${data.READING.id}`)).toBe(`https://city.example/events/${encodeURI(data.READING.id)}`);
  localStorage.setItem("sibian:site", JSON.stringify({ at: "https://elsewhere.example", canonical: "https://city.example", aliases: [] }));
  expect(face.publicUrl("/events/x")).toBe(`${location.origin}/events/x`);
});
