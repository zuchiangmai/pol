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
import { poapCommands } from "../src/commands.ts";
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
      revoked: false,
      count: 0,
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
  marks: new Map(),
};

function makeModel(initial: PoapSnap): PoapModel {
  const poap = cell(initial);
  const createDrop = async () => "did:zu:ada~d2";
  const updateDrop = async () => true;
  const deleteDrop = async () => true;
  const claim = async () => true;
  const grant = async () => true;
  const revoke = async () => true;
  const uploadImage = async () => ({ cid: "bafy1", type: "image/png", size: 4 });
  const drawArt = async () => [];
  return {
    sources: { poap },
    commands: poapCommands({
      readSnap: async () => poap.getSnapshot(),
      createDrop,
      updateDrop: async () => {},
      deleteDrop: async () => ({ removed: await deleteDrop() }),
      claimDrop: async () => ({ claimed: await claim() }),
      grantDrop: async () => {},
      revokeDrop: async () => {},
      uploadImage,
      drawArt,
    }),
    createDrop,
    updateDrop,
    deleteDrop,
    claim,
    grant,
    revoke,
    uploadImage,
    drawArt,
  };
}

test("mounts poap page in main and cleans up when app disposes", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);
  expect(hasMainEntry(root, "poap")).toBe(false);

  const model = makeModel(SNAP);

  const app = root.use(guarded({ apply: (c: Context) => void c.provide("model.poap", model) }, "poap"));
  await app;
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "poap")).toBe(true));

  frame.open("poap");
  await vi.waitFor(() => expect(frame.box.querySelector(".poap-main")?.textContent).toContain("夜谈纪念章"));
  expect(frame.box.querySelector(".poap-note")).toBeNull();
  expect(frame.box.querySelector(".poap-main")?.textContent).not.toContain("调试");
  expect(frame.box.querySelector(".poap-main")?.textContent).toContain("发行");

  await applyLanguages(["en"]);
  frame.open("poap");
  await vi.waitFor(() => expect(frame.box.querySelector(".poap-main")?.textContent).toContain("Issue"));
  expect(frame.box.querySelector(".poap-main")?.textContent).not.toContain("debug");
  await applyLanguages(["zh-Hans"]);

  await app.dispose();
  await vi.waitFor(() => expect(root?.slots.entriesOfSlot("events.strip")).toEqual([]));
  expect(hasMainEntry(root, "poap")).toBe(false);
});

test("renders real POAP tabs and SectionSkeleton while model is unhydrated", async () => {
  await applyLanguages(["zh-Hans"]);
  root = new Context();
  await root.use(ViewService);
  await root.use(renderer);
  await root.use(locale);
  const frame = await framed(root);
  await root.use(client);

  const model = makeModel({ ...SNAP, loaded: false, drops: [], events: [] });
  await root.use(guarded({ apply: (c: Context) => void c.provide("model.poap", model) }, "poap"));
  await vi.waitFor(() => expect(root !== undefined && hasMainEntry(root, "poap")).toBe(true));

  frame.open("poap");
  await vi.waitFor(() => expect(frame.box.querySelector(".poap-tabs")).not.toBeNull());
  expect(frame.box.querySelector(".poap-main .ui-sec-skel")).not.toBeNull();
  expect(frame.box.querySelector(".poap-empty")).toBeNull();
});
