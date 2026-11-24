// @vitest-environment happy-dom
//
// 回声's interface plugin on dsh's registry (client/index.ts): it comes up once
// the app hands its model, registers 回声's page under its name in `main` and
// its block in the place an event's page leaves (events.echo), says what an
// action throws in the person's words (here English), and goes, its entries
// with it, when the app unloads.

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
import type { EchoFace } from "../src/client/face.ts";
import * as client from "../src/client/index.ts";
import { NOT_STEWARD } from "../src/echo.ts";
import type { EchoModel } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { echoOf } from "./screens/face.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

/** A model as 回声 hands it over, kept in memory, saying what it was asked. */
function modelOf() {
  const asked: unknown[][] = [];
  const say =
    (name: string) =>
    async (...args: unknown[]): Promise<never> => {
      asked.push([name, ...args]);
      throw new Error(NOT_STEWARD);
    };
  const model: EchoModel = {
    sources: { echo: cell(echoOf({ bare: true })), pref: cell({ view: "wall", intro: false }) },
    setPref: async (...args) => void asked.push(["setPref", ...args]),
    setCat: say("setCat"),
    note: say("note"),
    keep: say("keep"),
    listen: say("listen"),
    stop: say("stop"),
    verdict: say("verdict"),
    suggest: say("suggest"),
    addLink: say("addLink"),
    saveSettings: say("saveSettings"),
  };
  return { model, asked };
}

/** The page's layer under the layout's frame, the app handing `m` through the door, and the plugin. */
async function up(m: EchoModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("echo")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("echo", m) }, "echo"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("echo")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "echo");
  return { app, frame, face: entry?.inject?.() as unknown as EchoFace };
}

test("the plugin comes up with the app's model, draws 回声 in main, says a refusal in the person's words, and goes with the app", async () => {
  const { model, asked } = modelOf();
  const { app, face, frame } = await up(model);
  const { box } = frame;
  frame.open("echo");
  await vi.waitFor(() => expect(box.querySelector(".ec-cell")).not.toBeNull(), { timeout: 5000 });
  expect([...box.querySelectorAll(".ec-cell-t")].map((b) => b.textContent)).toEqual(data.EVENTS.map((e) => e.title));
  await face.setPref("view", "table");
  expect(asked).toEqual([["setPref", "view", "table"]]);
  await expect(face.setCat(data.TALK.id, "讲座")).rejects.toThrow(/coordinator/i);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ec-frame")).toBeNull());
  expect(root?.ui.has("echo")).toBe(false);
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "echo")).toBe(false);
});

/** A registry that takes a stand-in for 活动's page, which declares the place an event's page leaves. */
interface AnyPlace {
  register(options: object, component: unknown): () => void;
  entriesOfSlot(name: string): readonly { readonly options: { readonly id?: string } }[];
}

function TestEchoEvent({ renderSlot }: { readonly renderSlot: (name: string, owner: object) => ReactNode }): ReactNode {
  return createElement("div", { className: "ev" }, renderSlot("events.echo", { sub: data.TALK.id }));
}

test("回声's block goes into the place an event's page leaves, draws there for a coordinator, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  const slots = root?.slots as unknown as AnyPlace;
  // An event's page, as 活动's view leaves its places.
  slots.register(
    { name: "main", key: "events", children: { "events.echo": { kind: "list", scope: "root" } }, inject: () => ({}) },
    TestEchoEvent,
  );
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.echo").map((e) => e.options.id)).toEqual(["echo"]));
  const { box } = frame;
  frame.open("events");
  await vi.waitFor(() => expect(box.querySelector(".ev .ec-card")?.getAttribute("href")).toBe(`/echo/e/${data.TALK.id}`), {
    timeout: 5000,
  });
  await app.dispose();
  await vi.waitFor(() => expect(slots.entriesOfSlot("events.echo")).toEqual([]));
  expect(box.querySelector(".ec-card")).toBeNull();
});

test("the review's keys are heard on the page until let go", async () => {
  const { model } = modelOf();
  const { face } = await up(model);
  const heard: string[] = [];
  const stop = face.keys((e) => void heard.push(e.key));
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "j" }));
  stop();
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "k" }));
  expect(heard).toEqual(["j"]);
});
