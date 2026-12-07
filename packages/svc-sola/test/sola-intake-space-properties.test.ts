import { heldAt, type OfficeTerm, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { expect, test } from "vitest";
import { type IntakeState, intake, type Rec, type SolaReader } from "../src/sola-intake.ts";

const CITY = "did:zu:city";
const ADA = "did:zu:ada";
const CY = "did:zu:cy";
const DAY = 86_400_000;
const NOW = Date.UTC(2026, 10, 19, 4, 0);
const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
const placeKey = (p: string): string => p.trim().replace(/\s+/g, " ").toLowerCase();

const SPACES = [
  { id: "lounge", name: "一楼客厅" },
  { id: "hall", name: "Hall" },
  { id: "room-b", name: "Room  B" },
] as const;
const PLACES = ["一楼客厅", "hall", " HALL ", "lounge", "Garden", "room b", "Rooftop", ""] as const;
const VENUES = ["v1", "v2", "v3"] as const;

interface Case {
  readonly spaces: readonly { readonly id: string; readonly name: string; readonly off: boolean }[];
  readonly rule: readonly { readonly id: string; readonly place: string }[] | undefined;
  readonly usual: readonly string[];
  readonly venue: { readonly id: string; readonly name: string };
}

function expected(c: Case): { space?: string; place: string } {
  const live = c.spaces.filter((s) => !s.off);
  const byId = new Map(live.map((s) => [s.id, s]));
  const byName = new Map<string, { id: string; name: string }>();
  for (const s of live) if (!byName.has(placeKey(s.name))) byName.set(placeKey(s.name), s);
  const mapped = c.rule?.find((v) => v.id === c.venue.id && placeKey(v.place) !== "");
  if (mapped) {
    const k = placeKey(mapped.place);
    const sp = byId.get(k) ?? byName.get(k);
    if (sp) return { space: sp.id, place: sp.name };
    const usual = c.usual.find((u) => placeKey(u) === k);
    if (usual) return { place: usual.trim() };
  }
  const sp = byName.get(placeKey(c.venue.name));
  return sp ? { space: sp.id, place: sp.name } : { place: c.venue.name };
}

async function takeIn(c: Case): Promise<Record<string, unknown> | undefined> {
  let n = 0;
  let now = NOW;
  const recs: (Rec & { type: string })[] = [];
  const put = (by: string, type: string, key: string, body: Record<string, unknown>) => {
    now += 1_000;
    recs.push({ cid: `c${String(n++).padStart(4, "0")}`, by, type, key, at: now, body: structuredClone(body) });
  };
  const of = (type: string): Rec[] => recs.filter((r) => r.type === type).sort((a, b) => b.at - a.at || (a.cid < b.cid ? 1 : -1));
  for (const [order, s] of c.spaces.entries())
    put(ADA, "space/item", s.id, { name: s.name, kind: "room", rule: "direct", order, ...(s.off ? { off: true } : {}) });
  if (c.rule) put(CY, "sola/rule", "rule", { policy: "auto", kind: "meetup", venues: c.rule.map((v) => ({ ...v, name: v.place })) });
  if (c.usual.length > 0) put(ADA, "ev/places", "list", { places: [...c.usual] });
  put(ADA, "sola/follow", "77", { name: "builders", nickname: "Builders", on: true });
  put(ADA, "sola/auto", "77", { name: "builders", nickname: "Builders", on: true, key: CITY, since: "2026-11-19", weekly: true });
  const event = {
    id: "201",
    title: "Event 201",
    content: "About 201",
    start_time: iso(NOW + 2 * DAY),
    end_time: iso(NOW + 2 * DAY + 2 * 3_600_000),
    timezone: "Asia/Bangkok",
    status: "published",
    group: { id: "77", name: "builders", nickname: "Builders" },
    owner: { id: 5, nickname: "Maker" },
    venue: { id: c.venue.id, name: c.venue.name },
    recurring_id: null,
    event_roles: [],
  };
  const reader: SolaReader = {
    listRaw: async () => [event],
    get: async () => event,
  };
  const terms: OfficeTerm[] = [
    { who: ADA, role: "coordinator", from: 0 },
    { who: CY, role: "curator", from: 0 },
  ];
  let state: IntakeState = { seen: {} };
  const job = intake({
    city: CITY,
    web: "https://sola.day",
    reader,
    reviewers: () => new Set([ADA, CY]),
    reviewerAt: (did, at) => heldAt(terms, did, "coordinator", at) || heldAt(terms, did, "curator", at),
    coordinatorAt: (did, at) => heldAt(terms, did, "coordinator", at),
    records: of,
    async sign(type, key, body: ValueMap) {
      put(CITY, type, key, body as Record<string, unknown>);
      return "ok";
    },
    store: {
      read: () => state,
      write: (s) => {
        state = s;
      },
    },
    broken: () => false,
    maxNew: 60,
    pullMs: 600_000,
    now: () => now,
  });
  expect(await job.round()).toMatchObject({ took: 1, ok: true });
  return recs.find((r) => r.by === CITY && r.key === "sola-201")?.body;
}

test("an event taken in from Social Layer lands in the city space its venue is mapped to by sola/rule, else the space of the same name, else keeps its place (fix 23f5a7bf6)", async () => {
  const caseArb: fc.Arbitrary<Case> = fc.record({
    spaces: fc
      .subarray([...SPACES])
      .chain((picked) => fc.tuple(...picked.map((s) => fc.boolean().map((off) => ({ ...s, off })))).map((xs) => [...xs])),
    rule: fc.option(fc.array(fc.record({ id: fc.constantFrom(...VENUES), place: fc.constantFrom(...PLACES) }), { maxLength: 3 }), {
      nil: undefined,
    }),
    usual: fc.subarray(["Garden", " Rooftop", "lounge"]),
    venue: fc.record({ id: fc.constantFrom(...VENUES), name: fc.constantFrom(...PLACES.filter((p) => p !== "")) }),
  });
  await fc.assert(
    fc.asyncProperty(caseArb, async (c) => {
      const want = expected(c);
      const body = await takeIn(c);
      expect(body?.place).toBe(want.place);
      expect(body?.space).toBe(want.space);
      expect((body?.src as Record<string, unknown> | undefined)?.venueId).toBe(c.venue.id);
    }),
    { numRuns: 150 },
  );
});
