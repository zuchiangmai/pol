// @vitest-environment happy-dom

import { cell, refusal } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import * as renderer from "@pol/ui/renderer";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { ServicesFace } from "../src/client/section.tsx";
import { servicesCommands } from "../src/commands.ts";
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

interface Frame {
  register(
    options: { readonly name: "root"; readonly children: { readonly "hall.section": { readonly kind: "list"; readonly scope: "root" } } },
    component: (props: { renderSlot(name: "hall.section", owner: Owner): ReactNode }) => ReactNode,
  ): () => void;
  entriesOfSlot(name: "hall.section"): readonly { readonly options: { readonly id?: string }; readonly inject?: () => unknown }[];
  provideRoot(contribution: { readonly hooks: Readonly<Record<string, unknown>> }): () => void;
  installScope(scope: "session", adapter: { readonly current: Still; readonly bindingSource: () => Still }): () => void;
}

type Still = { getSnapshot(): unknown; subscribe(listener: () => void): () => void };
const NO_CITY = Object.freeze({ key: undefined, hooks: {}, keyedHooks: {}, props: { cityId: undefined } });
const UNBOUND: Still = { getSnapshot: () => NO_CITY, subscribe: () => () => {} };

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
  await root.use(renderer);
  await root.use(locale);
  await root.use(stand);
  await root.use(client);
  const slots = root.slots as unknown as Frame;
  expect(slots.entriesOfSlot("hall.section")).toEqual([]);

  const chosen: string[] = [];
  const deleted: string[] = [];
  const choose = async (service: string, source: string | undefined) => void chosen.push(`${service} ${source ?? "auto"}`);
  const setKey = async () => {
    throw refusal("You’re offline.");
  };
  const deleteKey = async (name: string) => void deleted.push(name);
  const importEnv = async () => 0;
  const tableSource = cell(TABLE);
  const model: ServicesModel = {
    sources: { services: tableSource },
    commands: servicesCommands({
      snapshot: () => tableSource.getSnapshot(),
      choose,
      setKey,
      deleteKey,
      importEnv,
    }),
    choose,
    setKey,
    deleteKey,
    importEnv,
  };
  const provider = root.use({ name: "app-services", apply: (ctx: Context) => void ctx.provide("model.services", model) });
  await provider;
  await vi.waitFor(() => expect(slots.entriesOfSlot("hall.section").map((e) => e.options.id)).toEqual(["services"]));

  const box = document.createElement("div");
  document.body.append(box);
  const unmount = root.uiRenderer.mount(box);
  await vi.waitFor(() => expect(box.querySelector("nav a.hl-item .grow")?.textContent).toBe("Services"), { timeout: 5000 });
  expect(box.querySelector("nav a.hl-item")?.classList.contains("on")).toBe(true);
  await vi.waitFor(() => expect(box.querySelector("main .sv-source")?.textContent).toBe("zutest"), { timeout: 5000 });
  expect(box.querySelector("main .sv-pick")).toBeNull();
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
