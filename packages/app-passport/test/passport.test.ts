import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimCode,
  newInviteSecret,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  seatInviteKey,
  seatKey,
  seatLinkKey,
  seatLock,
  shortInviteLink,
  unwrapOutcome,
} from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { type RecordClient, readCity } from "@pol/device";
import { profiles } from "@pol/profiles";
import {
  base64urlEncode,
  bodyCid,
  createGenesis,
  encode,
  type Header,
  INVITE_TYPE,
  newLoginCode,
  type PlcOperation,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  sha256,
  signRecord,
  submitOperation,
  toHex,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { CODE_MS, checkCode, PASSPORT_TYPE } from "../src/check.ts";
import * as passportPlugin from "../src/index.ts";
import { inBooklet, keptBooklet, waitsIn } from "../src/index.ts";
import { invitationLink } from "../src/invite.ts";
import type { Booklet, PassportModel, VisaPage } from "../src/model.ts";

let dir: string;
let host: App | undefined;
let device: App;
let city: string;
let origin: string;
let directory: string;

type Person = { did: string; signer: ReturnType<typeof secretKeySigner>; op: PlcOperation };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function granted<T>(types: readonly string[], fn: (store: RecordClient) => Promise<T>): Promise<T> {
  let out!: Promise<T>;
  await device.ctx.intercept("keys", { types }).use({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  return { did, signer, op };
}

function model(): PassportModel {
  const provided = device.ctx.get("model.passport");
  if (!provided) throw new Error("the passport provided no model");
  return provided;
}
const booklet = (): Booklet => model().sources.booklet.getSnapshot();
const visa = (): VisaPage | undefined => booklet().pages.find((p) => p.city === city);

const sign = (who: string, ok: boolean, also: readonly Header["prev"][number][] = []) =>
  granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: `r-${Date.now()}`,
      to: city,
      body: { who, kind: "resident", ok },
      prev: [...(latest ? [latest] : []), ...also],
    });
  });

async function coordinator(ada: Person): Promise<void> {
  device.ctx.get("keys")?.load(ada);
  await sign(ada.did, true);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.roles.get(ada.did)?.has("coordinator")).toBe(true), {
    timeout: 5000,
  });
}

async function invitation(by: Person): Promise<{ link: string; cid: string; secret: Uint8Array }> {
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await granted([INVITE_TYPE], (s) => s.write({ type: INVITE_TYPE, key: "inv-1", to: city, body: { hash: sha256(secret) } }));
  const [held] = await store().query({ to: city, type: INVITE_TYPE, by: by.did, key: "inv-1" });
  return { link: invitationLink(origin, { city, cid: String(held?.cid), secret: toHex(secret) }), cid: String(held?.cid), secret };
}

async function start(appoint: string[]): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-passport-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        {
          op: "config",
          id: "cities",
          config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual", appoint },
        },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      { op: "disabled", id: "host", disabled: true },
      { op: "disabled", id: "confirm", disabled: true },
      { op: "disabled", id: "app-push", disabled: true },
      { op: "disabled", id: "app-workshop", disabled: true },
      { op: "disabled", id: "app-services", disabled: true },
      { op: "disabled", id: "garden", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      { op: "config", id: "city", config: { city, label: "本城" } },
      { op: "config", id: "app-passport", config: { city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: { ...deviceModules, "@pol/app-passport": () => import("../src/index.ts") },
  });
}

afterEach(async () => {
  globalThis.sessionStorage?.clear();
  await device?.dispose();
  await host?.dispose();
  host = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
});

test("an invitation's link is held as 待领签证, signs nothing, asks the booklet to turn there once, and 入城 makes its holder a resident", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  const { link, cid, secret } = await invitation(ada);
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿达", bio: "", links: [] } }));

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  const before = (await store().query({ by: bob.did, type: ROLE_TYPE, all: true })).length;
  let told = 0;
  const off = model().sources.booklet.subscribe(() => told++);
  expect(await passport?.joinWith(link)).toEqual({ city, state: "held" });
  expect((await store().query({ by: bob.did, type: ROLE_TYPE, all: true })).length).toBe(before);
  await vi.waitFor(() => expect(visa()?.kind).toBe("held"));
  expect(booklet().holder.did).toBe(bob.did);
  expect(booklet().pages.map((p) => [p.city, p.kind, p.here])).toEqual([[city, "held", true]]);
  expect(booklet().now).toBe(0);
  expect(visa()?.inviter).toBe("阿达");
  expect(told).toBeGreaterThan(0);
  off();
  const wanted = model().sources.wanted.getSnapshot();
  expect(wanted).toMatchObject({ city });
  expect(model().sources.wanted.getSnapshot()).toBe(wanted);
  await model().turned((wanted?.n ?? 0) + 1);
  expect(model().sources.wanted.getSnapshot()).toBe(wanted);
  await model().turned(wanted?.n ?? 0);
  expect(model().sources.wanted.getSnapshot()).toBeNull();

  const admitted = Date.now();
  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  const [joined] = await store().query({ by: bob.did, type: ROLE_TYPE, all: true });
  expect(joined?.header.prev.map(String) ?? []).toContain(cid);
  expect(joined?.body?.code).toEqual(secret);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(bob.did)).toBe(true));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  expect(visa()?.coordinator).toBe(false);
  expect(visa()?.from).toBeGreaterThanOrEqual(admitted - 1000);
  expect(visa()?.until).toBeUndefined();
  expect(visa()?.error).toBe("");

  expect(await passport?.joinWith(link)).toEqual({ city, state: "resident" });
  expect(visa()?.kind).toBe("resident");

  expect(await passport?.joinWith("https://old.example/passport/join/0123456789abcdef#seed")).toMatchObject({
    error: expect.stringContaining("旧版"),
  });
  expect(await passport?.joinWith("hello")).toEqual({ error: "不是邀请码" });
  expect(await model().commands.take.run({ text: "hello" })).toMatchObject({ ok: false, error: { code: "invalid" } });
});

test("a reserved visa's link shows the name it keeps; 领取 claims it before the join and takes the name", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("alice"),
      to: city,
      body: { hash: sha256(secret), seat: seatLock(secret), until: Date.now() + 86_400_000 },
      confirmed: true,
    }),
  );
  const [seat] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: seatInviteKey("alice") });
  const cid = String(seat?.cid);

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  expect(await passport?.joinWith(invitationLink(origin, { city, cid, secret: toHex(secret) }))).toEqual({ city, state: "held" });
  await vi.waitFor(() => expect(visa()?.reserved).toBe("alice"));
  expect(passport?.heldInvite?.(city)?.reserved).toEqual({ name: "alice", card: "", key: cid, code: claimCode(secret) });

  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  expect(visa()?.error).toBe("");
  const [claim] = await store().query({ by: bob.did, to: city, type: SEAT_CLAIM_TYPE });
  const [joined] = await store().query({ by: bob.did, type: ROLE_TYPE, all: true });
  expect(claim?.header.key).toBe(cid);
  expect(claim?.body?.code).toEqual(claimCode(secret));
  expect(Number(claim?.header.at)).toBeLessThanOrEqual(Number(joined?.header.at));
  expect((await store().query({ by: bob.did, to: city, type: "garden/name" })).map((r) => r.header.key)).toEqual(["alice"]);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(bob.did)).toBe(true));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  expect(visa()?.reserved).toBeUndefined();
});

test("reserved visa syncs its prepared card name to held source, stays claimable for an existing resident, and propagates card name to holder", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);

  const regular = await invitation(ada);
  device.ctx.get("keys")?.load(bob);
  await unwrapOutcome(model().commands.take.run({ text: regular.link }));
  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  await granted(["garden/name"], (s) => s.write({ type: "garden/name", key: "bob", to: city, body: {}, confirmed: true }));

  device.ctx.get("keys")?.load(ada);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("ray"),
      to: city,
      body: { hash: sha256(secret), seat: seatLock(secret), until: Date.now() + 86_400_000 },
      confirmed: true,
    }),
  );
  const [seat] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: seatInviteKey("ray") });
  const cid = String(seat?.cid);
  await granted(["site/card"], (s) =>
    s.write({
      type: "site/card",
      key: seatKey(cid, "card"),
      to: city,
      body: { name: "Ray Ng", bio: "Builder", links: [] },
      confirmed: true,
    }),
  );

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  const link = invitationLink(origin, { city, cid, secret: toHex(secret) });
  expect(await passport?.joinWith(link)).toEqual({ city, state: "held" });
  await vi.waitFor(() =>
    expect(model().sources.held.getSnapshot()).toMatchObject({
      city,
      cityName: "本城",
      handle: "ray",
      cardName: "Ray Ng",
    }),
  );
  expect(passport?.heldInvite?.(city)?.reserved).toMatchObject({ name: "ray", card: "Ray Ng", key: cid });

  await unwrapOutcome(model().commands.claimInvite.run({ city, keepHandle: false }));
  expect(visa()?.error).toBe("");
  await vi.waitFor(() => expect(booklet().holder.name).toBe("Ray Ng"));
  expect(visa()?.handle).toBe("ray");
  expect(model().sources.held.getSnapshot()).toBeNull();
});

test("a guest joining via a second coordinator's seat-link claims the original reserved visa and card name", async () => {
  const ada = await person();
  const cal = await person();
  const bob = await person();
  await start([ada.did, cal.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, cal.did, cal.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  await coordinator(cal);

  device.ctx.get("keys")?.load(ada);
  const firstSecret = crypto.getRandomValues(new Uint8Array(32));
  const until = Date.now() + 86_400_000;
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("lye"),
      to: city,
      body: { hash: sha256(firstSecret), seat: seatLock(firstSecret), until },
      confirmed: true,
    }),
  );
  const [seat] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: seatInviteKey("lye") });
  const seatCid = String(seat?.cid);
  await granted(["site/card"], (s) =>
    s.write({
      type: "site/card",
      key: seatKey(seatCid, "card"),
      to: city,
      body: { name: "Dr. Kimberley Lye", bio: "", links: [] },
      confirmed: true,
    }),
  );

  device.ctx.get("keys")?.load(cal);
  const secondSecret = crypto.getRandomValues(new Uint8Array(32));
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatLinkKey(seatCid),
      to: city,
      body: { hash: sha256(secondSecret), seat: seatLock(secondSecret), for: seatCid, until },
      confirmed: true,
    }),
  );
  const [linkRec] = await store().query({ to: city, type: INVITE_TYPE, by: cal.did, key: seatLinkKey(seatCid) });
  const linkCid = String(linkRec?.cid);

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  expect(await passport?.joinWith(invitationLink(origin, { city, cid: linkCid, secret: toHex(secondSecret) }))).toEqual({
    city,
    state: "held",
  });
  await vi.waitFor(() => expect(visa()?.reserved).toBe("lye"));
  expect(passport?.heldInvite?.(city)?.reserved).toEqual({
    name: "lye",
    card: "Dr. Kimberley Lye",
    key: seatCid,
    code: claimCode(secondSecret),
  });

  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  expect(visa()?.error).toBe("");
  const [claim] = await store().query({ by: bob.did, to: city, type: SEAT_CLAIM_TYPE });
  expect(claim?.header.key).toBe(seatCid);
  expect(claim?.body?.code).toEqual(claimCode(secondSecret));
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(bob.did)).toBe(true));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
});

test("a visa a coordinator assigned to a resident with a handle asks them to switch or keep theirs; keeping lets the reserved name go", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  const { link } = await invitation(ada);
  device.ctx.get("keys")?.load(bob);
  await unwrapOutcome(model().commands.take.run({ text: link }));
  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  await granted(["garden/name"], (s) => s.write({ type: "garden/name", key: "bob", to: city, body: {}, confirmed: true }));

  device.ctx.get("keys")?.load(ada);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("alice"),
      to: city,
      body: { hash: sha256(secret), seat: seatLock(secret), until: Date.now() + 86_400_000 },
      confirmed: true,
    }),
  );
  const [seat] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: seatInviteKey("alice") });
  const cid = String(seat?.cid);
  await granted([SEAT_ASSIGN_TYPE], (s) =>
    s.write({ type: SEAT_ASSIGN_TYPE, key: cid, to: city, body: { did: bob.did }, confirmed: true }),
  );

  device.ctx.get("keys")?.load(bob);
  await vi.waitFor(() => expect(visa()).toMatchObject({ kind: "resident", handle: "bob", assigned: "alice" }), { timeout: 5000 });
  await unwrapOutcome(model().commands.acceptReserved.run({ city, keepHandle: true }));
  expect(visa()?.error).toBe("");
  const [released] = await store().query({ by: bob.did, to: city, type: SEAT_RELEASE_TYPE });
  expect(released?.header.key).toBe(cid);
  await vi.waitFor(() => expect(visa()?.assigned).toBeUndefined());
  expect(visa()?.handle).toBe("bob");
});

test("a resident who leaves keeps the city's page in the past, with both days, and the ribbon lies after it", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  const { link } = await invitation(ada);
  device.ctx.get("keys")?.load(bob);
  expect(await unwrapOutcome(model().commands.take.run({ text: link }))).toEqual({ kind: "city", city });
  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  const lived = visa();

  await device.ctx.get("passport")?.leave(city);
  await vi.waitFor(() => expect(visa()?.kind).toBe("past"));
  expect(visa()?.from).toBe(lived?.from);
  expect(visa()?.until).toBeGreaterThanOrEqual(lived?.from ?? 0);
  expect(booklet().now).toBe(1);
});

test("a city that closes (zumind 0184): a resident's page goes into the past, to the day it closed; a visitor has none, and signs nothing", async () => {
  const ada = await person();
  const bob = await person();
  const cy = await person();
  await start([ada.did]);
  for (const one of [ada, bob, cy]) await submitOperation(directory, one.did, one.op);
  await coordinator(ada);
  const { link } = await invitation(ada);
  device.ctx.get("keys")?.load(bob);
  await unwrapOutcome(model().commands.take.run({ text: link }));
  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  const lived = visa();

  device.ctx.get("keys")?.load(ada);
  await granted(["pol/card"], (s) => s.write({ type: "pol/card", key: "close", to: city, body: { name: "测试城", closed: true } }));
  const cities = host?.ctx.get("cities");
  await vi.waitFor(() => expect(cities?.closedAt()).toBeTypeOf("number"));
  const closed = cities?.closedAt() as number;

  device.ctx.get("keys")?.load(bob);
  await vi.waitFor(
    async () => {
      await device.ctx.get("sync")?.now({ by: city, to: city, type: "pol/city" });
      expect(visa()).toMatchObject({ kind: "past", closed, from: lived?.from, until: closed, coordinator: false });
    },
    { timeout: 10_000, interval: 200 },
  );
  expect(booklet().now).toBe(1);
  await expect(device.ctx.get("passport")?.leave(city)).rejects.toMatchObject({ word: "closed" });

  device.ctx.get("keys")?.load(cy);
  await vi.waitFor(() => expect(visa()).toBeUndefined());
  await expect(device.ctx.get("passport")?.ask()).rejects.toMatchObject({ word: "closed" });
  expect((await readCity(store(), city)).chain.some((r) => r.header.by === cy.did)).toBe(false);
});

test("the holder is named 持照人 until the person has a name card, then by its name", async () => {
  const ada = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  device.ctx.get("keys")?.load(ada);
  await vi.waitFor(() => expect(booklet().holder.did).toBe(ada.did));
  expect(booklet().holder.name).toBe("");
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿达", bio: "", links: [] } }));
  await vi.waitFor(() => expect(booklet().holder.name).toBe("阿达"), { timeout: 15_000, interval: 200 });
});

test("with no identity an invitation waits on its page, and the booklet is a guest's", async () => {
  const ada = await person();
  await start([ada.did]);
  const passport = device.ctx.get("passport");
  const code = `${bodyCid({ hash: new Uint8Array(32) })}.${"cd".repeat(32)}`;
  expect(await passport?.joinWith(`/join/${encodeURIComponent(city)}#${code}`)).toMatchObject({ city, state: "guest" });
  await vi.waitFor(() => expect(visa()?.kind).toBe("held"));
  expect(booklet().holder).toEqual({ did: undefined, name: "" });
  expect(booklet().pages).toHaveLength(1);
  expect(await model().commands.code.run({})).toMatchObject({ ok: false, error: { code: "forbidden" } });
});

test("with no identity, 入城 and 申请加入 go to the store, which asks for one and refuses: the page is told, and nothing is signed", async () => {
  const ada = await person();
  await start([ada.did]);
  const asked: string[] = [];
  device.ctx.on("store/no-identity", async (type) => void asked.push(type));
  const roles = async (): Promise<number> => (await store().query({ to: city, type: ROLE_TYPE, all: true })).length;
  const before = await roles();
  const code = `${bodyCid({ hash: new Uint8Array(32) })}.${"cd".repeat(32)}`;
  await device.ctx.get("passport")?.joinWith(`/join/${encodeURIComponent(city)}#${code}`);
  await vi.waitFor(() => expect(visa()?.kind).toBe("held"));
  await model().commands.claimInvite.run({ city });
  expect(asked).toEqual([ROLE_TYPE]);
  expect(visa()).toMatchObject({ kind: "held", busy: false, error: "No identity is unlocked on this device." });
  await model().commands.ask.run({ city, invitation: "" });
  expect(asked).toEqual([ROLE_TYPE, ROLE_TYPE]);
  await expect(device.ctx.get("passport")?.ask()).rejects.toMatchObject({ name: "RecordError", word: "auth" });
  expect(asked).toEqual([ROLE_TYPE, ROLE_TYPE, ROLE_TYPE]);
  expect(await roles()).toBe(before);
});

test("anyone checks a code by pol's rules: the signature, the time, and the city's chain as this device reads it; a scanned code opens 相遇", async () => {
  const ada = await person();
  const mal = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, mal.did, mal.op);
  await coordinator(ada);

  const visaCode = async (signer: Person["signer"], at: number, shows = city): Promise<string> => {
    const body = { city: shows };
    const h = await signRecord({ by: ada.did, type: PASSPORT_TYPE, key: crypto.randomUUID(), at, body: bodyCid(body) }, signer);
    return base64urlEncode(encode({ h, b: body }));
  };
  const w = { verify: (h: Header) => store().verify(h), readCity: (did: string) => readCity(store(), did), now: Date.now() };
  expect(await checkCode(await visaCode(ada.signer, w.now), w)).toMatchObject({
    ok: true,
    who: ada.did,
    city: { city, standing: "coordinator" },
  });
  const elsewhere = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
  expect(await checkCode(await visaCode(ada.signer, w.now, elsewhere), w)).toMatchObject({ ok: true, city: { standing: "unknown" } });
  expect(await checkCode(await visaCode(ada.signer, w.now - CODE_MS - 1), w)).toEqual({ ok: false, why: "old" });
  expect(await checkCode(await visaCode(ada.signer, w.now + 120_000), w)).toEqual({ ok: false, why: "future" });
  expect(await checkCode(await visaCode(mal.signer, w.now), w)).toEqual({ ok: false, why: "sig" });
  expect(await checkCode("hello", w)).toEqual({ ok: false, why: "read" });

  expect(await unwrapOutcome(model().commands.take.run({ text: await visaCode(ada.signer, Date.now()) }))).toMatchObject({
    kind: "met",
    met: { who: ada.did, city, cityName: "本城", standing: "coordinator" },
  });
  expect(await checkCode((await unwrapOutcome(model().commands.code.run({ city }))).code, { ...w, now: Date.now() })).toMatchObject({
    ok: true,
    who: ada.did,
  });
  expect(await model().commands.take.run({ text: "os:ticket:abc" })).toMatchObject({
    ok: false,
    error: { code: "invalid", messageKey: "此码应由发起人扫描" },
  });
});

test("申请加入 signs one join however often it is pressed; the visa says 待准入 until a coordinator admits it", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  await granted(["pol/card"], (s) =>
    s.write({ type: "pol/card", key: "about", to: city, body: { name: "测试城", about: "一座测试城，欢迎来访" } }),
  );

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  expect(await passport?.standing()).toBe("visitor");
  await vi.waitFor(() => expect(visa()).toMatchObject({ kind: "visit", about: "一座测试城，欢迎来访" }), {
    timeout: 15_000,
    interval: 300,
  });

  await model().commands.ask.run({ city, invitation: "hello" });
  expect(visa()?.error).toBe("不是邀请码");
  await Promise.all([model().commands.ask.run({ city, invitation: "" }), model().commands.ask.run({ city, invitation: "" })]);
  const joins = async () =>
    (await store().query({ by: bob.did, to: city, type: ROLE_TYPE, all: true })).filter((r) => r.body?.who === bob.did);
  expect(await joins()).toHaveLength(1);
  await vi.waitFor(() => expect(visa()?.kind).toBe("waiting"));
  expect(visa()?.error).toBe("");
  expect(await passport?.ask()).toBe("waiting");
  expect(await passport?.standing()).toBe("waiting");
  expect(await joins()).toHaveLength(1);

  const [asked] = await joins();
  if (!asked) throw new Error("no join");
  device.ctx.get("keys")?.load(ada);
  await sign(bob.did, true, [asked.cid]);
  device.ctx.get("keys")?.load(bob);
  await vi.waitFor(async () => expect(await passport?.standing()).toBe("resident"), { timeout: 5000 });
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"), { timeout: 8000, interval: 300 });
}, 40_000);

test("with the city's host gone the booklet still holds what this device read, an invitation is still taken and a code signed; a join says why it cannot be signed", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  const { link } = await invitation(ada);
  await vi.waitFor(() => expect(visa()).toMatchObject({ kind: "resident", coordinator: true }));
  await host?.dispose();
  host = undefined;

  device.ctx.get("keys")?.load(ada);
  await vi.waitFor(() => expect(booklet().holder.did).toBe(ada.did));
  expect(visa()).toMatchObject({ kind: "resident", coordinator: true });
  expect((await unwrapOutcome(model().commands.code.run({ city }))).code).not.toBe("");
  device.ctx.get("keys")?.load(bob);
  expect(await unwrapOutcome(model().commands.take.run({ text: link }))).toEqual({ kind: "city", city });
  expect(model().sources.wanted.getSnapshot()).toMatchObject({ city });
  await vi.waitFor(() => expect(visa()?.kind).toBe("held"));
  await model().commands.claimInvite.run({ city });
  expect(visa()).toMatchObject({ kind: "held", busy: false });
  expect(visa()?.error).not.toBe("");
}, 20_000);

test("a join waits while it is the person's latest word on the chain and they are not a resident", () => {
  const record = (by: string, who: string, ok: boolean) => ({ header: { by }, body: { who, kind: "resident", ok } });
  const town = (residents: string[], chain: ReturnType<typeof record>[]) =>
    ({ state: { residents: new Set(residents) }, chain }) as unknown as Parameters<typeof waitsIn>[0];
  expect(waitsIn(town([], []), "did:zu:b")).toBe(false);
  expect(waitsIn(town([], [record("did:zu:b", "did:zu:b", true)]), "did:zu:b")).toBe(true);
  expect(waitsIn(town(["did:zu:b"], [record("did:zu:b", "did:zu:b", true)]), "did:zu:b")).toBe(false);
  expect(waitsIn(town([], [record("did:zu:b", "did:zu:b", true), record("did:zu:b", "did:zu:b", false)]), "did:zu:b")).toBe(false);
  expect(waitsIn(town([], [record("did:zu:c", "did:zu:b", true)]), "did:zu:b")).toBe(false);
});

const page = (city: string, kind: VisaPage["kind"], over: Partial<VisaPage> = {}): VisaPage => ({
  city,
  name: city,
  about: "",
  hue: 0,
  kind,
  coordinator: false,
  here: false,
  handle: "",
  from: undefined,
  until: undefined,
  inviter: "",
  busy: false,
  error: "",
  offline: false,
  ...over,
});

test("the booklet's pages: the cities left (or closed while the person lived there) first, the one left longest ago first; then where the person lives, the city this page is in before the others", () => {
  const given = [
    page("visited", "visit"),
    page("lives-a", "resident"),
    page("left-late", "past", { until: 200 }),
    page("held", "held"),
    page("lives-here", "resident", { here: true }),
    page("left-early", "past", { until: 100 }),
    page("lives-b", "resident"),
    page("waits", "waiting"),
    page("closed-between", "past", { until: 150, closed: 150 }),
  ];
  expect(inBooklet(given).map((p) => p.city)).toEqual([
    "left-early",
    "closed-between",
    "left-late",
    "lives-here",
    "lives-a",
    "lives-b",
    "held",
    "waits",
    "visited",
  ]);
  expect(inBooklet([page("visited", "visit", { here: true }), page("lives", "resident")]).map((p) => p.city)).toEqual(["lives", "visited"]);
});

test("a booklet read again keeps what did not change: the same booklet when nothing did, else each page and the holder that read the same", () => {
  const was: Booklet = { holder: { did: "did:zu:a", name: "阿达" }, pages: [page("a", "resident"), page("b", "held")], now: 0 };
  const copy = (b: Booklet): Booklet => JSON.parse(JSON.stringify(b)) as Booklet;
  expect(keptBooklet(was, copy(was))).toBe(was);
  const next = keptBooklet(was, { ...copy(was), pages: [page("a", "resident"), page("b", "held", { busy: true })] });
  expect(next).not.toBe(was);
  expect(next.holder).toBe(was.holder);
  expect(next.pages[0]).toBe(was.pages[0]);
  expect(next.pages[1]).not.toBe(was.pages[1]);
});

test("a held invitation survives a page reload via sessionStorage and claimHeld admits at once; manual ask writes optional note without polling delay", async () => {
  const mem = new Map<string, string>();
  const fakeSession = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => void mem.set(k, v),
    removeItem: (k: string) => void mem.delete(k),
    clear: () => void mem.clear(),
    key: (i: number) => [...mem.keys()][i] ?? null,
    get length() {
      return mem.size;
    },
  };
  vi.stubGlobal("sessionStorage", fakeSession);
  try {
    const ada = await person();
    const bob = await person();
    const cal = await person();
    await start([ada.did]);
    await submitOperation(directory, ada.did, ada.op);
    await submitOperation(directory, bob.did, bob.op);
    await submitOperation(directory, cal.did, cal.op);
    await coordinator(ada);
    const { link } = await invitation(ada);

    await device.dispose();
    const rebootLayer: Layer = {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "disabled", id: "host", disabled: true },
        { op: "disabled", id: "confirm", disabled: true },
        { op: "disabled", id: "app-push", disabled: true },
        { op: "disabled", id: "app-workshop", disabled: true },
        { op: "disabled", id: "app-services", disabled: true },
        { op: "disabled", id: "garden", disabled: true },
        { op: "config", id: "link", config: { origin } },
        { op: "config", id: "store", config: { directory, dev: true } },
        { op: "config", id: "city", config: { city, label: "本城" } },
        { op: "config", id: "app-passport", config: { city, label: "本城" } },
      ],
    };
    device = await boot(profiles.device, [rebootLayer], {
      modules: { ...deviceModules, "@pol/app-passport": () => import("../src/index.ts") },
    });
    expect(await device.ctx.get("passport")?.joinWith(link)).toEqual({ city, state: "guest" });
    await device.dispose();

    device = await boot(profiles.device, [rebootLayer], {
      modules: { ...deviceModules, "@pol/app-passport": () => import("../src/index.ts") },
    });
    device.ctx.get("keys")?.load(bob);
    const passport = device.ctx.get("passport");
    expect(passport?.heldInvite?.(city)?.city).toBe(city);
    expect(await passport?.claimHeld?.(city)).toBe("resident");
    expect(passport?.heldInvite?.(city)).toBeUndefined();
    expect(mem.size).toBe(0);

    device.ctx.get("keys")?.load(cal);
    expect(await passport?.admission?.(city)).toBe("manual");
    const t0 = Date.now();
    expect(await passport?.ask("你好，我是阿卡")).toBe("waiting");
    expect(Date.now() - t0).toBeLessThan(2000);
    const [joinRec] = await store().query({ by: cal.did, to: city, type: ROLE_TYPE, all: true });
    expect(joinRec?.body?.note).toBe("你好，我是阿卡");

    const login = await newLoginCode(origin);
    expect(await unwrapOutcome(model().commands.take.run({ text: login.url }))).toEqual({ kind: "login", code: login.url });
    const parsed = new URL(login.url);
    const redirected = `${origin}/link?room=${parsed.pathname.split("/").pop() ?? ""}${parsed.hash}`;
    expect(await unwrapOutcome(model().commands.take.run({ text: redirected }))).toEqual({ kind: "login", code: login.url });
  } finally {
    vi.unstubAllGlobals();
  }
}, 25_000);

test("app-passport stays dormant on boot without calling store.want or registering passportBookletUnit until booklet is accessed", async () => {
  const root = new Context();
  const wantCalls: unknown[] = [];
  let registered = 0;
  try {
    root.provide("keys");
    root.set("keys", { did: () => "did:zu:ada" });
    root.provide("store");
    root.set("store", {
      want: async (q: unknown) => {
        wantCalls.push(q);
      },
      query: async () => [],
      localQuery: async () => [],
    });
    root.provide("projections");
    root.set("projections", {
      register: (unit: { init(): unknown; view(s: unknown): unknown }) => {
        registered += 1;
        const snap = unit.view(unit.init());
        return {
          getSnapshot: () => snap,
          subscribe: () => () => {},
          status: { getSnapshot: () => ({ ready: true }), subscribe: () => () => {} },
          settled: async () => {},
        };
      },
    });

    await root.use(passportPlugin, { city: "did:zu:city1", label: "本城", heldKey: "" });
    await Promise.resolve();

    expect(registered).toBe(0);
    expect(wantCalls).toEqual([]);
    expect(root.get("passport")?.heldInvite?.("did:zu:city1")).toBeUndefined();
    expect(await root.get("passport")?.admission?.("did:zu:city1")).toBe("manual");
    root.emit("keys/loaded", "did:zu:ada");
    root.emit("link/state", "up", "down", "https://example.test");
    await Promise.resolve();
    expect(registered).toBe(0);
    expect(wantCalls).toEqual([]);

    root.get("model.passport")?.sources.booklet.getSnapshot();
    expect(registered).toBe(1);
    expect(wantCalls.length).toBeGreaterThan(0);
  } finally {
    await root.fiber.dispose();
  }
});

test("passport.ask skips signing a second city/role record when a pending join for this city is already queued in local store", async () => {
  const root = new Context();
  let writes = 0;
  try {
    root.provide("keys");
    root.set("keys", { did: () => "did:zu:ada" });
    root.provide("store");
    root.set("store", {
      want: async () => {},
      query: async () => [],
      localQuery: async () => [],
      pending: () => [
        {
          id: "bafyreipending",
          header: { by: "did:zu:ada", to: "did:zu:city1", type: ROLE_TYPE, key: "join-1", at: 1, prev: [], body: null },
        },
      ],
      write: async () => {
        writes += 1;
      },
      remove: async () => {},
      verify: async () => true,
    });

    await root.use(passportPlugin, { city: "did:zu:city1", label: "本城", heldKey: "" });
    expect(await root.get("passport")?.ask("hello")).toBe("waiting");
    expect(writes).toBe(0);
  } finally {
    await root.fiber.dispose();
  }
});

test("short CID-less /@handle#<22-char> and /join#<22-char> links resolve their invite CID via sha256(secret) over sync and claim @handle", async () => {
  const ada = await person();
  const bob = await person();
  const cal = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await submitOperation(directory, cal.did, cal.op);
  await coordinator(ada);

  const seatSecret = newInviteSecret((n) => crypto.getRandomValues(new Uint8Array(n)));
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("ray"),
      to: city,
      body: { hash: sha256(seatSecret), seat: seatLock(seatSecret), until: Date.now() + 86_400_000 },
      confirmed: true,
    }),
  );
  const [seat] = await store().query({ to: city, type: INVITE_TYPE, by: ada.did, key: seatInviteKey("ray") });
  const seatCid = String(seat?.cid);
  await granted(["site/card"], (s) =>
    s.write({
      type: "site/card",
      key: seatKey(seatCid, "card"),
      to: city,
      body: { name: "Ray Ng, MD", bio: "Physician", links: [] },
      confirmed: true,
    }),
  );

  const generalSecret = newInviteSecret((n) => crypto.getRandomValues(new Uint8Array(n)));
  await granted([INVITE_TYPE], (s) => s.write({ type: INVITE_TYPE, key: "inv-short", to: city, body: { hash: sha256(generalSecret) } }));

  const shortReserved = shortInviteLink(origin, toHex(seatSecret), { reservedHandle: "ray" });
  expect(shortReserved).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/@ray#[A-Za-z0-9_-]{22}$/);

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  expect(await passport?.joinWith(shortReserved)).toEqual({ city, state: "held" });
  await vi.waitFor(() => expect(passport?.heldInvite?.(city)?.reserved).toMatchObject({ name: "ray", card: "Ray Ng, MD", key: seatCid }));

  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  expect(visa()?.error).toBe("");
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  expect(visa()?.handle).toBe("ray");

  const shortGeneral = shortInviteLink(origin, toHex(generalSecret));
  expect(shortGeneral).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/join#[A-Za-z0-9_-]{22}$/);
  device.ctx.get("keys")?.load(cal);
  expect(await passport?.joinWith(shortGeneral)).toEqual({ city, state: "held" });
  await unwrapOutcome(model().commands.claimInvite.run({ city }));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
});
