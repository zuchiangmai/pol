// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf, standardKit } from "@pol/ui/testing";
import { Context } from "cordis";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { PassportPass, PassportQuick, standingOf } from "../src/client/pass.tsx";
import { type Passport, passportCommands } from "../src/index.ts";
import type { Booklet, HeldVisaInvite, PassportModel, Wanted } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const BOOKLET: Booklet = { holder: { did: data.HOLDER.did, name: data.HOLDER.name }, pages: data.CITIES, now: 1 };
const MARK = { icon: "p-passport", ground: "p-passport" };

beforeAll(async () => {
  await applyLanguages(["en"]);
});

let root: Context | undefined;
let drawn: Root | undefined;
afterEach(async () => {
  if (drawn) act(() => drawn?.unmount());
  drawn = undefined;
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

function draw(booklet: Booklet, code: string): HTMLElement {
  const box = document.createElement("div");
  document.body.append(box);
  drawn = createRoot(box);
  act(() =>
    drawn?.render(
      <PassportPass
        {...standardKit()}
        size="small"
        mark={MARK}
        name="Passport"
        useBooklet={hookOf(cell(booklet))}
        useCode={hookOf(cell(code))}
        t={domain("passport")}
      />,
    ),
  );
  return box;
}

test("the standing is the person's in the city this device is in", () => {
  expect(standingOf(data.CITIES)).toBe("resident");
  expect(standingOf(data.CITIES.map((page) => ({ ...page, coordinator: page.here })))).toBe("coordinator");
  expect(standingOf(data.VISITING)).toBe("visiting");
  expect(standingOf(data.VISITING.map((page) => ({ ...page, here: page.kind === "waiting" })))).toBe("waiting");
  expect(standingOf(data.GUEST)).toBe("visiting");
  expect(standingOf([])).toBe("visiting");
});

test("the widget shows the code to press for it large, the name and standing, and a way to scan", () => {
  const box = draw(BOOKLET, data.CODE);
  expect(box.querySelector(".pp-w-qr")?.getAttribute("href")).toBe("/passport#code");
  expect(box.querySelector(".pp-w-qr svg")).not.toBeNull();
  expect(box.querySelector(".dc-head")?.hasAttribute("data-light")).toBe(true);
  expect(box.querySelector(".dc-head-name")?.getAttribute("href")).toBe("/passport");
  expect(box.querySelector(".dc-head-title")?.textContent).toBe("Passport");
  expect(box.querySelectorAll(".pp-notch")).toHaveLength(2);
  expect(box.querySelector(".pp-stamp")?.textContent).toBe("RESIDENT");
  expect(box.querySelector(".pp-w-handle")?.textContent).toBe("@linxia");
  expect(box.querySelector(".pp-w-name")?.textContent).toBe("林夏");
  expect(box.querySelector(".pp-w-standing")?.textContent).toBe("Resident here");
  expect(box.querySelector(".pp-w-scan")?.getAttribute("href")).toBe("/passport#scan");
  expect(box.querySelector(".pp-w-scan")?.textContent).toBe("Scan");
});

test("before sign-in the widget renders a perforated visiting civic visa stub with sign-in and join actions", () => {
  const login = vi.fn();
  const signup = vi.fn();
  const box = document.createElement("div");
  document.body.append(box);
  drawn = createRoot(box);
  act(() =>
    drawn?.render(
      <PassportPass
        {...standardKit()}
        size="small"
        mark={MARK}
        name="Passport"
        useBooklet={hookOf(cell({ holder: { did: undefined, name: "" }, pages: [], now: 0 }))}
        useCode={hookOf(cell(""))}
        login={login}
        signup={signup}
        t={domain("pol-passport")}
      />,
    ),
  );
  expect(box.querySelector(".pp-w")?.hasAttribute("data-guest")).toBe(true);
  expect(box.querySelectorAll(".pp-notch")).toHaveLength(2);
  expect(box.querySelector(".pp-w-name")?.textContent).toBe("Civic Visa · Visiting");
  const btns = [...box.querySelectorAll<HTMLAnchorElement>(".pp-guest-btn")];
  expect(btns.map((b) => b.textContent)).toEqual(["Sign In", "Join"]);
  act(() => btns[0]?.click());
  act(() => btns[1]?.click());
  expect(login).toHaveBeenCalledTimes(1);
  expect(signup).toHaveBeenCalledTimes(1);
});

test("the quick-look pass flips in 3D from the check-in QR front to the deep-ink contact card with DID copy and Open Passport", async () => {
  const copied: string[] = [];
  const went: string[] = [];
  const box = document.createElement("div");
  document.body.append(box);
  drawn = createRoot(box);
  act(() =>
    drawn?.render(
      <PassportQuick
        {...standardKit()}
        mark={MARK}
        name="Passport"
        close={() => {}}
        go={(href) => void went.push(href)}
        useBooklet={hookOf(cell(BOOKLET))}
        useCode={hookOf(cell(data.CODE))}
        copyDid={(did) => {
          copied.push(did);
          return true;
        }}
        t={domain("pol-passport")}
      />,
    ),
  );
  expect(box.querySelector(".pp-q-qr svg")).not.toBeNull();
  expect(box.querySelector(".pp-q-name")?.textContent).toBe("林夏");
  expect(box.querySelector(".pp-flip-card")?.hasAttribute("data-flipped")).toBe(false);

  const flipToBack = box.querySelector<HTMLButtonElement>(".pp-front .pp-flip-btn");
  expect(flipToBack?.textContent).toBe("Flip to Contact Card");
  act(() => flipToBack?.click());
  expect(box.querySelector(".pp-flip-card")?.hasAttribute("data-flipped")).toBe(true);
  expect(box.querySelector(".pp-q-did")?.textContent).toBe(data.HOLDER.did);
  expect(box.querySelector(".pp-back-count")?.textContent).toBe("2 visas");

  const copyBtn = box.querySelector<HTMLButtonElement>(".pp-copy-btn");
  expect(copyBtn?.textContent).toBe("Copy DID");
  await act(async () => copyBtn?.click());
  expect(copied).toEqual([data.HOLDER.did]);
  expect(copyBtn?.textContent).toBe("Copied");

  act(() => box.querySelector<HTMLButtonElement>(".pp-open-btn")?.click());
  expect(went).toEqual(["/passport"]);

  act(() => box.querySelector<HTMLButtonElement>(".pp-back .pp-flip-btn")?.click());
  expect(box.querySelector(".pp-flip-card")?.hasAttribute("data-flipped")).toBe(false);
});

test("before the code is signed the paper is blank, and a person with no name on their card is the holder", () => {
  const box = draw({ ...BOOKLET, holder: { did: data.HOLDER.did, name: "" }, pages: data.VISITING }, "");
  expect(box.querySelector(".pp-w-qr svg")).toBeNull();
  expect(box.querySelector(".pp-w-name")?.textContent).toBe("Holder");
  expect(box.querySelector(".pp-w-standing")?.textContent).toBe("Visiting");
});

type PassFaceSeen = {
  readonly widget: { readonly shape: string; readonly page?: string };
  readonly hooks: { readonly code: { getSnapshot(): string } };
};

const passPlace = (ctx: Context) => ctx.slots.entriesOfSlot("desk.widget").find((entry) => entry.options.id === "passport/pass");
const passQuick = (ctx: Context) => ctx.slots.entriesOfSlot("desk.quick").find((entry) => entry.options.id === "passport/pass");

test("its widget goes into the home's desk.widget place, signs the code while the home is on screen, and leaves with the passport", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  root.layout.page({ key: "shell.home", exact: ["/"], title: () => undefined });
  root.slots.register(
    {
      name: "main",
      key: "shell.home",
      children: { "desk.widget": { kind: "list", scope: "root" }, "desk.quick": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    ({ renderSlot }) => renderSlot("desk.widget", { size: "small", mark: MARK, name: "Passport" }, { only: "passport/pass" }),
  );
  root.layout.go("/passport");
  await root.use(client);
  const signed: (string | undefined)[] = [];
  const bookletCell = cell(BOOKLET);
  const codeFn = async (city: string | undefined) => {
    signed.push(city);
    return `${data.CODE}-${signed.length}`;
  };
  const model: PassportModel = {
    sources: { booklet: bookletCell, wanted: cell<Wanted | null>(null), held: cell<HeldVisaInvite | null>(null) },
    commands: passportCommands({
      booklet: () => bookletCell.getSnapshot(),
      held: () => null,
      lookup: () => undefined,
      code: codeFn,
      joinWith: async () => ({ city: "", state: "held" }),
      claim: async () => undefined,
      settle: async () => undefined,
      ask: async () => undefined,
      take: async () => ({ kind: "no", why: "" }),
      leave: async () => {},
      signedIn: () => true,
    }),
    turned: async () => {},
  };
  const passport: Passport = {
    joinWith: async () => ({ city: "", state: "held" }),
    standing: async () => "visitor",
    ask: async () => "waiting",
    leave: async () => {},
  };
  const provider = root.use({
    name: "app-passport",
    apply: (ctx: Context) => {
      ctx.provide("model.passport", model);
      ctx.provide("passport", passport);
    },
  });
  await provider;
  const ctx = root;
  await vi.waitFor(() => expect(passPlace(ctx)).toBeDefined());
  expect(passQuick(ctx)).toBeDefined();
  const entry = passPlace(ctx);
  expect(entry?.options.order).toBe(45);
  const label = entry?.options.label;
  expect(typeof label === "function" ? label() : label).toBe("Passport");
  const face = entry?.inject?.() as PassFaceSeen;
  expect(face.widget).toMatchObject({ shape: "small", page: "events" });
  expect(signed).toEqual([]);

  ctx.layout.go("/");
  await vi.waitFor(() => expect(face.hooks.code.getSnapshot()).toBe(`${data.CODE}-1`));
  expect(signed).toEqual([undefined]);

  await provider.dispose();
  await vi.waitFor(() => expect(passPlace(ctx)).toBeUndefined());
  expect(passQuick(ctx)).toBeUndefined();
});
