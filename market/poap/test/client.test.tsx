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
import { createElement, type ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import * as client from "../src/client/index.ts";
import type { PoapModel, PoapSnap } from "../src/model.ts";

vi.hoisted(() => {
  globalThis.localStorage?.clear();
  globalThis.localStorage?.setItem("sibian-os:langs", JSON.stringify(["zh-Hans"]));
});

let root: Context | undefined;
afterEach(async () => {
  await root?.fiber.dispose();
  root = undefined;
  document.body.replaceChildren();
});

const SNAP: PoapSnap = {
  loaded: true,
  me: "did:zu:ada",
  city: { id: "did:zu:city", name: "清迈城", residents: ["did:zu:ada"], canIssueCity: true },
  artAvailable: false,
  drops: [
    {
      id: "did:zu:ada~d1",
      key: "d1",
      by: "did:zu:ada",
      at: Date.UTC(2026, 10, 18),
      title: "夜谈纪念章",
      about: "第一期独立 POAP",
      event: "did:zu:ada~ev1",
      eventTitle: "清迈夜谈",
      eventStart: Date.UTC(2026, 10, 18),
      eventTz: "Asia/Bangkok",
      frame: "date",
      image: null,
      mode: "checkin",
      secret: "",
      active: true,
      pending: false,
      canManage: true,
      owned: false,
      ownedAt: null,
      ownedVia: null,
      eligible: true,
      holders: [],
    },
  ],
  events: [
    {
      id: "did:zu:ada~ev1",
      title: "清迈夜谈",
      start: Date.UTC(2026, 10, 18),
      tz: "Asia/Bangkok",
      canManage: true,
      checkedIn: true,
    },
  ],
};

const TestEventHost = ({
  renderSlot,
}: {
  readonly renderSlot: (name: "events.poap", owner: { readonly sub: string; readonly variant?: "public" | "manage" }) => ReactNode;
}): ReactNode => createElement("div", { className: "ev-host" }, renderSlot("events.poap", { sub: "did:zu:ada~ev1" }));

test("mounts poap page in main and fills events.poap slot, then cleans up when app disposes", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.plugin(ViewService);
  await root.plugin(renderer);
  await root.plugin(locale);
  const frame = await framed(root);
  await root.plugin(UiService);
  await root.plugin(client);
  expect(root.ui.has("poap")).toBe(false);

  const model: PoapModel = {
    sources: { poap: cell(SNAP) },
    createDrop: async () => "did:zu:ada~d2",
    updateDrop: async () => true,
    deleteDrop: async () => true,
    claim: async () => true,
    grant: async () => true,
    revoke: async () => true,
    uploadImage: async () => ({ cid: "bafy1", type: "image/png", size: 4 }),
    drawArt: async () => [],
  };

  const app = root.plugin(guarded({ inject: ["views"], apply: (c: Context) => void c.views.show("poap", model) }, "poap"));
  await app;
  await vi.waitFor(() => expect(root?.ui.has("poap")).toBe(true));

  frame.open("poap");
  await vi.waitFor(() => expect(frame.box.querySelector(".poap-main")?.textContent).toContain("夜谈纪念章"));
  expect(frame.box.querySelector(".poap-note")).toBeNull();
  expect(frame.box.querySelector(".poap-main")?.textContent).not.toContain("调试");
  expect(frame.box.querySelector(".poap-main")?.textContent).toContain("发行");

  root.slots.register(
    { name: "main", key: "events", children: { "events.poap": { kind: "list", scope: "root" } }, inject: () => ({}) },
    TestEventHost,
  );
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.poap").map((e) => e.options.id)).toEqual(["poap"]));

  frame.open("events");
  await vi.waitFor(() => expect(frame.box.querySelector(".poap-slot-card")?.textContent).toContain("夜谈纪念章"));

  await applyLanguages(["en"]);
  frame.open("poap");
  await vi.waitFor(() => expect(frame.box.querySelector(".poap-main")?.textContent).toContain("Issue"));
  expect(frame.box.querySelector(".poap-main")?.textContent).not.toContain("debug");
  await applyLanguages(["zh-Hans"]);

  await app.dispose();
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.poap")).toEqual([]));
  expect(root.ui.has("poap")).toBe(false);
});
