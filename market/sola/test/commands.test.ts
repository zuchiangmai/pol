import { start } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as sola from "../src/index.ts";
import type { SolaModel } from "../src/model.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const CY = "did:zu:cy";
const BOB = "did:zu:bob";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const DAY = 86_400_000;
const START = NOW + DAY;
const END = START + 3_600_000;

describe("sola headless commands", () => {
  test("cold-start offline status and list succeed immediately without UI subscription or host", async () => {
    const device = start(sola, {
      me: ADA,
      roles: ["coordinator"],
      residents: [ADA, CY, BOB],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [ADA]);
    device.office("curator", [CY]);
    device.seed(ADA, {
      type: "sola/bind",
      key: "bind",
      to: CITY,
      at: NOW - DAY,
      body: { group: "42", on: true, name: "our-city", nickname: "Our City" },
    });
    device.seed(BOB, {
      type: "ev/event",
      key: "talk",
      to: CITY,
      at: NOW - 1000,
      body: { title: "Local-First Meetup", start: START, end: END, place: "Hall A", about: "", tz: "UTC" },
    });
    device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 500, body: { ok: true } });

    const model = device.model<SolaModel>("sola");
    const st = await model.commands.status.run({});
    const listed = await model.commands.list.run({});

    expect(st.ok).toBe(true);
    if (st.ok) {
      expect(st.data.bind?.groupId).toBe("42");
      expect(st.data.coordinator).toBe(true);
      expect(st.data.board.group).toBe("42");
    }
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data.total).toBe(1);
      expect(listed.data.events[0]?.title).toBe("Local-First Meetup");
      expect(listed.data.events[0]?.code).toBeTruthy();
    }
    device.dispose();
  });

  test("bind, setRule, skip, follow, and pull+import work headlessly and return structured nextStep on errors", async () => {
    const device = start(sola, {
      me: ADA,
      roles: ["coordinator"],
      residents: [ADA, CY, BOB],
      now: NOW,
      services: {
        sola: async (call) => {
          if (call === "state") return { on: true, broken: false, account: { id: "9", name: "city-account" } };
          if (call === "pull") {
            return {
              events: [
                {
                  id: "rem-1",
                  title: "Pulled Workshop",
                  about: "Details",
                  start: START,
                  end: END,
                  tz: "UTC",
                  place: "Room 1",
                  url: "https://sola.day/event/detail/rem-1",
                  image: "",
                  status: "open",
                },
                {
                  id: "rem-2",
                  title: "Skipped Event",
                  about: "",
                  start: START + DAY,
                  end: END + DAY,
                  tz: "UTC",
                  place: "Room 2",
                  url: "https://sola.day/event/detail/rem-2",
                  image: "",
                  status: "open",
                },
              ],
            };
          }
          return {};
        },
      },
    });
    device.office("coordinator", [ADA]);
    device.office("curator", [CY]);

    const model = device.model<SolaModel>("sola");
    const bound = await model.commands.bind.run({ group: "42", name: "our-city", nickname: "Our City" });
    expect(bound.ok).toBe(true);

    const ruled = await model.commands.setRule.run({ policy: "pick", kind: "workshop" });
    expect(ruled.ok).toBe(true);
    if (ruled.ok) {
      expect(ruled.data.policy).toBe("pick");
      expect(ruled.data.kind).toBe("workshop");
    }

    const skipped = await model.commands.skip.run({ ids: ["rem-2"] });
    expect(skipped.ok).toBe(true);

    const pulled = await model.commands.pull.run({ group: "77", import: true });
    expect(pulled.ok).toBe(true);
    if (pulled.ok) {
      expect(pulled.data.count).toBe(2);
      expect(pulled.data.openCount).toBe(1);
      expect(pulled.data.importedCount).toBe(1);
      expect(pulled.data.events.find((e) => e.id === "rem-2")?.pullState).toBe("skipped");
    }

    const listed = await model.commands.list.run({ filter: "imported" });
    expect(listed.ok).toBe(true);
    if (listed.ok) {
      expect(listed.data.events.map((e) => e.sourceId)).toEqual(["rem-1"]);
    }

    const badBind = await model.commands.bind.run({ on: true });
    expect(badBind.ok).toBe(false);
    if (!badBind.ok) {
      expect(badBind.error.code).toBe("invalid");
      expect(badBind.error.field).toBe("group");
      expect(badBind.error.nextStep).toContain("--group");
    }

    device.as(BOB, [], true);
    const denied = await model.commands.bind.run({ group: "99" });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("forbidden");
      expect(denied.error.nextStep).toBeTruthy();
    }
    device.dispose();
  });

  test("sola.choose returns not_found with zero writes on missing event ID and works on hydrated event", async () => {
    const device = start(sola, {
      me: ADA,
      roles: ["coordinator"],
      residents: [ADA, CY, BOB],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [ADA]);
    device.seed(BOB, {
      type: "ev/event",
      key: "talk",
      to: CITY,
      at: NOW - 1000,
      body: { title: "Local-First Meetup", start: START, end: END, place: "Hall A", about: "", tz: "UTC" },
    });
    device.seed(ADA, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 500, body: { ok: true } });

    const model = device.model<SolaModel>("sola");
    const missing = await model.commands.choose.run({ event: "nonexistent-event", send: true });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe("not_found");
      expect(missing.error.field).toBe("event");
      expect(missing.error.retryable).toBe(false);
      expect(missing.error.nextStep).toContain("sola.list");
    }
    expect(device.records("sola/pick")).toHaveLength(0);

    const chosen = await model.commands.choose.run({ event: `${BOB}~talk`, send: true });
    expect(chosen.ok).toBe(true);
    expect(device.records("sola/pick")).toHaveLength(1);
    device.dispose();
  });

  test("sola.pick enforces coordinator, curator, or event-host authorization with zero writes when forbidden", async () => {
    const OTHER = "did:zu:other";
    const device = start(sola, {
      me: OTHER,
      roles: [],
      residents: [ADA, CY, BOB, OTHER],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [ADA]);
    device.office("curator", [CY]);
    device.seed(BOB, {
      type: "ev/event",
      key: "talk",
      to: CITY,
      at: NOW - 1000,
      body: { title: "Host Meetup", start: START, end: END, place: "Hall A", about: "", tz: "UTC" },
    });
    device.seed(CY, { type: "ev/review", key: `${BOB}~talk`, to: CITY, at: NOW - 500, body: { ok: true } });

    const model = device.model<SolaModel>("sola");
    const denied = await model.commands.pick.run({ event: `${BOB}~talk`, send: false });
    expect(denied.ok).toBe(false);
    if (!denied.ok) {
      expect(denied.error.code).toBe("forbidden");
      expect(denied.error.retryable).toBe(false);
      expect(denied.error.nextStep).toBeTruthy();
    }
    expect(device.records("sola/pick")).toHaveLength(0);

    device.as(BOB, [], true);
    const hostVenueDenied = await model.commands.pick.run({ event: `${BOB}~talk`, send: true, venue: "v7" });
    expect(hostVenueDenied.ok).toBe(false);
    if (!hostVenueDenied.ok) expect(hostVenueDenied.error.code).toBe("forbidden");
    expect(device.records("sola/pick")).toHaveLength(0);

    const hostOk = await model.commands.pick.run({ event: `${BOB}~talk`, send: false });
    expect(hostOk.ok).toBe(true);
    expect(device.records("sola/pick")).toHaveLength(1);

    device.as(CY, ["curator"], true);
    const reviewerOk = await model.commands.pick.run({ event: `${BOB}~talk`, send: true, venue: "v7", kind: "talk" });
    expect(reviewerOk.ok).toBe(true);
    expect(device.records("sola/pick")).toHaveLength(2);
    device.dispose();
  });

  test("sola.skip rejects malformed IDs failing SID validation with invalid error and zero writes", async () => {
    const device = start(sola, {
      me: CY,
      roles: ["curator"],
      residents: [ADA, CY, BOB],
      now: NOW,
      offline: true,
      hangHost: true,
    });
    device.office("coordinator", [ADA]);
    device.office("curator", [CY]);

    const model = device.model<SolaModel>("sola");
    const bad = await model.commands.skip.run({ ids: ["valid-1", "bad id with spaces!"] });
    expect(bad.ok).toBe(false);
    if (!bad.ok) {
      expect(bad.error.code).toBe("invalid");
      expect(bad.error.field).toBe("ids");
      expect(bad.error.retryable).toBe(false);
      expect(bad.error.nextStep).toContain("sola.skip");
    }
    expect(device.records("sola/skip")).toHaveLength(0);
    device.dispose();
  });

  test("sola.take enriches via svc.sola event call when enrich=true and falls back gracefully; read commands route via svc.sola", async () => {
    const device = start(sola, {
      me: CY,
      roles: ["curator"],
      residents: [ADA, CY, BOB],
      now: NOW,
      services: {
        sola: async (call, input) => {
          if (call === "state") return { on: true, broken: false, account: { id: "9", name: "city-account" } };
          if (call === "event") {
            if (input.id === "s1") {
              return {
                event: {
                  id: "s1",
                  title: "Builders Night Full",
                  about: "Enriched details",
                  start: START,
                  end: END,
                  tz: "UTC",
                  place: "Main Hall",
                  url: "https://sola.day/event/detail/s1",
                  image: "",
                  groupId: "77",
                  groupName: "builders",
                  groupNickname: "Builders",
                  hosts: [
                    { id: "u1", name: "Builder", image: "", url: "https://sola.day/profile/u1", own: true },
                    { id: "u3", name: "Co Host", image: "", url: "https://sola.day/profile/u3" },
                  ],
                  full: true,
                },
              };
            }
            return { gone: true };
          }
          if (call === "group") {
            if (input.id === "42") {
              return {
                group: {
                  id: "42",
                  name: "our-city",
                  nickname: "Our City",
                  image: "https://datastore.sola.day/our-city.png",
                  publish: "member",
                  approval: false,
                  count: 12,
                  timezone: "UTC",
                  venues: [{ id: "v7", name: "Hall A" }],
                  tags: ["ai", "web3"],
                },
              };
            }
            return {};
          }
          if (call === "search-groups") {
            return {
              groups: [
                {
                  id: "42",
                  name: "our-city",
                  nickname: "Our City",
                  image: "",
                  publish: "member",
                  approval: false,
                  timezone: "UTC",
                  venues: [],
                  tags: [],
                },
              ],
            };
          }
          if (call === "user-groups") {
            return {
              groups: [
                {
                  id: "42",
                  name: "our-city",
                  nickname: "Our City",
                  image: "",
                  publish: "member",
                  approval: false,
                  timezone: "UTC",
                  venues: [],
                  tags: [],
                  role: "owner",
                },
              ],
            };
          }
          if (call === "pull") {
            return {
              events: [
                {
                  id: "s1",
                  title: "Builders Night",
                  about: "",
                  start: START,
                  tz: "UTC",
                  place: "Main Hall",
                  url: "https://sola.day/event/detail/s1",
                  image: "",
                },
              ],
            };
          }
          return {};
        },
      },
    });
    device.office("coordinator", [ADA]);
    device.office("curator", [CY]);

    const model = device.model<SolaModel>("sola");
    const taken = await model.commands.take.run({
      enrich: true,
      events: [
        { id: "s1", title: "Listed S1", start: START, groupId: "77", groupName: "builders", groupNickname: "Builders" },
        { id: "s9", title: "Listed S9", start: START + DAY, groupId: "77", groupName: "builders", groupNickname: "Builders" },
      ],
    });
    expect(taken.ok).toBe(true);
    const ev1 = device.records("ev/event").find((r) => r.header.key === "sola-s1")?.body as Record<string, unknown>;
    const ev9 = device.records("ev/event").find((r) => r.header.key === "sola-s9")?.body as Record<string, unknown>;
    expect(ev1?.title).toBe("Builders Night Full");
    expect(ev9?.title).toBe("Listed S9");

    const grp = await model.commands.group.run({ id: "42" });
    expect(grp.ok).toBe(true);
    if (grp.ok) expect(grp.data.group?.tags).toEqual(["ai", "web3"]);

    const found = await model.commands.searchGroups.run({ query: "our" });
    expect(found.ok).toBe(true);
    if (found.ok) expect(found.data.groups.map((g) => g.id)).toEqual(["42"]);

    const mine = await model.commands.accountGroups.run({ id: "9" });
    expect(mine.ok).toBe(true);
    if (mine.ok) expect(mine.data.groups[0]?.role).toBe("owner");

    const peeked = await model.commands.peek.run({ id: "s9" });
    expect(peeked.ok).toBe(true);
    if (peeked.ok) expect(peeked.data.gone).toBe(true);

    const remote = await model.commands.remoteEvents.run({ group: "77", tags: ["ai"] });
    expect(remote.ok).toBe(true);
    if (remote.ok) expect(remote.data.events.map((e) => e.id)).toEqual(["s1"]);
    device.dispose();
  });

  test("sola list, searchGroups, accountGroups, and remoteEvents support limit and cursor pagination", async () => {
    const mkGroup = (id: string) => ({
      id,
      name: `grp-${id}`,
      nickname: `Group ${id}`,
      image: "",
      publish: "everyone",
      approval: false,
      timezone: "UTC",
      venues: [],
      tags: [],
    });
    const device = start(sola, {
      me: ADA,
      roles: ["coordinator"],
      residents: [ADA, BOB],
      now: NOW,
      services: {
        sola: async (call) => {
          if (call === "state") return { on: true, broken: false };
          if (call === "search-groups") return { groups: [mkGroup("1"), mkGroup("2"), mkGroup("3")] };
          if (call === "user-groups") {
            return {
              groups: [
                { ...mkGroup("10"), role: "owner" },
                { ...mkGroup("20"), role: "member" },
              ],
            };
          }
          if (call === "pull") {
            return {
              events: [
                { id: "r1", title: "R1", about: "", start: START, tz: "UTC", place: "A", url: "https://sola.day/e/1", image: "" },
                { id: "r2", title: "R2", about: "", start: START + DAY, tz: "UTC", place: "B", url: "https://sola.day/e/2", image: "" },
              ],
            };
          }
          return {};
        },
      },
    });
    for (const key of ["e1", "e2", "e3"]) {
      device.seed(BOB, {
        type: "ev/event",
        key,
        to: CITY,
        at: NOW - 1000,
        body: { title: `Event ${key}`, start: START, end: END, place: "Hall", about: "", tz: "UTC" },
      });
    }
    const model = device.model<SolaModel>("sola");
    await device.settle();

    const l1 = await model.commands.list.run({ limit: 2 });
    expect(l1.ok).toBe(true);
    if (l1.ok) {
      expect(l1.data.total).toBe(3);
      expect(l1.data.events).toHaveLength(2);
      expect(l1.data.nextCursor).toBeTruthy();
      const l2 = await model.commands.list.run({ limit: 2, cursor: l1.data.nextCursor ?? "" });
      expect(l2.ok).toBe(true);
      if (l2.ok) {
        expect(l2.data.events).toHaveLength(1);
        expect(l2.data.nextCursor).toBeUndefined();
      }
    }

    const sg1 = await model.commands.searchGroups.run({ query: "grp", limit: 2 });
    expect(sg1.ok).toBe(true);
    if (sg1.ok) {
      expect(sg1.data.groups.map((g) => g.id)).toEqual(["1", "2"]);
      expect(sg1.data.nextCursor).toBe("2");
      const sg2 = await model.commands.searchGroups.run({ query: "grp", limit: 2, cursor: sg1.data.nextCursor ?? "" });
      expect(sg2.ok).toBe(true);
      if (sg2.ok) {
        expect(sg2.data.groups.map((g) => g.id)).toEqual(["3"]);
        expect(sg2.data.nextCursor).toBeUndefined();
      }
    }

    const ag1 = await model.commands.accountGroups.run({ id: "9", limit: 1 });
    expect(ag1.ok).toBe(true);
    if (ag1.ok) {
      expect(ag1.data.groups.map((g) => g.id)).toEqual(["10"]);
      expect(ag1.data.nextCursor).toBe("10");
      const ag2 = await model.commands.accountGroups.run({ id: "9", limit: 1, cursor: ag1.data.nextCursor ?? "" });
      expect(ag2.ok).toBe(true);
      if (ag2.ok) {
        expect(ag2.data.groups.map((g) => g.id)).toEqual(["20"]);
        expect(ag2.data.nextCursor).toBeUndefined();
      }
    }

    const re1 = await model.commands.remoteEvents.run({ group: "1", limit: 1 });
    expect(re1.ok).toBe(true);
    if (re1.ok) {
      expect(re1.data.events.map((e) => e.id)).toEqual(["r1"]);
      expect(re1.data.nextCursor).toBe("r1");
      const re2 = await model.commands.remoteEvents.run({ group: "1", limit: 1, cursor: re1.data.nextCursor ?? "" });
      expect(re2.ok).toBe(true);
      if (re2.ok) {
        expect(re2.data.events.map((e) => e.id)).toEqual(["r2"]);
        expect(re2.data.nextCursor).toBeUndefined();
      }
    }
    device.dispose();
  });
});
