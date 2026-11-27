// @vitest-environment happy-dom
//
// 护照's interface plugin on dsh's registry (client/index.ts): it comes up
// once the passport provides its model, registers the booklet in `main`
// under the plugin's name and its addresses with the layout, drawn in the
// layout's frame as the page /passport draws it, says pol's passport words in
// the person's language (here English) through its registration's locale,
// hands an invitation in the address to the passport once, and stops, its
// booklet and addresses with it, when the passport goes.

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { MISSING_PAGE } from "@pol/ui-layout";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { Passport } from "../src/index.ts";
import type { Booklet, PassportModel, Wanted } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

const BOOKLET: Booklet = { holder: { did: data.HOLDER.did, name: data.HOLDER.name }, pages: data.CITIES, now: 1 };

/** The passport as the plugin takes an invitation through it; what it was handed goes into `joined`. */
function passport(joined: string[] = []): Passport {
  return {
    joinWith: async (text) => {
      joined.push(text);
      return { city: "did:zu:creek", state: "held" };
    },
    standing: async () => "visitor",
    ask: async () => "waiting",
    leave: async () => {},
  };
}

/** A model with nothing pressed. */
const MODEL: PassportModel = {
  sources: { booklet: cell(BOOKLET), wanted: cell<Wanted | null>(null) },
  code: async () => data.CODE,
  claim: async () => {},
  ask: async () => {},
  take: async () => ({ kind: "no", why: "此码无效" }),
  turned: async () => {},
};

test("the plugin comes up with the passport's model, draws the booklet in main in the person's words, and goes with the model", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  // The plugin is there before the passport: it waits for the model.
  await root.plugin(client);
  const ours = (): boolean => root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "app-passport");
  expect(ours()).toBe(false);

  const claimed: string[] = [];
  const model: PassportModel = {
    sources: { booklet: cell(BOOKLET), wanted: cell<Wanted | null>(null) },
    code: async () => data.CODE,
    claim: async (city) => void claimed.push(city),
    ask: async () => {},
    take: async () => ({ kind: "no", why: "此码无效" }),
    turned: async () => {},
  };
  const provider = root.plugin({
    name: "app-passport",
    apply: (ctx: Context) => {
      ctx.provide("model.passport", model);
      ctx.provide("passport", passport());
    },
  });
  await provider;
  await vi.waitFor(() => expect(ours()).toBe(true));
  const { box } = frame;
  frame.open("app-passport");
  await vi.waitFor(() => expect(box.querySelector(".ppf .pf-me h3")?.textContent).toBe("林夏"), { timeout: 5000 });
  // pol's passport words come from the registration's locale; V0.2's from its own domain.
  expect(box.querySelector(".pf-me .pf-k")?.textContent).toBe("Holder");
  expect(box.querySelector(".v2bar button.pf-ic")?.getAttribute("aria-label")).not.toBe("扫码");
  expect(box.querySelector(".ppf > .city-line")).not.toBeNull();
  const held = [...box.querySelectorAll<HTMLElement>(".pf-leaf > .pf-ff > .pf-face")][5];
  expect(held?.querySelector("button")?.textContent).toBe("Join");
  held?.querySelector("button")?.click();
  await vi.waitFor(() => expect(claimed).toEqual(["did:zu:creek"]));

  await provider.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ppf")).toBeNull());
  expect(ours()).toBe(false);
});

test("its addresses are its own: /passport and what follows it; an invitation there is handed to the passport once, and the address becomes /passport", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(renderer);
  await root.plugin(locale);
  await framed(root);
  await root.plugin(client);
  const layout = root.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const drawers = () => layout.entriesAt(layout.panelInfo.getSnapshot());
  // Before the passport is here its addresses lead nowhere.
  layout.go("/passport");
  expect(drawers()).toEqual([missing]);

  const joined: string[] = [];
  const provider = root.plugin({
    name: "app-passport",
    apply: (ctx: Context) => {
      ctx.provide("model.passport", MODEL);
      ctx.provide("passport", passport(joined));
    },
  });
  await provider;
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-passport")).toBe(true));
  expect(drawers()).toEqual([{ key: "app-passport", sub: "" }, missing]);
  expect(layout.titleOf(layout.panelInfo.getSnapshot())).toBe("Passport");
  layout.go("/passport/visit/did%3Azu%3Acreek");
  expect(drawers()).toEqual([{ key: "app-passport", sub: "" }, missing]);
  expect(joined).toEqual([]);

  // An invitation: handed over once, nothing drawn meanwhile, then the passport's own address.
  layout.go("/passport/join/did%3Azu%3Acreek#abc123");
  expect(drawers()).toEqual([{ key: "app-passport.handing", sub: "" }, missing]);
  await vi.waitFor(() => expect(location.pathname).toBe("/passport"));
  expect(joined).toEqual(["/passport/join/did%3Azu%3Acreek#abc123"]);
  expect(drawers()).toEqual([{ key: "app-passport", sub: "" }, missing]);

  await provider.dispose();
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-passport")).toBe(false));
  expect(drawers()).toEqual([missing]);
});
