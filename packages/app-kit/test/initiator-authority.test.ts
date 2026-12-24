import type { CityView } from "@pol/contract/city";
import { describe, expect, test } from "vitest";
import {
  archiveMaterialsUnit,
  calendar,
  checkUnit,
  creatorCatalogueUnit,
  eventInitiatorDids,
  foldSpaces,
  isCityOfficialHostName,
  resolvedCreators,
  resolveEventInitiators,
  resolveEventPerformers,
  sanitizeCreatorCredits,
} from "../src/index.ts";
import type { EventBody, Happening } from "../src/kinds/events.ts";
import { start } from "../src/testing.ts";

const CITY = "did:web:zuchiangmai.example";
const COORD = "did:web:coord.example";
const KITMAH = "did:web:kitmah.example";
const ALICE = "did:web:alice.example";
const SHAKA = "did:web:shaka.example";
const VALEN = "did:web:valen.example";
const SEAT = "did:seat:bafyreiaukcick4csgzcof2dkniykspgpkjct43bn2grkhwlxas7z5rguvq";
const NOW = Date.UTC(2026, 4, 1, 10, 0, 0);

function makeCity(extra?: Partial<CityView>): CityView {
  return {
    did: CITY,
    label: "ZuChiangMai",
    me: COORD,
    resident: true,
    loaded: true,
    roles: ["coordinator", "curator"],
    residents: [COORD, KITMAH, ALICE, SHAKA, VALEN],
    holders: { coordinator: [COORD], curator: [COORD], inviter: [] },
    ...extra,
  };
}

function eventBody(over: Partial<EventBody> = {}): EventBody {
  return {
    title: "Session",
    start: NOW + 3_600_000,
    end: NOW + 7_200_000,
    place: "Main Hall",
    about: "",
    ...over,
  };
}

describe("resolveEventInitiators", () => {
  const city = makeCity({ seatDids: { [SEAT]: KITMAH } });

  test("explicit ev/hosts overrides Sola srcHosts", () => {
    const ev = {
      host: CITY,
      hosts: [KITMAH],
      body: eventBody({
        src: { from: "Social Layer", id: "101", group: "ZuChiangMai", host: "4Seas Community" },
        srcHosts: [{ id: "99", name: "4Seas Community", image: "", url: "https://app.sola.day/profile/99", own: true }],
      }),
    };
    expect(resolveEventInitiators(ev, city)).toEqual([{ kind: "account", did: KITMAH }]);
    expect(eventInitiatorDids(ev, city)).toEqual([KITMAH]);
  });

  test("preserves unlinked co-hosts when sola/account links one co-host without ev/hosts override", () => {
    const ev: Happening = {
      ref: `${CITY}~sola-cohost`,
      host: CITY,
      key: "sola-cohost",
      at: NOW,
      body: eventBody({
        src: { from: "Social Layer", id: "co1", group: "ZuChiangMai" },
        srcHosts: [
          { id: "u1", name: "Kitmah SL", image: "", url: "https://app.sola.day/profile/u1", own: true },
          { id: "u2", name: "Partner Host", image: "https://img.example/p.png", url: "https://app.sola.day/profile/u2" },
        ],
      }),
      standing: "on",
      why: undefined,
      joined: [],
      seen: [],
      hosts: [KITMAH],
      linkedHosts: { u1: KITMAH },
    };
    expect(resolveEventInitiators(ev, city)).toEqual([
      { kind: "account", did: KITMAH },
      { kind: "external", name: "Partner Host", id: "u2", url: "https://app.sola.day/profile/u2", image: "https://img.example/p.png" },
    ]);
  });

  test("hostless city.did V0.2 takeover returns empty initiators", () => {
    const ev = {
      host: CITY,
      hosts: [] as readonly string[],
      body: eventBody({ title: "Legacy Takeover" }),
    };
    expect(resolveEventInitiators(ev, city)).toEqual([]);
    expect(eventInitiatorDids(ev, city)).toEqual([]);
  });

  test("Sola event with only city group name and no host does not fabricate ZuChiangMai", () => {
    const ev = {
      host: CITY,
      hosts: [] as readonly string[],
      body: eventBody({
        src: { from: "Social Layer", id: "anon", group: "ZuChiangMai" },
      }),
    };
    expect(resolveEventInitiators(ev, city)).toEqual([]);
  });

  test("classifies official city/4Seas names and resolves seat DIDs", () => {
    expect(isCityOfficialHostName("4Seas Community", "ZuChiangMai")).toBe(true);
    expect(isCityOfficialHostName("Zuzalu ChiangMai", "ZuChiangMai")).toBe(true);
    expect(isCityOfficialHostName("Kitmah", "ZuChiangMai")).toBe(false);

    const official = {
      host: CITY,
      hosts: [] as readonly string[],
      body: eventBody({
        src: { from: "Social Layer", id: "off1", group: "4Seas Community" },
        srcHosts: [{ id: "4s", name: "4Seas Community", image: "", url: "" }],
      }),
    };
    expect(resolveEventInitiators(official, city)).toEqual([{ kind: "city_official", name: "4Seas Community" }]);

    const seatHosted = {
      host: SEAT,
      hosts: [SEAT],
      body: eventBody(),
    };
    expect(resolveEventInitiators(seatHosted, city)).toEqual([{ kind: "account", did: KITMAH }]);
  });
});

describe("resolveEventPerformers and sanitizeCreatorCredits", () => {
  const city = makeCity({ seatDids: { [SEAT]: KITMAH } });

  test("merges agenda speakers and linked recap speakers, deduplicating and stripping city self-credit", () => {
    const ev = {
      body: eventBody({
        agenda: [
          { at: NOW, title: "Intro", who: "ZuChiangMai", by: CITY },
          { at: NOW + 1, title: "Talk", who: "Kitmah", by: SEAT },
        ],
      }),
    };
    const performers = resolveEventPerformers(
      ev,
      [
        {
          creator: [
            { did: KITMAH, name: "Kitmah", roleName: "Speaker" },
            { did: ALICE, name: "Alice", roleName: "Speaker" },
            { did: SHAKA, name: "Shaka", roleName: "Recorder" },
            { name: "ZuChiangMai", roleName: "Speaker" },
          ],
        },
      ],
      city,
    );
    expect(performers).toEqual([
      { did: KITMAH, name: "Kitmah" },
      { did: ALICE, name: "Alice" },
    ]);
  });

  test("sanitizeCreatorCredits strips city self-credits, normalizes Compiler to Editor, and preserves volunteer roles", () => {
    const cleaned = sanitizeCreatorCredits(
      {
        creator: [
          { did: CITY, name: "ZuChiangMai", roleName: "Author" },
          { name: "Zuzalu ChiangMai", roleName: "Editor" },
          { did: SHAKA, name: "Shaka", roleName: "Recorder" },
          { did: VALEN, name: "Valen", roleName: "Photographer" },
          { did: ALICE, name: "Alice", roleName: "Compiler" },
        ],
        agent: [{ model: "example/model", roleName: "Drafting", with: [CITY, ALICE] }],
      },
      city,
    );
    expect(cleaned).toEqual({
      creator: [
        { did: SHAKA, name: "Shaka", roleName: "Recorder" },
        { did: VALEN, name: "Valen", roleName: "Photographer" },
        { did: ALICE, name: "Alice", roleName: "Editor" },
      ],
      agent: [{ model: "example/model", roleName: "Drafting", with: [ALICE] }],
    });
  });

  test("resolvedCreators strips city self-credit when city scope is provided", () => {
    const list = resolvedCreators(
      [
        { did: CITY, name: "ZuChiangMai" },
        { name: "Zuzalu ChiangMai" },
        { did: SEAT, name: "Kitmah" },
        { did: SHAKA, name: "Shaka", roleName: "Recorder" },
      ],
      city,
    );
    expect(list).toEqual([
      { did: KITMAH, name: "Kitmah" },
      { did: SHAKA, name: "Shaka", roleName: "Recorder" },
    ]);
  });
});

describe("Spaces requester projection and standing stability", () => {
  const city = makeCity();

  test("projects requesterDid/requesterLabel without altering hold.by or standing", () => {
    const linkedSola: Happening = {
      ref: `${CITY}~sola-linked`,
      host: CITY,
      key: "sola-linked",
      at: NOW,
      body: eventBody({
        title: "Linked Sola Talk",
        start: NOW + 3_600_000,
        end: NOW + 7_200_000,
        place: "Main Hall",
        space: "hall",
        src: { from: "Social Layer", id: "1", group: "ZuChiangMai" },
        srcHosts: [{ id: "u1", name: "Kitmah SL", image: "", url: "", own: true }],
      }),
      standing: "on",
      why: undefined,
      joined: [],
      seen: [],
      hosts: [KITMAH],
      linkedHosts: { u1: KITMAH },
    };
    const hostlessTakeover: Happening = {
      ref: `${CITY}~v02-takeover`,
      host: CITY,
      key: "v02-takeover",
      at: NOW,
      body: eventBody({
        title: "Legacy Event",
        start: NOW + 10_800_000,
        end: NOW + 14_400_000,
        place: "Main Hall",
        space: "hall",
      }),
      standing: "on",
      why: undefined,
      joined: [],
      seen: [],
      hosts: [],
    };
    const externalSola: Happening = {
      ref: `${CITY}~sola-ext`,
      host: CITY,
      key: "sola-ext",
      at: NOW,
      body: eventBody({
        title: "External Talk",
        start: NOW + 18_000_000,
        end: NOW + 21_600_000,
        place: "Main Hall",
        space: "hall",
        src: { from: "Social Layer", id: "2", group: "ZuChiangMai" },
        srcHosts: [{ id: "u2", name: "Guest Org", image: "", url: "" }],
      }),
      standing: "on",
      why: undefined,
      joined: [],
      seen: [],
      hosts: [],
    };
    const folded = foldSpaces(city, {
      items: [
        {
          cid: "cid-hall",
          by: COORD,
          to: CITY,
          key: "hall",
          at: NOW - 1000,
          pending: false,
          body: { name: "Main Hall", rule: "review", kind: "room" },
        },
      ],
      holds: [
        {
          cid: "cid-direct",
          by: ALICE,
          to: CITY,
          key: "direct-1",
          at: NOW,
          pending: false,
          body: { space: "hall", start: NOW + 25_200_000, end: NOW + 28_800_000, title: "Direct Hold" },
        },
      ],
      reviews: [],
      events: [linkedSola, hostlessTakeover, externalSola],
    });

    const linkedHold = folded.holds.find((h) => h.id === `ev:${linkedSola.ref}`);
    expect(linkedHold).toMatchObject({ by: CITY, standing: "ok", requesterDid: KITMAH });
    expect(linkedHold?.requesterLabel).toBeUndefined();

    const takeoverHold = folded.holds.find((h) => h.id === `ev:${hostlessTakeover.ref}`);
    expect(takeoverHold).toMatchObject({ by: CITY, standing: "wait" });
    expect(takeoverHold?.requesterDid).toBeUndefined();
    expect(takeoverHold?.requesterLabel).toBeUndefined();

    const externalHold = folded.holds.find((h) => h.id === `ev:${externalSola.ref}`);
    expect(externalHold).toMatchObject({ by: CITY, standing: "ok", requesterLabel: "Guest Org" });
    expect(externalHold?.requesterDid).toBeUndefined();

    const directHold = folded.holds.find((h) => h.key === "direct-1");
    expect(directHold).toMatchObject({ by: ALICE, standing: "wait", requesterDid: ALICE });
  });
});

describe("archiveMaterialsUnit and creatorCatalogueUnit invariants", () => {
  test("archiveMaterialsUnit subscribes to sola/account and strips city credits on arc/channel", () => {
    const dev = start(
      { apply() {} },
      { city: CITY, me: COORD, residents: [COORD, KITMAH], roles: ["coordinator"], now: NOW, label: "ZuChiangMai" },
    );
    dev.seed(COORD, {
      type: "sola/auto",
      key: "g1",
      to: CITY,
      at: NOW - 100,
      body: { on: true, key: CITY },
    });
    dev.seed(COORD, {
      type: "sola/account",
      key: "u1",
      to: CITY,
      at: NOW - 90,
      body: { from: "Social Layer", who: KITMAH, on: true },
    });
    dev.seed(CITY, {
      type: "ev/event",
      key: "sola-1",
      to: CITY,
      at: NOW - 80,
      body: {
        title: "Linked Sola Event",
        start: NOW + 3_600_000,
        end: NOW + 7_200_000,
        place: "Main Hall",
        about: "",
        src: { from: "Social Layer", id: "1", gid: "g1", group: "ZuChiangMai" },
        srcHosts: [{ id: "u1", name: "Kitmah SL", image: "", url: "", own: true }],
      },
    });
    dev.seed(COORD, {
      type: "arc/channel",
      key: "topic-1",
      to: CITY,
      at: NOW - 70,
      body: {
        title: "Biotech",
        creator: [
          { did: CITY, name: "ZuChiangMai" },
          { did: SHAKA, name: "Shaka", roleName: "Recorder" },
        ],
      },
    });
    dev.seed(COORD, {
      type: "post/note",
      key: "note-1",
      to: CITY,
      at: NOW - 60,
      body: {
        segments: ["Recap Thread"],
        receipts: [{ platform: "x", id: "1", url: "https://x.com/example/status/1" }],
        creator: [
          { did: CITY, name: "ZuChiangMai" },
          { did: ALICE, name: "Alice" },
        ],
      },
    });

    const view = makeCity();
    const matUnit = archiveMaterialsUnit(CITY, "test.materials");
    expect(matUnit.reads).toContainEqual({ to: CITY, type: "sola/account" });
    const matResolved = checkUnit(matUnit, dev.records()).resolve(view);
    const topic = matResolved.channels.find((ch) => ch.kind === "topic" && ch.title === "Biotech");
    expect(topic?.creator).toEqual([{ did: SHAKA, name: "Shaka", roleName: "Recorder" }]);

    const catUnit = creatorCatalogueUnit(CITY, "test.catalogue");
    const cat = checkUnit(catUnit, dev.records()).resolve(view);
    expect(cat.profile(KITMAH).some((e) => e.kind === "event" && e.name === "Linked Sola Event")).toBe(true);
    expect(cat.profile(CITY)).toEqual([]);
    expect(cat.people).not.toContain(CITY);
    const noteReading = cat.read(`zu://${COORD}/post/note/note-1`);
    expect(noteReading?.creator).toEqual([{ did: ALICE, name: "Alice" }]);
    dev.dispose();
  });

  test("calendar sets linkedHosts only without ev/hosts override", () => {
    const view = makeCity();
    const evItem = {
      cid: "cid-ev",
      by: CITY,
      to: CITY,
      key: "sola-2",
      at: NOW,
      pending: false,
      body: eventBody({
        src: { from: "Social Layer", id: "2", gid: "g1", group: "ZuChiangMai" },
        srcHosts: [
          { id: "u1", name: "Kitmah SL", image: "", url: "", own: true },
          { id: "u2", name: "Partner", image: "", url: "" },
        ],
      }),
    };
    const grants = [{ cid: "cid-g", by: COORD, to: CITY, key: "g1", at: NOW - 10, pending: false, body: { on: true, key: CITY } }];
    const accounts = [
      { cid: "cid-a", by: COORD, to: CITY, key: "u1", at: NOW - 5, pending: false, body: { from: "Social Layer", who: KITMAH, on: true } },
    ];

    const withoutOverride = calendar(view, [evItem], [], [], [], { grants, accounts });
    const firstWithout = withoutOverride[0];
    expect(firstWithout).toBeDefined();
    expect(firstWithout?.linkedHosts).toEqual({ u1: KITMAH });
    if (firstWithout) {
      expect(resolveEventInitiators(firstWithout, view)).toEqual([
        { kind: "account", did: KITMAH },
        { kind: "external", name: "Partner", id: "u2" },
      ]);
    }

    const withOverride = calendar(view, [evItem], [], [], [], {
      grants,
      accounts,
      hosts: [{ cid: "cid-h", by: COORD, to: CITY, key: `${CITY}~sola-2`, at: NOW + 10, pending: false, body: { hosts: [ALICE] } }],
    });
    const firstWith = withOverride[0];
    expect(firstWith).toBeDefined();
    expect(firstWith?.linkedHosts).toBeUndefined();
    if (firstWith) {
      expect(resolveEventInitiators(firstWith, view)).toEqual([{ kind: "account", did: ALICE }]);
    }
  });
});
