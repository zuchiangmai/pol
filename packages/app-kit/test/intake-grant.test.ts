// An intake grant (sola/auto) as a device reads it with no network (zumind
// 0152): the device works out who held which office when from the governance
// records it holds (ctx.city's terms), and the calendar lists what the city
// took in under a grant whose signer could review when they signed it, after
// they leave office too (kinds/events.ts takenInNow).

import { CityService, type CityView, LinkService, MemoryDb, RecordClient } from "@pol/device";
import { bodyCid, type Cid, ROLE_TYPE, randomSecretKey, recordCid, type Signer, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { readCalendar, reviewerAt } from "../src/index.ts";

const CITY = "did:zu:cccccccccccccccccccccccc";
const ADA = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa"; // a coordinator, dismissed after granting
const CY = "did:zu:dddddddddddddddddddddddd"; // a curator
const BOB = "did:zu:bbbbbbbbbbbbbbbbbbbbbbbb"; // a resident, made curator after granting
const signers = new Map<string, Signer>([CITY, ADA, CY, BOB].map((did) => [did, secretKeySigner(randomSecretKey())]));
/** In the past: a device holds back records ahead of its clock. */
const T = Date.now() - 30 * 86_400_000;

let device: Context | undefined;
afterEach(async () => {
  await device?.fiber.dispose();
  device = undefined;
});

/** A device whose every request to its host fails, as with the network cut. */
async function offline(): Promise<Context> {
  const ctx = new Context();
  ctx.on("link/fetch", () => Promise.reject(new TypeError("fetch failed")));
  ctx.on("store/is-key", async (by, pub) => signers.get(by)?.pub === pub);
  ctx.on("store/db", () => new MemoryDb());
  await ctx.plugin(LinkService, {
    origin: "http://host.test",
    deadlineMs: 400,
    downAfterMs: 30,
    retryBaseMs: 5,
    retryMaxMs: 20,
    probe: "/.well-known/zu-svc",
  });
  await ctx.plugin(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.plugin(CityService, { city: CITY, label: "本城", freshMs: 5_000 });
  device = ctx;
  return ctx;
}

/** Records the device got from its host before the network was cut, checked as they arrive. */
function holder(store: RecordClient) {
  const chain: Cid[] = [];
  const put = async (by: string, type: string, key: string, body: ValueMap, at: number, prev: readonly Cid[] = []): Promise<Cid> => {
    const header = await signRecord({ by, to: CITY, type, key, at, prev: [...prev], body: bodyCid(body) }, signers.get(by) as Signer);
    expect(await store.accept(header, body)).toBe("kept");
    return recordCid(header);
  };
  return {
    put,
    /** The next governance record of the city's chain. */
    async role(by: string, body: ValueMap, at: number, acts: readonly Cid[] = []): Promise<Cid> {
      const cid = await put(by, ROLE_TYPE, `r${chain.length}`, body, at, [...chain.slice(-1), ...acts]);
      chain.push(cid);
      return cid;
    },
  };
}

const event = (sid: string, gid: string): ValueMap => ({
  title: `Event ${sid}`,
  start: T + 40 * 86_400_000,
  end: T + 40 * 86_400_000 + 3_600_000,
  place: "Hall",
  about: "",
  src: { from: "Social Layer", id: sid, gid },
});

test("with no network, an event taken in under a grant whose signer has left office stays on the calendar", async () => {
  const ctx = await offline();
  const store = ctx.get("store") as RecordClient;
  const city = ctx.get("city") as CityService;
  const held = holder(store);
  let at = T;
  const next = (): number => {
    at += 1_000;
    return at;
  };
  // Ada coordinator, Cy curator, Bob a resident.
  for (const [who, office] of [
    [ADA, "coordinator"],
    [CY, "curator"],
    [BOB, undefined],
  ] as const) {
    const join = await held.role(who, { who, kind: "resident", ok: true }, next());
    await held.role(CITY, { who, kind: "resident", ok: true }, next(), [join]);
    if (office) await held.role(CITY, { who, kind: office, ok: true }, next());
  }
  // Ada hands group 77 to the city; Bob, not a reviewer then, hands it group 88. The city took one event in from each.
  const granted = next();
  await held.put(ADA, "sola/auto", "77", { on: true, key: CITY, since: "2026-01-01" }, granted);
  await held.put(BOB, "sola/auto", "88", { on: true, key: CITY, since: "2026-01-01" }, next());
  await held.put(CITY, "ev/event", "sola-101", event("101", "77"), next());
  await held.put(CITY, "ev/event", "sola-201", event("201", "88"), next());
  // Ada is dismissed; Bob is made curator.
  const dismissed = next();
  await held.role(CITY, { who: ADA, kind: "coordinator", ok: false }, dismissed);
  await held.role(CITY, { who: BOB, kind: "curator", ok: true }, next());

  const view: CityView = await city.refresh();
  expect(view.holders.coordinator).toEqual([]);
  expect([...view.holders.curator].sort()).toEqual([BOB, CY].sort());
  expect(view.terms?.find((t) => t.who === ADA && t.role === "coordinator")?.until).toBe(dismissed);
  expect(reviewerAt(view, ADA, granted)).toBe(true);
  expect(reviewerAt(view, ADA, dismissed)).toBe(false);
  const standing = async (v: CityView) => new Map((await readCalendar(store, v)).map((h) => [h.key, h.standing]));
  expect(await standing(view)).toEqual(
    new Map([
      ["sola-101", "on"],
      ["sola-201", "pending"],
    ]),
  );

  // A curator in office then turns group 77's intake off: what it took in waits for a review.
  await held.put(CY, "sola/auto", "77", { on: false }, next());
  expect((await standing(await city.refresh())).get("sola-101")).toBe("pending");

  // A view made by hand without the chain knows only the offices now: Ada's grant does not count there.
  const { terms: _terms, ...now } = view;
  expect(reviewerAt(now, ADA, granted)).toBe(false);
  expect(reviewerAt(now, BOB, granted)).toBe(true);
});
