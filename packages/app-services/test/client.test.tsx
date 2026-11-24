// @vitest-environment happy-dom
//
// 「服务」's interface plugin on dsh's registry (client/index.ts): it comes up
// once the model is provided, puts the section into hall.section once 设置
// has declared it (here a stand-in for 设置's frame, which draws the place in
// the side list and as the section shown, and for the city's session scope,
// which every page has: ui-city's, here bound to no city), says what an action throws in the
// person's words (here English), and stops, its section with it, when the
// model goes.

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import * as renderer from "@pol/ui/renderer";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { ServicesFace } from "../src/client/section.tsx";
import type { Services, ServicesModel } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const TABLE: Services = {
  rows: [{ name: "ai", sources: [{ id: "city", kind: "city", label: "127.0.0.1:8993" }], chosen: undefined, active: "city" }],
  cards: [{ source: { id: "city", kind: "city", label: "127.0.0.1:8993" }, services: ["ai"], keys: [] }],
  loose: [],
};

type Owner = { readonly section: string; readonly place: string; readonly sub?: string; readonly home: string };

/**
 * The registry as this test meets the place 设置 leaves: 设置's frame stands in at the root and declares hall.section
 * (its type is 设置's, not in dsh's SlotMap yet), and the section's entries are read back.
 */
interface Frame {
  register(
    options: { readonly name: "root"; readonly children: { readonly "hall.section": { readonly kind: "list"; readonly scope: "root" } } },
    component: (props: { renderSlot(name: "hall.section", owner: Owner): ReactNode }) => ReactNode,
  ): () => void;
  entriesOfSlot(name: "hall.section"): readonly { readonly options: { readonly id?: string }; readonly inject?: () => unknown }[];
  provideRoot(contribution: { readonly hooks: Readonly<Record<string, unknown>> }): () => void;
  installScope(scope: "session", adapter: { readonly current: Still; readonly bindingSource: () => Still }): () => void;
}

/** A source that never changes. */
type Still = { getSnapshot(): unknown; subscribe(listener: () => void): () => void };
/** dsh's session scope with no city bound, as ui-city has it on a page that shows none. */
const NO_CITY = Object.freeze({ key: undefined, hooks: {}, keyedHooks: {}, props: { cityId: undefined } });
const UNBOUND: Still = { getSnapshot: () => NO_CITY, subscribe: () => () => {} };

/** 设置's frame as it draws the place: the side list's row, and the section shown (服务). */
const stand = {
  name: "hall-frame",
  inject: ["slots"],
  apply(ctx: Context) {
    const slots = ctx.slots as unknown as Frame;
    slots.installScope("session", { current: UNBOUND, bindingSource: () => UNBOUND });
    slots.provideRoot({ hooks: { city: cell({ did: "did:zu:zutest", name: "zutest", loaded: true, resident: true, roles: [] }) } });
    slots.register({ name: "root", children: { "hall.section": { kind: "list", scope: "root" } } }, ({ renderSlot }) => (
      <div>
        <nav>{renderSlot("hall.section", { section: "services", place: "nav", home: "/settings/hall" })}</nav>
        <main>{renderSlot("hall.section", { section: "services", place: "pane", sub: "", home: "/settings/hall" })}</main>
      </div>
    ));
  },
};

test("the plugin comes up with the model, draws the section in hall.section, says a refusal in the person's words, and goes with the model", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  await root.plugin(stand);
  // The plugin is there before the model: it waits for it.
  await root.plugin(client);
  const slots = root.slots as unknown as Frame;
  expect(slots.entriesOfSlot("hall.section")).toEqual([]);

  const chosen: string[] = [];
  const deleted: string[] = [];
  const model: ServicesModel = {
    sources: { services: cell(TABLE) },
    choose: async (service, source) => void chosen.push(`${service} ${source ?? "auto"}`),
    setKey: async () => {
      throw new Error("没有联网。");
    },
    deleteKey: async (name) => void deleted.push(name),
    importEnv: async () => 0,
  };
  const provider = root.plugin({ name: "app-services", apply: (ctx: Context) => void ctx.provide("model.services", model) });
  await provider;
  await vi.waitFor(() => expect(slots.entriesOfSlot("hall.section").map((e) => e.options.id)).toEqual(["services"]));

  const box = document.createElement("div");
  document.body.append(box);
  const unmount = root.uiRenderer.mount(box);
  await vi.waitFor(() => expect(box.querySelector("nav a.hl-item .grow")?.textContent).toBe("Services"), { timeout: 5000 });
  expect(box.querySelector("nav a.hl-item")?.classList.contains("on")).toBe(true);
  // The city's host is called by the city's name, with no redundant dropdown when only one source exists.
  expect(box.querySelector("main .sv-source")?.textContent).toBe("zutest");
  expect(box.querySelector("main .sv-pick")).toBeNull();
  // What an action throws reaches the section in the person's words; choose and deleteKey wire through the face.
  const face = slots.entriesOfSlot("hall.section")[0]?.inject?.() as ServicesFace;
  await face.choose("ai", "city");
  expect(chosen).toEqual(["ai city"]);
  await face.deleteKey("OLD");
  expect(deleted).toEqual(["OLD"]);
  await expect(face.setKey("A", "1")).rejects.toThrow("You’re offline.");

  await provider.dispose();
  await vi.waitFor(() => expect(box.querySelector(".hl-item")).toBeNull());
  expect(box.querySelector(".sv")).toBeNull();
  expect(slots.entriesOfSlot("hall.section")).toEqual([]);
  unmount();
});
