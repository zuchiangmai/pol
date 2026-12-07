// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hookOf } from "@pol/ui/testing";
import type { PanelInfo } from "@pol/ui-layout";
import { Context } from "cordis";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import { PassportPage } from "../src/client/booklet.tsx";
import * as client from "../src/client/index.ts";
import { type Passport, passportCommands } from "../src/index.ts";
import type { Booklet, HeldVisaInvite, PassportModel, VisaPage, Wanted } from "../src/model.ts";
import { props } from "./props.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const CITY = "did:zu:zuchiangmai";
const HELD: HeldVisaInvite = {
  city: CITY,
  cityName: "ZuChiangMai",
  handle: "ray",
  cardName: "Ray Ng",
  inviter: "Lo",
};

const HELD_PAGE: VisaPage = {
  city: CITY,
  name: "ZuChiangMai",
  about: "A mountain city",
  hue: 162,
  kind: "held",
  coordinator: false,
  here: true,
  handle: "",
  from: undefined,
  until: undefined,
  inviter: "Lo",
  busy: false,
  error: "",
  offline: false,
  reserved: "ray",
};

beforeAll(async () => {
  await applyLanguages(["en"]);
});

let root: Context | undefined;
let mounted: Root | undefined;

afterEach(async () => {
  if (mounted) act(() => mounted?.unmount());
  mounted = undefined;
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const BASE_PANEL: PanelInfo = {
  activePanelId: "app-passport",
  app: null,
  rest: "welcome",
  missing: null,
  path: "/passport/welcome",
  search: "",
  hash: "",
  from: undefined,
  move: 1,
  moved: false,
  y: 0,
};

test("opening a reserved visa link routes to /passport/welcome instead of bare /passport", async () => {
  root = new Context();
  await root.use(renderer);
  await root.use(locale);
  await framed(root);
  await root.use(client);

  const booklet: Booklet = { holder: { did: undefined, name: "" }, pages: [HELD_PAGE], now: 0 };
  const bookletCell = cell(booklet);
  const heldCell = cell<HeldVisaInvite | null>(HELD);
  const model: PassportModel = {
    sources: { booklet: bookletCell, wanted: cell<Wanted | null>(null), held: heldCell },
    commands: passportCommands({
      booklet: () => bookletCell.getSnapshot(),
      held: () => heldCell.getSnapshot(),
      lookup: () => undefined,
      code: async () => "",
      joinWith: async () => ({ city: CITY, state: "guest", reserved: "ray" }),
      claim: async () => undefined,
      settle: async () => undefined,
      ask: async () => undefined,
      take: async () => ({ kind: "no", why: "invalid" }),
      leave: async () => {},
      signedIn: () => false,
    }),
    code: async () => "",
    claim: async () => {},
    settle: async () => {},
    ask: async () => {},
    take: async () => ({ kind: "no", why: "invalid" }),
    turned: async () => {},
  };
  const passport: Passport = {
    joinWith: async () => ({ city: CITY, state: "guest" }),
    standing: async () => "none",
    ask: async () => "none",
    heldInvite: () => ({
      city: CITY,
      inviter: "Lo",
      reserved: { name: "ray", card: "Ray Ng", key: "bafyseat", code: new Uint8Array(32) },
    }),
    leave: async () => {},
  };

  await root.use({
    name: "app-passport",
    apply(ctx: Context) {
      ctx.provide("model.passport", model);
      ctx.provide("passport", passport);
    },
  });

  root.layout.go(`/passport/join/${encodeURIComponent(CITY)}#bafyseat.${"ab".repeat(32)}`);
  await vi.waitFor(() => expect(location.pathname).toBe("/passport/welcome"));
});

test("guest walks all four acts: invitation card, live garden page with capsule, in-passport key backup + stamp, and city entry", async () => {
  const created: string[] = [];
  const claimed: Array<{ city: string; keep: boolean | undefined }> = [];
  const entered: string[] = [];
  const bookletCell = cell<Booklet>({ holder: { did: undefined, name: "" }, pages: [HELD_PAGE], now: 0 });
  const heldCell = cell<HeldVisaInvite | null>(HELD);
  const panelCell = cell<PanelInfo>(BASE_PANEL);

  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);

  const renderNow = (): void => {
    const p = props(
      { wide: true, guest: true, cities: [HELD_PAGE], held: HELD },
      {
        useBooklet: <R,>(sel: (b: Booklet) => R) => sel(bookletCell.getSnapshot()),
        useHeld: <R,>(sel: (h: HeldVisaInvite | null) => R) => sel(heldCell.getSnapshot()),
        usePanelInfo: <R,>(sel: (info: ReturnType<typeof panelCell.getSnapshot>) => R) => sel(panelCell.getSnapshot()),
        renderSlot: ((_slot: string, owner: { readonly sub: string }) =>
          createElement("div", { className: "mock-garden-site" }, `Garden of @${owner.sub}`)) as ReturnType<typeof props>["renderSlot"],
        calm: () => true,
        originHost: () => "zuchiangmai.com",
        mountIsland: () => ({
          flyToCourtyard(done) {
            done();
          },
          destroy() {},
        }),
        copyText: async () => true,
        prepareDraft: async () => ({
          did: "did:zu:newguestray12345678901234",
          recoveryKey: "p256:ABCD1234EFGH5678IJKL9012MNOP3456",
        }),
        claimWithNewPassport: async (handle, key) => {
          created.push(`${handle}:${key}`);
          return "did:zu:newguestray12345678901234";
        },
        claim: async (c, keep) => {
          claimed.push({ city: c, keep });
          heldCell.set(null);
          const { reserved: _reserved, ...claimedPage } = HELD_PAGE;
          bookletCell.set({
            holder: { did: "did:zu:newguestray12345678901234", name: "Ray Ng" },
            pages: [{ ...claimedPage, kind: "resident", handle: "ray" }],
            now: 0,
          });
        },
        enterCity: (addr) => entered.push(addr ?? "/"),
      },
    );
    mounted?.render(createElement(PassportPage, p));
  };

  await act(async () => {
    renderNow();
  });

  expect(box.querySelector(".inv-card-title")?.textContent).toBe("Ray Ng");
  expect(box.querySelector(".inv-astro-kicker")?.textContent).toBe("You’re invited to ZuChiangMai");
  expect(box.querySelector(".inv-handle-pill")?.textContent).toBe("@ray");

  await act(async () => {
    box.querySelector<HTMLButtonElement>(".inv-cta")?.click();
  });

  expect(box.querySelector(".mock-garden-site")?.textContent).toBe("Garden of @ray");
  expect(box.querySelector(".pf-peek-url")?.textContent).toBe("zuchiangmai.com/@ray");

  await act(async () => {
    box.querySelector<HTMLButtonElement>(".pf-peek")?.click();
  });

  await vi.waitFor(() => expect(box.querySelector(".inv-key-code")?.textContent).toContain("p256:ABCD"));
  const stampBtn = box.querySelector<HTMLButtonElement>(".inv-stamp-btn");
  expect(stampBtn?.disabled).toBe(true);

  await act(async () => {
    box.querySelector<HTMLButtonElement>(".inv-sub-btn")?.click();
  });
  expect(box.querySelector<HTMLButtonElement>(".inv-stamp-btn")?.disabled).toBe(false);

  await act(async () => {
    box.querySelector<HTMLButtonElement>(".inv-stamp-btn")?.click();
    renderNow();
  });

  expect(created).toEqual(["ray:p256:ABCD1234EFGH5678IJKL9012MNOP3456"]);
  expect(claimed).toEqual([{ city: CITY, keep: false }]);
  await vi.waitFor(() => expect(box.querySelector(".pf-seal.pf-thunk")?.textContent).toBe("Resident"));
  expect(box.querySelector(".inv-enter-caption")?.textContent).toBe("Welcome home, Ray.");

  await act(async () => {
    box.querySelector<HTMLButtonElement>(".inv-enter-btn")?.click();
  });
  expect(entered).toEqual(["/"]);
});

test("signed-in resident with an existing handle can accept the page while keeping their own handle", async () => {
  const claimed: Array<{ city: string; keep: boolean | undefined }> = [];
  const residentPage: VisaPage = { ...HELD_PAGE, kind: "resident", handle: "bob" };
  const box = document.createElement("div");
  document.body.append(box);
  mounted = createRoot(box);

  await act(async () => {
    mounted?.render(
      createElement(
        PassportPage,
        props(
          { wide: true, guest: false, name: "Bob Lee", cities: [residentPage], held: HELD },
          {
            usePanelInfo: hookOf<PanelInfo>({ ...BASE_PANEL, search: "?stage=passport" }),
            calm: () => true,
            originHost: () => "zuchiangmai.com",
            claim: async (c, keep) => {
              claimed.push({ city: c, keep });
            },
          },
        ),
      ),
    );
  });

  const buttons = [...box.querySelectorAll<HTMLButtonElement>(".inv-stamp-btn")];
  expect(buttons.map((b) => b.textContent)).toEqual(["Accept & Switch to @ray", "Accept Page, Keep @bob"]);

  await act(async () => {
    buttons[1]?.click();
  });
  expect(claimed).toEqual([{ city: CITY, keep: true }]);
  await vi.waitFor(() => expect(box.querySelector(".pf-seal.pf-thunk")?.textContent).toBe("Resident"));
});
