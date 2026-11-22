// @vitest-environment happy-dom
//
// 花园's interface plugin (client/index.ts) on dsh's registry: it comes up once
// the app hands its model, registers the page under its name in `main`, the
// visitor's page in the place /@name leaves (garden.reader) and the tour over
// the page (shell.overlay), and goes, its entries with it, when the app
// unloads. With no network the page opens on the app's own model, shows what
// the person published last, takes what they write, and says what is not sent.

import { cell } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import * as residents from "@pol/garden/client";
import { UiService } from "@pol/ui";
import * as locale from "@pol/ui/locale";
import * as renderer from "@pol/ui/renderer";
import { type Framed, framed } from "@pol/ui-layout/testing";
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

/** A model as 花园 hands it over, kept in memory (screens/draw.tsx), its reader opening `ada`'s site. */
function modelOf(): { model: GardenModel; asked: unknown[][] } {
  const asked: unknown[][] = [];
  const { face, drafts, garden: snapshot } = faceOf({}, asked);
  const model = {
    ...face,
    sources: { draft: drafts, garden: snapshot, guide: { getSnapshot: () => "", subscribe: () => () => {} } },
    load: async () => {},
    keep: async () => data.PHOTO,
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
  // The resident's page at /@name, and the place it leaves for this app's reader (packages/garden).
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
/** What is in a slot, without the shell's own entries and the resident's page this app's reader goes into. */
const keys = (slot: string): unknown[] =>
  (root?.slots.entriesOfSlot(slot as never) ?? []).flatMap((e) => {
    const o = e.options as { key?: string; id?: string };
    const k = o.key ?? o.id ?? "";
    return k.startsWith("shell.") || k === "garden.person" ? [] : [k];
  });

test("the plugin comes up with the app's model, puts the page in main, the visitor's page in garden.reader and the tour over the page, and goes with the app", async () => {
  const { model } = modelOf();
  const { app, frame } = await up(model);
  expect(keys("main")).toEqual(["garden"]);
  await vi.waitFor(() => expect(keys("garden.reader")).toContain("garden"));
  expect(keys("shell.overlay")).toContain("garden.guide");
  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks [data-block]")).not.toBeNull(), { timeout: 5000 });

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-blocks")).toBeNull());
  expect(keys("main")).toEqual([]);
  expect(keys("garden.reader")).toEqual([]);
  expect(keys("shell.overlay")).not.toContain("garden.guide");
});

test("a visitor at /@ada is shown ada's site, drawn by the plugin in the place the shell leaves for it", async () => {
  const { model } = modelOf();
  const { frame } = await up(model);
  act(() => root?.layout.go("/@ada/about"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-article")?.textContent).toContain("春天种。"), {
    timeout: 5000,
  });
  // Only ada's site: no bar of the city's above it, and no way back to the city.
  expect(frame.box.querySelector(".dr-read-page .dr-rhead")).toBeNull();
  expect(frame.box.querySelector('.dr-read-page a[href="/"]')).toBeNull();
  act(() => root?.layout.go("/@nobody"));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-read-page .dr-none")?.textContent).toBe("未找到花园"));
});

test("with no network, the page opens on the app's own model: what was published shows, what is written is kept, and the new version says it is not sent", async () => {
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
  // What the person published last, as visitors read it.
  frame.open("garden", "");
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-article")?.textContent).toContain("联网时写的。"), { timeout: 5000 });

  // Written with no network: the draft takes it at once.
  frame.open("garden", "edit");
  await vi.waitFor(() => expect(frame.box.querySelector('[data-block="w1"] [data-text]')).not.toBeNull(), { timeout: 5000 });
  const text = frame.box.querySelector('[data-block="w1"] [data-text]') as HTMLElement;
  act(() => {
    text.textContent = "断网时写的。";
    text.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await vi.waitFor(() => expect(JSON.stringify(m.sources.draft.getSnapshot())).toContain("断网时写的。"));

  // Published with no network: signed here, delivered later, and marked as not sent meanwhile.
  await act(async () => (frame.box.querySelector(".dr-top .dr-btn.primary") as HTMLElement).click());
  const yes = await vi.waitFor(() => {
    const got = document.querySelector<HTMLButtonElement>(".ui-sheet [data-yes]");
    if (!got || got.disabled) throw new Error("no 发布 yet");
    return got;
  });
  await act(async () => yes.click());
  await vi.waitFor(() => expect(m.sources.garden.getSnapshot().pub?.pending).toBe(true));
  await vi.waitFor(() => expect(frame.box.querySelector(".dr-top .unsent")).not.toBeNull());
});

test("the guided tour lies over the page while the editor is open, says each step at its target, and is finished for this device", async () => {
  const { model } = modelOf();
  const finished: string[] = [];
  const guide = cell("editor upload");
  const toured = {
    ...model,
    sources: { ...model.sources, guide },
    finishGuide: async (mode: string) => {
      finished.push(mode);
      guide.set("upload");
    },
  } as GardenModel;
  // The page has a size here: each target is somewhere on it.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(40, 80, 300, 60));
  const { frame } = await up(toured);
  // Not on 花园's page: nothing over the desktop.
  expect(document.querySelector(".dr-guide-tip")).toBeNull();
  frame.open("garden", "edit");
  await vi.waitFor(() => expect(document.querySelector(".dr-guide-tip [role=status]")?.textContent).toContain("在这里写内容"), {
    timeout: 5000,
  });
  await act(async () => (document.querySelector(".dr-guide-tip .btn.primary") as HTMLElement).click());
  await vi.waitFor(() => expect(document.querySelector(".dr-guide-tip [role=status]")?.textContent).toContain("切换编辑器和上传的页面"));
  await act(async () => (document.querySelector(".dr-guide-tip .link") as HTMLElement).click());
  expect(finished).toEqual(["editor"]);
  await vi.waitFor(() => expect(document.querySelector(".dr-guide-tip")).toBeNull());
});
