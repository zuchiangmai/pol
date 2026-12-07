// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { SolaFace } from "../src/client/page.tsx";
import { solaCommands } from "../src/commands.ts";
import { NOT_IN_OFFICE, type SolaModel, type SolaRemote } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { answered, layerOf } from "./screens/draw.tsx";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
let frame: Framed | undefined;
beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(answered));
});
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function modelOf() {
  const asked: unknown[][] = [];
  const note =
    (name: string, answer: unknown = undefined) =>
    async (...args: unknown[]) => {
      asked.push([name, ...args]);
      return answer as never;
    };
  const layerCell = cell(layerOf());
  const boardCell = cell({ may: true, served: true, read: { group: "our-city", on: true, events: [] } });
  const coreOps: Omit<SolaModel, "sources" | "commands" | "refresh"> = {
    save: async () => {
      throw new Error(NOT_IN_OFFICE);
    },
    choose: note("choose"),
    setRule: note("setRule"),
    pick: note("pick", true),
    bindGroup: note("bindGroup"),
    unbindGroup: note("unbindGroup"),
    follow: note("follow"),
    unfollow: note("unfollow"),
    skip: note("skip"),
    take: note("take", true),
    follow2: note("follow2"),
    autoOn: note("autoOn"),
    autoOff: note("autoOff"),
    linkAccount: note("linkAccount"),
    unlinkAccount: note("unlinkAccount"),
    connectWallet: note("connectWallet", { account: null }),
    requestCode: note("requestCode"),
    login: note("login", { account: null }),
    logout: note("logout"),
    retry: note("retry"),
    pull: note("pull", []),
  };
  const model: SolaModel = {
    sources: {
      layer: layerCell,
      board: boardCell,
    },
    commands: solaCommands({
      readLayer: async () => layerCell.getSnapshot(),
      readBoard: async () => boardCell.getSnapshot(),
      ...coreOps,
    }),
    ...coreOps,
    refresh: note("refresh"),
  };
  return { model, asked };
}

async function up(m: SolaModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "sola")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.sola", m) }, "sola"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "sola")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "sola");
  return { app, face: entry?.inject?.() as unknown as SolaFace };
}

test("the plugin comes up with the app's model, draws its page in main, says a refusal in the person's words, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, face } = await up(model);
  const box = frame?.box as HTMLElement;
  frame?.open("sola");
  await vi.waitFor(() => expect(box.querySelector(".sl-bind")).not.toBeNull(), { timeout: 5000 });
  expect((box.querySelector(".sl-field input") as HTMLInputElement).value).toBe("our-city");
  const groupInput = box.querySelector(".sl-field input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(groupInput, "next-group");
  groupInput.dispatchEvent(new Event("input", { bubbles: true }));
  frame?.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".sl-page")).toBeNull());
  frame?.open("sola");
  await vi.waitFor(() => expect((box.querySelector(".sl-field input") as HTMLInputElement | null)?.value).toBe("next-group"));
  await expect(face.save("theirs", true)).rejects.toThrow("Only coordinators and curators can choose what’s posted.");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".sl-page")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "sola")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((entry) => entry.options.key === "sola")).toBe(false);
});

interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

const PLACES = [
  "events.out",
  "events.promote",
  "events.new",
  "curate.review",
  "curate.row",
  "curate.place",
  "curate.section",
  "embassy.today",
  "embassy.channels",
];

function TestSolaOwner({ renderSlot }: { readonly renderSlot: (name: string, owner: object) => ReactNode }): ReactNode {
  return createElement(
    "div",
    { className: "owner" },
    renderSlot("events.promote", { sub: data.TALK, surface: "prepare" }),
    renderSlot("embassy.today", { sub: data.CITY.id }),
    renderSlot("embassy.channels", { sub: data.CITY.id, city: data.CITY.id, base: "/embassy" }),
  );
}

test("its parts go into the places 活动, 策展 and 大使馆 leave, draw there with the owner's props, and go with the app", async () => {
  const { model } = modelOf();
  const { app } = await up(model);
  const slots = root?.slots as unknown as AnyPlace;
  slots.register(
    {
      name: "main",
      key: "Events",
      children: Object.fromEntries(PLACES.map((p) => [p, { kind: "list", scope: "root" }])),
      inject: () => ({}),
    },
    TestSolaOwner,
  );
  await vi.waitFor(() => expect(PLACES.map((p) => slots.entriesOfSlot(p).map((e) => e.options.id))).toEqual(PLACES.map(() => ["sola"])));
  const box = frame?.box as HTMLElement;
  frame?.open("Events");
  await vi.waitFor(() => expect(box.querySelector(".sl-promote .sl-name span")?.textContent).toBe("Our City"), { timeout: 5000 });
  expect(box.querySelector(".cu-today b")?.textContent).toBe("1 event not posted to Social Layer");

  await app.dispose();
  await vi.waitFor(() => expect(PLACES.flatMap((p) => slots.entriesOfSlot(p))).toEqual([]));
});

test("an event is read whole from Social Layer before it is taken in; one that cannot be read goes in as listed", async () => {
  const { model, asked } = modelOf();
  const { face } = await up(model);
  const listed = (id: string): SolaRemote => ({
    id,
    title: "Public",
    about: "",
    start: data.NOW,
    end: null,
    tz: "UTC",
    place: "",
    url: "",
    external: "",
    host: "",
    group: { id: "77", name: "builders", nickname: "Builders" },
    series: "",
    cancelled: false,
    image: "",
    plan: null,
    hosts: [],
    full: false,
  });
  expect(await face.take(data.CITY, [listed("s1"), listed("s9")])).toBe(true);
  const [[, city, list]] = asked as [[string, unknown, SolaRemote[]]];
  expect(city).toEqual(data.CITY);
  expect(list.map((x) => [x.id, x.title, x.full])).toEqual([
    ["s1", "Builders night", true],
    ["s9", "Public", false],
  ]);
  expect(list[0]?.hosts.map((h) => h.name)).toEqual(["Builder", "Co Host"]);
});

test("what was read of Social Layer is kept a while: a group once, an event and a month for five minutes", async () => {
  const { model } = modelOf();
  const { face } = await up(model);
  const reads = vi.mocked(fetch);
  const count = (part: string): number => reads.mock.calls.filter(([url]) => String(url).includes(part)).length;
  expect((await face.group("42"))?.venues.map((v) => v.name)).toEqual(["Hall A", "Garden"]);
  await face.group("42");
  expect(count("/groups/42")).toBe(1);
  await face.peek("s1");
  await face.peek("s1");
  expect(count("/events/s1")).toBe(1);
  await face.month("77", "2026-10-25", "2026-12-07", []);
  await face.month("77", "2026-10-25", "2026-12-07", []);
  expect(count("start_date=2026-10-25")).toBe(1);
  expect(await face.group("404")).toBeNull();
  expect(await face.group("404")).toBeNull();
  expect(count("/groups/404")).toBe(2);
});
