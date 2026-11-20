// @vitest-environment happy-dom
//
// What a view tells the desktop about its app (os.waiting, os.unread): kept by
// the React layer under the app's name, as the source the root's useTile reads
// for the desktop's tile, told to whoever watches, and gone when the app
// unloads. An app whose model has a tile says on it what the model says.

import { cell, type Tile } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import { ViewService } from "@pol/device";
import { type Framed, framed } from "@pol/ui-layout/testing";
import { Context } from "cordis";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { UiService, type ViewOs } from "../src/index.ts";
import { signalled } from "../src/os.ts";
import * as locale from "../src/locale.ts";
import * as renderer from "../src/renderer.ts";

vi.hoisted(() => globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"])));

// One view, the probe: it says what its api asks it to say; as an app's page, or over every page as the apps' tiles
// are (活动's events.tile), which count while another page is shown.
vi.mock("../src/views/index.ts", () => {
  function Probe({ os, api }: { readonly os: ViewOs; readonly api: { readonly say: (os: ViewOs) => void } }) {
    useEffect(() => api.say(os), [os, api]);
    return <p className="probe">probe</p>;
  }
  return {
    VIEWS: new Map([
      ["probe", { load: async () => Probe }],
      ["probe.tile", { slot: "shell.overlay", order: 900, load: async () => Probe }],
    ]),
  };
});

let root: Context;
let frame: Framed;

beforeEach(async () => {
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  frame = await framed(root);
  await root.plugin(UiService);
});

afterEach(async () => {
  await root.fiber.dispose();
  document.body.replaceChildren();
});

test("a view's count and dot are kept under its app's name, told to the shell, and gone with the app", async () => {
  let told = 0;
  root.ui.tile("curate").subscribe(() => {
    told += 1;
  });
  expect(root.ui.tile("curate").getSnapshot()).toBeUndefined();

  const app = root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) =>
          void ctx.views.show("probe", {
            say: (os: ViewOs) => {
              os.waiting?.(33, "33 场待审核，还有更多更多更多更多更多的字");
              os.unread?.(true);
            },
          }),
      },
      "curate",
    ),
  );
  await app;
  frame.open("curate");
  await vi.waitFor(() => expect(root.ui.tile("curate").getSnapshot()?.unread).toBe(true), { timeout: 5000 });
  expect(root.ui.tile("curate").getSnapshot()).toEqual({ waiting: 33, label: "33 场待审核，还有更多更多更多更多更多", unread: true });
  expect(told).toBe(2);

  await app.dispose();
  await vi.waitFor(() => expect(root.ui.tile("curate").getSnapshot()).toBeUndefined());
});

test("a tile's view lies over every page: it counts while no page of its app is shown, and goes with the app", async () => {
  const app = root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) => void ctx.views.show("probe.tile", { say: (os: ViewOs) => os.waiting?.(2, "2 人待审批") }),
      },
      "events",
    ),
  );
  await app;
  // The page shown is another app's; the tile is in the overlay all the same.
  frame.open("elsewhere");
  await vi.waitFor(() => expect(root.ui.tile("events").getSnapshot()?.waiting).toBe(2), { timeout: 5000 });
  expect(root.slots.entriesOfSlot("shell.overlay").some((entry) => entry.options.id === "events\u0000probe.tile")).toBe(true);
  await app.dispose();
  await vi.waitFor(() => expect(root.ui.tile("events").getSnapshot()).toBeUndefined());
  expect(root.slots.entriesOfSlot("shell.overlay").some((entry) => entry.options.id === "events\u0000probe.tile")).toBe(false);
});

test("a count that is no count is none, and saying the same again changes nothing", () => {
  expect(signalled(undefined, { waiting: -2, label: "x" })).toEqual({ waiting: 0, label: "", unread: false });
  expect(signalled(undefined, { waiting: Number.NaN })).toEqual({ waiting: 0, label: "", unread: false });
  expect(signalled(undefined, { waiting: 2.7 })).toEqual({ waiting: 2, label: "", unread: false });
  const was = signalled(undefined, { unread: true });
  expect(signalled(was, { waiting: 5, label: "待办" })).toEqual({ waiting: 5, label: "待办", unread: true });
  expect(signalled(was, { unread: false })).toEqual({ waiting: 0, label: "", unread: false });
});

test("an app whose model has a tile says on it what the model says, not what a view of its says through os; unloaded, it says nothing", async () => {
  const said = cell<Tile>({ waiting: 2, label: "2 场待审核" });
  const app = root.plugin(
    guarded(
      {
        inject: ["views"],
        apply: (ctx: Context) => {
          ctx.views.show("curate", { sources: {}, tile: said });
          ctx.views.show("probe", {
            say: (os: ViewOs) => {
              os.waiting?.(33, "33 场待审核");
              os.unread?.(true);
            },
          });
        },
      },
      "curate",
    ),
  );
  await app;
  expect(root.ui.tile("curate").getSnapshot()).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  // The view is drawn and says its count through os: the model's stands.
  frame.open("curate");
  await vi.waitFor(() => expect(frame.box.querySelector(".probe")).not.toBeNull(), { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(root.ui.tile("curate").getSnapshot()).toEqual({ waiting: 2, label: "2 场待审核", unread: false });
  said.set({ unread: true });
  expect(root.ui.tile("curate").getSnapshot()).toEqual({ waiting: 0, label: "", unread: true });

  await app.dispose();
  await vi.waitFor(() => expect(root.ui.tile("curate").getSnapshot()).toBeUndefined());
});
