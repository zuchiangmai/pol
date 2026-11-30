import { CAPABILITY_IDS } from "@pol/app-kit";
import type { AppEntry } from "@pol/ui";
import { describe, expect, test } from "vitest";
import {
  CAPABILITY_META,
  type CreateDraft,
  capabilityStatuses,
  decodeDraft,
  draftKeyOf,
  encodeDraft,
  installAddress,
} from "../src/client/jit.ts";
import { DRAFT_MAX } from "../src/model.ts";

const app = (name: string, enabled = true): AppEntry => ({ id: `pol/${name}`, name, title: name, publisher: "pol", enabled });

const DRAFT: CreateDraft = {
  v: 1,
  form: {
    title: "读书会",
    start: "2026-12-02T19:00",
    end: "2026-12-02T21:00",
    tz: "Asia/Singapore",
    place: "天台",
    link: "https://meet.example/x",
    about: "带一本书",
    tags: ["读书"],
    allDay: false,
  },
  agenda: [{ id: "a1", time: "19:30", title: "分享", who: "小茶" }],
  repeat: { mode: "weekly", count: 3, skipped: ["2026-12-09"] },
  scope: "polis",
  hosts: ["did:zu:host", "清迈老城茶馆"],
  rules: { approve: true, plan: 20 },
  checkin: "self",
  selected: ["live", "archive"],
  style: { tint: "teal", motif: "rings" },
  cover: { cid: "bafy-cover", type: "image/jpeg" },
  focus: "poap",
};

describe("the capabilities the create and settings pages list", () => {
  test("every capability once, in the settings order, each with the app that brings it", () => {
    expect(Object.keys(CAPABILITY_META)).toEqual([...CAPABILITY_IDS]);
    for (const id of CAPABILITY_IDS) expect(CAPABILITY_META[id].id).toBe(id);
    expect(CAPABILITY_META.live.group).toBe("basic");
    expect(CAPABILITY_META.poap.group).toBe("plugin");
  });

  test("installed is ready; missing is required, except the city's own services, which are not offered", () => {
    const rows = capabilityStatuses([app("live"), app("poap"), app("archive", false)], (id) => id === "poap");
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(rows.map((r) => r.id)).toEqual([...CAPABILITY_IDS]);
    expect(by.live).toEqual({ id: "live", installed: true, enabled: false, setup: "ready" });
    expect(by.poap).toEqual({ id: "poap", installed: true, enabled: true, setup: "ready" });
    expect(by.archive).toMatchObject({ installed: false, setup: "required" });
    expect(by.zutalk).toMatchObject({ installed: false, setup: "required" });
    expect(by.sola).toMatchObject({ installed: false, setup: "unavailable" });
    expect(by.echo).toMatchObject({ installed: false, setup: "unavailable" });
  });

  test("a capability switched on whose app is gone still says so, and asks for the app", () => {
    const [live] = capabilityStatuses([], () => true);
    expect(live).toMatchObject({ id: "live", installed: false, enabled: true, setup: "required" });
  });
});

describe("the trip to the workshop", () => {
  test("goes to the app's workshop page with the page to come back to", () => {
    expect(installAddress("poap", "/events/new")).toBe("/workshop/poap?from=%2Fevents%2Fnew");
    expect(installAddress("poap", "/events/did:zu:host~k1/manage/settings")).toBe(
      "/workshop/poap?from=%2Fevents%2Fdid%3Azu%3Ahost%7Ek1%2Fmanage%2Fsettings",
    );
  });

  test("an unsafe page to come back to is dropped, never carried", () => {
    for (const from of ["//evil.example", "https://evil.example", "javascript:alert(1)", "/events\n/x", ""])
      expect(installAddress("poap", from)).toBe("/workshop/poap");
  });

  test("a draft key per form: new, or a copy of one event", () => {
    expect(draftKeyOf(undefined)).toBe("new");
    expect(draftKeyOf("did:zu:host~k1")).toBe("copy:did:zu:host~k1");
  });
});

describe("the draft kept for the trip", () => {
  test("comes back as it went", () => {
    const text = encodeDraft(DRAFT);
    expect(text.length).toBeLessThanOrEqual(DRAFT_MAX);
    expect(decodeDraft(text)).toEqual(DRAFT);
  });

  test("nothing, garbage, another version or the wrong shape reads as no draft", () => {
    for (const text of ["", "{", "null", "[]", '"x"', JSON.stringify({ ...DRAFT, v: 2 }), JSON.stringify({ ...DRAFT, form: null })])
      expect(decodeDraft(text)).toBeUndefined();
    expect(decodeDraft(JSON.stringify({ ...DRAFT, focus: "calendar" }))).toBeUndefined();
    expect(decodeDraft(JSON.stringify({ ...DRAFT, checkin: "door" }))).toBeUndefined();
    expect(decodeDraft(JSON.stringify({ ...DRAFT, rules: { approve: "yes", plan: 20 } }))).toBeUndefined();
    expect(decodeDraft(JSON.stringify({ ...DRAFT, form: { ...DRAFT.form, title: 7 } }))).toBeUndefined();
    expect(decodeDraft(JSON.stringify({ ...DRAFT, cover: { cid: "x" } }))).toBeUndefined();
  });

  test("unknown capabilities in it are dropped, and nothing reaches the prototype", () => {
    const text = JSON.stringify({ ...DRAFT, selected: ["live", "calendar", "__proto__"] }).replace(
      '"v":1',
      '"v":1,"__proto__":{"polluted":true}',
    );
    const got = decodeDraft(text);
    expect(got?.selected).toEqual(["live"]);
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  test("a draft with no cover, no scope picked and no repeat keeps those empty", () => {
    const plain: CreateDraft = { ...DRAFT, cover: null, scope: null, repeat: { mode: "none", count: 4, skipped: [] }, selected: [] };
    expect(decodeDraft(encodeDraft(plain))).toEqual(plain);
  });
});
