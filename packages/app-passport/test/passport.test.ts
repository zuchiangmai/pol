// 护照 end to end, through its model: a host from the dev profile operating a
// city whose coordinators admit (its first coordinator appointed by the
// operator), and a device from the shipped profile with the passport, which
// provides `model.passport`. A coordinator opens an invitation; another
// person takes its link through `ctx.passport.joinWith`, which signs nothing,
// holds it on the city's page as 待领签证 and asks the booklet to turn there;
// 入城 signs the join that carries it, and the city admits them. A visitor's
// 申请加入 signs one join, and the visa says 待准入 until a coordinator admits
// it. With the host gone the booklet still reads what this device holds.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import { type RecordClient, readCity } from "@pol/device";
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
  await device.ctx.intercept("keys", { types }).plugin({
    name: "tester",
    inject: ["store"],
    apply(ctx: Context) {
      out = fn(ctx.store);
    },
  });
  return out;
}

const store = (): RecordClient => device.ctx.get("store") as RecordClient;

/** A person whose DID exists before the host starts, so the operator can appoint them. */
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
/** The page of the city the device is in. */
const visa = (): VisaPage | undefined => booklet().pages.find((p) => p.city === city);

/** Signs a resident record as whoever is on the device now: a join (ok) or leaving (not ok), after the chain's latest. */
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

/** Ada joins, and the operator's appointment admits her and makes her coordinator. */
async function coordinator(ada: Person): Promise<void> {
  device.ctx.get("keys")?.load(ada);
  await sign(ada.did, true);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.roles.get(ada.did)?.has("coordinator")).toBe(true), {
    timeout: 5000,
  });
}

/** An invitation opened as the embassy opens one: the hash of a secret, and the link with the code `<cid>.<hex>`. */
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
  // Her card in the city names her.
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "阿达", bio: "", links: [] } }));

  // Bob, on this device, opens the link: the shell hands it to the passport.
  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  const before = (await store().query({ by: bob.did, type: ROLE_TYPE, all: true })).length;
  let told = 0;
  const off = model().sources.booklet.subscribe(() => told++);
  expect(await passport?.joinWith(link)).toEqual({ city, state: "held" });
  expect((await store().query({ by: bob.did, type: ROLE_TYPE, all: true })).length).toBe(before);
  // One page, held; whoever invited is named by their card, and no DID is said.
  await vi.waitFor(() => expect(visa()?.kind).toBe("held"));
  expect(booklet().holder.did).toBe(bob.did);
  expect(booklet().pages.map((p) => [p.city, p.kind, p.here])).toEqual([[city, "held", true]]);
  expect(booklet().now).toBe(0);
  expect(visa()?.inviter).toBe("阿达");
  expect(told).toBeGreaterThan(0);
  off();
  // The booklet is asked to turn to the city's page until it says it did: reading the ask does not answer it.
  const wanted = model().sources.wanted.getSnapshot();
  expect(wanted).toMatchObject({ city });
  expect(model().sources.wanted.getSnapshot()).toBe(wanted);
  await model().turned((wanted?.n ?? 0) + 1);
  expect(model().sources.wanted.getSnapshot()).toBe(wanted);
  await model().turned(wanted?.n ?? 0);
  expect(model().sources.wanted.getSnapshot()).toBeNull();

  // 入城 signs the join carrying the invitation; the city admits him by it, from the day it did, with no day of leaving.
  const admitted = Date.now();
  await model().claim(city);
  const [joined] = await store().query({ by: bob.did, type: ROLE_TYPE, all: true });
  expect(joined?.header.prev.map(String) ?? []).toContain(cid);
  expect(joined?.body?.code).toEqual(secret);
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(bob.did)).toBe(true));
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  expect(visa()?.coordinator).toBe(false);
  expect(visa()?.from).toBeGreaterThanOrEqual(admitted - 1000);
  expect(visa()?.until).toBeUndefined();
  expect(visa()?.error).toBe("");

  // Opened again by a resident, the link holds nothing.
  expect(await passport?.joinWith(link)).toEqual({ city, state: "resident" });
  expect(visa()?.kind).toBe("resident");

  // A V0.2 link and text that is no invitation are refused with a reason, and nothing is held.
  expect(await passport?.joinWith("https://old.example/passport/join/0123456789abcdef#seed")).toMatchObject({
    error: expect.stringContaining("旧版"),
  });
  expect(await passport?.joinWith("hello")).toEqual({ error: "不是邀请码" });
  expect(await model().take("hello")).toMatchObject({ kind: "no" });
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
  expect(await model().take(link)).toEqual({ kind: "city", city });
  await model().claim(city);
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  const lived = visa();

  // He leaves with a record of his own: the store tells the model, which reads again.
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
  await model().take(link);
  await model().claim(city);
  await vi.waitFor(() => expect(visa()?.kind).toBe("resident"));
  const lived = visa();

  // Ada closes the city from 大使馆: a pol/card to it, which the city's host signs into its card (a card has a name).
  device.ctx.get("keys")?.load(ada);
  await granted(["pol/card"], (s) => s.write({ type: "pol/card", key: "close", to: city, body: { name: "测试城", closed: true } }));
  const cities = host?.ctx.get("cities");
  await vi.waitFor(() => expect(cities?.closedAt()).toBeTypeOf("number"));
  const closed = cities?.closedAt() as number;

  // Bob lived there: his page is in the past, from the day he came to the day it closed; the ribbon lies after it.
  device.ctx.get("keys")?.load(bob);
  await vi.waitFor(
    async () => {
      await device.ctx.get("sync")?.now({ by: city, to: city, type: "pol/city" });
      expect(visa()).toMatchObject({ kind: "past", closed, from: lived?.from, until: closed, coordinator: false });
    },
    { timeout: 10_000, interval: 200 },
  );
  expect(booklet().now).toBe(1);
  // Nor can he leave it: nothing is signed to a closed city.
  await expect(device.ctx.get("passport")?.leave(city)).rejects.toMatchObject({ word: "closed" });

  // Cy only visits: there is no page for the city, and 申请加入 is refused where it is decided.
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
  // Signing a code needs an identity.
  await expect(model().code(undefined)).rejects.toThrow("没有身份");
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
  // The passport does not turn them away itself: the store asks for an identity, then refuses, and the page says so.
  await model().claim(city);
  expect(asked).toEqual([ROLE_TYPE]);
  expect(visa()).toMatchObject({ kind: "held", busy: false, error: "这台设备上还没有打开身份。" });
  await model().ask(city, "");
  expect(asked).toEqual([ROLE_TYPE, ROLE_TYPE]);
  // The city's sheet asks through the passport, and is given the store's refusal.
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
  // A city this device's host does not hold: residence is unchecked, not denied.
  const elsewhere = "did:zu:eeeeeeeeeeeeeeeeeeeeeeee";
  expect(await checkCode(await visaCode(ada.signer, w.now, elsewhere), w)).toMatchObject({ ok: true, city: { standing: "unknown" } });
  // Old, from the future, signed by another key in her name, or not a code.
  expect(await checkCode(await visaCode(ada.signer, w.now - CODE_MS - 1), w)).toEqual({ ok: false, why: "old" });
  expect(await checkCode(await visaCode(ada.signer, w.now + 120_000), w)).toEqual({ ok: false, why: "future" });
  expect(await checkCode(await visaCode(mal.signer, w.now), w)).toEqual({ ok: false, why: "sig" });
  expect(await checkCode("hello", w)).toEqual({ ok: false, why: "read" });

  // Scanned, her code is a person met: who, as a coordinator of the city it shows, called by the page's word for it.
  expect(await model().take(await visaCode(ada.signer, Date.now()))).toMatchObject({
    kind: "met",
    met: { who: ada.did, city, cityName: "本城", standing: "coordinator" },
  });
  // The code the model signs for her is one anyone can check; a ticket is not for the passport.
  expect(await checkCode(await model().code(city), { ...w, now: Date.now() })).toMatchObject({ ok: true, who: ada.did });
  expect(await model().take("os:ticket:abc")).toEqual({ kind: "no", why: "此码应由发起人扫描" });
});

test("申请加入 signs one join however often it is pressed; the visa says 待准入 until a coordinator admits it", async () => {
  const ada = await person();
  const bob = await person();
  await start([ada.did]);
  await submitOperation(directory, ada.did, ada.op);
  await submitOperation(directory, bob.did, bob.op);
  await coordinator(ada);
  // She names the city and says on its card what it is; the city signs its card again with them.
  await granted(["pol/card"], (s) =>
    s.write({ type: "pol/card", key: "about", to: city, body: { name: "测试城", about: "一座测试城，欢迎来访" } }),
  );

  device.ctx.get("keys")?.load(bob);
  const passport = device.ctx.get("passport");
  expect(await passport?.standing()).toBe("visitor");
  // The visitor's visa introduces the city by what its card says.
  await vi.waitFor(() => expect(visa()).toMatchObject({ kind: "visit", about: "一座测试城，欢迎来访" }), {
    timeout: 15_000,
    interval: 300,
  });

  // Pressed twice before the first is done: one join. An invitation typed that is not one is said on the page.
  await model().ask(city, "hello");
  expect(visa()?.error).toBe("不是邀请码");
  await Promise.all([model().ask(city, ""), model().ask(city, "")]);
  const joins = async () =>
    (await store().query({ by: bob.did, to: city, type: ROLE_TYPE, all: true })).filter((r) => r.body?.who === bob.did);
  expect(await joins()).toHaveLength(1);
  // The visa says it waits for a coordinator.
  await vi.waitFor(() => expect(visa()?.kind).toBe("waiting"));
  expect(visa()?.error).toBe("");
  // The city's sheet asks through the passport: while the join waits nothing more is signed.
  expect(await passport?.ask()).toBe("waiting");
  expect(await passport?.standing()).toBe("waiting");
  expect(await joins()).toHaveLength(1);

  // Ada admits the join; Bob is a resident, and his visa is a visa.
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

  // Records change behind it (the person is told again): it reads this device again, and what it read stays.
  device.ctx.get("keys")?.load(ada);
  await vi.waitFor(() => expect(booklet().holder.did).toBe(ada.did));
  expect(visa()).toMatchObject({ kind: "resident", coordinator: true });
  // A code is signed on this device.
  expect(await model().code(city)).not.toBe("");
  // Another person takes the invitation with no way to the city: it is held, and the booklet is asked to turn there.
  device.ctx.get("keys")?.load(bob);
  expect(await model().take(link)).toEqual({ kind: "city", city });
  expect(model().sources.wanted.getSnapshot()).toMatchObject({ city });
  await vi.waitFor(() => expect(visa()?.kind).toBe("held"));
  // A join needs the city's word: it is not signed, and the page says why.
  await model().claim(city);
  expect(visa()).toMatchObject({ kind: "held", busy: false });
  expect(visa()?.error).not.toBe("");
}, 20_000);

test("a join waits while it is the person's latest word on the chain and they are not a resident", () => {
  const record = (by: string, who: string, ok: boolean) => ({ header: { by }, body: { who, kind: "resident", ok } });
  const town = (residents: string[], chain: ReturnType<typeof record>[]) =>
    ({ state: { residents: new Set(residents) }, chain }) as unknown as Parameters<typeof waitsIn>[0];
  expect(waitsIn(town([], []), "did:zu:b")).toBe(false);
  expect(waitsIn(town([], [record("did:zu:b", "did:zu:b", true)]), "did:zu:b")).toBe(true);
  // Admitted: a resident.
  expect(waitsIn(town(["did:zu:b"], [record("did:zu:b", "did:zu:b", true)]), "did:zu:b")).toBe(false);
  // Asked, then took it back.
  expect(waitsIn(town([], [record("did:zu:b", "did:zu:b", true), record("did:zu:b", "did:zu:b", false)]), "did:zu:b")).toBe(false);
  // Someone else's records about them are not their asking.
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
  // Being in a city moves its page only among those of its kind: a city visited stays after where the person lives.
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

    // Guest device (with no identity loaded) takes the invitation, then reloads (new device boot).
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

    // Cal has no invitation in a manual city: ask("自我介绍") returns "waiting" rapidly and stores the note.
    device.ctx.get("keys")?.load(cal);
    expect(await passport?.admission?.(city)).toBe("manual");
    const t0 = Date.now();
    expect(await passport?.ask("你好，我是阿卡")).toBe("waiting");
    expect(Date.now() - t0).toBeLessThan(2000);
    const [joinRec] = await store().query({ by: cal.did, to: city, type: ROLE_TYPE, all: true });
    expect(joinRec?.body?.note).toBe("你好，我是阿卡");

    // Scanning a device-login QR code (or its redirected /link?room=… URL) in Passport resolves as a login handoff.
    const login = await newLoginCode(origin);
    expect(await model().take(login.url)).toEqual({ kind: "login", code: login.url });
    const parsed = new URL(login.url);
    const redirected = `${origin}/link?room=${parsed.pathname.split("/").pop() ?? ""}${parsed.hash}`;
    expect(await model().take(redirected)).toEqual({ kind: "login", code: login.url });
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

    await root.plugin(passportPlugin, { city: "did:zu:city1", label: "本城", heldKey: "" });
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
