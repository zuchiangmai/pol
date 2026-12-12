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
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { embassyCommands } from "../src/commands.ts";
import type { EmbassyModel, EmbassyTodayOwner } from "../src/model.ts";
import * as data from "./screens/data.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["en"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
  localStorage.removeItem("sibian:site");
});

function modelOf() {
  const asked: string[] = [];
  const done = async (): Promise<void> => {};
  const embassy = cell(data.embassy(data.ADA));
  const quota = cell(data.QUOTA);
  const unavailable = async (): Promise<never> => {
    throw new Error("No quota service");
  };
  const commands = embassyCommands({
    aiBudgets: unavailable,
    previewAiBudget: unavailable,
    setAiBudget: unavailable,
    readState: async () => ({ embassy: embassy.getSnapshot(), quota: quota.getSnapshot(), now: data.NOW }),
    invite: async () => ({ key: "inv-5", code: `inv-5.${"cd".repeat(32)}` }),
    codeOf: async () => undefined,
    revokeInvite: done,
    admit: async (who) => void asked.push(`admit ${who}`),
    appoint: async () => {
      throw new Error("Only coordinators can change the city profile.");
    },
    vote: done,
    remove: done,
    resign: done,
    setSite: done,
    setKey: done,
    probeKey: done,
    setAppKeys: done,
    setProviderCredentials: done,
    probeProvider: done,
    setRoutes: done,
    saveCustomProvider: done,
    removeCustomProvider: done,
    setService: done,
    refreshSocialAccounts: done,
    startSocialAuth: async () => ({ kind: "oauth", url: "https://x.example/oauth" }),
    createSocialConnectLink: async () => ({ state: "st-x", url: "https://city.example/.well-known/pol-social/connect/x/st-x" }),
    connectSocialAccount: done,
    disconnectSocialAccount: done,
    setSocialGrant: done,
    saveSocialEntity: async () => "e1",
    removeSocialEntity: done,
    readQuota: done,
    readQuotaPerson: async () => undefined,
    setQuotaLimit: done,
    resetQuota: done,
    grantQuota: done,
    revokeQuota: done,
    revokeGarden: done,
  });
  const model: EmbassyModel = {
    sources: { embassy, quota },
    commands,
  };
  return { model, asked };
}

function Waiting({ sub }: EmbassyTodayOwner): ReactNode {
  return createElement("p", { className: "slot-row" }, `waiting in ${sub}`);
}

test("the plugin comes up with the app's model, draws its page in main, says a refusal in the person's words, and goes with the app", async () => {
  await applyLanguages(["en"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "embassy")).toBe(false);

  const { model } = modelOf();
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "embassy")).toBe(true));
  const { box } = frame;
  frame.open("embassy", "grants");
  await vi.waitFor(() => expect(box.querySelector(".em-grant")).not.toBeNull(), { timeout: 5000 });
  (box.querySelector(".em-grant .em-rows li button") as HTMLElement).click();
  await vi.waitFor(() => expect(box.querySelector("#toast")?.textContent).not.toBe(""));
  expect(box.querySelector("#toast")?.textContent).not.toMatch(/[一-鿿]/);

  frame.open("embassy", "people");
  await vi.waitFor(() => expect(box.querySelector(".em-search input")).not.toBeNull());
  const search = box.querySelector(".em-search input") as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(search, "Ada");
  search.dispatchEvent(new Event("input", { bubbles: true }));
  frame.open("shell.home");
  await vi.waitFor(() => expect(box.querySelector(".em")).toBeNull());
  frame.open("embassy", "people");
  await vi.waitFor(() => expect((box.querySelector(".em-search input") as HTMLInputElement | null)?.value).toBe("Ada"));

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".em")).toBeNull());
  expect(hasMainEntry(root, "embassy")).toBe(false);
  expect(root.slots.entriesOfSlot("main").some((entry) => entry.options.key === "embassy")).toBe(false);
});

test("城的资料 previews the search result at the public address the plugin knows, follows the model's source, and goes with the app", async () => {
  await applyLanguages(["en"]);
  localStorage.setItem("sibian:site", JSON.stringify({ at: location.origin, canonical: "https://city.example", aliases: [] }));
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const embassy = cell(data.embassy(data.ADA));
  const model: EmbassyModel = { ...modelOf().model, sources: { embassy, quota: cell(data.QUOTA) } };
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "embassy")).toBe(true));
  const { box } = frame;
  frame.open("embassy", "profile");
  await vi.waitFor(() => expect(box.querySelector(".em-serp")).not.toBeNull(), { timeout: 5000 });
  const said = (selector: string): string[] => [...box.querySelectorAll(selector)].map((n) => n.textContent ?? "");
  expect(said(".em-serp-card h3")).toEqual(["Search Result Preview"]);
  expect(said(".em-serp-site b, .em-serp-site i, .em-serp-title, .em-serp-desc")).toEqual([
    "祖城",
    "https://city.example",
    "祖城",
    "做东西的人的城",
  ]);
  expect(said(".em-rows .em-say")).toEqual([
    "Listed on the server’s front page. Search engines can index it.",
    "Once closed, the city can be viewed but not changed. Its data stays on everyone’s devices.",
  ]);
  expect(said(".em-closing button")).toEqual(["Close This City…"]);

  embassy.set(data.embassy(data.ADA, { ...data.city(), name: "Zu", about: "" }));
  await vi.waitFor(() => expect(said(".em-serp-title")).toEqual(["Zu"]));
  expect(said(".em-serp-desc.none")).toEqual(["No city description yet, so the search result shows no description."]);
  embassy.set(data.embassy(data.ADA, { ...data.city(), open: false }));
  await vi.waitFor(() => expect(box.querySelector(".em-serp")).toBeNull());
  expect(said(".em-serp-card .em-quiet")).toEqual(["This city isn’t public, so search engines won’t index it."]);

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".em-serp-card")).toBeNull());
  expect(hasMainEntry(root, "embassy")).toBe(false);
});

test("the overview draws what another app puts into embassy.today, given the city, 本城的应用 what it puts into embassy.apps, and the places go with the app", async () => {
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  const { model } = modelOf();
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.embassy", model) }, "embassy"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "embassy")).toBe(true));
  const places = root.slots as unknown as {
    inject(name: string, register: () => () => void): () => void;
    register(options: object, component: unknown): () => void;
  };
  places.inject("embassy.today", () => places.register({ name: "embassy.today", id: "waiting" }, Waiting));
  const { box } = frame;
  frame.open("embassy");
  await vi.waitFor(() => expect(box.querySelector(".em-todo .slot-row")?.textContent).toBe(`waiting in ${data.CITY}`), { timeout: 5000 });
  places.inject("embassy.apps", () =>
    places.register({ name: "embassy.apps", id: "list" }, ({ sub }: { sub: string }) => createElement("p", { className: "apps-row" }, sub)),
  );
  places.inject("embassy.channels", () =>
    places.register({ name: "embassy.channels", id: "sola" }, ({ city }: { city: string }) =>
      createElement("p", { className: "channels-row" }, city),
    ),
  );
  frame.open("embassy", `${data.CITY}/apps`);
  await vi.waitFor(() => expect(box.querySelector(".em-set .apps-row")?.textContent).toBe("apps"), { timeout: 5000 });
  frame.open("embassy", `${data.CITY}/channels`);
  await vi.waitFor(() => expect(box.querySelector(".channels-row")?.textContent).toBe(data.CITY), { timeout: 5000 });
  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".slot-row")).toBeNull());
  expect(box.querySelector(".channels-row")).toBeNull();
});
