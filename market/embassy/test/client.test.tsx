// @vitest-environment happy-dom
//
// 大使馆's interface plugin on dsh's registry (client/index.ts): it comes up
// once the app hands its model, registers the page under its name in `main`
// with the two places it leaves, draws what another app puts into
// embassy.today in the overview's 待处理, says what an action throws in the
// person's words (here English), and goes, its page and its places with it,
// when the app unloads.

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
import type { EmbassyModel, EmbassyTodayOwner } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
  localStorage.removeItem("sibian:site");
});

/** A model as 大使馆 hands it over, kept in memory, saying what it was asked. */
function modelOf() {
  const asked: string[] = [];
  const done = async (): Promise<void> => {};
  const model: EmbassyModel = {
    sources: { embassy: cell(data.embassy(data.ADA)) },
    invite: async () => ({ key: "inv-5", code: `inv-5.${"cd".repeat(32)}` }),
    codeOf: async () => undefined,
    revoke: done,
    admit: async (join) => void asked.push(`admit ${join.by}`),
    appoint: async () => {
      throw new Error("仅协调者可修改城的资料");
    },
    vote: done,
    resign: done,
    edit: done,
    setAdmit: done,
    logo: done,
    setOpen: done,
    setClosed: done,
    setKey: done,
    probeKey: done,
    setAppKeys: done,
    setService: done,
    decline: done as () => Promise<never>,
    seat: done as () => Promise<never>,
    object: done as () => Promise<never>,
    rename: done as () => Promise<never>,
    rekey: done as () => Promise<never>,
    visa: done as () => Promise<never>,
  };
  return { model, asked };
}

/** What another app puts into 大使馆's overview, as 策展 does: one line, given the city it is drawn for. */
function Waiting({ sub }: EmbassyTodayOwner): ReactNode {
  return createElement("p", { className: "slot-row" }, `waiting in ${sub}`);
}

test("the plugin comes up with the app's model, draws its page in main, says a refusal in the person's words, and goes with the app", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before the app: it waits for the model.
  await root.plugin(client);
  expect(root.ui.has("embassy")).toBe(false);

  const { model } = modelOf();
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("embassy")).toBe(true));
  const { box } = frame;
  frame.open("embassy", `${data.CITY}/grants`);
  await vi.waitFor(() => expect(box.querySelector(".em-grant")).not.toBeNull(), { timeout: 5000 });
  // Dismissing an inviter is refused by the model, in source words: said in English at the foot of the page.
  (box.querySelector(".em-grant .em-rows li button") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).not.toBe(""));
  expect(box.querySelector("#toast")?.textContent).not.toMatch(/[一-鿿]/);

  frame.open("embassy", `${data.CITY}/people`);
  await vi.waitFor(() => expect(box.querySelector(".em-search input")).not.toBeNull());
  const search = box.querySelector(".em-search input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "Ada");
  search.dispatchEvent(new Event("input", { bubbles: true }));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".em")).toBeNull());
  frame.open("embassy", `${data.CITY}/people`);
  await vi.waitFor(() => expect((box.querySelector(".em-search input") as HTMLInputElement | null)?.value).toBe("Ada"));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".em")).toBeNull());
  expect(root.ui.has("embassy")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "embassy")).toBe(false);
});

test("城的资料 previews the search result at the public address the plugin knows, follows the model's source, and goes with the app", async () => {
  await applyLanguages(["en"]);
  // What this device was told of the page's public address (lib/site.ts): the plugin's apply reads it, not the page.
  localStorage.setItem("sibian:site", JSON.stringify({ at: location.origin, canonical: "https://city.example", aliases: [] }));
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  const embassy = cell(data.embassy(data.ADA));
  const model: EmbassyModel = { ...modelOf().model, sources: { embassy } };
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("embassy")).toBe(true));
  const { box } = frame;
  frame.open("embassy", `${data.CITY}/profile`);
  await vi.waitFor(() => expect(box.querySelector(".em-serp")).not.toBeNull(), { timeout: 5000 });
  const said = (selector: string): string[] => [...box.querySelectorAll(selector)].map((n) => n.textContent ?? "");
  expect(said(".em-serp-card h3")).toEqual(["Search Result Preview"]);
  expect(said(".em-serp-site b, .em-serp-site i, .em-serp-title, .em-serp-desc")).toEqual([
    "祖城",
    "https://city.example",
    "祖城",
    "做东西的人的城",
  ]);
  expect(said(".em-rows .em-say")).toEqual([
    "Listed on the server’s front page. Search engines can index it.",
    "Once closed, the city can be viewed but not changed. Its data stays on everyone’s devices.",
  ]);
  // Closing the city (zumind 0184) is said in the person's words too, and pressed twice.
  expect(said(".em-closing button")).toEqual(["Close This City…"]);

  // The card is signed anew: the model's source says so, and the preview follows.
  embassy.set(data.embassy(data.ADA, { ...data.city(), name: "Zu", about: "" }));
  await vi.waitFor(() => expect(said(".em-serp-title")).toEqual(["Zu"]));
  expect(said(".em-serp-desc.none")).toEqual(["No city description yet, so the search result shows no description."]);
  embassy.set(data.embassy(data.ADA, { ...data.city(), open: false }));
  await vi.waitFor(() => expect(box.querySelector(".em-serp")).toBeNull());
  expect(said(".em-serp-card .em-quiet")).toEqual(["This city isn’t public, so search engines won’t index it."]);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".em-serp-card")).toBeNull());
  expect(root.ui.has("embassy")).toBe(false);
});

test("the overview draws what another app puts into embassy.today, given the city, 本城的应用 what it puts into embassy.apps, and the places go with the app", async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  const { model } = modelOf();
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("embassy")).toBe(true));
  const places = root.slots as unknown as {
    inject(name: string, register: () => () => void): () => void;
    register(options: object, component: unknown): () => void;
  };
  places.inject("embassy.today", () => places.register({ name: "embassy.today", id: "waiting" }, Waiting));
  const { box } = frame;
  frame.open("embassy");
  await vi.waitFor(() => expect(box.querySelector(".em-todo .slot-row")?.textContent).toBe(`waiting in ${data.CITY}`), { timeout: 5000 });
  // 本城的应用 is the workshop's list, in the other place: drawn in its section.
  places.inject("embassy.apps", () =>
    places.register({ name: "embassy.apps", id: "list" }, ({ sub }: { sub: string }) => createElement("p", { className: "apps-row" }, sub)),
  );
  frame.open("embassy", `${data.CITY}/apps`);
  await vi.waitFor(() => expect(box.querySelector(".em-set .apps-row")?.textContent).toBe("apps"), { timeout: 5000 });
  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".slot-row")).toBeNull());
});
