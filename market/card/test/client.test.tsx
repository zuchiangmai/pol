// @vitest-environment happy-dom

import { cell } from "@pol/app-kit";
import { guarded } from "@pol/boot/sandbox";
import * as locale from "@pol/locale";
import { applyLanguages } from "@pol/locale/words";
import { type Framed, framed } from "@pol/page-testing";
import * as renderer from "@pol/ui/renderer";
import { hasMainEntry } from "@pol/ui/testing";
import { ViewService } from "@pol/views";
import { Context } from "cordis";
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import { cardCommands } from "../src/commands.ts";
import type { CardModel, CardSnap, SaveCardInput } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

const CITY = "did:zu:city";
const ADA = "did:zu:ada11111111111111111";
const BOB = "did:zu:bob22222222222222222";

let root: Context | undefined;
let frame: Framed | undefined;

afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  frame = undefined;
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

function makeTestModel() {
  const saved: SaveCardInput[] = [];
  const snap = cell<CardSnap>({
    me: ADA,
    city: CITY,
    cityName: "清迈",
    closed: false,
    people: {
      [ADA]: {
        did: ADA,
        name: "阿达",
        cardName: "阿达",
        handle: "ada",
        bio: "清迈共居协调者，专注去中心化身份与协作。",
        links: [
          { kind: "telegram", label: "Telegram", url: "https://t.me/ada_cm", value: "@ada_cm" },
          { kind: "wechat", label: "微信", url: "", value: "ada_wx_2026" },
          { kind: "email", label: "邮箱", url: "mailto:ada@zuzalu.org", value: "ada@zuzalu.org" },
        ],
        contacts: [
          { mode: "open", kind: "telegram", label: "Telegram", display: "@ada_cm", href: "https://t.me/ada_cm" },
          { mode: "copy", kind: "wechat", label: "微信", value: "ada_wx_2026" },
          { mode: "email", kind: "email", label: "邮箱", email: "ada@zuzalu.org", href: "mailto:ada@zuzalu.org" },
        ],
        hasGarden: true,
        pending: false,
        role: "coordinator",
      },
      [BOB]: {
        did: BOB,
        name: "鲍勃",
        cardName: "鲍勃",
        handle: "bob",
        bio: "周末徒步组织者",
        links: [{ kind: "wechat", label: "微信", url: "", value: "bob_hike" }],
        contacts: [{ mode: "copy", kind: "wechat", label: "微信", value: "bob_hike" }],
        hasGarden: false,
        pending: false,
        role: "resident",
      },
    },
  });
  const saveCard = async (input: SaveCardInput) => {
    saved.push(input);
  };
  const commands = cardCommands({
    readCards: async () => snap.getSnapshot(),
    saveCard,
    removeCard: async () => ({ removed: true, did: ADA }),
  });
  const model: CardModel = {
    sources: { cards: snap },
    commands,
    saveCard,
  };
  return { model, snap, saved };
}

async function mountCard(model: CardModel) {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  frame = await framed(root);
  await root.use(client);
  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.card", model) }, "card"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "card")).toBe(true));
  return { app };
}

test("mounts /card in main, renders own card with role and garden link, opens editor, saves, and unmounts cleanly", async () => {
  const { model, saved } = makeTestModel();
  const { app } = await mountCard(model);
  const box = frame?.box as HTMLElement;

  frame?.open("card");
  await vi.waitFor(() => expect(box.querySelector(".cd-name")?.textContent).toBe("阿达"));
  expect(box.querySelector(".cd-role")?.textContent).toBe("协调者");
  expect(box.querySelector(".cd-garden-path")?.textContent).toBe("/@ada ↗");

  const editBtn = box.querySelector(".cd-edit-trigger") as HTMLButtonElement;
  editBtn.click();
  await vi.waitFor(() => expect(document.querySelector(".cd-edit-sheet")).not.toBeNull());

  const saveForm = document.querySelector(".cd-edit-sheet form") as HTMLFormElement;
  saveForm.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  await vi.waitFor(() => expect(saved).toHaveLength(1));
  expect(saved[0]?.name).toBe("阿达");

  await app.dispose();
  await vi.waitFor(() => expect(box.querySelector(".cd-page")).toBeNull());
  expect(root?.slots.entriesOfSlot("main").some((e) => e.options.key === "card")).toBe(false);
});

function TestEventHostPage({
  renderSlot,
}: {
  readonly renderSlot: (name: "events.person", owner: { readonly did: string; readonly variant: "host" }) => ReactNode;
}): ReactNode {
  return createElement(
    "div",
    { className: "ev-host-test" },
    renderSlot("events.person", { did: BOB, variant: "host" }),
    renderSlot("events.person", { did: ADA, variant: "host" }),
  );
}

test("events.person opens organizer Namecard sheet in place, copies WeChat ID with feedback, and hides /@handle when no Garden site is published", async () => {
  const copied: string[] = [];
  Object.defineProperty(globalThis.navigator, "clipboard", {
    configurable: true,
    value: {
      writeText: async (text: string) => {
        copied.push(text);
      },
    },
  });

  const { model } = makeTestModel();
  const { app } = await mountCard(model);
  root?.slots.register(
    {
      name: "main",
      key: "TestEvents",
      children: { "events.person": { kind: "list", scope: "root" } },
      inject: () => ({}),
    },
    TestEventHostPage,
  );
  root?.slots.inject(
    "card.sections",
    () =>
      root?.slots.register({ name: "card.sections", id: "events", order: 0, inject: () => ({}) }, ({ did }: { readonly did: string }) =>
        did === BOB ? createElement("div", { className: "cd-footprint" }, "在本城发起过 3 场活动") : null,
      ) ?? (() => {}),
  );

  const box = frame?.box as HTMLElement;
  frame?.open("TestEvents");
  await vi.waitFor(() => expect(box.querySelectorAll(".cd-ev-person")).toHaveLength(2));

  const bobBtn = box.querySelectorAll<HTMLButtonElement>(".cd-ev-person")[0] as HTMLButtonElement;
  expect(bobBtn.textContent).toContain("鲍勃");
  expect(bobBtn.textContent).toContain("微信");
  bobBtn.click();

  await vi.waitFor(() => expect(document.querySelector(".cd-sheet")).not.toBeNull());
  const sheet = document.querySelector(".cd-sheet") as HTMLElement;
  expect(sheet.textContent).toContain("周末徒步组织者");
  expect(sheet.textContent).toContain("在本城发起过 3 场活动");
  expect(sheet.querySelector(".cd-garden-link")).toBeNull();

  const copyBtn = sheet.querySelector(".cd-contact") as HTMLButtonElement;
  copyBtn.click();
  await vi.waitFor(() => expect(copied).toEqual(["bob_hike"]));
  await vi.waitFor(() => expect(sheet.querySelector(".cd-afford.ok")?.textContent).toBe("✓ 已复制"));

  await app.dispose();
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.person")).toEqual([]));
});
