// @vitest-environment happy-dom

import { CAPABILITIES_OFF } from "@pol/app-kit";
import { act } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { Ev, EvCity } from "../src/model.ts";
import { type Drawn, draw } from "./face.tsx";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const SEAT = "did:seat:bafyreiseatlin0001";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);

const city: EvCity = { id: CITY, name: "本城", loaded: true, members: new Set([HOST, SEAT]), member: true, reviewer: false };

const ev: Ev = {
  id: `${HOST}~k1`,
  host: HOST,
  by: HOST,
  at: NOW - 60_000,
  title: "读书会",
  about: "",
  place: "Hall",
  start: NOW + 24 * HOUR,
  end: NOW + 26 * HOUR,
  tz: "UTC",
  scope: "public",
  polis: CITY,
  state: "",
  stateAt: 0,
  stateFrom: "",
  sequence: 0,
  updated: NOW - 60_000,
  agenda: [],
  steps: [],
  cover: "",
  coverType: "",
  image: "",
  srcHosts: [],
  tint: "",
  motif: "",
  crew: [],
  mods: [],
  guests: [],
  medal: "",
  frame: "stamp",
  going: new Map(),
  here: new Map(),
  seen: new Map(),
  badges: new Map(),
  review: "ok",
  why: "",
  reviewRec: "",
  reviewBy: "",
  reviewAt: 0,
  leads: [],
  lead: "",
  src: null,
  hosts: [HOST],
  hostLog: [],
  plan: null,
  approve: false,
  checkin: "off",
  checkinCode: "",
  tags: [],
  people: new Map(),
  checked: new Map(),
  atStart: new Set(),
  removed: false,
  removedBy: "",
  removedRec: "",
  everListed: true,
  key: "k1",
  cap: null,
  pending: false,
  capabilities: CAPABILITIES_OFF,
};

let drawn: Drawn | undefined;

afterEach(() => {
  drawn?.unmount();
  drawn = undefined;
  document.body.replaceChildren();
});

const type = (field: HTMLInputElement, value: string): void => {
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value")?.set;
  setter?.call(field, value);
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

test("AddHosts finds open did:seat:<cid> when searching @<reserved-handle> and HostList links /@<handle>", async () => {
  drawn = await draw(`${ev.id}/manage/settings`, {
    me: HOST,
    city,
    events: [ev],
    names: { [HOST]: "Host", [SEAT]: "Dr. Lin" },
    handles: { [HOST]: "host", [SEAT]: "dr-lin" },
    known: [HOST, SEAT],
    now: NOW,
  });

  await vi.waitFor(() => expect(drawn?.box.querySelector(".ev-hosts-head button")).not.toBeNull(), { timeout: 10_000 });
  const addHostBtn = drawn.box.querySelector<HTMLButtonElement>(".ev-hosts-head button");
  expect(addHostBtn).not.toBeNull();
  await act(async () => {
    addHostBtn?.click();
  });

  await vi.waitFor(() => expect(document.body.querySelector("input.ev-sheet-in")).not.toBeNull(), { timeout: 10_000 });
  const search = document.body.querySelector("input.ev-sheet-in") as HTMLInputElement | null;
  expect(search).not.toBeNull();
  if (!search) return;

  await act(async () => {
    type(search, "@dr-lin");
  });

  const crewItems = [...document.body.querySelectorAll("ul.ev-crew li")];
  expect(crewItems).toHaveLength(1);
  expect(crewItems[0]?.textContent).toContain("Dr. Lin");
  expect(crewItems[0]?.textContent).toContain("@dr-lin");
  expect(crewItems[0]?.textContent).not.toContain("dr-lin”");

  const addBtn = crewItems[0]?.querySelector("button");
  await act(async () => {
    addBtn?.click();
  });

  expect(drawn.asked).toContainEqual(["setHosts", ev.id, [HOST, SEAT]]);
  drawn.put({ ...ev, hosts: [HOST, SEAT] });
  await act(async () => {});
  const hostLinks = [...drawn.box.querySelectorAll(".ev-hosts-list a.ev-who-link")].map((a) => a.getAttribute("href"));
  expect(hostLinks).toEqual(["/@host", "/@dr-lin"]);
});

test.each([
  { by: SEAT, expected: "/@dr-lin" },
  { by: "did:zu:speaker", expected: "/@lin" },
  { by: undefined, expected: null },
])("speaker and agenda links use the projected identity $by", async ({ by, expected }) => {
  drawn = await draw(ev.id, {
    me: "",
    city,
    events: [{ ...ev, agenda: [{ at: ev.start, title: "Talk", who: "Dr. Lin", ...(by ? { by } : {}) }] }],
    handles: { [SEAT]: "dr-lin", "did:zu:speaker": "lin" },
    now: NOW,
  });
  const speakers = drawn.box.querySelector(".ev-pub > .ev-performers");
  expect(speakers?.textContent).toContain("Dr. Lin");
  expect(speakers?.querySelector("a")?.getAttribute("href") ?? null).toBe(expected);
  expect(drawn.box.querySelector(".ev-pub a.ev-ag-who")?.getAttribute("href") ?? null).toBe(expected);
});
