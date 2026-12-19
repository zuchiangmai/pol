import { SOCIAL_ENTITY_TYPE } from "@pol/contract/svc/social";
import type { ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import type { EchoModel } from "../src/model.ts";
import { startEchoHost } from "./host-harness.ts";

const CITY = "did:zu:city";
const ALICE = "did:zu:alice";
const NOW = 1_700_000_100_000;

interface SeedSpec {
  readonly by: string;
  readonly type: string;
  readonly key: string;
  readonly to: string;
  readonly at: number;
  readonly body: ValueMap;
}

async function foldOrder(records: readonly SeedSpec[]) {
  const dev = startEchoHost({
    me: ALICE,
    city: CITY,
    roles: ["coordinator"],
    residents: [ALICE],
    now: NOW,
  });
  try {
    dev.office("coordinator", [ALICE]);
    for (const r of records) {
      dev.seed(r.by, { type: r.type, key: r.key, to: r.to, at: r.at, body: r.body });
    }
    await dev.syncHost();
    const snap = dev.model<EchoModel>("echo").sources.echo.getSnapshot();
    return {
      events: snap.events.map((e) => e.id),
      watches: snap.watches.map((w) => w.id).sort(),
      reportConfirmed:
        snap.reports
          .get(`${ALICE}~e1`)
          ?.confirmed.map((m) => m.key)
          .sort() ?? [],
      liveQuestions: snap.reports.get(`${ALICE}~e1`)?.city.live.questions ?? 0,
      gardenEssays: snap.reports.get(`${ALICE}~e1`)?.city.garden.essays.length ?? 0,
      seedCat: snap.reports.get(`${ALICE}~e1`)?.seed.cat ?? "",
      draftSteps: (() => {
        const w = snap.watchReports.get("w-sandbox");
        return w?.kind === "event" ? w.steps.map((s) => s.title) : [];
      })(),
    };
  } finally {
    dev.dispose();
  }
}

test("host snapshot folding is order-invariant across city ledger records, excludes personal watches, and ignores unrelated records", async () => {
  const evRef = `${ALICE}~e1`;
  const records: SeedSpec[] = [
    {
      by: ALICE,
      type: "ev/event",
      key: "e1",
      to: CITY,
      at: 1001,
      body: { title: "Forum", start: 2000, end: 3000, place: "Hall", about: "" },
    },
    { by: ALICE, type: "ev/review", key: evRef, to: CITY, at: 1002, body: { ok: true } },
    { by: ALICE, type: "echo/seed", key: evRef, to: CITY, at: 1003, body: { cat: "工作坊", tags: ["Forum"], accounts: ["alice"] } },
    {
      by: ALICE,
      type: "echo/mention",
      key: "bsky:alice_1",
      to: CITY,
      at: 1004,
      body: {
        of: evRef,
        url: "https://bsky.app/profile/alice/post/1",
        pf: "bsky",
        via: "hand",
        snaps: [{ at: 2500, n: [["like", 5]] }],
      },
    },
    { by: ALICE, type: "echo/judge", key: `${evRef}~bsky:alice_1`, to: CITY, at: 1005, body: { v: "y", role: "person" } },
    { by: ALICE, type: "live/say", key: "s1", to: CITY, at: 1006, body: { event: evRef, text: "How does local-first sync work?" } },
    {
      by: ALICE,
      type: "site/page",
      key: "notes",
      to: CITY,
      at: 1007,
      body: { title: "Forum Notes", text: `See /events/${evRef} for context` },
    },
    {
      by: ALICE,
      type: "post/note",
      key: "p1",
      to: CITY,
      at: 1008,
      body: {
        text: "Cross-posted recap",
        event: evRef,
        receipts: [{ platform: "x", url: "https://x.com/alice/status/1234567890" }],
      },
    },
    {
      by: ALICE,
      type: "echo/watch",
      key: "w-sandbox",
      to: CITY,
      at: 1009,
      body: {
        kind: "event",
        title: "Sandbox × 项飙",
        start: 2000,
        terms: ["Sandbox 项飙"],
        exclude: ["docker"],
      },
    },
    {
      by: ALICE,
      type: SOCIAL_ENTITY_TYPE,
      key: "ent-zcm",
      to: CITY,
      at: 1010,
      body: { name: "ZuChiangMai", since: 1000, accounts: [], removed: false },
    },
    {
      by: ALICE,
      type: "echo/watch",
      key: "ent-zcm",
      to: CITY,
      at: 1011,
      body: {
        kind: "creator",
        title: "ZuChiangMai",
        roleLabel: "Organization",
        handles: [{ pf: "x", handle: "zuchiangmai" }],
        terms: ["ZuChiangMai"],
      },
    },
    {
      by: ALICE,
      type: "echo/watch",
      key: "w-personal-ignored",
      to: CITY,
      at: 1012,
      body: {
        kind: "creator",
        title: "Personal Account",
        did: ALICE,
        roleLabel: "Person",
        handles: [{ pf: "x", handle: "personal" }],
        terms: ["Personal"],
      },
    },
    {
      by: ALICE,
      type: "echo/draft",
      key: "w-sandbox",
      to: CITY,
      at: 1013,
      body: {
        steps: [{ id: "s1", date: "11.24", title: "现场对话首发" }],
        viewpoints: [{ id: "vp1", stance: "support", title: "共担具体麻烦" }],
      },
    },
    { by: ALICE, type: "other/type", key: "x", to: CITY, at: 1014, body: { ok: true } },
    { by: ALICE, type: "echo/seed", key: "y", to: "did:zu:other", at: 1015, body: { cat: "z" } },
  ];

  const forward = await foldOrder(records);
  const reversed = await foldOrder([...records].reverse());

  expect(forward).toEqual(reversed);
  expect(forward.events).toEqual([evRef]);
  expect(forward.watches).toEqual([evRef, "ent-zcm", "w-sandbox"]);
  expect(forward.watches).not.toContain("w-personal-ignored");
  expect(forward.reportConfirmed).toEqual(["bsky:alice_1", "x:1234567890"]);
  expect(forward.liveQuestions).toBe(1);
  expect(forward.gardenEssays).toBe(1);
  expect(forward.seedCat).toBe("工作坊");
  expect(forward.draftSteps).toEqual(["现场对话首发"]);
});
