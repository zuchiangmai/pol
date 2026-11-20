// @vitest-environment happy-dom
//
// 护照's interface plugin on dsh's registry (client/index.ts): it comes up
// once the passport provides its model, registers the booklet in `main`
// under the plugin's name, drawn in the layout's frame as the page /passport
// draws it, says pol's passport words in the person's language (here English)
// through its registration's locale, and stops, its booklet with it, when the
// model goes.

import { cell } from "@pol/app-kit";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { applyLanguages } from "@pol/ui/words";
import { framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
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
  const provider = root.plugin({ name: "app-passport", apply: (ctx: Context) => void ctx.provide("model.passport", model) });
  await provider;
  await vi.waitFor(() => expect(ours()).toBe(true));
  const { box } = frame;
  frame.open("app-passport");
  await vi.waitFor(() => expect(box.querySelector(".ppf .pf-me h3")?.textContent).toBe("林夏"), { timeout: 5000 });
  // pol's passport words come from the registration's locale; V0.2's from its own domain.
  expect(box.querySelector(".pf-me .pf-k")?.textContent).toBe("Holder");
  expect(box.querySelector(".pf-hd .pf-ic")?.getAttribute("aria-label")).not.toBe("返回桌面");
  const held = [...box.querySelectorAll<HTMLElement>(".pf-leaf > .pf-ff > .pf-face")][5];
  expect(held?.querySelector("button")?.textContent).toBe("Enter");
  held?.querySelector("button")?.click();
  await vi.waitFor(() => expect(claimed).toEqual(["did:zu:creek"]));

  await provider.dispose();
  await vi.waitFor(() => expect(box.querySelector(".ppf")).toBeNull());
  expect(ours()).toBe(false);
});
