// @vitest-environment happy-dom
//
// 花园's interface plugin (client/index.ts) on dsh's registry: it comes up once
// the app hands its model, registers the exhibition hall & stationery editor in
// `main`, and the visitor's page in `garden.reader`, and cleans up when unloaded.
// With no network the exhibition hall still shows published pages, the editor
// keeps drafts locally, and publishing marks pending versions with <Unsent />.

import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import * as residents from "@pol/garden/client";
import * as locale from "@pol/locale";
import { type Framed, framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import * as garden from "../src/index.ts";
import type { Draft, GardenModel, Opened, Published } from "../src/model.ts";
import * as data from "./screens/data.ts";
import { faceOf } from "./screens/draw.tsx";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

let root: Context | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const EXHIBIT = {
  owner: data.ME,
  handle: "ada",
  name: "阿达",
  bio: "种豆子。",
  kind: "garden" as const,
  at: data.AT,
  site: data.SITE as unknown as Published,
  resident: true,
};

/** A model as 花园 hands it over, kept in memory (screens/draw.tsx), its reader opening `ada`'s site. */
function modelOf(exhibits: readonly (typeof EXHIBIT)[] = [EXHIBIT]): { model: GardenModel; asked: unknown[][] } {
  const asked: unknown[][] = [];
  const { face, drafts, garden: snapshot } = faceOf({ exhibits }, asked);
  const model = {
    ...face,
    sources: { draft: drafts, garden: snapshot, guide: { getSnapshot: () => "", subscribe: () => () => {} } },
    load: async () => {},
    keep: async () => data.PHOTO,
    startGuide: async () => {},
    finishGuide: async () => {},
    open: async (name: string): Promise<Opened> =>
      name === "ada" ? { owner: data.ME, site: data.SITE as unknown as Published } : { owner: undefined, site: null },
  } as unknown as GardenModel;
  return { model, asked };
}

/** The page's layer, the app handing `m` through the door (and saying it draws residents' pages), and the plugin. */
async function up(m: GardenModel): Promise<{ app: ReturnType<Context["plugin"]>; frame: Framed }> {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root, { city: data.CITY, label: "本城" });
  await root.plugin(UiService);
  await root.plugin(residents);
  await root.plugin(client);
  const app = root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (c: Context) => {
          c.views.show("garden", m);
        },
      },
      "garden",
    ),
  );
  await app;
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "garden")).toBe(true));
  return { app, frame };
}

const keys = (slot: string): unknown[] =>
  (root?.slots.entriesOfSlot(slot as never) ?? []).flatMap((e) => {
    const o = e.options as { key?: string; id?: string };
    const k = o.key ?? o.id ?? "";
    return k.startsWith("shell.") || k === "garden.person" ? [] : [k];
  });

test("the plugin registers main and garden.reader without a forced tour overlay, and cleans up on dispose", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  expect(keys("main")).toEqual(["garden"]);
  await vi.waitFor(() => expect(keys("garden.reader")).toContain("garden"));
  expect(keys("shell.overlay")).not.toContain("garden.guide");

  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks [data-block]")).not.toBeNull(), { timeout: 5000 });

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks")).toBeNull());
  expect(keys("main")).toEqual([]);
  expect(keys("garden.reader")).toEqual([]);
});

test("direct visit to /@ada shows pure personal page with zero city chrome; entering from /garden shows the stroll pill", async () => {
  const { model } = modelOf();
  const { frame } = await up(model);

  // Direct external visit: no city bar, no stroll pill, no back-to-city link.
  act(() => root?.layout.go("/@ada/about"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-article")?.textContent).toContain("春天种。"), {
    timeout: 5000,
  });
  expect(frame.box.querySelector(".dr-read-page .dr-rhead")).toBeNull();
  expect(frame.box.querySelector(".dr-stroll")).toBeNull();
  expect(frame.box.querySelector('.dr-read-page a[href="/"]')).toBeNull();

  // Unknown handle shows clean fallback with return links.
  act(() => root?.layout.go("/@nobody"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-none")?.textContent).toBe("未找到花园"));
  expect(frame.box.querySelector('.dr-read-page a[href="/garden"]')).not.toBeNull();

  // Entering from /garden exhibition hall: Slot #1 opens My Garden studio, while its ↗ button visits /@ada with stroll pill active.
  frame.open("garden", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-card-mine .gh-visit-btn")).not.toBeNull(), { timeout: 5000 });
  await act(async () => (frame.box.querySelector(".gh-card-mine .gh-visit-btn") as HTMLElement).click());
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-stroll")).not.toBeNull(), { timeout: 5000 });
});

test("a person's page by their DID (档案馆's 你的花园) leads to their garden by its name, in place of that address", async () => {
  const { frame } = await up(modelOf().model);
  const before = history.length;
  act(() => root?.layout.go(`/@${data.ME}`));
  await vi.waitFor(() => expect(root?.layout.panelInfo.getSnapshot().path).toBe("/@ada"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-article")).not.toBeNull(), { timeout: 5000 });
  // One entry for the move there, none more: going back does not come to the DID's address again.
  expect(history.length).toBe(before + 1);
  // Someone else's DID with no garden here: nothing to lead to, said as for a name no one holds.
  act(() => root?.layout.go("/@did:zu:nobody"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-none")?.textContent).toBe("未找到花园"));
  expect(root?.layout.panelInfo.getSnapshot().path).toBe("/@did:zu:nobody");
});

test("the person's own page by their DID, with no garden made yet, leads to the garden's home and its many gardens", async () => {
  await up(modelOf([]).model);
  const before = history.length;
  act(() => root?.layout.go(`/@${data.ME}`));
  await vi.waitFor(() => expect(root?.layout.panelInfo.getSnapshot().path).toBe("/garden"));
  expect(history.length).toBe(before + 1);
});

test("with no network, /garden shows published exhibits, /garden/edit saves drafts locally, and publishing marks pending with Unsent", async () => {
  const device = start(garden, { me: data.ME, residents: [data.ME] });
  const m = device.model<GardenModel>("garden");
  await device.settle();
  await m.takeName("ada");
  await m.change((d: Draft) => {
    const home = d.pages[d.root];
    if (!home) return d;
    return {
      ...d,
      pages: { ...d.pages, [d.root]: { ...home, blocks: [{ id: "w1", type: "paragraph", content: [{ text: "联网时写的。" }] }] } },
    };
  });
  await m.publish();
  device.online(false);
  await device.settle();
  vi.spyOn(console, "warn").mockImplementation(() => {});

  const { frame } = await up(m);
  // Exhibition hall opens offline and shows Ada's live preloaded webpage.
  frame.open("garden", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-card .dr-article")?.textContent).toContain("联网时写的。"), {
    timeout: 5000,
  });

  // Written with no network: the draft takes it at once.
  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector('[data-block="w1"] [data-text]')).not.toBeNull(), { timeout: 5000 });
  const text = frame.box.querySelector('[data-block="w1"] [data-text]') as HTMLElement;
  act(() => {
    text.textContent = "断网时写的。";
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await vi.waitFor(() => expect(JSON.stringify(m.sources.draft.getSnapshot())).toContain("断网时写的。"));

  // Published with no network: open Calling Card Sheet and publish -> marked pending with <Unsent />.
  await act(async () => (frame.box.querySelector(".dr-bar-pub") as HTMLElement).click());
  const pubBtn = await vi.waitFor(() => {
    const got = document.querySelector<HTMLButtonElement>(".ui-sheet .dr-pub-btn");
    if (!got || got.disabled) throw new Error("no publish button yet");
    return got;
  });
  await act(async () => pubBtn.click());
  await vi.waitFor(() => expect(m.sources.garden.getSnapshot().pub?.pending).toBe(true));
  await vi.waitFor(() => expect(frame.box.querySelector(".v2bar .unsent")).not.toBeNull());

  frame.open("garden", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-search input")).not.toBeNull());
  const search = frame.box.querySelector(".gh-search input") as HTMLInputElement;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
  act(() => {
    setter?.call(search, "ada");
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  frame.open("other", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".gh-shell")).toBeNull());
  frame.open("garden", "");
  await vi.waitFor(() => expect((frame.box.querySelector(".gh-search input") as HTMLInputElement)?.value).toBe("ada"));
});
