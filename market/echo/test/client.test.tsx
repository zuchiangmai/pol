// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { framed } from "@pol/page-testing";
import { UiService } from "@pol/ui";
import * as renderer from "@pol/ui/renderer";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import type { EchoFace } from "../src/client/face.ts";
import * as client from "../src/client/index.ts";
import { REFUSED } from "../src/echo.ts";
import type { Echo, EchoModel } from "../src/model.ts";
import { makeEchoState } from "./fixtures.ts";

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
  const model: EchoModel = {
    sources: { echo: cell(state), pref: cell({ period: "30d", sort: "start", intro: false }) },
    setPref: async (...args) => void asked.push(["setPref", ...args]),
    saveSeed: async (...args) => void asked.push(["saveSeed", ...args]),
    addLink: async (...args) => void asked.push(["addLink", ...args]),
    judge: async (...args) => void asked.push(["judge", ...args]),
    revisit: async () => 1,
    keep: async (...args) => void asked.push(["keep", ...args]),
    saveNote: async (...args) => void asked.push(["saveNote", ...args]),
    publishNote: async (...args) => void asked.push(["publishNote", ...args]),
    suggest: async () => ["Zu Protocol Chiang Mai"],
    listen: denyCoord,
    stop: denyCoord,
    pollJob: async () => {},
    refreshService: async () => {},
    setProviderKey: denyCoord,
    saveCaps: denyCoord,
  };
  return { model, asked };
}

async function up(m: EchoModel) {
  await applyLanguages(["en"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("echo")).toBe(false);
  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("echo", m) }, "echo"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("echo")).toBe(true));
  const [entry] = root.slots.entriesOfSlot("main").filter((e) => e.options.key === "echo");
  return { app, frame, face: entry?.inject?.() as unknown as EchoFace };
}

test("interface plugin renders Echo for non-coordinators, translates refusals to English, and unregisters on dispose", async () => {
  const { model, asked } = modelOf();
  const { app, face, frame } = await up(model);
  frame.open("echo");
  await vi.waitFor(() => expect(frame.box.textContent).toContain("Zu Protocol Night"));
  expect(frame.box.textContent).toContain("Hosting and Attending");
  const segButtons = [...frame.box.querySelectorAll<HTMLButtonElement>(".ec-seg-btn")];
  segButtons[1]?.click();
  await vi.waitFor(() => expect(segButtons[1]?.classList.contains("on")).toBe(true));
  frame.open("shell.home");
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-frame")).toBeNull());
  frame.open("echo");
  await vi.waitFor(() => expect(frame.box.querySelectorAll(".ec-seg-btn")[1]?.classList.contains("on")).toBe(true));

  await face.setPref("sort", "came");
  expect(asked).toEqual([["setPref", "sort", "came"]]);
  await expect(face.setProviderKey("bocha", "k")).rejects.toThrow(/Only this city’s coordinators can do this/i);

  await app.dispose();
  await vi.waitFor(() => expect(frame.box.querySelector(".ec-frame")).toBeNull());
  expect(root?.ui.has("echo")).toBe(false);
});

test("interface plugin registers only its own main page and mounts nothing on event pages", async () => {
  const { model } = modelOf();
  await up(model);
  const entriesOfSlot = root?.slots.entriesOfSlot.bind(root.slots) as ((name: string) => readonly unknown[]) | undefined;
  expect(entriesOfSlot?.("events.echo")).toEqual([]);
});
