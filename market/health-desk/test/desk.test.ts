import { start, type TestDevice } from "@pol/app-kit/testing";
import type { HealthDeskApi } from "@pol/app-kit/views/health-desk";
import { expect, test } from "vitest";
import { decodeIdentity, markOf, uidOf } from "../src/code.ts";
import { DEVICE_MS } from "../src/desk.ts";
import * as desk from "../src/index.ts";

// Invented people of an invented city.
const COORD = "did:zu:coordaaaaaaaaaaaaaaaaaaa";
const STAFF = "did:zu:staffaaaaaaaaaaaaaaaaaaa";
const GUEST = "did:zu:guestaaaaaaaaaaaaaaaaaaa";
const PERSON = "did:zu:personaaaaaaaaaaaaaaaaaa";
const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";

const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(bytes: Uint8Array): string {
  let out = "";
  let acc = 0;
  let bits = 0;
  for (const b of bytes) {
    acc = (acc << 8) | b;
    bits += 8;
    while (bits >= 5) {
      out += A[(acc >>> (bits - 5)) & 31];
      bits -= 5;
    }
    acc &= (1 << bits) - 1;
  }
  if (bits > 0) out += A[(acc << (5 - bits)) & 31];
  return out;
}

/** The code a person's app shows: V0.2's SBH1 text, with the UID made from their DID. */
const codeFor = (did: string, fill: number): string => `SBH1:${uidOf(did).toUpperCase()}:${base32(new Uint8Array(32).fill(fill))}`;

const settle = async (): Promise<void> => {
  for (let i = 0; i < 4; i++) await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

async function deskAs(me: string, roles: ("coordinator" | "curator" | "inviter")[] = [], offline = false) {
  const device = start(desk, { me, roles, city: CITY, residents: [COORD, STAFF, GUEST, PERSON], offline });
  device.office("coordinator", [COORD]);
  device.seed(COORD, { type: "desk/place", key: "scale", to: CITY, body: { kind: "device", name: "体脂秤", self: true } });
  device.seed(COORD, { type: "desk/place", key: "room1", to: CITY, body: { kind: "room", name: "睡眠屋 1" } });
  const shown = device.shown();
  if (shown?.view !== "health-desk") throw new Error("the app showed no desk");
  const api = shown.api as HealthDeskApi;
  api.load();
  await settle();
  return { device, api };
}

async function letIn(device: TestDevice, who: string, ok = true): Promise<void> {
  device.seed(COORD, { type: "desk/staff", key: who, to: CITY, body: { who, ok } });
}

test("coordinators are the desk's admins; whom a coordinator lets in is staff; others are refused", async () => {
  const { api: coord } = await deskAs(COORD, ["coordinator"]);
  expect(coord.gate()).toEqual({ k: "ready", admin: true });

  const { device, api } = await deskAs(STAFF);
  expect(api.gate()).toEqual({ k: "noaccess" });
  expect(await api.who(codeFor(PERSON, 1))).toEqual({ ok: false, code: "auth" });
  expect(await api.staff()).toEqual({ ok: false, code: "auth" });

  await letIn(device, STAFF);
  api.load();
  await settle();
  expect(api.gate()).toEqual({ k: "ready", admin: false });
  expect(await api.staff()).toEqual({ ok: true, body: { admins: [COORD], staff: [STAFF] } });
  // Staff cannot keep the list; only a coordinator can.
  expect(await api.staffAdd(GUEST)).toEqual({ ok: false, code: "auth" });
});

test("a grant signed by someone out of office lets no one in", async () => {
  const { device, api } = await deskAs(STAFF);
  device.seed(GUEST, { type: "desk/staff", key: STAFF, to: CITY, body: { who: STAFF, ok: true } });
  api.load();
  await settle();
  expect(api.gate()).toEqual({ k: "noaccess" });
});

test("a coordinator adds and removes staff with desk/staff records", async () => {
  const { device, api } = await deskAs(COORD, ["coordinator"]);
  expect(await api.staffAdd(STAFF)).toEqual({ ok: true, body: { admins: [COORD], staff: [STAFF] } });
  expect(device.records("desk/staff").map((r) => r.body)).toEqual([{ who: STAFF, ok: true }]);
  expect(await api.staffRemove(STAFF)).toEqual({ ok: true, body: { admins: [COORD], staff: [] } });
});

test("staff start a test for a person; the session names the place and a mark, never the person", async () => {
  const { device, api } = await deskAs(STAFF);
  await letIn(device, STAFF);
  const qr = codeFor(PERSON, 7);
  const who = await api.who(qr);
  expect(who).toEqual({ ok: true, body: { uid: uidOf(PERSON), history: [], open: [] } });

  const started = await api.start(qr, { device: "scale" });
  if (!started.ok) throw new Error(started.code);
  expect(started.body.code).toMatch(/^18001\d$/);
  expect(started.body.until - started.body.from).toBe(DEVICE_MS);
  expect(started.body.uid).toBe(uidOf(PERSON));

  const [held] = device.records("desk/session");
  const text = JSON.stringify(held?.body);
  expect(text).not.toContain(PERSON);
  expect(text).not.toContain(uidOf(PERSON));
  const id = decodeIdentity(qr);
  expect((held?.body as unknown as { mark: string } | undefined)?.mark).toBe(
    markOf(held?.header.key ?? "", uidOf(PERSON), id?.pk ?? new Uint8Array()),
  );

  // The device is busy for anyone else, and the same person gets their session back.
  expect(await api.start(codeFor(GUEST, 3), { device: "scale" })).toEqual({ ok: false, code: "busy" });
  expect(await api.start(qr, { device: "scale" })).toEqual(started);

  // Someone who never read the code sees a mark, not the person.
  await api.addRecent(qr);
  expect(api.board()?.devices[0]?.open?.uid).toBe(uidOf(PERSON));
  await api.dropRecent(uidOf(PERSON));
  expect(api.board()?.devices[0]?.open?.uid).not.toBe(uidOf(PERSON));

  expect(await api.stop(started.body.session)).toEqual({ ok: true, body: {} });
  expect(api.board()?.devices[0]?.open).toBeUndefined();
  expect(await api.stop(started.body.session)).toEqual({ ok: false, code: "gone" });
  const again = await api.who(qr);
  expect(again.ok && again.body.history).toEqual([{ device: "scale", day: "2026-11-18" }]);
});

test("a code no one in the city has is unknown", async () => {
  const { device, api } = await deskAs(STAFF);
  await letIn(device, STAFF);
  expect(await api.who("did:zu:x")).toEqual({ ok: false, code: "bad" });
  expect(await api.who(codeFor("did:zu:strangeraaaaaaaaaaaaaaa", 2))).toEqual({ ok: false, code: "unknown" });
});

test("a submission is a record addressed to the person that holds only the sealed bytes", async () => {
  const { device, api } = await deskAs(STAFF);
  await letIn(device, STAFF);
  const ct = new Uint8Array(120).map((_, i) => (i * 37) & 255);
  const id = "01937a2e-8f00-7abc-8def-0123456789ab";
  expect(await api.submit({ qr: codeFor(PERSON, 9), device: "scale", id, ct })).toEqual({ ok: true, body: {} });
  const [held] = device.records("health/result");
  expect(held?.header).toMatchObject({ by: STAFF, type: "health/result", key: id, to: PERSON });
  expect(Object.keys(held?.body ?? {})).toEqual(["ct"]);
  expect(typeof (held?.body as unknown as { ct: string } | undefined)?.ct).toBe("string");
  expect(JSON.stringify(device.records())).not.toMatch(/体重|kg|mmol/);

  expect(await api.submit({ qr: codeFor(PERSON, 9), device: "scale", id: "x2", ct: new Uint8Array(600 * 1024) })).toEqual({
    ok: false,
    code: "toobig",
  });
  expect(await api.submit({ qr: codeFor(PERSON, 9), device: "room1", id: "x3", ct })).toEqual({ ok: false, code: "bad" });
});

test("a room's stay needs a check-out time ahead", async () => {
  const { device, api } = await deskAs(STAFF);
  await letIn(device, STAFF);
  const now = Date.UTC(2026, 10, 18, 12, 0);
  expect(await api.start(codeFor(PERSON, 4), { room: "room1", until: now - 1 })).toEqual({ ok: false, code: "bad" });
  const stay = await api.start(codeFor(PERSON, 4), { room: "room1", until: now + 8 * 3_600_000 });
  expect(stay.ok && stay.body.room).toBe("room1");
  expect(stay.ok && stay.body.code).toBeUndefined();
});

test("a session written with no way to the city is kept, marked pending, and sent when the way is back", async () => {
  const { device, api } = await deskAs(STAFF, [], true);
  await letIn(device, STAFF);
  const started = await api.start(codeFor(PERSON, 5), { device: "scale" });
  expect(started.ok && started.body.pending).toBe(true);
  expect(api.board()?.devices[0]?.open?.pending).toBe(true);
  device.online(true);
  await settle();
  expect(api.board()?.devices[0]?.open?.pending).toBe(false);
});

test("notes and the codes read lately stay on this device, and the codes for a day only", async () => {
  const { device, api } = await deskAs(STAFF);
  await letIn(device, STAFF);
  const qr = codeFor(PERSON, 6);
  await api.setNote(uidOf(PERSON), "  穿蓝外套的顾客  ");
  await api.addRecent(qr);
  expect(api.note(uidOf(PERSON))).toBe("穿蓝外套的顾客");
  expect(api.recent().map((x) => x.uid)).toEqual([uidOf(PERSON)]);
  expect(device.records().filter((r) => r.header.by === STAFF)).toHaveLength(0);
  expect([...device.kept.keys()].some((k) => k.startsWith("desk/note\u0000"))).toBe(true);
  expect([...device.kept.keys()].some((k) => k.includes(uidOf(PERSON)))).toBe(false);
  device.tick(24 * 3_600_000);
  expect(api.recent()).toEqual([]);
});

test("a person's new code takes over their open sessions", async () => {
  const { device, api } = await deskAs(STAFF);
  await letIn(device, STAFF);
  const old = codeFor(PERSON, 1);
  const neu = codeFor(PERSON, 2);
  await api.addRecent(old);
  await api.start(old, { device: "scale" });
  expect(await api.reissue(neu)).toEqual({ ok: true, body: {} });
  const who = await api.who(neu);
  expect(who.ok && who.body.open.map((s) => s.device)).toEqual(["scale"]);
  const before = await api.who(old);
  expect(before.ok && before.body.open).toEqual([]);
});
