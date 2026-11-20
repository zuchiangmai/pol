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
import { ViewService } from "@pol/device";
import type { Place } from "@pol/ui";
import { UiService } from "@pol/ui";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { applyLanguages } from "@pol/ui/words";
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
    setKey: done,
    probeKey: done,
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
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("embassy")).toBe(false);

  const { model } = modelOf();
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("embassy")).toBe(true));
  const place: Place = { path: `${data.CITY}/grants`, go: () => {}, to: () => {}, home: () => {} };
  const box = root.ui.surface("embassy", place) as HTMLElement;
  document.body.append(box);
  await vi.waitFor(() => expect(box.querySelector(".em-grant")).not.toBeNull(), { timeout: 5000 });
  // Dismissing an inviter is refused by the model, in source words: said in English at the foot of the page.
  (box.querySelector(".em-grant .em-rows li button") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).not.toBe(""));
  expect(box.querySelector("#toast")?.textContent).not.toMatch(/[一-鿿]/);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".em")).toBeNull());
  expect(root.ui.has("embassy")).toBe(false);
  expect(root.slots.entriesOfSlot("main")).toEqual([]);
});

test("the overview draws what another app puts into embassy.today, given the city, 本城的应用 what it puts into embassy.apps, and the places go with the app", async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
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
  const box = root.ui.surface("embassy", { path: "", go: () => {}, to: () => {}, home: () => {} }) as HTMLElement;
  document.body.append(box);
  await vi.waitFor(() => expect(box.querySelector(".em-todo .slot-row")?.textContent).toBe(`waiting in ${data.CITY}`), { timeout: 5000 });
  // 本城的应用 is the workshop's list, in the other place: drawn in its section.
  places.inject("embassy.apps", () =>
    places.register({ name: "embassy.apps", id: "list" }, ({ sub }: { sub: string }) => createElement("p", { className: "apps-row" }, sub)),
  );
  const apps = root.ui.surface("embassy", { path: `${data.CITY}/apps`, go: () => {}, to: () => {}, home: () => {} }) as HTMLElement;
  await vi.waitFor(() => expect(apps.querySelector(".em-set .apps-row")?.textContent).toBe("apps"), { timeout: 5000 });
  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".slot-row")).toBeNull());
});
