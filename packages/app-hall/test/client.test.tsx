// @vitest-environment happy-dom
//
// 设置's interface plugin on dsh's registry (client/index.ts): it comes up
// once 设置 provides its model, registers the page in `main` under the
// plugin's name with the place hall.section, drawn in the layout's frame as
// the pages /settings and /settings/hall/… draw it; a section another plugin
// puts into the place is drawn in the side list and as the section shown,
// given what 设置 gives it; the page says its words in the person's language
// (here English), what an action throws too; the languages are the page's
// own; and it stops, its page with it, when the model goes.

import { cell } from "@pol/app-kit/source";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { type HallFace, SAID } from "../src/client/kit.ts";
import { type Hall, type HallModel, type HallSectionOwner, OFFLINE } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context;
afterEach(async () => {
  await root.fiber.dispose();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

const HALL: Hall = {
  settled: true,
  data: data.DATA,
  files: data.FILES,
  signed: [],
  space: undefined,
  city: data.CITY,
  host: data.HOST,
  cities: data.CITIES,
  apps: data.INSTALLED_APPS,
  services: data.ACTIVE_SERVICES,
};

function modelOf(): { model: HallModel; asked: string[] } {
  const asked: string[] = [];
  const model: HallModel = {
    sources: { hall: cell(HALL) },
    recover: async () => {
      asked.push("recover");
      throw new Error(OFFLINE);
    },
    readSpace: async () => void asked.push("readSpace"),
    quiet: async () => {},
    forgetCity: async () => false,
    leave: async () => {},
    setSyncCity: async () => {},
    exportCity: async () => [],
    removeCity: async () => 0,
    setAppEnabled: async () => {},
    updateApp: async () => {},
    uninstallApp: async () => {},
  };
  return { model, asked };
}

/** A stand-in for 服务 as it puts its section into the place: its row in the side list, and the section when it is shown. */
function Section({ section, place }: HallSectionOwner): ReactNode {
  if (place === "nav") {
    return (
      <a className="hl-item test-row" href="/settings/hall/services">
        test
      </a>
    );
  }
  return section === "services" ? <p className="test-pane">the test section</p> : null;
}

const SECTION = {
  name: "test-section",
  inject: ["slots"],
  apply(ctx: Context) {
    ctx.slots.inject("hall.section", () => ctx.slots.register({ name: "hall.section", id: "test", order: 20 }, Section));
  },
};

/** The page's layer, the plugin, and 设置 handing `model` over. */
async function up(model: HallModel) {
  await applyLanguages(["en"]);
  root = new Context();
  root.provide("keys", { did: () => data.ME });
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  // The plugin is there before 设置: it waits for the model.
  await root.plugin(client);
  const provider = root.plugin({ name: "app-hall", apply: (ctx: Context) => void ctx.provide("model.hall", model) });
  await provider;
  return { frame, provider };
}

const ours = (): boolean => root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "app-hall");

test("the plugin comes up with 设置's model, draws 设置 in main in the person's words, and goes with the model", async () => {
  const { model, asked } = modelOf();
  const { frame, provider } = await up(model);
  await vi.waitFor(() => expect(ours()).toBe(true));
  // Beside the shell's own pages (shell.*), 设置 under the plugin's name.
  expect(root.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual([
    "app-hall",
  ]);
  const { box } = frame;
  frame.open("app-hall", "data");
  await vi.waitFor(() => expect(box.querySelector(".ui-root .hl .hl-head h2")?.textContent).toBe(domain("hall")("数据")));
  // The city's bar over both columns says the page's name, in the person's words, with the city's word at its end.
  expect(box.querySelector(".hl-frame > .v2bar h1")?.textContent).toBe(domain("kiln")("设置"));
  expect(box.querySelector(".hl-frame > .v2bar h1")?.textContent).not.toBe("设置");
  expect(box.querySelector(".hl-frame > .v2bar .city-bar-word")).not.toBeNull();
  expect(box.querySelector(".hl-frame > .city-line")).not.toBeNull();
  // 数据 asks for the space as it is shown.
  await vi.waitFor(() => expect(asked).toEqual(["readSpace"]));

  await provider.dispose();
  await vi.waitFor(() => expect(box.querySelector(".hl")).toBeNull());
  expect(ours()).toBe(false);
});

test("a section another plugin puts into hall.section is drawn in the side list and as the section shown", async () => {
  const { frame } = await up(modelOf().model);
  const section = root.plugin(SECTION);
  await section;
  const { box } = frame;
  frame.open("app-hall", "services");
  await vi.waitFor(() => expect(box.querySelector(".hl-group .test-row")).not.toBeNull());
  // The section's row stands between 数据 and 应用, as 服务 does; the section is the pane.
  expect(box.querySelector(".hl-sec.on .test-pane")?.textContent).toBe("the test section");
  expect([...box.querySelectorAll(".hl-group a")].map((a) => a.getAttribute("href"))).toEqual([
    "/settings/hall/cities",
    "/settings/hall/lang",
    "/settings/hall/data",
    "/settings/hall/services",
    "/settings/hall/apps",
  ]);
  frame.open("app-hall", "");
  await vi.waitFor(() => expect(box.querySelector(".test-pane")).toBeNull());
  await section.dispose();
  await vi.waitFor(() => expect(box.querySelector(".test-row")).toBeNull());
});

test("what an action throws is said in the person's words: 找回 with the host out of reach", async () => {
  const { frame } = await up(modelOf().model);
  const { box } = frame;
  frame.open("app-hall", "data");
  const find = domain("hall")("找回");
  await vi.waitFor(() => expect([...box.querySelectorAll("button")].some((b) => b.textContent === `${find} ›`)).toBe(true));
  [...box.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === `${find} ›`)?.click();
  await vi.waitFor(() => expect(document.querySelector(".ui-sheet [data-yes]")).not.toBeNull());
  (document.querySelector(".ui-sheet [data-yes]") as HTMLButtonElement).click();
  const said = await vi.waitFor(() => {
    const text = document.querySelector(".ui-sheet .ui-sheet-error")?.textContent;
    expect(text).toBeTruthy();
    return text;
  });
  expect(said).toBe(SAID()[0]);
  expect(said).not.toBe(OFFLINE);
});

test("the page's languages are its own: what can be picked, and the text still to translate of a language, from every source sentence", async () => {
  await up(modelOf().model);
  await vi.waitFor(() => expect(ours()).toBe(true));
  const face = root.slots
    .entriesOfSlot("main")
    .find((e) => e.options.key === "app-hall")
    ?.inject?.() as unknown as HallFace;
  const languages = face.hooks.languages.getSnapshot();
  expect(languages.cur).toBe("en");
  expect(languages.here).toBe("en");
  expect(languages.list.map(([tag]) => tag)).toEqual(expect.arrayContaining(["en", "zh-Hans", "zh-Hant", "ja"]));
  const rows = await face.coverage();
  expect(rows.map((r) => r.locale)).toEqual(expect.arrayContaining(["en", "ja"]));
  expect(rows.every((r) => r.pct >= 0 && r.pct <= 100)).toBe(true);

  const blobs: Blob[] = [];
  const { createObjectURL, revokeObjectURL } = URL;
  URL.createObjectURL = (blob: Blob) => {
    blobs.push(blob);
    return "blob:x";
  };
  URL.revokeObjectURL = () => {};
  try {
    expect(await face.exportPack("ja")).toBeUndefined();
  } finally {
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
  }
  expect(blobs).toHaveLength(1);
  const file = JSON.parse(await (blobs[0] as Blob).text()) as { locale: string; entries: { domain: string; s: string }[] };
  expect(file.locale).toBe("ja");
  expect(file.entries.some((e) => e.domain === "log" && e.s === "重新逐条验证")).toBe(true);
});
