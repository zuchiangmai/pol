// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { EchoFace } from "../src/client/page.tsx";
import { type EchoCommandOps, echoCommands } from "../src/commands.ts";
import { REFUSED } from "../src/echo.ts";
import type { Echo, EchoModel } from "../src/model.ts";
import { CREATOR_WATCH, makeEchoState } from "./fixtures.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

function modelOf(state: Echo = makeEchoState()) {
  const asked: unknown[][] = [];
  const denyCoord = async (): Promise<never> => {
    throw new Error(REFUSED.coordinator);
  };
  const echoCell = cell(state);
  const prefCell = cell({ period: "30d" as const, sort: "start" as const, intro: false });
  const coreOps: Omit<EchoCommandOps, "refused" | "readEcho" | "readPref"> = {
    setPref: async (...args) => void asked.push(["setPref", ...args]),
    saveSeed: async (...args) => void asked.push(["saveSeed", ...args]),
    saveWatch: async (...args) => {
      asked.push(["saveWatch", ...args]);
      return "w-new";
    },
    deleteWatch: async (...args) => void asked.push(["deleteWatch", ...args]),
    saveAccount: async (...args) => {
      asked.push(["saveAccount", ...args]);
      return { keys: ["x:test"], entityIds: [] };
    },
    setAccountEntities: async (...args) => {
      asked.push(["setAccountEntities", ...args]);
      return { key: "x:test", entityIds: [] };
    },
    removeAccount: async (...args) => void asked.push(["removeAccount", ...args]),
    saveEventStructure: async (...args) => void asked.push(["saveEventStructure", ...args]),
    addLink: async (targetId, url, opts) => {
      if (targetId === CREATOR_WATCH.id) throw new Error(REFUSED.creatorOrCoord);
      asked.push(["addLink", targetId, url, opts]);
    },
    judge: async (...args) => void asked.push(["judge", ...args]),
    importReelPlays: async () => 1,
    revisit: async () => 1,
    keep: async (...args) => void asked.push(["keep", ...args]),
    saveNote: async (...args) => void asked.push(["saveNote", ...args]),
    publishNote: async (...args) => void asked.push(["publishNote", ...args]),
    suggest: async () => ["Zu Protocol Chiang Mai"],
    listen: denyCoord,
    listenWatch: denyCoord,
    stop: denyCoord,
    refreshService: async () => {},
    setProviderKey: denyCoord,
    saveCaps: denyCoord,
  };
  const model: EchoModel = {
    sources: {
      echo: echoCell,
      pref: prefCell,
      recap: cell({ loaded: true, rows: new Map() }),
    },
    domainGraph: cell({ accountsByDid: {}, people: [], eventEchoes: {}, workEchoes: {} }),
    commands: echoCommands({
      refused: REFUSED,
      readEcho: async () => echoCell.getSnapshot(),
      readPref: async () => prefCell.getSnapshot(),
      ...coreOps,
    }),
    pollJob: async () => {},
  };
  return { model, asked };
}

async function up(m: EchoModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "echo")).toBe(false);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.echo", m) }, "echo"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "echo")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "echo");
  return { app, frame, face: entry?.inject?.() as unknown as EchoFace };
}

test("interface plugin renders 3-tab Profile Workbench in Apple HIG English, preserves scope across navigation, and translates refusals", async () => {
  const { model, asked } = modelOf();
  const { app, face, frame } = await up(model);
  frame.open("echo");
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Overview"));
  expect(frame.box.textContent).toContain("ZuChiangMai");
  expect(frame.box.textContent).toContain("Views");
  expect(frame.box.textContent).toContain("Saves");
  expect(frame.box.textContent).toContain("Feedback");
  expect(frame.box.textContent).toContain("Published Posts");

  const navItems = [...frame.box.querySelectorAll<HTMLAnchorElement>(".ec-wb-nav .ec-wb-nav-item")];
  expect(navItems.map((a) => a.querySelector("span")?.textContent)).toEqual(["Overview", "Accounts", "Published Posts"]);

  const scopeBtn = frame.box.querySelector<HTMLButtonElement>(".ec-wb-scope-btn");
  scopeBtn?.click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-wb-popover")).not.toBeNull());
  const profileOpt = [...frame.box.querySelectorAll<HTMLButtonElement>(".ec-wb-pop-item")].find((b) =>
    b.textContent?.includes("ZuChiangMai"),
  );
  profileOpt?.click();
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-wb-scope-btn")?.textContent).toContain("ZuChiangMai"));

  frame.open("shell.home");
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-frame")).toBeNull());
  frame.open("echo");
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-wb-scope-btn")?.textContent).toContain("ZuChiangMai"));

  await face.setPref("sort", "came");
  expect(asked).toEqual([["setPref", "sort", "came"]]);
  await expect(face.setProviderKey("bocha", "k")).rejects.toThrow(/Only this city’s coordinators can do this/i);
  await expect(face.addLink(CREATOR_WATCH.id, "https://x.com/a/status/1")).rejects.toThrow(
    /Only this city’s coordinators or entity operators can do this/i,
  );

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-frame")).toBeNull());
  expect(root !== undefined && hasMainEntry(root, "echo")).toBe(false);
});

test("interface plugin registers only its own main page and mounts nothing on event pages", async () => {
  const { model } = modelOf();
  await up(model);
  const entriesOfSlot = root?.slots.entriesOfSlot.bind(root.slots) as ((name: string) => readonly object[]) | undefined;
  expect(entriesOfSlot?.("events.echo")).toEqual([]);
});

test("renders real 3-tab workbench sidebar chrome and slot-local SectionSkeleton before records settle", async () => {
  const { model } = modelOf({ ...makeEchoState(), loaded: false, city: null, watches: [], events: [] });
  const { frame } = await up(model);
  frame.open("echo");
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-wb-shell")).not.toBeNull());
  expect(frame.box.querySelector(".ec-wb-sidebar .ec-wb-nav")).not.toBeNull();
  expect(frame.box.querySelector(".ec-wb-sidebar .ui-sec-skel")).not.toBeNull();
  expect(frame.box.querySelector(".ec-wb-stage .ui-sec-skel")).not.toBeNull();
});

test("anonymous visitor reads Echo overview and accounts without write controls or People toggle", async () => {
  const { model } = modelOf(makeEchoState({ me: undefined, viewerRole: "visitor", steward: false }));
  const { frame } = await up(model);
  frame.open("echo");
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Overview"));
  expect(frame.box.textContent).toContain("ZuChiangMai");
  expect(frame.box.textContent).not.toContain("Add Account");
  expect(frame.box.textContent).not.toContain("New Entity");
  expect(frame.box.textContent).not.toContain("People");
});
