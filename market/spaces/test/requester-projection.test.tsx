import { checkUnit } from "@pol/app-kit";
import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as spaces from "../src/index.ts";
import { spacesUnit } from "../src/units.ts";

const CITY = "did:zu:cityspaces00000000000000000000";
const COORD = "did:web:coord.example";
const KITMAH = "did:web:kitmah.example";
const NOW = Date.UTC(2026, 4, 1, 10, 0, 0);

describe("spacesUnit sola/account requester projection", () => {
  test("subscribes to sola/account and projects requesterDid for linked Sola event while leaving hostless city takeover empty", () => {
    const unit = spacesUnit(CITY, true);
    expect(unit.reads).toContainEqual({ to: CITY, type: "sola/account" });

    const dev = start(spaces, {
      me: COORD,
      city: CITY,
      label: "ZuChiangMai",
      residents: [COORD, KITMAH],
      roles: ["coordinator"],
      now: NOW,
      offline: true,
    });
    dev.seed(COORD, {
      type: "space/item",
      key: "hall",
      to: CITY,
      at: NOW - 1000,
      body: { name: "Main Hall", rule: "direct", kind: "room" },
    });
    dev.seed(COORD, {
      type: "sola/auto",
      key: "g1",
      to: CITY,
      at: NOW - 900,
      body: { on: true, key: CITY },
    });
    dev.seed(COORD, {
      type: "sola/account",
      key: "u1",
      to: CITY,
      at: NOW - 800,
      body: { from: "Social Layer", who: KITMAH, on: true },
    });
    dev.seed(CITY, {
      type: "ev/event",
      key: "sola-1",
      to: CITY,
      at: NOW - 700,
      body: {
        title: "Linked Sola Workshop",
        start: NOW + 3_600_000,
        end: NOW + 7_200_000,
        place: "Main Hall",
        space: "hall",
        about: "",
        src: { from: "Social Layer", id: "1", gid: "g1", group: "ZuChiangMai" },
        srcHosts: [{ id: "u1", name: "Kitmah SL", image: "", url: "", own: true }],
      },
    });
    dev.seed(CITY, {
      type: "ev/event",
      key: "takeover-1",
      to: CITY,
      at: NOW - 600,
      body: {
        title: "Hostless Takeover",
        start: NOW + 10_800_000,
        end: NOW + 14_400_000,
        place: "Main Hall",
        space: "hall",
        about: "",
      },
    });

    const view = dev.ctx.city.now();
    const slice = checkUnit(unit, dev.records());
    const folded = slice.fold(view, NOW);

    const linkedHold = folded.holds.find((h) => h.title === "Linked Sola Workshop");
    expect(linkedHold).toMatchObject({ by: CITY, standing: "ok", requesterDid: KITMAH });
    expect(linkedHold?.requesterLabel).toBeUndefined();

    const takeoverHold = folded.holds.find((h) => h.title === "Hostless Takeover");
    expect(takeoverHold).toMatchObject({ by: CITY, standing: "ok" });
    expect(takeoverHold?.requesterDid).toBeUndefined();
    expect(takeoverHold?.requesterLabel).toBeUndefined();
    dev.dispose();
  });
});
