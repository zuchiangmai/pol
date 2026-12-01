import { type CityView, checkUnit, foldDraft, type HeldRecord } from "@pol/app-kit";
import { bodyCid, type Header, recordCid, type ValueMap } from "@pol/zu";
import { expect, test } from "vitest";
import { foldPoap } from "../src/fold.ts";
import { poapUnit } from "../src/units.ts";

const CITY = "did:zu:city";
const HOST = "did:zu:host";
const GUEST = "did:zu:guest";
const NOW = Date.UTC(2026, 10, 18, 12, 0);
const EVENT = `${HOST}~ev1`;
const DROP = `${HOST}~d1`;

function held(by: string, type: string, key: string, to: string, at: number, body?: ValueMap): HeldRecord {
  const header: Header = {
    $type: "record",
    v: 1,
    type,
    key,
    by,
    to,
    at,
    prev: [],
    body: body === undefined ? null : bodyCid(body),
    pub: "zpub",
    sig: new Uint8Array(64),
  };
  return { cid: recordCid(header), header, body };
}

const view = (me: string): CityView => ({
  did: CITY,
  label: "City",
  me,
  resident: true,
  roles: [],
  residents: [HOST, GUEST],
  holders: { coordinator: [], curator: [], inviter: [] },
  loaded: true,
});

const eventRecord = held(HOST, "ev/event", "ev1", CITY, NOW - 60_000, {
  title: "Night Talk",
  start: NOW,
  end: NOW + 7_200_000,
  place: "Hall",
  about: "",
});

const fold = (records: readonly HeldRecord[], me = GUEST) => {
  const unit = poapUnit(CITY);
  const draft = foldDraft();
  let state = unit.init();
  for (const r of records) state = unit.apply(state, r, draft);
  return foldPoap(unit.view(state), view(me));
};

test("capability, un-check and revoke folds give the same drops in any order", () => {
  const records = [
    eventRecord,
    held(HOST, "poap/drop", "d1", CITY, NOW - 30_000, { title: "P", event: EVENT, frame: "stamp", mode: "checkin", active: true }),
    held(HOST, "ev/seen", `ev1~${GUEST}`, CITY, NOW + 9_000, { who: GUEST, event: EVENT, undo: true }),
    held(GUEST, "poap/claim", DROP, CITY, NOW + 2_000, {}),
    held(HOST, "ev/capability", `${EVENT}~poap`, CITY, NOW + 3_000, { event: EVENT, capability: "poap", enabled: false }),
    held(HOST, "poap/grant", `${DROP}~did:zu:x`, CITY, NOW + 4_000, { drop: DROP, who: "did:zu:x", ok: false }),
  ];
  const want = JSON.stringify(fold(records).drops);
  expect(fold(records).drops[0]).toMatchObject({ capabilityOn: false, owned: true, ownedVia: "checkin" });
  for (let i = 0; i < 12; i++) {
    const shuffled = [...records].sort(() => Math.sin(i * 7919 + records.length) - 0.5);
    expect(JSON.stringify(fold(shuffled).drops)).toBe(want);
    expect(JSON.stringify(fold([...records].reverse()).drops)).toBe(want);
  }
});

test("folding many claims stays linear", () => {
  const run = (n: number): number => {
    const records = [
      eventRecord,
      held(HOST, "poap/drop", "d1", CITY, NOW - 30_000, {
        title: "P",
        event: EVENT,
        frame: "stamp",
        mode: "secret",
        secret: "x",
        active: true,
      }),
      ...Array.from({ length: n }, (_, i) => held(`did:zu:p${i}`, "poap/claim", DROP, CITY, NOW + i, { code: "x" })),
    ];
    const t0 = performance.now();
    const out = fold(records, HOST);
    const spent = performance.now() - t0;
    expect(out.drops[0]?.holders).toHaveLength(n);
    expect(out.drops[0]?.count).toBe(n);
    return spent;
  };
  run(1_000);
  const small = run(5_000);
  const big = run(40_000);
  expect(big).toBeLessThan(Math.max(small, 5) * 20);
  expect(big).toBeLessThan(3_000);
});

test("poapUnit is order-invariant and ignores unrelated records", () => {
  const drop = held(HOST, "poap/drop", "d1", CITY, NOW, {
    title: "Chiang Mai Night",
    frame: "stamp",
    mode: "secret",
    secret: "CNX",
    active: true,
  });
  const claim = held(GUEST, "poap/claim", `${HOST}~d1`, CITY, NOW + 10_000, { code: "CNX" });
  const grant = held(HOST, "poap/grant", `${HOST}~d1~${GUEST}`, CITY, NOW + 20_000, {
    drop: `${HOST}~d1`,
    who: GUEST,
    ok: true,
  });
  const unrelated = held(HOST, "notice/post", "n1", CITY, NOW + 30_000, { text: "hello" });

  const view = checkUnit(poapUnit(CITY), [drop, claim, grant], [unrelated]);
  expect(view.drops).toHaveLength(1);
  expect(view.claims).toHaveLength(1);
  expect(view.grants).toHaveLength(1);
});
