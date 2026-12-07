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
});
