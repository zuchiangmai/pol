import { CAPABILITIES_OFF } from "@pol/app-kit";
import { start, type TestDevice } from "@pol/app-kit/testing";
import { describe, expect, test } from "vitest";
import * as events from "../src/index.ts";
import type { Ev, EventKey, EventsModel, EventsSnap, OsRecord, Person } from "../src/model.ts";
import { publicEventOf } from "../src/select.ts";
import { modelOn, one, snapOf } from "./drive.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const COHOST = "did:zu:cohost";
const GUEST = "did:zu:guest";
const OTHER = "did:zu:other";
const CREW = "did:zu:crew";
const CURATOR = "did:zu:curator";
const COORD = "did:zu:coord";
const ADDED = "did:zu:added";
const STRANGER = "did:zu:stranger";
const HOUR = 3_600_000;
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const ID = `${HOST}~k1`;
const KEY: EventKey = { city: CITY, event: ID };
const VENUE = "venue-secret-123";
const DROP_SECRET = "poap-secret-777";
const ACCOUNT = "sola-account-secret";
const OTHERS_REASON = "名额已满-私密理由";
const MY_REASON = "请补充资料";

async function setup(me: string, offline = false): Promise<{ device: TestDevice; api: EventsModel }> {
  const device = start(events, {
    me: HOST,
    residents: [HOST, COHOST, GUEST, OTHER, CREW, CURATOR, COORD],
    now: NOW,
  });
  device.office("curator", [CURATOR]);
  device.office("coordinator", [COORD]);
  device.seed(HOST, {
    type: "ev/event",
    key: "k1",
    to: CITY,
    at: NOW - 60_000,
    body: {
      title: "读书会",
      start: NOW + 48 * HOUR,
      end: NOW + 50 * HOUR,
      place: "天台",
      about: "",
      approve: true,
      checkin: "self",
      checkinCode: VENUE,
      crew: [CREW],
      guests: [{ who: ADDED, at: NOW - 70_000 }],
    },
  });
  device.seed(HOST, { type: "ev/hosts", key: ID, to: CITY, at: NOW - 50_000, body: { hosts: [HOST, COHOST] } });
  device.seed(HOST, {
    type: "poap/drop",
    key: "d1",
    to: CITY,
    at: NOW - 40_000,
    body: { event: ID, mode: "secret", secret: DROP_SECRET, name: "读书会纪念章" },
  });
  device.seed(HOST, { type: "sola/account", key: "a1", to: CITY, at: NOW - 30_000, body: { from: "sola", who: ACCOUNT, on: true } });
  const api = await modelOn(device);
  device.as(OTHER);
  await api.join(one(api, ID));
  device.as(GUEST);
  await api.join(one(api, ID));
  device.as(HOST);
  await api.decide({ key: KEY, whos: [OTHER], decision: "decline", reason: OTHERS_REASON });
  await api.decide({ key: KEY, whos: [GUEST], decision: "decline", reason: MY_REASON });
  device.as(me);
  if (offline) device.online(false);
  await device.settle();
  return { device, api };
}

const text = (x: unknown): string => JSON.stringify(x, (_, v) => (v instanceof Map || v instanceof Set ? [...v] : v));

describe("the public view keeps every role's secrets out", () => {
  const ROLES: readonly [string, string, string][] = [
    ["host", HOST, "host"],
    ["co-host", COHOST, "steward"],
    ["crew", CREW, "crew"],
    ["curator", CURATOR, "curator"],
    ["space officer", COORD, "space-admin"],
    ["attendee", GUEST, "attendee"],
    ["visitor with an identity", STRANGER, "visitor"],
    ["visitor with none", "", "visitor"],
  ];
  for (const [name, who, role] of ROLES) {
    test(`${name}: no list, venue code, drop secret, outbound account or someone else's reason`, async () => {
      const { api } = await setup(who);
      const view = publicEventOf(snapOf(api), KEY, NOW);
      expect(view?.role).toBe(role);
      const shown = text(view);
      for (const secret of [VENUE, DROP_SECRET, ACCOUNT, OTHERS_REASON, OTHER, ADDED, CREW]) expect(shown).not.toContain(secret);
      if (who !== GUEST) expect(shown).not.toContain(MY_REASON);
      if (who !== GUEST && who !== HOST && who !== COHOST) expect(shown).not.toContain(GUEST);
      expect(Object.keys(view ?? {}).sort()).toEqual(
        ["access", "capabilities", "event", "phase", "role", ...(who === GUEST ? ["myDecline", "mySignup", "mySync"] : [])].sort(),
      );
    });
  }

  test("the person's own reason is theirs alone", async () => {
    const { api } = await setup(GUEST);
    const view = publicEventOf(snapOf(api), KEY, NOW);
    expect(view?.mySignup).toBe("rejected");
    expect(view?.myDecline).toBe(MY_REASON);
  });

  test("a proven drop turns the badge capability on without carrying its secret", async () => {
    const { api } = await setup(GUEST);
    expect(publicEventOf(snapOf(api), KEY, NOW)?.capabilities).toContain("poap");
  });
});

describe("the public view offline", () => {
  test("a sign-up made offline shows at once as going and pending; once sent it is synced", async () => {
    const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW, offline: true });
    device.seed(HOST, {
      type: "ev/event",
      key: "k1",
      to: CITY,
      at: NOW - 60_000,
      body: { title: "读书会", start: NOW + 48 * HOUR, end: NOW + 50 * HOUR, place: "天台", about: "" },
    });
    const api = await modelOn(device);
    expect(publicEventOf(snapOf(api), KEY, NOW)?.mySignup).toBeUndefined();
    await api.join(one(api, ID));
    const pending = publicEventOf(snapOf(api), KEY, NOW);
    expect(pending?.mySignup).toBe("going");
    expect(pending?.mySync).toBe("pending");
    expect(pending?.event.going).toBe(1);

    device.online(true);
    await device.settle();
    expect(publicEventOf(snapOf(api), KEY, NOW)?.mySync).toBe("synced");

    device.online(false);
    await api.leave(one(api, ID));
    const left = publicEventOf(snapOf(api), KEY, NOW);
    expect(left?.mySignup).toBeUndefined();
    expect(left?.mySync).toBeUndefined();
    expect(left?.event.going).toBe(0);
  });
});

describe("the public view offline, when the host approves sign-ups", () => {
  test("an application made offline waits for approval and shows as not yet sent; once sent it is synced", async () => {
    const device = start(events, { me: GUEST, residents: [HOST, GUEST], now: NOW, offline: true });
    device.seed(HOST, {
      type: "ev/event",
      key: "k1",
      to: CITY,
      at: NOW - 60_000,
      body: { title: "读书会", start: NOW + 48 * HOUR, end: NOW + 50 * HOUR, place: "天台", about: "", approve: true },
    });
    const api = await modelOn(device);
    await api.join(one(api, ID));
    const waiting = publicEventOf(snapOf(api), KEY, NOW);
    expect(waiting?.mySignup).toBe("pending");
    expect(waiting?.mySync).toBe("pending");
    expect(waiting?.event.going).toBe(0);

    device.online(true);
    await device.settle();
    const sent = publicEventOf(snapOf(api), KEY, NOW);
    expect(sent?.mySignup).toBe("pending");
    expect(sent?.mySync).toBe("synced");
  });
});

describe("the public view over a long list", () => {
  test("it reads ten thousand people in linear time and still carries only a count", () => {
    const people = new Map<string, Person>();
    const going = new Map<string, OsRecord>();
    for (let i = 0; i < 10_000; i++) {
      const who = `did:zu:p${i}`;
      people.set(who, {
        who,
        status: "going",
        signup: "going",
        joinAt: NOW,
        okAt: null,
        okBy: "",
        noAt: null,
        noBy: "",
        why: `reason-${i}`,
        checkAt: null,
        checkBy: "",
        kind: "",
        start: false,
        recs: [],
        log: [],
      });
      going.set(who, { id: `r${i}`, type: "ev/join", by: who, key: ID, links: [], body: {}, at: NOW, deps: 0, path: "", pending: false });
    }
    const e = {
      id: ID,
      host: HOST,
      polis: CITY,
      hosts: [HOST],
      crew: [],
      people,
      going,
      checked: new Map(),
      capabilities: CAPABILITIES_OFF,
      state: "",
      start: NOW + 48 * HOUR,
      end: NOW + 50 * HOUR,
      tz: "UTC",
      agenda: [],
      tags: [],
    } as const;
    const snap: Pick<EventsSnap, "world" | "me" | "city"> = {
      world: new Map([[ID, { ...(e as object) } as Ev]]),
      me: "did:zu:p42",
      city: null,
    };
    const begin = performance.now();
    let last: ReturnType<typeof publicEventOf>;
    for (let i = 0; i < 100; i++) last = publicEventOf(snap, KEY, NOW);
    expect(performance.now() - begin).toBeLessThan(500);
    expect(last?.event.going).toBe(10_000);
    expect(text(last)).not.toContain("did:zu:p1");
    expect(text(last)).not.toContain("reason-");
  });
});
