// @vitest-environment happy-dom

import { cell } from "@pol/app-kit/source";
import * as locale from "@pol/locale";
import { applyLanguages, domain } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { SAID } from "../src/client/kit.ts";
import { hallCommands } from "../src/index.ts";
import { type Hall, type HallModel, type HallSectionOwner, OFFLINE } from "../src/model.ts";
import { builtins } from "./hall-frame.tsx";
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
  const hallCell = cell(HALL);
  const recover = async () => {
    asked.push("recover");
    throw new Error(OFFLINE);
  };
  const readSpace = async () => void asked.push("readSpace");
  const model: HallModel = {
    sources: { hall: hallCell },
    commands: hallCommands({
      snapshot: () => hallCell.getSnapshot(),
      recover,
      readSpace,
      addCity: async () => {},
      quiet: async () => {},
      forgetCity: async () => ({ removed: false }),
      leave: async () => {},
      setSyncCity: async () => {},
      exportCity: async () => [],
      removeCity: async () => 0,
      setAppEnabled: async () => {},
      updateApp: async () => {},
      uninstallApp: async () => {},
    }),
  };
  return { model, asked };
}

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
    ctx.slots.inject("hall.section", () =>
      ctx.slots.register({ name: "hall.section", id: "services", label: "Services", order: 20 }, Section),
    );
  },
};

async function up(model: HallModel) {
  await applyLanguages(["en"]);
  root = new Context();
  root.provide("keys", { did: () => data.ME });
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  for (const plugin of builtins) await root.use(plugin);
  const provider = root.use({ name: "app-hall", apply: (ctx: Context) => void ctx.provide("model.hall", model) });
  await provider;
  return { frame, provider };
}

const ours = (): boolean => root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "app-hall");

test("the plugin comes up with 设置's model, draws 设置 in main in the person's words, and goes with the model", async () => {
  const { model, asked } = modelOf();
  const { frame, provider } = await up(model);
  await vi.waitFor(() => expect(ours()).toBe(true));
  expect(root.slots.entriesOfSlot("main").flatMap((e) => (e.options.key?.startsWith("shell.") ? [] : [e.options.key]))).toEqual([
    "app-hall",
  ]);
  const { box } = frame;
  frame.open("app-hall", "data");
  await vi.waitFor(() => expect(box.querySelector(".ui-root .hl .hl-head h2")?.textContent).toBe(domain("hall")("数据")));
  expect(box.querySelector(".hl-frame > .v2bar h1")?.textContent).toBe(domain("kiln")("Settings"));
  expect(box.querySelector(".hl-frame > .v2bar h1")?.textContent).not.toBe("设置");
  expect(box.querySelector(".hl-frame > .v2bar .city-bar-word")).not.toBeNull();
  expect(box.querySelector(".hl-frame > .city-line")).not.toBeNull();
  await vi.waitFor(() => expect(asked).toEqual(["readSpace"]));

  await provider.dispose();
  await vi.waitFor(() => expect(box.querySelector(".hl")).toBeNull());
  expect(ours()).toBe(false);
});

test("a section another plugin puts into hall.section is drawn in the side list and as the section shown", async () => {
  const { frame } = await up(modelOf().model);
  const section = root.use(SECTION);
  await section;
  const { box } = frame;
  frame.open("app-hall", "services");
  await vi.waitFor(() => expect(box.querySelector(".hl-group .test-row")).not.toBeNull());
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

test("a late Hall slot owns its address and title while mounted, including a nested deep link", async () => {
  const { frame } = await up(modelOf().model);
  const { box } = frame;
  frame.open("app-hall", "palette/ink");
  const title = () => box.querySelector(".hl-head h2")?.textContent;
  await vi.waitFor(() => expect(title()).toBe(domain("os")("Cities")));
  expect(box.querySelector(".hl-me")).toBeNull();
  const palette = root.use({
    name: "palette",
    inject: ["slots"],
    apply(ctx: Context) {
      ctx.slots.inject("hall.section", () =>
        ctx.slots.register(
          { name: "hall.section", id: "palette", order: 15, label: () => "Palette" },
          ({ place, section, sub, home }: HallSectionOwner) => {
            if (place === "nav")
              return (
                <a className="hl-item palette" href={`${home}/palette`}>
                  Palette
                </a>
              );
            return section === "palette" ? <p className="ink">{sub}</p> : null;
          },
        ),
      );
    },
  });
  await palette;
  await vi.waitFor(() => expect(title()).toBe("Palette"));
  expect(box.querySelector(".palette")?.getAttribute("href")).toBe("/settings/hall/palette");
  expect(box.querySelector(".hl-sec.on .ink")?.textContent).toBe("ink");
  await palette.dispose();
  await vi.waitFor(() => expect(title()).toBe(domain("os")("Cities")));
  expect(box.querySelector(".palette, .ink")).toBeNull();
});

test("what an action throws is said in the person's words: 找回 with the host out of reach", async () => {
  const { frame } = await up(modelOf().model);
  const { box } = frame;
  frame.open("app-hall", "data");
  const find = domain("hall")("Recover");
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
  expect(said).not.toMatch(/\p{Script=Han}/u);
});

test("the page's languages are its own: what can be picked, and the text still to translate of a language, from every source sentence", async () => {
  await up(modelOf().model);
  await vi.waitFor(() => expect(ours()).toBe(true));
  const face = root.hallClient;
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
  expect(file.entries.some((e) => e.domain === "log" && e.s === "Verify All Again")).toBe(true);
});
