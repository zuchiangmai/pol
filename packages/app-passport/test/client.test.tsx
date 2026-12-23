// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { MISSING_PAGE } from "@pol/ui-layout";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { PassportPage } from "../src/client/booklet.tsx";
import * as client from "../src/client/index.ts";
import { type Passport, passportCommands } from "../src/index.ts";
import type { Booklet, HeldVisaInvite, PassportModel, Wanted } from "../src/model.ts";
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

function makeModel(
  over: {
    readonly booklet?: Booklet;
    readonly claim?: (city: string) => Promise<void>;
    readonly joinWith?: (
      code: string,
    ) => Promise<{ readonly city: string; readonly state: "held" | "guest" | "resident"; readonly reserved?: string }>;
  } = {},
): PassportModel {
  const booklet = cell(over.booklet ?? BOOKLET);
  const wanted = cell<Wanted | null>(null);
  const held = cell<HeldVisaInvite | null>(null);
  const claim = over.claim ?? (async () => {});
  const joinWith = over.joinWith ?? (async () => ({ city: "did:zu:creek", state: "held" as const }));
  return {
    sources: { booklet, wanted, held },
    commands: passportCommands({
      booklet: () => booklet.getSnapshot(),
      held: () => held.getSnapshot(),
      lookup: () => undefined,
      code: async () => data.CODE,
      joinWith,
      claim: async (city) => {
        await claim(city);
        return undefined;
      },
      settle: async () => undefined,
      ask: async () => undefined,
      take: async () => ({ kind: "no", why: "此码无效" }),
      leave: async () => {},
      signedIn: () => true,
    }),
    turned: async () => {},
  };
}

const MODEL: PassportModel = makeModel();

test("the plugin comes up with the passport's model, draws the booklet in main in the person's words, and goes with the model", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const ours = (): boolean => root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "app-passport");
  expect(ours()).toBe(false);

  const claimed: string[] = [];
  const model = makeModel({ claim: async (city) => void claimed.push(city) });
  const provider = root.use({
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
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  await root.use(client);
  const layout = root.layout;
  const missing = { key: MISSING_PAGE, sub: "" };
  const drawers = () => layout.entriesAt(layout.panelInfo.getSnapshot());
  layout.go("/passport");
  expect(drawers()).toEqual([missing]);

  const joined: string[] = [];
  const heldSlot = cell<HeldVisaInvite | null>(null);
  const baseJoinModel = makeModel({
    joinWith: async (text) => {
      joined.push(text);
      if (text.startsWith("/passport/claim/@ray#")) {
        heldSlot.set({
          city: "did:zu:creek",
          cityName: "Creek",
          handle: "ray",
          cardName: "Ray",
          inviter: "Ada",
        });
        return { city: "did:zu:creek", state: "held", reserved: "ray" };
      }
      return { city: "did:zu:creek", state: "held" };
    },
  });
  const joinModel: PassportModel = { ...baseJoinModel, sources: { ...baseJoinModel.sources, held: heldSlot } };
  const provider = root.use({
    name: "app-passport",
    apply: (ctx: Context) => {
      ctx.provide("model.passport", joinModel);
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

  layout.go("/passport/join/did%3Azu%3Acreek#abc123");
  expect(drawers()).toEqual([{ key: "app-passport.handing", sub: "" }, missing]);
  await vi.waitFor(() => expect(location.pathname).toBe("/passport"));
  expect(joined).toEqual(["/passport/join/did%3Azu%3Acreek#abc123"]);
  expect(drawers()).toEqual([{ key: "app-passport", sub: "" }, missing]);

  layout.go("/join#Gis8TV5vcIGSo7TF1uf4CQ");
  expect(drawers()).toEqual([{ key: "app-passport.handing", sub: "" }, missing]);
  await vi.waitFor(() => expect(location.pathname).toBe("/passport"));
  expect(joined).toContain("/join#Gis8TV5vcIGSo7TF1uf4CQ");

  layout.go("/@ray#my-section-heading-one");
  expect(joined).not.toContain("/@ray#my-section-heading-one");

  layout.go("/@ray#Gis8TV5vcIGSo7TF1uf4CQ");
  await vi.waitFor(() => expect(location.pathname).toBe("/passport"));
  expect(joined).toContain("/@ray#Gis8TV5vcIGSo7TF1uf4CQ");

  layout.go("/passport/claim/@ray#Gis8TV5vcIGSo7TF1uf4CQ");
  await vi.waitFor(() => expect(location.pathname).toBe("/passport/welcome"));
  expect(joined).toContain("/passport/claim/@ray#Gis8TV5vcIGSo7TF1uf4CQ");

  await provider.dispose();
  await vi.waitFor(() => expect(layout.pages().some((p) => p.key === "app-passport")).toBe(false));
  expect(drawers()).toEqual([missing]);
});

test("registering Passport leaves the booklet unloaded until a visit or a direct link", async () => {
  await applyLanguages(["en"]);
  vi.useFakeTimers();
  try {
    history.replaceState(null, "", "/");
    root = new Context();
    await root.use(renderer);
    await root.use(locale);
    const frame = await framed(root);
    root.provide("model.passport", MODEL);
    root.provide("passport", passport());
    await root.use(client);

    const entry = () => root.slots.entriesOfSlot("main").find((e) => e.options.key === "app-passport");
    expect(root.layout.pages().some((p) => p.key === "app-passport")).toBe(true);
    expect(entry()).toBeDefined();
    expect(entry()?.component).not.toBe(PassportPage);

    await vi.advanceTimersByTimeAsync(3000);
    await vi.dynamicImportSettled();
    expect(entry()?.component).not.toBe(PassportPage);

    vi.useRealTimers();
    root.layout.go("/passport");
    await vi.waitFor(() => expect(frame.box.querySelector(".ppf .pf-me h3")?.textContent).toBe("林夏"), { timeout: 5000 });
    expect(entry()?.component).toBe(PassportPage);
    expect(frame.box.querySelector(".ui-skel")).toBeNull();

    await root.fiber.dispose();
    document.body.replaceChildren();

    vi.useFakeTimers();
    history.replaceState(null, "", "/passport");
    root = new Context();
    await root.use(renderer);
    await root.use(locale);
    await framed(root);
    root.provide("model.passport", MODEL);
    root.provide("passport", passport());
    await root.use(client);

    const directEntry = root.slots.entriesOfSlot("main").find((e) => e.options.key === "app-passport");
    expect(directEntry?.component).toBe(PassportPage);
  } finally {
    vi.useRealTimers();
    history.replaceState(null, "", "/");
  }
});
