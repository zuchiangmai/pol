import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  claimCode,
  GARDEN_REVOKE_TYPE,
  SEAT_ASSIGN_TYPE,
  SEAT_CLAIM_TYPE,
  SEAT_RELEASE_TYPE,
  SEAT_WITHDRAW_TYPE,
  seatDid,
  seatInviteKey,
  seatKey,
  seatLinkKey,
  seatLock,
} from "@pol/app-kit/kinds";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { type RecordClient, readCity } from "@pol/device";
import { deliver, type HostOptions, putBlob } from "@pol/host";
import { CITY_CARD_KEY, CITY_CARD_TYPE } from "@pol/host/cities";
import { profiles } from "@pol/profiles";
import {
  bodyCid,
  Cid,
  createGenesis,
  fromHex,
  type Header,
  INVITE_TYPE,
  RAW,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  sha256,
  signRecord,
  submitOperation,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { type Context, Service } from "cordis";
import { afterEach, expect, test, vi } from "vitest";

let dir: string;
let host: App;
let device: App;
let city: string;
let origin: string;
let directory: string;

type Person = { did: string; signer: ReturnType<typeof secretKeySigner> };

class Dialog extends Service {
  constructor(ctx: Context) {
    super(ctx, "confirm");
  }
  async confirm(): Promise<boolean> {
    return true;
  }
}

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
  await submitOperation(directory, did, op);
  return { did, signer };
}

async function signIn(who: Person, join = true): Promise<void> {
  device.ctx.get("keys")?.load(who);
  if (!join) return;
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "join",
      to: city,
      body: { who: who.did, kind: "resident", ok: true },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(async () => expect((await readCity(store(), city)).state.residents.has(who.did)).toBe(true));
}

async function start(garden: Record<string, number | string> = {}, page?: string): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-garden-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  const html = join(dir, "index.html");
  if (page) writeFileSync(html, page);
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
        { op: "config", id: "garden", config: garden },
        { op: "config", id: "head", config: page ? { page: html } : {} },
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
      { op: "disabled", id: "app-passport", disabled: true },
      { op: "disabled", id: "app-workshop", disabled: true },
      { op: "disabled", id: "app-services", disabled: true },
      { op: "config", id: "link", config: { origin } },
      { op: "config", id: "store", config: { directory, dev: true } },
      { op: "config", id: "city", config: { city, label: "本城" } },
      { op: "config", id: "garden", config: { origin, city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: { ...deviceModules, "@pol/garden/device": () => import("../src/device.ts") },
  });
  await device.ctx.use(Dialog);
}

afterEach(async () => {
  await device.dispose();
  await host.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const NAME = ["garden/name", "site/card", "site/page"] as const;
const take = (name: string): Promise<unknown> => granted(NAME, (s) => s.write({ type: "garden/name", key: name, to: city, body: {} }));

test("with a domain, a name is the handle <name>.<domain>: the person's space says it, and zu-did answers it", async () => {
  await start({ domain: "city.test" });
  const ada = await person();
  await signIn(ada);
  await take("ada");
  const garden = device.ctx.get("garden");
  expect(await garden?.mine()).toMatchObject({ name: "ada", handle: "ada.city.test" });
  expect(host.ctx.get("did")?.handles.get("ada.city.test")).toBe(ada.did);
});

test("with no domain, a name is no handle: the space says none", async () => {
  await start();
  const ada = await person();
  await signIn(ada);
  await take("ada");
  const space = await device.ctx.get("garden")?.mine();
  expect(space?.name).toBe("ada");
  expect(space?.handle).toBeUndefined();
});

test("a resident takes a name; the host answers for it and refuses it to anyone else", async () => {
  await start();
  const ada = await person();
  await signIn(ada);
  await take("ada");
  const garden = device.ctx.get("garden");
  expect(await garden?.find("ada")).toBe(ada.did);
  expect(await garden?.find("ADA")).toBe(ada.did);
  expect(await garden?.find("nobody")).toBeUndefined();
  const space = await garden?.mine();
  expect(space).toMatchObject({ did: ada.did, name: "ada", resident: true, quota: 200_000_000 });
  expect(space?.used).toBeGreaterThan(0);

  await granted(NAME, async (s) => {
    await s.write({
      type: "site/card",
      key: "card",
      to: city,
      body: { name: "阿达", bio: "种番茄。", links: [{ label: "菜谱", url: "https://example.org/r" }] },
    });
    await s.write({ type: "site/page", key: "tomato", to: city, body: { title: "番茄日记", text: "第一周，发芽了。" } });
  });
  const bob = await person();
  await signIn(bob);
  await expect(take("ada")).rejects.toMatchObject({ word: "deny" });
  expect(await garden?.find("ada")).toBe(ada.did);
  await expect(take("A")).rejects.toThrow();
  await expect(take("admin")).rejects.toMatchObject({ word: "bad" });
  await take("bob");
  await take("bobby");
  expect(await garden?.find("bob")).toBeUndefined();
  expect(await garden?.find("bobby")).toBe(bob.did);
  await granted(NAME, (s) => s.remove({ type: "garden/name", key: "bobby", to: city }));
  expect(await garden?.find("bobby")).toBeUndefined();

  const guest = await person();
  await signIn(guest, false);
  await take("guest");
  expect(await garden?.find("guest")).toBe(guest.did);
  await granted(NAME, (s) => s.write({ type: "site/page", key: "a", to: city, body: { title: "a", text: "b" } }));
  expect(await garden?.mine()).toMatchObject({ name: "guest", resident: false, quota: 10_000_000 });
});

test("a person who leaves the city lets go of their name; someone else may take it", async () => {
  await start({ domain: "city.test" });
  const ada = await person();
  await signIn(ada);
  await take("ada");
  const garden = device.ctx.get("garden");
  expect(await garden?.find("ada")).toBe(ada.did);
  await granted([ROLE_TYPE], async (s) => {
    const latest = (await readCity(s, city)).chain.at(-1)?.cid;
    return s.write({
      type: ROLE_TYPE,
      key: "leave",
      to: city,
      body: { who: ada.did, kind: "resident", ok: false },
      prev: latest ? [latest] : [],
    });
  });
  await vi.waitFor(() => expect(host.ctx.get("did")?.handles.get("ada.city.test")).toBeUndefined());
  expect(await garden?.find("ada")).toBeUndefined();

  const bob = await person();
  await signIn(bob);
  await take("ada");
  expect(await garden?.find("ada")).toBe(bob.did);
  expect(host.ctx.get("did")?.handles.get("ada.city.test")).toBe(bob.did);
});

test("a person over their quota has their next record refused, and can still remove", async () => {
  await start({ quota: 1, guestQuota: 1_000_000 });
  const ada = await person();
  await signIn(ada);
  await expect(
    granted(NAME, (s) => s.write({ type: "site/page", key: "a", to: city, body: { title: "a", text: "b" } })),
  ).rejects.toMatchObject({
    word: "full",
  });
  expect((await device.ctx.get("garden")?.mine())?.quota).toBe(1);
  await granted([ROLE_TYPE, ...NAME], (s) => s.remove({ type: "site/page", key: "a", to: city }));
});

async function asCity(items: { type: string; key: string; body: ValueMap }[], blobs: Uint8Array[] = []): Promise<void> {
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { secret: string };
  const signer = secretKeySigner(fromHex(keys.secret));
  const opts: HostOptions = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    dev: true,
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
    check: (h, c) => host.ctx.bail("records/check", h, c),
    kept: (h, c) => host.ctx.emit("records/kept", h, c),
  };
  const recs: Header[] = [];
  const blocks: Record<string, ValueMap> = {};
  let at = Date.now();
  for (const item of items) {
    const body = bodyCid(item.body);
    recs.push(await signRecord({ by: city, to: city, type: item.type, key: item.key, at: at++, prev: [], body }, signer));
    blocks[body.toString()] = item.body;
  }
  const stat = await deliver(opts, { recs, blocks });
  expect(Object.values(stat).every((w) => w === "ok")).toBe(true);
  for (const bytes of blobs) expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored");
}

const blobCid = (bytes: Uint8Array): Cid => {
  const out = new Uint8Array(36);
  out.set([1, RAW, 0x12, 0x20]);
  out.set(sha256(bytes), 4);
  return Cid.fromBytes(out);
};

test("a V0.2 name leads to its owner's stand-in, then to the DID that continues them; nobody else takes it; their uploaded site is served sandboxed", async () => {
  await start();
  const old = "a".repeat(64);
  const html = utf8("<!doctype html><title>mine</title><p>hello");
  const cid = blobCid(html);
  const file = {
    hash: cid.toString(),
    mime: "text/html",
    size: html.length,
    blob: { $type: "blob", ref: cid, mime: "text/html", size: html.length },
  };
  const entry = (type: string, key: string, body: ValueMap): { type: string; key: string; body: ValueMap } => ({
    type,
    key: toHex(sha256(utf8(`${old}\n${type}\n${key}`))),
    body: { ...body, v02: { id: "b".repeat(64), at: 1, by: old, key, from: ["b".repeat(64)] } },
  });
  const before = (type: string, key: string): { type: string; key: string; body: ValueMap } => ({
    type,
    key: toHex(sha256(utf8(`${old}\n${type}\n${key}`))),
    body: { type: "garden/name", key, author: old, at: 1, from: ["b".repeat(64)], body: { v02: { id: "b".repeat(64), at: 1 } } },
  });
  await asCity([before("v02/as", "before"), before("v02-garden/name", "earlier")]);
  const garden = device.ctx.get("garden");
  expect(await garden?.find("before")).toBeUndefined();
  expect(await garden?.find("earlier")).toBeUndefined();
  await asCity(
    [entry("garden/name", "olden", {}), entry("site/index", "site", { kind: "static", files: { "/index.html": file } })],
    [html],
  );
  expect(await garden?.find("olden")).toBe(`did:v02:${old}`);
  expect(await garden?.of(`did:v02:${old}`)).toMatchObject({ name: "olden" });

  const res = await fetch(`${origin}/.well-known/pol-garden/site/olden/`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-type")).toBe("text/html");
  expect(res.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
  expect(res.headers.get("content-security-policy")).not.toMatch(/allow-same-origin/);
  expect(res.headers.get("content-length")).toBe(String(html.length));
  expect(await res.text()).toContain("hello");
  expect((await fetch(`${origin}/.well-known/pol-garden/site/olden/nothing.css`)).status).toBe(404);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/nobody/`)).status).toBe(404);

  const bob = await person();
  await signIn(bob);
  await expect(take("olden")).rejects.toMatchObject({ word: "deny" });

  const ada = await person();
  await asCity([{ type: "v02/link", key: old, body: { id: old, did: ada.did } }]);
  expect(await garden?.find("olden")).toBe(ada.did);
  expect(await garden?.of(ada.did)).toMatchObject({ name: "olden" });
  await signIn(ada, false);
  await take("olden");
  expect(await garden?.find("olden")).toBe(ada.did);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/olden/index.html`)).status).toBe(200);
});

test("a V0.2 resident with no name is found at V0.2's address for them, the first 16 hex digits of their identity; nobody takes that address as a name; their uploaded site is served under it", async () => {
  await start();
  const old = `0123456789abcdef${"c".repeat(48)}`;
  const short = old.slice(0, 16);
  const html = utf8("<!doctype html><title>mine</title><p>from V0.2");
  const cid = blobCid(html);
  const file = {
    hash: cid.toString(),
    mime: "text/html",
    size: html.length,
    blob: { $type: "blob", ref: cid, mime: "text/html", size: html.length },
  };
  const garden = device.ctx.get("garden");
  expect(await garden?.find(short)).toBeUndefined();
  await asCity(
    [
      {
        type: "site/index",
        key: toHex(sha256(utf8(`${old}\nsite/index\nsite`))),
        body: {
          kind: "static",
          files: { "/index.html": file },
          v02: { id: "d".repeat(64), at: 1, by: old, key: "site", from: ["d".repeat(64)] },
        },
      },
    ],
    [html],
  );
  expect(await garden?.find(short)).toBe(`did:v02:${old}`);
  expect(await garden?.find(short.slice(0, 15))).toBeUndefined();
  expect(await garden?.find("fedcba9876543210")).toBeUndefined();
  const res = await fetch(`${origin}/.well-known/pol-garden/site/${short}/`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
  expect(await res.text()).toContain("from V0.2");

  const bob = await person();
  await signIn(bob);
  await expect(take(short)).rejects.toMatchObject({ word: "deny" });

  const ada = await person();
  await asCity([{ type: "v02/link", key: old, body: { id: old, did: ada.did } }]);
  expect(await garden?.find(short)).toBe(ada.did);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/${short}/index.html`)).status).toBe(200);
});

test("garden.find and garden.of retry transient 503 failures through ctx.link while treating 404 on find as free", async () => {
  await start();
  const ada = await person();
  await signIn(ada);
  await take("ada");

  let findFlakes = 0;
  let ofFlakes = 0;
  const stopIntercept = device.ctx.on("link/fetch", (req) => {
    const pathname = new URL(req.url).pathname;
    if (pathname.startsWith("/.well-known/pol-garden/name/") && findFlakes < 1) {
      findFlakes += 1;
      return Promise.resolve(new Response("busy", { status: 503 }));
    }
    if (pathname.startsWith("/.well-known/pol-garden/of/") && ofFlakes < 1) {
      ofFlakes += 1;
      return Promise.resolve(new Response("busy", { status: 503 }));
    }
    return fetch(req);
  });

  try {
    const garden = device.ctx.get("garden");
    garden?.forget(ada.did);
    expect(await garden?.find("vis01")).toBeUndefined();
    expect(findFlakes).toBe(1);
    expect(await garden?.of(ada.did)).toMatchObject({ did: ada.did, name: "ada" });
    expect(ofFlakes).toBe(1);
  } finally {
    stopIntercept();
  }
});

async function appoint(who: string): Promise<void> {
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { secret: string };
  const cities = host.ctx.get("cities");
  const latest = cities?.chain(city).chain.at(-1)?.cid;
  const body: ValueMap = { who, kind: "coordinator", ok: true };
  const cid = bodyCid(body);
  const header = await signRecord(
    { by: city, to: city, type: ROLE_TYPE, key: `appoint-${who.slice(-8)}`, at: Date.now(), prev: latest ? [latest] : [], body: cid },
    secretKeySigner(fromHex(keys.secret)),
  );
  const stat = await host.ctx.get("records")?.deliver({ recs: [header], blocks: { [cid.toString()]: body } });
  expect(Object.values(stat ?? {})).toEqual(["ok"]);
  const head = recordCid(header).toString();
  await vi.waitFor(async () => {
    await device.ctx.get("city")?.refresh({ force: true });
    expect((await readCity(store(), city)).chain.at(-1)?.cid.toString()).toBe(head);
  });
}

const SEAT_TYPES = [INVITE_TYPE, SEAT_CLAIM_TYPE, ...NAME, "site/index"] as const;
const SECRET = new Uint8Array(32).fill(3);

const visa = (name: string, until = Date.now() + 86_400_000): Promise<string> =>
  granted(SEAT_TYPES, async (s) => {
    const header = await s.write({
      type: INVITE_TYPE,
      key: seatInviteKey(name),
      to: city,
      body: { hash: sha256(SECRET), seat: seatLock(SECRET), until },
    });
    return recordCid(header).toString();
  });
const claim = (cid: string, secret = SECRET): Promise<unknown> =>
  granted(SEAT_TYPES, (s) => s.write({ type: SEAT_CLAIM_TYPE, key: cid, to: city, body: { code: claimCode(secret) } }));

test("a reserved visa holds its handle for a stand-in, whose site its issuer fills; the claimer takes both, then the issuer can no longer write", async () => {
  await start();
  const coord = await person();
  await signIn(coord);
  await appoint(coord.did);
  const garden = device.ctx.get("garden");

  const cid = await visa("alice");
  expect(await garden?.find("alice")).toBe(seatDid(cid));
  expect(await garden?.of(seatDid(cid))).toMatchObject({ name: "alice" });
  await expect(take("alice")).rejects.toMatchObject({ word: "deny" });
  await expect(visa("alice")).rejects.toMatchObject({ word: "deny" });

  const html = utf8("<!doctype html><p>reserved");
  const blob = blobCid(html);
  const file = {
    hash: blob.toString(),
    mime: "text/html",
    size: html.length,
    blob: { $type: "blob", ref: blob, mime: "text/html", size: html.length },
  };
  const opts = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  await granted(SEAT_TYPES, (s) =>
    s.write({ type: "site/index", key: seatKey(cid, "site"), to: city, body: { kind: "static", files: { "/index.html": file } } }),
  );
  await vi.waitFor(async () => expect(await putBlob(opts, blob, new Blob([html.slice()]).stream(), html.length)).toBe("stored"));
  expect(await (await fetch(`${origin}/.well-known/pol-garden/site/alice/`)).text()).toContain("reserved");

  const bob = await person();
  await signIn(bob);
  await expect(take("alice")).rejects.toMatchObject({ word: "deny" });
  await expect(
    granted(SEAT_TYPES, (s) =>
      s.write({ type: "site/card", key: seatKey(cid, "card"), to: city, body: { name: "x", bio: "", links: [] } }),
    ),
  ).rejects.toMatchObject({ word: "deny" });
  await expect(
    granted(SEAT_TYPES, (s) =>
      s.write({
        type: INVITE_TYPE,
        key: seatInviteKey("bobs"),
        to: city,
        body: { hash: sha256(SECRET), seat: seatLock(SECRET), until: Date.now() + 9e6 },
      }),
    ),
  ).rejects.toMatchObject({ word: "deny" });
  await claim(cid, new Uint8Array(32).fill(4));
  garden?.forget(bob.did);
  expect(await garden?.find("alice")).toBe(seatDid(cid));

  const alice = await person();
  await signIn(alice, false);
  await claim(cid);
  expect(await garden?.find("alice")).toBe(alice.did);
  expect(await garden?.of(alice.did)).toMatchObject({ name: "alice" });
  expect((await fetch(`${origin}/.well-known/pol-garden/site/alice/`)).status).toBe(200);
  await take("alice");
  expect(await garden?.find("alice")).toBe(alice.did);

  await signIn(bob, false);
  await expect(claim(cid)).rejects.toMatchObject({ word: "deny" });
  await signIn(coord, false);
  await expect(
    granted(SEAT_TYPES, (s) =>
      s.write({ type: "site/card", key: seatKey(cid, "card"), to: city, body: { name: "x", bio: "", links: [] } }),
    ),
  ).rejects.toMatchObject({ word: "deny" });

  await signIn(alice, false);
  await take("ally");
  expect(await garden?.find("ally")).toBe(alice.did);
  expect(await garden?.find("alice")).toBeUndefined();
});

test("a withdrawn or expired reserved visa holds nothing", async () => {
  await start();
  const coord = await person();
  await signIn(coord);
  await appoint(coord.did);
  const garden = device.ctx.get("garden");
  const cid = await visa("carol");
  expect(await garden?.find("carol")).toBe(seatDid(cid));
  await granted(SEAT_TYPES, (s) => s.remove({ type: INVITE_TYPE, key: seatInviteKey("carol"), to: city }));
  expect(await garden?.find("carol")).toBeUndefined();
  await expect(claim(cid)).rejects.toMatchObject({ word: "deny" });

  await visa("dora", Date.now() - 1);
  expect(await garden?.find("dora")).toBeUndefined();
  await take("dora");
  expect(await garden?.find("dora")).toBe(coord.did);
});

const STEP_TYPES = [...SEAT_TYPES, SEAT_ASSIGN_TYPE, SEAT_RELEASE_TYPE, SEAT_WITHDRAW_TYPE] as const;
const seatCard = (cid: string): Promise<unknown> =>
  granted(STEP_TYPES, (s) => s.write({ type: "site/card", key: seatKey(cid, "card"), to: city, body: { name: "x", bio: "", links: [] } }));
const step = (type: string, cid: string, body: ValueMap = {}): Promise<unknown> =>
  granted(STEP_TYPES, (s) => s.write({ type, key: cid, to: city, body }));

async function twoCoordinators(garden: Record<string, number | string> = {}): Promise<{ first: Person; second: Person; cid: string }> {
  await start(garden);
  const first = await person();
  await signIn(first);
  await appoint(first.did);
  const second = await person();
  await signIn(second);
  await appoint(second.did);
  await signIn(first, false);
  const cid = await visa("erin");
  await signIn(second, false);
  return { first, second, cid };
}

test("by default any coordinator fills, assigns and withdraws a reserved visa; someone else cannot", async () => {
  const { second, cid } = await twoCoordinators();
  await seatCard(cid);
  const bob = await person();
  await signIn(bob);
  await expect(seatCard(cid)).rejects.toMatchObject({ word: "deny" });
  await expect(step(SEAT_ASSIGN_TYPE, cid, { did: bob.did })).rejects.toMatchObject({ word: "deny" });
  await expect(step(SEAT_WITHDRAW_TYPE, cid)).rejects.toMatchObject({ word: "deny" });
  await signIn(second, false);
  await step(SEAT_WITHDRAW_TYPE, cid);
  expect(await device.ctx.get("garden")?.find("erin")).toBeUndefined();
  await expect(seatCard(cid)).rejects.toMatchObject({ word: "deny" });
});

test("with seatEditors issuer only the coordinator who issued a visa fills, assigns or withdraws it", async () => {
  const { first, cid } = await twoCoordinators({ seatEditors: "issuer" });
  await expect(seatCard(cid)).rejects.toMatchObject({ word: "deny" });
  await expect(step(SEAT_WITHDRAW_TYPE, cid)).rejects.toMatchObject({ word: "deny" });
  await signIn(first, false);
  await seatCard(cid);
  await step(SEAT_WITHDRAW_TYPE, cid);
  expect(await device.ctx.get("garden")?.find("erin")).toBeUndefined();
});

test("an assigned visa holds its handle for the person until they take it or let it go", async () => {
  const { cid } = await twoCoordinators();
  const garden = device.ctx.get("garden");
  const bob = await person();
  await signIn(bob);
  await take("bobby");
  const second = await person();
  await signIn(second);
  await appoint(second.did);
  await step(SEAT_ASSIGN_TYPE, cid, { did: bob.did });
  expect(await garden?.find("erin")).toBe(bob.did);
  await expect(take("erin")).rejects.toMatchObject({ word: "deny" });
  await expect(step(SEAT_CLAIM_TYPE, cid, { code: claimCode(SECRET) })).rejects.toMatchObject({ word: "deny" });
  await expect(seatCard(cid)).rejects.toMatchObject({ word: "deny" });
  await expect(step(SEAT_RELEASE_TYPE, cid)).rejects.toMatchObject({ word: "deny" });

  await signIn(bob, false);
  garden?.forget(bob.did);
  expect(await garden?.of(bob.did)).toMatchObject({ name: "bobby" });
  await step(SEAT_RELEASE_TYPE, cid);
  expect(await garden?.find("erin")).toBeUndefined();
  expect(await garden?.find("bobby")).toBe(bob.did);
});

test("the assignee switches to the reserved handle and frees their old one", async () => {
  const { cid } = await twoCoordinators();
  const garden = device.ctx.get("garden");
  const bob = await person();
  await signIn(bob);
  await take("bobby");
  const third = await person();
  await signIn(third);
  await appoint(third.did);
  await step(SEAT_ASSIGN_TYPE, cid, { did: bob.did });
  await signIn(bob, false);
  await take("erin");
  expect(await garden?.find("erin")).toBe(bob.did);
  expect(await garden?.find("bobby")).toBeUndefined();
});

test("garden storage quota counts non-resident guests in people() and cityUsed", async () => {
  await start();
  const res = await person();
  await signIn(res);
  await take("res");

  const guest = await person();
  await signIn(guest, false);
  await take("guest");
  await granted(NAME, (s) => s.write({ type: "site/page", key: "a", to: city, body: { title: "a", text: "hello" } }));

  const quota = host.ctx.get("quota")?.city;
  expect(quota).toBeDefined();
  const people = quota?.people() ?? [];
  expect(people.find((p) => p.did === guest.did)).toMatchObject({ did: guest.did, resident: false });
  const meter = quota?.overview().meters.find((m) => m.key === "garden.records");
  expect(meter?.cityUsed).toBeGreaterThanOrEqual(
    (host.ctx.get("records")?.recordBytes(res.did) ?? 0) + (host.ctx.get("records")?.recordBytes(guest.did) ?? 0),
  );
});

test("a coordinator revoking a guest garden releases their handle, hides their site, and blocks re-claiming", async () => {
  await start({ domain: "city.test" });
  const coord = await person();
  await signIn(coord);
  await appoint(coord.did);

  const guest = await person();
  await signIn(guest, false);
  await take("lye");
  const html = utf8("<h1>Guest Page</h1>");
  const blob = blobCid(html);
  const file = {
    hash: blob.toString(),
    mime: "text/html",
    size: html.length,
    blob: { $type: "blob", ref: blob, mime: "text/html", size: html.length },
  };
  await granted([...NAME, "site/index"], (s) =>
    s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: { kind: "static", files: { "/index.html": file } },
    }),
  );
  const opts: HostOptions = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  await vi.waitFor(async () => expect(await putBlob(opts, blob, new Blob([html.slice()]).stream(), html.length)).toBe("stored"));
  const garden = device.ctx.get("garden");
  expect(await garden?.find("lye")).toBe(guest.did);
  expect(host.ctx.get("did")?.handles.get("lye.city.test")).toBe(guest.did);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/lye/`)).status).toBe(200);

  await expect(
    granted([GARDEN_REVOKE_TYPE], (s) => s.write({ type: GARDEN_REVOKE_TYPE, key: guest.did, to: city, body: {} })),
  ).rejects.toMatchObject({ word: "deny" });

  await signIn(coord, false);
  await expect(
    granted([GARDEN_REVOKE_TYPE], (s) => s.write({ type: GARDEN_REVOKE_TYPE, key: coord.did, to: city, body: {} })),
  ).rejects.toMatchObject({ word: "deny" });

  await granted([GARDEN_REVOKE_TYPE], (s) =>
    s.write({ type: GARDEN_REVOKE_TYPE, key: guest.did, to: city, body: { reason: "duplicate test account" } }),
  );
  await vi.waitFor(() => expect(host.ctx.get("did")?.handles.get("lye.city.test")).toBeUndefined());
  expect(await garden?.find("lye")).toBeUndefined();
  expect((await fetch(`${origin}/.well-known/pol-garden/site/lye/`)).status).toBe(404);

  await signIn(guest, false);
  await expect(take("lye")).rejects.toMatchObject({ word: "deny" });

  const other = await person();
  await signIn(other);
  await take("lye");
  expect(await garden?.find("lye")).toBe(other.did);
});

test("a second coordinator can add a seat-link for an open reserved visa, non-coordinators cannot, and claiming via that link transfers the handle", async () => {
  const { second, cid } = await twoCoordinators();
  const garden = device.ctx.get("garden");
  const guest = await person();
  await signIn(guest, false);
  const badSecret = new Uint8Array(32).fill(11);
  await expect(
    granted([INVITE_TYPE], (s) =>
      s.write({
        type: INVITE_TYPE,
        key: seatLinkKey(cid),
        to: city,
        body: { hash: sha256(badSecret), seat: seatLock(badSecret), for: cid, until: Date.now() + 9e6 },
      }),
    ),
  ).rejects.toMatchObject({ word: "deny" });

  await signIn(second, false);
  const secondSecret = new Uint8Array(32).fill(12);
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatLinkKey(cid),
      to: city,
      body: { hash: sha256(secondSecret), seat: seatLock(secondSecret), for: cid, until: Date.now() + 9e6 },
    }),
  );

  await signIn(guest, false);
  await granted([SEAT_CLAIM_TYPE], (s) => s.write({ type: SEAT_CLAIM_TYPE, key: cid, to: city, body: { code: claimCode(secondSecret) } }));
  expect(await garden?.find("erin")).toBe(guest.did);
});

test("an uploaded reserved site controls previews before and after claim, down to its articles", async () => {
  await start({}, '<html><head><title>Default</title><link rel="icon" href="/icon.png"></head><body></body></html>');
  const issuer = await person();
  await signIn(issuer);
  await appoint(issuer.did);
  const seat = await visa("reader");
  const photo = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
  const image = Uint8Array.from(Buffer.from(photo, "base64"));
  const files: Record<string, ValueMap> = {};
  const parts: Uint8Array[] = [];
  const add = (path: string, bytes: Uint8Array, mime = "text/html") => {
    const ref = blobCid(bytes);
    const size = bytes.length;
    files[path] = { hash: ref.toString(), mime, size, blob: { $type: "blob", ref, mime, size } };
    parts.push(bytes);
  };
  add(
    "/index.html",
    utf8(`<title>River · Workshop · City</title>
    <meta name="description" content="Trees &amp; rivers.">
    <div class="portrait"><img src="data:image/png;base64,${photo}"></div><h1>River</h1>`),
  );
  add(
    "/writing/index.html",
    utf8(`<title>Essay</title><meta property="og:title" content="Rain &amp; roots">
     <meta property="og:type" content="article"><meta property="og:description" content="&lt;Water&gt;">
     <meta property="og:site_name" content="River">
     <meta property="og:image" content="../art/cover.png">`),
  );
  add("/art/cover.png", image, "image/png");
  await granted(SEAT_TYPES, (s) => s.write({ type: "site/index", key: seatKey(seat, "site"), to: city, body: { kind: "static", files } }));
  const opts = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  for (const bytes of parts) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }
  const page = async (path: string) => (await fetch(`${origin}/.well-known/pol-head/page`, { headers: { "x-original-uri": path } })).text();
  const home = await page("/@reader?ref=source");
  expect(home).toContain("<title>River</title>");
  expect(home).toContain('property="og:site_name" content="River"');
  expect(home).toContain('property="og:description" content="Trees &amp; rivers."');
  expect(home).toContain(`property="og:url" content="${origin}/@reader"`);
  expect(home).toContain('name="twitter:title" content="River"');
  expect(home).not.toContain("data:image/");
  const picture = /property="og:image" content="([^"]+)"/.exec(home)?.[1] ?? "";
  expect(picture).toMatch(/^http:\/\/127\.0\.0\.1:\d+\//);
  const response = await fetch(picture);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(image);
  expect((await fetch(picture, { method: "HEAD" })).headers.get("content-length")).toBe(String(image.length));
  expect((await fetch(`${picture}old`)).status).toBe(404);
  expect(await page("/@reader/missing")).not.toContain("River");
  const sub = await page("/@reader/writing");
  expect(sub).toContain('property="og:type" content="article"');
  expect(sub).toContain('property="og:title" content="Rain &amp; roots"');
  expect(sub).toContain('property="og:description" content="&lt;Water&gt;"');
  expect(sub).toContain(`property="og:url" content="${origin}/@reader/writing"`);
  expect(sub).toContain('name="twitter:image"');
  const author = await person();
  await signIn(author);
  await claim(seat);
  await vi.waitFor(async () => expect(await page("/@reader")).toContain("<title>River</title>"));
  await granted(SEAT_TYPES, (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  await vi.waitFor(async () => expect(await page("/@reader")).not.toContain("<title>River</title>"));
  expect((await fetch(picture)).status).toBe(404);
  expect(await page("/")).not.toContain("River");
});

function webpVp8x(w: number, h: number): Uint8Array {
  const b = Buffer.alloc(30);
  b.write("RIFF", 0);
  b.writeUInt32LE(22, 4);
  b.write("WEBP", 8);
  b.write("VP8X", 12);
  b.writeUInt32LE(10, 16);
  b.writeUIntLE(w - 1, 24, 3);
  b.writeUIntLE(h - 1, 27, 3);
  return Uint8Array.from(b);
}

test("WebP cover images and public /events and /archive/e pages emit rich Twitter/OpenGraph previews", async () => {
  await start({}, '<html><head><title>Default</title><link rel="icon" href="/icon.png"></head><body></body></html>');
  const issuer = await person();
  await signIn(issuer);
  await appoint(issuer.did);
  const seat = await visa("ivanmorgunov");
  const coverWebp = webpVp8x(1200, 630);
  const files: Record<string, ValueMap> = {};
  const blobs: Uint8Array[] = [];
  const add = (path: string, bytes: Uint8Array, mime = "text/html") => {
    const ref = blobCid(bytes);
    const size = bytes.length;
    files[path] = { hash: ref.toString(), mime, size, blob: { $type: "blob", ref, mime, size } };
    blobs.push(bytes);
  };
  add(
    "/index.html",
    utf8('<title>Ivan Morgunov</title><meta property="og:description" content="My goal is to get more than a year every year.">'),
  );
  add("/cover.webp", coverWebp, "image/webp");
  await granted(SEAT_TYPES, (s) => s.write({ type: "site/index", key: seatKey(seat, "site"), to: city, body: { kind: "static", files } }));

  const eventBanner = webpVp8x(1280, 720);
  const bannerRef = blobCid(eventBanner);
  blobs.push(eventBanner);
  await granted(["ev/event", "arc/deck", "arc/article"], async (s) => {
    await s.write({
      type: "ev/event",
      key: "longevity-talk",
      to: city,
      body: {
        title: "Ivan Morgunov on Longevity Technologies",
        start: 1_796_000_000_000,
        end: 1_796_003_600_000,
        place: "4Seas, Chiang Mai",
        about: "What the next five years hold for combinatorial gene therapies.",
        scope: "public",
        coverFile: { $type: "blob", ref: bannerRef, mime: "image/webp", size: eventBanner.length },
      },
    });
    await s.write({
      type: "ev/event",
      key: "secret-talk",
      to: city,
      body: {
        title: "Link-Only Secret Session",
        start: 1_796_000_000_000,
        end: 1_796_003_600_000,
        place: "Hidden Room",
        about: "Never leak this in public OG tags.",
        scope: "link",
      },
    });
    await s.write({
      type: "arc/deck",
      key: "longevity-deck",
      to: city,
      body: {
        title: "17 Companies in 17 Months",
        pages: 12,
        files: [],
        event: `${issuer.did}~longevity-talk`,
        about: "Slides and recap from Longevity Month.",
        cover: {
          cid: bannerRef.toString(),
          type: "image/webp",
          size: eventBanner.length,
          w: 1280,
          h: 720,
          blob: { $type: "blob", ref: bannerRef, mime: "image/webp", size: eventBanner.length },
        },
      },
    });
    const recapManuscript = utf8(
      JSON.stringify({
        lang: "en",
        title: "Combinatorial Gene Therapies in Practice",
        lead: "How multi-target delivery vectors shorten translational cycles.",
        sections: [{ slide: 0, t: 0, title: "Delivery", paragraphs: [{ t: 0, text: "Vector multiplexing summary." }] }],
      }),
    );
    blobs.push(recapManuscript);
    const recapFileCid = blobCid(recapManuscript);
    await s.write({
      type: "arc/article",
      key: "longevity-recap:en",
      to: city,
      body: {
        kind: "recap",
        work: "longevity-recap",
        title: "Fallback Record Title",
        event: `${issuer.did}~longevity-talk`,
        cover: {
          cid: bannerRef.toString(),
          type: "image/webp",
          size: eventBanner.length,
          w: 1280,
          h: 720,
          blob: { $type: "blob", ref: bannerRef, mime: "image/webp", size: eventBanner.length },
        },
        lang: "en",
        file: recapFileCid.toString(),
        size: recapManuscript.length,
        blob: { $type: "blob", ref: recapFileCid, mime: "application/json", size: recapManuscript.length },
      },
    });
    const essayManuscript = utf8(
      JSON.stringify({
        lang: "en",
        title: "Civic Epistemology in Shared Cities",
        lead: "Why plural local records outlast centralized feeds.",
        sections: [{ slide: 0, t: 0, title: "Plural Records", paragraphs: [{ t: 0, text: "Signed local archives remain inspectable." }] }],
      }),
    );
    blobs.push(essayManuscript);
    const essayFileCid = blobCid(essayManuscript);
    await s.write({
      type: "arc/article",
      key: "civic-epistemology",
      to: city,
      body: {
        kind: "article",
        title: "Civic Epistemology",
        cover: {
          cid: bannerRef.toString(),
          type: "image/webp",
          size: eventBanner.length,
          w: 1280,
          h: 720,
          blob: { $type: "blob", ref: bannerRef, mime: "image/webp", size: eventBanner.length },
        },
        lang: "en",
        file: essayFileCid.toString(),
        size: essayManuscript.length,
        blob: { $type: "blob", ref: essayFileCid, mime: "application/json", size: essayManuscript.length },
      },
    });
  });

  const opts = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  for (const bytes of blobs) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }

  const page = async (path: string) => (await fetch(`${origin}/.well-known/pol-head/page`, { headers: { "x-original-uri": path } })).text();
  const ivan = await page("/@ivanmorgunov");
  expect(ivan).toContain('name="twitter:card" content="summary_large_image"');
  const ivanImg = /property="og:image" content="([^"]+)"/.exec(ivan)?.[1] ?? "";
  expect(ivanImg).toContain("/.well-known/pol-garden/preview/ivanmorgunov/");
  const ivanRes = await fetch(ivanImg);
  expect(ivanRes.status).toBe(200);
  expect(ivanRes.headers.get("content-type")).toBe("image/webp");

  const evRef = `${issuer.did}~longevity-talk`;
  const evChanHash = toHex(sha256(utf8(evRef)));
  const evHtmlByRef = await page(`/events/${encodeURIComponent(evRef)}`);
  expect(evHtmlByRef).toContain('property="og:title" content="Ivan Morgunov on Longevity Technologies"');
  expect(evHtmlByRef).toContain('name="twitter:card" content="summary_large_image"');
  const evImg = /property="og:image" content="([^"]+)"/.exec(evHtmlByRef)?.[1] ?? "";
  expect((await fetch(evImg)).status).toBe(200);

  const arcEventHtml = await page(`/archive/e/${evChanHash.slice(0, 10)}`);
  expect(arcEventHtml).toContain('property="og:title" content="Ivan Morgunov on Longevity Technologies"');
  expect(arcEventHtml).toContain('property="og:description" content="How multi-target delivery vectors shorten translational cycles."');
  expect(arcEventHtml).toContain('name="twitter:card" content="summary_large_image"');
  const arcEvImg = /property="og:image" content="([^"]+)"/.exec(arcEventHtml)?.[1] ?? "";
  expect((await fetch(arcEvImg)).status).toBe(200);

  const deckBlockHash = toHex(sha256(utf8(`${issuer.did}~longevity-deck`)));
  const arcBlockHtml = await page(`/archive/b/17-companies-in-17-months-${deckBlockHash.slice(0, 10)}`);
  expect(arcBlockHtml).toContain('property="og:type" content="article"');
  expect(arcBlockHtml).toContain('property="og:title" content="17 Companies in 17 Months"');
  expect(arcBlockHtml).toContain('name="twitter:card" content="summary_large_image"');

  const recapBlockHash = toHex(sha256(utf8("work:longevity-recap")));
  const recapBlockHtml = await page(`/archive/b/${recapBlockHash.slice(0, 10)}`);
  expect(recapBlockHtml).toContain('property="og:type" content="article"');
  expect(recapBlockHtml).toContain('property="og:title" content="Combinatorial Gene Therapies in Practice"');
  expect(recapBlockHtml).toContain('property="og:description" content="How multi-target delivery vectors shorten translational cycles."');

  const plazaRecapHtml = await page(`/plaza/work/${encodeURIComponent("work:longevity-recap")}`);
  expect(plazaRecapHtml).toContain('property="og:type" content="article"');
  expect(plazaRecapHtml).toContain('property="og:title" content="Combinatorial Gene Therapies in Practice"');
  expect(plazaRecapHtml).toContain('property="og:description" content="How multi-target delivery vectors shorten translational cycles."');
  const plazaImg = /property="og:image" content="([^"]+)"/.exec(plazaRecapHtml)?.[1] ?? "";
  expect((await fetch(plazaImg)).status).toBe(200);

  const plazaEssayHtml = await page(`/plaza/work/${encodeURIComponent(`article:${issuer.did}~civic-epistemology`)}`);
  expect(plazaEssayHtml).toContain('property="og:type" content="article"');
  expect(plazaEssayHtml).toContain('property="og:title" content="Civic Epistemology in Shared Cities"');
  expect(plazaEssayHtml).toContain('property="og:description" content="Why plural local records outlast centralized feeds."');

  const secretHtml = await page(`/events/${encodeURIComponent(`${issuer.did}~secret-talk`)}`);
  expect(secretHtml).not.toContain("Link-Only Secret Session");
});

test("a coordinator can revoke an unclaimed V0.2 stand-in to free its handle for a V0.3 reserved visa, but cannot revoke a claimed V0.2 identity", async () => {
  await start();
  const coord = await person();
  await signIn(coord);
  await appoint(coord.did);

  const oldUnclaimed = "d".repeat(64);
  const oldClaimed = "e".repeat(64);
  const oldHtml = utf8("<!doctype html><title>Old V0.2</title><p>legacy");
  const oldCid = blobCid(oldHtml);
  const oldFile = {
    hash: oldCid.toString(),
    mime: "text/html",
    size: oldHtml.length,
    blob: { $type: "blob", ref: oldCid, mime: "text/html", size: oldHtml.length },
  };
  const entry = (old: string, type: string, key: string, body: ValueMap): { type: string; key: string; body: ValueMap } => ({
    type,
    key: toHex(sha256(utf8(`${old}\n${type}\n${key}`))),
    body: { ...body, v02: { id: "f".repeat(64), at: 1, by: old, key } },
  });
  const claimedPerson = await person();
  await asCity(
    [
      entry(oldUnclaimed, "garden/name", "ivanmorgunov", {}),
      entry(oldUnclaimed, "site/index", "site", { kind: "static", files: { "/index.html": oldFile } }),
      entry(oldClaimed, "garden/name", "claimedold", {}),
      { type: "v02/link", key: oldClaimed, body: { id: oldClaimed, did: claimedPerson.did } },
    ],
    [oldHtml],
  );

  const garden = device.ctx.get("garden");
  expect(await garden?.find("ivanmorgunov")).toBe(`did:v02:${oldUnclaimed}`);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/ivanmorgunov/`)).status).toBe(200);

  await signIn(coord, false);
  await expect(
    granted([GARDEN_REVOKE_TYPE], (s) => s.write({ type: GARDEN_REVOKE_TYPE, key: `did:v02:${oldClaimed}`, to: city, body: {} })),
  ).rejects.toMatchObject({ word: "deny" });

  await expect(
    granted(SEAT_TYPES, (s) =>
      s.write({
        type: INVITE_TYPE,
        key: seatInviteKey("ivanmorgunov"),
        to: city,
        body: { hash: sha256(new Uint8Array(32).fill(7)), seat: seatLock(new Uint8Array(32).fill(7)), until: Date.now() + 86_400_000 },
      }),
    ),
  ).rejects.toMatchObject({ word: "deny" });

  await granted([GARDEN_REVOKE_TYPE], (s) =>
    s.write({ type: GARDEN_REVOKE_TYPE, key: `did:v02:${oldUnclaimed}`, to: city, body: { reason: "re-issue as V0.3 reserved visa" } }),
  );
  expect(await garden?.find("ivanmorgunov")).toBeUndefined();
  expect(await garden?.of(`did:v02:${oldUnclaimed}`)).toMatchObject({ name: null });
  expect((await fetch(`${origin}/.well-known/pol-garden/site/ivanmorgunov/`)).status).toBe(404);

  const secret = new Uint8Array(32).fill(9);
  const invite = await granted(SEAT_TYPES, (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("ivanmorgunov"),
      to: city,
      body: { hash: sha256(secret), seat: seatLock(secret), until: Date.now() + 86_400_000 },
    }),
  );
  const seatCid =
    (await granted(SEAT_TYPES, (s) => s.query({ type: INVITE_TYPE, by: coord.did, to: city, key: invite.key })))[0]?.cid.toString() ?? "";
  expect(await garden?.find("ivanmorgunov")).toBe(seatDid(seatCid));

  const redelivered = await deliver(
    {
      storage: host.ctx.get("records")?.storage as HostOptions["storage"],
      keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
      check: (h, cid) => host.ctx.bail("records/check", h, cid),
    },
    { recs: [invite], blocks: {} },
  );
  expect(redelivered[seatCid]).toBe("ok");

  const newHtml = utf8("<!doctype html><title>Ivan V0.3</title><p>upgraded");
  const newCid = blobCid(newHtml);
  const newFile = {
    hash: newCid.toString(),
    mime: "text/html",
    size: newHtml.length,
    blob: { $type: "blob", ref: newCid, mime: "text/html", size: newHtml.length },
  };
  await granted(SEAT_TYPES, (s) =>
    s.write({ type: "site/index", key: seatKey(seatCid, "site"), to: city, body: { kind: "static", files: { "/index.html": newFile } } }),
  );
  const opts: HostOptions = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  await vi.waitFor(async () => expect(await putBlob(opts, newCid, new Blob([newHtml.slice()]).stream(), newHtml.length)).toBe("stored"));
  const live = await fetch(`${origin}/.well-known/pol-garden/site/ivanmorgunov/`);
  expect(live.status).toBe(200);
  expect(await live.text()).toContain("Ivan V0.3");
});

test("full semantic SSR, JSON-LD @graph, canonical consolidation, bilingual hreflang, tiered noindex, personal gardens, and sitemap", async () => {
  await start(
    {},
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Default</title><link rel="icon" href="/icon-192.png"></head><body><main id="app"></main></body></html>',
  );
  expect(
    await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, {
      name: "Harbor Commons",
      tagline: "Open research city",
      about: "A federated city for public talks and long-form writing.",
    }),
  ).toBe("ok");

  const speaker = await person();
  await signIn(speaker);
  await appoint(speaker.did);
  await take("mira");

  const blobs: Uint8Array[] = [];
  const speakerFiles: Record<string, ValueMap> = {};
  const addFile = (path: string, bytes: Uint8Array, mime = "text/html") => {
    const ref = blobCid(bytes);
    speakerFiles[path] = { hash: ref.toString(), mime, size: bytes.length, blob: { $type: "blob", ref, mime, size: bytes.length } };
    blobs.push(bytes);
  };
  const longPadding = Array.from({ length: 120 }, (_, i) => `<p>Paragraph ${i + 1}: ${"cellular biology notes ".repeat(10)}</p>`).join("");
  addFile(
    "/index.html",
    utf8(
      `<!doctype html><html lang="en"><head><title>Dr. Mira Lin</title><meta name="description" content="Epigenetic reprogramming researcher."><link rel="me" href="https://orcid.org/0000-0002-1825-0097"><style>body{color:red}</style><script>alert("head-xss")</script></head><body><h1>Dr. Mira Lin</h1><script>alert("body-xss")</script><svg><text>svg-hidden-noise</text></svg><noscript>noscript-hidden-noise</noscript><template><p>template-hidden-noise</p></template><p>Studying partial reprogramming &amp; &lt;/article&gt;&lt;script&gt;alert(9)&lt;/script&gt; safety.</p><p><a href="https://github.com/miralin">GitHub</a> <a href="https://x.com/miralin_bio">X</a></p>${longPadding}</body></html>`,
    ),
  );
  addFile(
    "/notes.html",
    utf8(
      '<!doctype html><html lang="en"><head><title>Lab Notes</title></head><body><h1>Lab Notes</h1><p>Bench protocols.</p></body></html>',
    ),
  );
  addFile("/404.html", utf8("<!doctype html><title>Not Found</title><p>Missing</p>"));

  await granted([...NAME, "site/index"], async (s) => {
    await s.write({
      type: "site/card",
      key: "card",
      to: city,
      body: {
        name: "Dr. Mira Lin",
        bio: "Epigenetic reprogramming researcher.",
        links: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/miralin" }],
      },
    });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: { kind: "static", files: speakerFiles },
    });
  });

  const editor = await person();
  await signIn(editor);
  await take("kai");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({
      type: "site/card",
      key: "card",
      to: city,
      body: { name: "Kai Chen", bio: "Science editor.", links: [] },
    });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: { kind: "garden" },
    });
    await s.write({
      type: "site/page",
      key: "editorial",
      to: city,
      body: { title: "Editorial Standards", text: "Primary sources and verifiable citations." },
    });
  });

  await signIn(speaker, false);
  const coverBytes = webpVp8x(1280, 720);
  const coverRef = blobCid(coverBytes);
  blobs.push(coverBytes);

  const zhManuscriptBytes = utf8(
    JSON.stringify({
      lang: "zh-Hans",
      title: "细胞重编程递送载体",
      lead: "多顺反子瞬时表达如何在保留细胞身份的同时逆转表观遗传年龄。",
      sections: [
        {
          slide: 1,
          t: 0,
          title: "瞬时脉冲动力学",
          paragraphs: [
            { t: 0, text: "脉冲窗口控制去分化风险。" },
            { t: 1000, kind: "sub", text: "剂量边界" },
            { t: 2000, kind: "point", text: "保留谱系记忆" },
            { t: 3000, kind: "point", text: "抑制致瘤通路" },
          ],
        },
      ],
    }),
  );
  const zhCid = blobCid(zhManuscriptBytes);
  blobs.push(zhManuscriptBytes);

  const enManuscriptBytes = utf8(
    JSON.stringify({
      lang: "en",
      title: "Cellular Reprogramming Vectors",
      lead: "How transient polycistronic pulses reverse epigenetic age without erasing somatic identity.",
      sections: [
        {
          slide: 1,
          t: 0,
          title: "Pulse Kinetics",
          paragraphs: [
            { t: 0, text: "Controlled expression windows bound dedifferentiation risk.", marks: [[0, 10]] },
            { t: 1000, kind: "sub", text: "Dosage Thresholds" },
            { t: 2000, kind: "point", text: "Preserve somatic lineage memory" },
            { t: 3000, kind: "point", text: "Avoid teratoma formation" },
            { t: 4000, kind: "step", text: "Prime chromatin accessibility" },
            { t: 5000, kind: "step", text: "Withdraw vector before commitment loss" },
            { t: 6000, kind: "quote", text: "Age reversal and identity retention are separable.", cite: "Dr. Mira Lin" },
            { t: 7000, kind: "figure", slide: 1, text: "Figure 1: Methylation clock trajectory across pulse cycles." },
          ],
        },
      ],
    }),
  );
  const enCid = blobCid(enManuscriptBytes);
  blobs.push(enManuscriptBytes);

  const rawPhotoBytes = webpVp8x(800, 600);
  const rawPhotoCid = blobCid(rawPhotoBytes);
  blobs.push(rawPhotoBytes);

  const evRef = `${speaker.did}~reprog-symposium`;
  const topicRef = `${speaker.did}~epigenetics`;
  const emptyTopicRef = `${speaker.did}~empty-topic`;
  const photoRef = `${speaker.did}~whiteboard-photo`;
  const deckRef = `${speaker.did}~reprog-slides`;
  const workRef = "work:cell-reprog";

  await granted(["ev/event", "arc/channel", "arc/connect", "arc/file", "arc/deck", "arc/article"], async (s) => {
    await s.write({
      type: "ev/event",
      key: "reprog-symposium",
      to: city,
      body: {
        title: "Epigenetic Reprogramming Symposium",
        start: 1_796_100_000_000,
        end: 1_796_107_200_000,
        tz: "UTC",
        place: "Auditorium Hall A",
        about: "Deep dive into partial cellular reprogramming vectors and safety assays.",
        scope: "public",
        agenda: [{ at: 1_796_100_000_000, title: "Keynote", who: "Dr. Mira Lin", by: speaker.did }],
        coverFile: { $type: "blob", ref: coverRef, mime: "image/webp", size: coverBytes.length },
      },
    });
    await s.write({
      type: "arc/channel",
      key: "epigenetics",
      to: city,
      body: { title: "Epigenetics & Aging", about: "Research notes on cellular aging.", owner: city },
    });
    await s.write({
      type: "arc/channel",
      key: "empty-topic",
      to: city,
      body: { title: "Empty Topic Archive", about: "No works yet.", owner: city },
    });
    await s.write({
      type: "arc/file",
      key: "whiteboard-photo",
      to: city,
      body: {
        kind: "image",
        title: "Whiteboard Kinetics Sketch",
        about: "Raw session photo.",
        event: evRef,
        w: 800,
        h: 600,
        file: {
          cid: rawPhotoCid.toString(),
          type: "image/webp",
          size: rawPhotoBytes.length,
          blob: { $type: "blob", ref: rawPhotoCid, mime: "image/webp", size: rawPhotoBytes.length },
        },
      },
    });
    await s.write({
      type: "arc/deck",
      key: "reprog-slides",
      to: city,
      body: {
        title: "Reprogramming Deck Replay",
        pages: 8,
        files: [],
        event: evRef,
        about: "Raw slide deck.",
      },
    });
    await s.write({
      type: "arc/article",
      key: "cell-reprog:zh-Hans",
      to: city,
      body: {
        kind: "recap",
        work: "cell-reprog",
        deck: deckRef,
        title: "细胞重编程递送载体",
        event: evRef,
        from: [photoRef, deckRef],
        pages: 8,
        creator: [
          { did: speaker.did, name: "Dr. Mira Lin", roleName: "Speaker" },
          { did: editor.did, name: "Kai Chen", roleName: "Editor" },
        ],
        cover: {
          cid: coverRef.toString(),
          type: "image/webp",
          size: coverBytes.length,
          w: 1280,
          h: 720,
          blob: { $type: "blob", ref: coverRef, mime: "image/webp", size: coverBytes.length },
        },
        lang: "zh-Hans",
        file: zhCid.toString(),
        size: zhManuscriptBytes.length,
        blob: { $type: "blob", ref: zhCid, mime: "application/json", size: zhManuscriptBytes.length },
      },
    });
    await s.write({
      type: "arc/article",
      key: "cell-reprog:en",
      to: city,
      body: {
        kind: "recap",
        work: "cell-reprog",
        deck: deckRef,
        title: "细胞重编程递送载体",
        event: evRef,
        from: [photoRef, deckRef],
        pages: 8,
        creator: [
          { did: speaker.did, name: "Dr. Mira Lin", roleName: "Speaker" },
          { did: editor.did, name: "Kai Chen", roleName: "Editor" },
        ],
        lang: "en",
        file: enCid.toString(),
        size: enManuscriptBytes.length,
        blob: { $type: "blob", ref: enCid, mime: "application/json", size: enManuscriptBytes.length },
      },
    });
    await s.write({
      type: "arc/connect",
      key: "conn-topic-recap",
      to: city,
      body: { chan: topicRef, to: workRef },
    });
  });

  const opts: HostOptions = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  for (const bytes of blobs) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }

  const BOT_UA = "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)";
  const fetchPage = (uri: string, ua: string | undefined = BOT_UA) =>
    fetch(`${origin}/.well-known/pol-head/page`, {
      headers: { "x-original-uri": uri, ...(ua ? { "user-agent": ua } : {}) },
    });
  const browserHomeHtml = await (
    await fetch(`${origin}/.well-known/pol-head/page`, {
      headers: {
        "x-original-uri": "/",
        "user-agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15",
      },
    })
  ).text();
  expect(browserHomeHtml).toContain('<main id="app"></main>');
  expect(browserHomeHtml).not.toContain("data-pol-ssr");
  const parseJsonLd = (html: string): { "@context": string; "@graph": Record<string, unknown>[] } => {
    const raw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "{}";
    return JSON.parse(raw) as { "@context": string; "@graph": Record<string, unknown>[] };
  };

  const recapShortCode = toHex(sha256(utf8(workRef))).slice(0, 10);
  const expectedCanonicalSlug = `cellular-reprogramming-vectors-${recapShortCode}`;
  const expectedCanonicalPath = `/archive/b/${expectedCanonicalSlug}`;
  const topicShortCode = toHex(sha256(utf8(topicRef))).slice(0, 10);
  const emptyTopicShortCode = toHex(sha256(utf8(emptyTopicRef))).slice(0, 10);
  const photoShortCode = toHex(sha256(utf8(photoRef))).slice(0, 10);
  const deckShortCode = toHex(sha256(utf8(deckRef))).slice(0, 10);

  for (const aliasUri of [
    `/archive/b/${recapShortCode}`,
    `/archive/b/${expectedCanonicalSlug}`,
    `/archive/c/${topicShortCode}/b/${recapShortCode}`,
    `/plaza/work/${encodeURIComponent(workRef)}`,
  ]) {
    const res = await fetchPage(aliasUri);
    expect(res.status, aliasUri).toBe(200);
    expect(res.headers.get("x-robots-tag"), aliasUri).toBeNull();
    const html = await res.text();
    expect(html, aliasUri).toContain(`<link rel="canonical" href="${origin}${expectedCanonicalPath}">`);
    expect(html, aliasUri).toContain(`<meta property="og:url" content="${origin}${expectedCanonicalPath}">`);
  }

  const recapEnHtml = await (await fetchPage(expectedCanonicalPath)).text();
  expect(recapEnHtml).toContain('<html lang="en">');
  expect(recapEnHtml).toContain("<title>Cellular Reprogramming Vectors · Harbor Commons</title>");
  expect(recapEnHtml).toContain(`<link rel="alternate" hreflang="en" href="${origin}${expectedCanonicalPath}">`);
  expect(recapEnHtml).toContain(`<link rel="alternate" hreflang="zh-Hans" href="${origin}${expectedCanonicalPath}?article=zh-Hans">`);
  expect(recapEnHtml).toContain(`<link rel="alternate" hreflang="x-default" href="${origin}${expectedCanonicalPath}">`);
  expect(recapEnHtml).toContain('<nav aria-label="Breadcrumb">');
  expect(recapEnHtml).toContain('Speaker: <a href="/@mira">Dr. Mira Lin</a>');
  expect(recapEnHtml).not.toContain('href="/@kai"');
  expect(recapEnHtml).toContain("<h2>Pulse Kinetics</h2>");
  expect(recapEnHtml).toContain("<h3>Dosage Thresholds</h3>");
  expect(recapEnHtml).toContain("<strong>Controlled</strong>");
  expect(recapEnHtml).toContain("<ul><li>Preserve somatic lineage memory</li><li>Avoid teratoma formation</li></ul>");
  expect(recapEnHtml).toContain("<ol><li>Prime chromatin accessibility</li><li>Withdraw vector before commitment loss</li></ol>");
  expect(recapEnHtml).toContain(
    "<blockquote><p>Age reversal and identity retention are separable.</p><cite>Dr. Mira Lin</cite></blockquote>",
  );
  expect(recapEnHtml).toContain("<figure><figcaption>Figure 1: Methylation clock trajectory across pulse cycles.</figcaption></figure>");
  expect(recapEnHtml).toContain("/events/epigenetic-reprogramming-symposium-");
  expect(recapEnHtml).toContain(`/archive/c/epigenetics-aging-${topicShortCode}`);

  const recapLd = parseJsonLd(recapEnHtml);
  expect(recapLd["@context"]).toBe("https://schema.org");
  const articleNode = recapLd["@graph"].find((n) => n["@type"] === "Article");
  expect(articleNode).toMatchObject({
    "@type": "Article",
    headline: "Cellular Reprogramming Vectors",
    inLanguage: "en",
    url: `${origin}${expectedCanonicalPath}`,
    publisher: { "@id": `${origin}/#organization` },
    author: [{ "@type": "Person", "@id": `${origin}/@mira#person`, name: "Dr. Mira Lin", url: `${origin}/@mira` }],
  });
  expect(articleNode).not.toHaveProperty("editor");
  expect(recapLd["@graph"].some((n) => n["@type"] === "BreadcrumbList")).toBe(true);

  const recapZhHtml = await (await fetchPage(`${expectedCanonicalPath}?article=zh-Hans`)).text();
  expect(recapZhHtml).toContain('<html lang="zh-Hans">');
  expect(recapZhHtml).toContain("<title>细胞重编程递送载体 · Harbor Commons</title>");
  expect(recapZhHtml).toContain(`<link rel="canonical" href="${origin}${expectedCanonicalPath}?article=zh-Hans">`);
  expect(recapZhHtml).toContain("<h2>瞬时脉冲动力学</h2>");
  expect(recapZhHtml).toContain("<h3>剂量边界</h3>");
  expect(recapZhHtml).toContain("<ul><li>保留谱系记忆</li><li>抑制致瘤通路</li></ul>");

  for (const rawBlockCode of [photoShortCode, deckShortCode]) {
    const rawRes = await fetchPage(`/archive/b/${rawBlockCode}`);
    expect(rawRes.headers.get("x-robots-tag"), rawBlockCode).toBe("noindex");
    const rawHtml = await rawRes.text();
    expect(rawHtml).toContain('<meta name="robots" content="noindex">');
    expect(rawHtml).toContain(`<a href="${expectedCanonicalPath}">Cellular Reprogramming Vectors</a>`);
  }

  const topicRes = await fetchPage(`/archive/c/${topicShortCode}`);
  expect(topicRes.headers.get("x-robots-tag")).toBeNull();
  const topicHtml = await topicRes.text();
  expect(topicHtml).toContain(`<link rel="canonical" href="${origin}/archive/c/epigenetics-aging-${topicShortCode}">`);
  expect(topicHtml).toContain(`<a href="${expectedCanonicalPath}">Cellular Reprogramming Vectors</a>`);
  expect(parseJsonLd(topicHtml)["@graph"].some((n) => n["@type"] === "CollectionPage")).toBe(true);

  const emptyTopicRes = await fetchPage(`/archive/c/${emptyTopicShortCode}`);
  expect(emptyTopicRes.headers.get("x-robots-tag")).toBe("noindex");
  expect(await emptyTopicRes.text()).toContain('<meta name="robots" content="noindex">');

  const homeRes = await fetchPage("/");
  expect(homeRes.headers.get("x-robots-tag")).toBeNull();
  const homeHtml = await homeRes.text();
  expect(homeHtml).toContain("<title>Harbor Commons — Open research city</title>");
  expect(homeHtml).toContain('<meta property="og:title" content="Harbor Commons — Open research city">');
  expect(homeHtml).toContain('<meta name="twitter:title" content="Harbor Commons — Open research city">');
  expect(homeHtml).toContain('<meta property="og:site_name" content="Harbor Commons">');
  expect(homeHtml).toContain('<meta name="application-name" content="Harbor Commons">');
  expect(homeHtml).toContain('<meta property="og:type" content="website">');
  expect(homeHtml).toContain(`<link rel="canonical" href="${origin}/">`);
  expect(homeHtml).toContain('<a href="/events">Events</a>');
  expect(homeHtml).toContain('<a href="/archive">Archive</a>');
  expect(homeHtml).toContain("Epigenetic Reprogramming Symposium");
  expect(homeHtml).toContain(`<a href="${expectedCanonicalPath}">Cellular Reprogramming Vectors</a>`);
  expect(homeHtml).toContain('<a href="/@mira">Dr. Mira Lin</a>');
  const homeLd = parseJsonLd(homeHtml);
  expect(homeLd["@graph"]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ "@type": "Organization", "@id": `${origin}/#organization`, name: "Harbor Commons" }),
      expect.objectContaining({
        "@type": "WebSite",
        "@id": `${origin}/#website`,
        name: "Harbor Commons",
        publisher: { "@id": `${origin}/#organization` },
      }),
    ]),
  );

  const eventsDirHtml = await (await fetchPage("/events")).text();
  expect(eventsDirHtml).toContain("<title>Events · Harbor Commons</title>");
  expect(eventsDirHtml).toContain(`<link rel="canonical" href="${origin}/events">`);
  expect(eventsDirHtml).toContain("Epigenetic Reprogramming Symposium");
  expect(parseJsonLd(eventsDirHtml)["@graph"].some((n) => n["@type"] === "CollectionPage")).toBe(true);

  const archiveDirHtml = await (await fetchPage("/archive")).text();
  expect(archiveDirHtml).toContain("<title>Archive · Harbor Commons</title>");
  expect(archiveDirHtml).toContain(`<link rel="canonical" href="${origin}/archive">`);
  expect(archiveDirHtml).toContain("Cellular Reprogramming Vectors");
  expect(parseJsonLd(archiveDirHtml)["@graph"].some((n) => n["@type"] === "CollectionPage")).toBe(true);

  const eventDetailHtml = await (await fetchPage(`/events/${encodeURIComponent(evRef)}`)).text();
  expect(eventDetailHtml).toMatch(new RegExp(`<link rel="canonical" href="${origin}/events/epigenetic-reprogramming-symposium-[^"]+">`));
  expect(eventDetailHtml).toContain("Auditorium Hall A");
  expect(eventDetailHtml).toContain(`<a href="${expectedCanonicalPath}">Cellular Reprogramming Vectors</a>`);
  const eventNode = parseJsonLd(eventDetailHtml)["@graph"].find((n) => n["@type"] === "Event");
  expect(eventNode).toMatchObject({
    "@type": "Event",
    name: "Epigenetic Reprogramming Symposium",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location: { "@type": "Place", name: "Auditorium Hall A", address: "Auditorium Hall A" },
    organizer: {
      "@type": "Organization",
      "@id": `${origin}/#organization`,
      name: "Harbor Commons",
      url: `${origin}/`,
    },
  });
  expect(eventNode?.offers).toBeUndefined();
  expect(typeof eventNode?.image).toBe("string");
  expect(typeof eventNode?.startDate).toBe("string");
  expect(typeof eventNode?.endDate).toBe("string");

  const hybridEvRef = `${speaker.did}~hybrid-workshop`;
  const onlineEvRef = `${speaker.did}~online-seminar`;
  await granted(["ev/event"], async (s) => {
    await s.write({
      type: "ev/event",
      key: "hybrid-workshop",
      to: city,
      body: {
        title: "Hybrid Bio-Compute Workshop",
        start: 1_796_120_000_000,
        end: 1_796_123_600_000,
        tz: "UTC",
        place: "Lab Studio 3",
        link: "https://meet.example.org/bio-compute",
        image: "https://cdn.example.org/posters/bio-compute.jpg",
        about: "Hands-on hybrid session.",
        scope: "public",
      },
    });
    await s.write({
      type: "ev/event",
      key: "online-seminar",
      to: city,
      body: {
        title: "Remote Protocol Seminar",
        start: 1_796_130_000_000,
        end: 1_796_133_600_000,
        tz: "UTC",
        place: "",
        about: "Virtual protocol reading group.",
        scope: "public",
      },
    });
  });

  await vi.waitFor(async () => {
    const res = await fetchPage(`/events/${encodeURIComponent(hybridEvRef)}`);
    expect(res.status).toBe(200);
  });
  const hybridHtml = await (await fetchPage(`/events/${encodeURIComponent(hybridEvRef)}`)).text();
  const hybridNode = parseJsonLd(hybridHtml)["@graph"].find((n) => n["@type"] === "Event");
  expect(hybridNode).toMatchObject({
    "@type": "Event",
    name: "Hybrid Bio-Compute Workshop",
    eventAttendanceMode: "https://schema.org/MixedEventAttendanceMode",
    location: [
      { "@type": "Place", name: "Lab Studio 3", address: "Lab Studio 3" },
      { "@type": "VirtualLocation", url: "https://meet.example.org/bio-compute" },
    ],
    image: "https://cdn.example.org/posters/bio-compute.jpg",
    organizer: {
      "@type": "Organization",
      "@id": `${origin}/#organization`,
      name: "Harbor Commons",
      url: `${origin}/`,
    },
  });
  expect(hybridNode?.offers).toBeUndefined();

  const validLogoPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAARElEQVR4nO3PQREAAAgDINc/9K3h4Qc0J3Tu5pwZECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIECBAgAABAgQIPBMLCzAAAZp8nZ0AAAAASUVORK5CYII=";
  expect(
    await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, {
      name: "Harbor Commons",
      tagline: "Open research city",
      about: "A federated city for public talks and long-form writing.",
      logo: validLogoPng,
    }),
  ).toBe("ok");
  await vi.waitFor(async () => {
    const res = await fetchPage(`/events/${encodeURIComponent(onlineEvRef)}`);
    expect(res.status).toBe(200);
  });
  const onlineHtml = await (await fetchPage(`/events/${encodeURIComponent(onlineEvRef)}`)).text();
  const onlineNode = parseJsonLd(onlineHtml)["@graph"].find((n) => n["@type"] === "Event");
  expect(onlineNode).toMatchObject({
    "@type": "Event",
    name: "Remote Protocol Seminar",
    eventAttendanceMode: "https://schema.org/OnlineEventAttendanceMode",
    location: { "@type": "VirtualLocation", url: expect.stringMatching(new RegExp(`^${origin}/events/remote-protocol-seminar-`)) },
    image: expect.stringMatching(new RegExp(`^${origin}/\\.well-known/pol-head/og\\.png\\?v=[0-9a-f]{16}$`)),
    organizer: {
      "@type": "Organization",
      "@id": `${origin}/#organization`,
      name: "Harbor Commons",
      url: `${origin}/`,
    },
  });

  const miraHtml = await (await fetchPage("/@mira")).text();
  expect(miraHtml).toContain("<title>Dr. Mira Lin</title>");
  expect(miraHtml).not.toContain("head-xss");
  expect(miraHtml).not.toContain("body-xss");
  expect(miraHtml).not.toContain("svg-hidden-noise");
  expect(miraHtml).not.toContain("noscript-hidden-noise");
  expect(miraHtml).not.toContain("template-hidden-noise");
  expect(miraHtml).not.toContain("<script>alert(9)</script>");
  expect(miraHtml).toContain("&lt;/article&gt;&lt;script&gt;alert(9)&lt;/script&gt;");
  expect(miraHtml).toContain(`<a href="${expectedCanonicalPath}">Cellular Reprogramming Vectors</a>`);
  const ssrInner = /<article data-pol-ssr="1">([\s\S]*?)<\/article>/.exec(miraHtml)?.[1] ?? "";
  const withoutWorksSection = ssrInner.replace(/<section><h2>Published Works<\/h2>[\s\S]*?<\/section>/, "");
  expect(Buffer.byteLength(withoutWorksSection, "utf8")).toBeLessThanOrEqual(16_500);

  const miraLd = parseJsonLd(miraHtml);
  expect(miraLd["@graph"]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ "@type": "ProfilePage", mainEntity: { "@id": `${origin}/@mira#person` } }),
      expect.objectContaining({
        "@type": "Person",
        "@id": `${origin}/@mira#person`,
        name: "Dr. Mira Lin",
        alternateName: "@mira",
        url: `${origin}/@mira`,
        memberOf: { "@id": `${origin}/#organization` },
        sameAs: expect.arrayContaining([
          "https://orcid.org/0000-0002-1825-0097",
          "https://github.com/miralin",
          "https://x.com/miralin_bio",
          "https://www.linkedin.com/in/miralin",
        ]),
      }),
    ]),
  );

  const settingsRes = await fetchPage("/settings");
  expect(settingsRes.status).toBe(200);
  expect(settingsRes.headers.get("x-robots-tag")).toBe("noindex");
  const settingsHtml = await settingsRes.text();
  expect(settingsHtml).toContain("<title>Harbor Commons</title>");
  expect(settingsHtml).toContain('<meta property="og:type" content="website">');
  expect(settingsHtml).toContain('<meta name="robots" content="noindex">');
  expect(settingsHtml).not.toContain('<link rel="canonical"');

  for (const missingPath of ["/@smoke-check", "/@mira/no-such-subpage", "/does-not-exist-xyz"]) {
    const missingRes = await fetchPage(missingPath);
    expect(missingRes.status, missingPath).toBe(404);
    expect(missingRes.headers.get("x-robots-tag"), missingPath).toBe("noindex");
    const missingHtml = await missingRes.text();
    expect(missingHtml, missingPath).toContain("<title>Harbor Commons</title>");
    expect(missingHtml, missingPath).toContain('<meta name="robots" content="noindex">');
    expect(missingHtml, missingPath).not.toContain('<link rel="canonical"');
  }

  const sitemapBefore = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapBefore).toContain(`<loc>${origin}/</loc>`);
  expect(sitemapBefore).toContain(`<loc>${origin}/events</loc>`);
  expect(sitemapBefore).toContain(`<loc>${origin}/archive</loc>`);
  expect(sitemapBefore).toContain(`<loc>${origin}${expectedCanonicalPath}</loc>`);
  expect(sitemapBefore).toContain(`<loc>${origin}${expectedCanonicalPath}?article=zh-Hans</loc>`);
  expect(sitemapBefore).toContain(`<loc>${origin}/archive/c/epigenetics-aging-${topicShortCode}</loc>`);
  expect(sitemapBefore).not.toContain(emptyTopicShortCode);
  expect(sitemapBefore).not.toContain(`/archive/b/${photoShortCode}`);
  expect(sitemapBefore).not.toContain(`/archive/b/${deckShortCode}`);
  expect(sitemapBefore).toContain(`<loc>${origin}/@mira</loc>`);
  expect(sitemapBefore).toContain(`<loc>${origin}/@mira/notes</loc>`);
  expect(sitemapBefore).not.toContain("/404");

  await granted([...NAME, "site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  const sitemapAfterOff = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapAfterOff).not.toContain("/@mira");
  const miraOffRes = await fetchPage("/@mira");
  expect(miraOffRes.headers.get("x-robots-tag")).toBe("noindex");

  expect(await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, { name: "Harbor Commons", listed: false })).toBe("ok");
  const sitemapUnlisted = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapUnlisted).not.toContain("<url>");
});

test("Markdown twins, Accept content negotiation, llms.txt, <512KB llms-full.txt, Atom/JSON feeds, AgentMap v2, and 404 privacy guards", async () => {
  await start(
    {},
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Default</title><link rel="icon" href="/icon-192.png"></head><body><main id="app"></main></body></html>',
  );
  expect(
    await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, {
      name: "Harbor Commons",
      tagline: "Open research city",
      about: "A federated city for public talks and long-form writing.",
    }),
  ).toBe("ok");

  const speaker = await person();
  await signIn(speaker);
  await appoint(speaker.did);
  await take("mira");

  const blobs: Uint8Array[] = [];
  const speakerFiles: Record<string, ValueMap> = {};
  const addFile = (path: string, bytes: Uint8Array, mime = "text/html") => {
    const ref = blobCid(bytes);
    speakerFiles[path] = { hash: ref.toString(), mime, size: bytes.length, blob: { $type: "blob", ref, mime, size: bytes.length } };
    blobs.push(bytes);
  };
  addFile(
    "/index.html",
    utf8(
      '<!doctype html><html lang="en"><head><title>Dr. Mira Lin</title><meta name="description" content="Epigenetic reprogramming researcher."><link rel="me" href="https://orcid.org/0000-0002-1825-0097"></head><body><h1>Dr. Mira Lin</h1><h2>Lab Focus</h2><p>Studying partial reprogramming vectors.</p><p><a href="https://github.com/miralin">GitHub</a> <a href="https://x.com/miralin_bio">X</a></p></body></html>',
    ),
  );
  addFile(
    "/notes.html",
    utf8(
      '<!doctype html><html lang="en"><head><title>Lab Notes</title></head><body><h1>Lab Notes</h1><p>Bench protocols and safety assays.</p></body></html>',
    ),
  );

  await granted([...NAME, "site/index"], async (s) => {
    await s.write({
      type: "site/card",
      key: "card",
      to: city,
      body: {
        name: "Dr. Mira Lin",
        bio: "Epigenetic reprogramming researcher.",
        links: [{ label: "LinkedIn", url: "https://www.linkedin.com/in/miralin" }],
      },
    });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: { kind: "static", files: speakerFiles },
    });
  });

  const editor = await person();
  await signIn(editor);
  await take("kai");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({
      type: "site/card",
      key: "card",
      to: city,
      body: { name: "Kai Chen", bio: "Science editor.", links: [{ kind: "github", value: "kaichen" }] },
    });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: { kind: "garden" },
    });
    await s.write({
      type: "site/page",
      key: "editorial",
      to: city,
      body: { title: "Editorial Standards", text: "Primary sources and verifiable citations." },
    });
  });

  const guestRevoked = await person();
  await signIn(guestRevoked, false);
  await take("guestrev");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Revoked Guest", bio: "Temporary page." } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
  });

  await signIn(speaker, false);
  await granted([GARDEN_REVOKE_TYPE], (s) =>
    s.write({ type: GARDEN_REVOKE_TYPE, key: guestRevoked.did, to: city, body: { reason: "expired guest" } }),
  );

  const zhManuscriptBytes = utf8(
    JSON.stringify({
      lang: "zh-Hans",
      title: "细胞重编程递送载体",
      lead: "多顺反子瞬时表达如何在保留细胞身份的同时逆转表观遗传年龄。",
      sections: [
        {
          slide: 1,
          t: 15000,
          title: "瞬时脉冲动力学",
          paragraphs: [
            { t: 15000, text: "脉冲窗口控制去分化风险。" },
            { t: 18000, kind: "point", text: "保留谱系记忆" },
          ],
        },
      ],
    }),
  );
  const zhCid = blobCid(zhManuscriptBytes);
  blobs.push(zhManuscriptBytes);

  const enManuscriptBytes = utf8(
    JSON.stringify({
      lang: "en",
      title: "Cellular Reprogramming Vectors",
      lead: "How transient polycistronic pulses reverse epigenetic age without erasing somatic identity.",
      sections: [
        {
          slide: 1,
          t: 12000,
          title: "Pulse Kinetics",
          paragraphs: [
            { t: 12000, text: "Controlled expression windows bound dedifferentiation risk.", marks: [[0, 10]] },
            { t: 13000, kind: "sub", text: "Dosage Thresholds" },
            { t: 14000, kind: "point", text: "Preserve somatic lineage memory" },
            { t: 15000, kind: "point", text: "Avoid teratoma formation" },
            { t: 16000, kind: "step", text: "Prime chromatin accessibility" },
            { t: 17000, kind: "step", text: "Withdraw vector before commitment loss" },
            { t: 18000, kind: "quote", text: "Age reversal and identity retention are separable.", cite: "Dr. Mira Lin" },
            { t: 19000, kind: "figure", slide: 1, text: "Figure 1: Methylation clock trajectory." },
          ],
        },
      ],
    }),
  );
  const enCid = blobCid(enManuscriptBytes);
  blobs.push(enManuscriptBytes);

  const essayBytes = utf8(
    JSON.stringify({
      lang: "en",
      title: "Open Protocol Archives",
      lead: "Why local-first research cities keep signed primary manuscripts.",
      sections: [
        {
          slide: 0,
          t: 0,
          title: "Verifiable Provenance",
          paragraphs: [{ t: 0, text: "Every edition carries cryptographic attribution." }],
        },
      ],
    }),
  );
  const essayCid = blobCid(essayBytes);
  blobs.push(essayBytes);

  const rawPhotoBytes = webpVp8x(800, 600);
  const rawPhotoCid = blobCid(rawPhotoBytes);
  blobs.push(rawPhotoBytes);

  const evRef = `${speaker.did}~reprog-symposium`;
  const secretEvRef = `${speaker.did}~private-salon`;
  const topicRef = `${speaker.did}~epigenetics`;
  const emptyTopicRef = `${speaker.did}~empty-topic`;
  const photoRef = `${speaker.did}~whiteboard-photo`;
  const deckRef = `${speaker.did}~reprog-slides`;
  const workRef = "work:cell-reprog";

  await granted(["ev/event", "arc/channel", "arc/connect", "arc/file", "arc/deck", "arc/article"], async (s) => {
    await s.write({
      type: "ev/event",
      key: "reprog-symposium",
      to: city,
      body: {
        title: "Epigenetic Reprogramming Symposium",
        start: 1_796_100_000_000,
        end: 1_796_107_200_000,
        tz: "UTC",
        place: "Auditorium Hall A",
        about: "Deep dive into partial cellular reprogramming vectors and safety assays.",
        scope: "public",
        agenda: [{ at: 1_796_100_000_000, title: "Keynote", who: "Dr. Mira Lin", by: speaker.did }],
      },
    });
    await s.write({
      type: "ev/event",
      key: "private-salon",
      to: city,
      body: {
        title: "Private Link-Only Salon",
        start: 1_796_110_000_000,
        end: 1_796_113_600_000,
        tz: "UTC",
        place: "Room B",
        about: "Unlisted link session.",
        scope: "link",
      },
    });
    await s.write({
      type: "arc/channel",
      key: "epigenetics",
      to: city,
      body: { title: "Epigenetics & Aging", about: "Research notes on cellular aging.", owner: city },
    });
    await s.write({
      type: "arc/channel",
      key: "empty-topic",
      to: city,
      body: { title: "Empty Topic Archive", about: "No works yet.", owner: city },
    });
    await s.write({
      type: "arc/file",
      key: "whiteboard-photo",
      to: city,
      body: {
        kind: "image",
        title: "Whiteboard Kinetics Sketch",
        about: "Raw session photo.",
        event: evRef,
        w: 800,
        h: 600,
        file: {
          cid: rawPhotoCid.toString(),
          type: "image/webp",
          size: rawPhotoBytes.length,
          blob: { $type: "blob", ref: rawPhotoCid, mime: "image/webp", size: rawPhotoBytes.length },
        },
      },
    });
    await s.write({
      type: "arc/deck",
      key: "reprog-slides",
      to: city,
      body: {
        title: "Reprogramming Deck Replay",
        pages: 8,
        files: [],
        event: evRef,
        about: "Raw slide deck.",
      },
    });
    await s.write({
      type: "arc/article",
      key: "cell-reprog:zh-Hans",
      to: city,
      body: {
        kind: "recap",
        work: "cell-reprog",
        deck: deckRef,
        title: "细胞重编程递送载体",
        event: evRef,
        from: [photoRef, deckRef],
        pages: 8,
        creator: [
          { did: speaker.did, name: "Dr. Mira Lin", roleName: "Speaker" },
          { did: editor.did, name: "Kai Chen", roleName: "Editor" },
        ],
        lang: "zh-Hans",
        file: zhCid.toString(),
        size: zhManuscriptBytes.length,
        blob: { $type: "blob", ref: zhCid, mime: "application/json", size: zhManuscriptBytes.length },
      },
    });
    await s.write({
      type: "arc/article",
      key: "cell-reprog:en",
      to: city,
      body: {
        kind: "recap",
        work: "cell-reprog",
        deck: deckRef,
        title: "细胞重编程递送载体",
        event: evRef,
        from: [photoRef, deckRef],
        pages: 8,
        creator: [
          { did: speaker.did, name: "Dr. Mira Lin", roleName: "Speaker" },
          { did: editor.did, name: "Kai Chen", roleName: "Editor" },
        ],
        lang: "en",
        file: enCid.toString(),
        size: enManuscriptBytes.length,
        blob: { $type: "blob", ref: enCid, mime: "application/json", size: enManuscriptBytes.length },
      },
    });
    await s.write({
      type: "arc/article",
      key: "open-protocol-archives",
      to: city,
      body: {
        kind: "article",
        title: "Open Protocol Archives",
        creator: [{ did: editor.did, name: "Kai Chen", roleName: "Author" }],
        lang: "en",
        file: essayCid.toString(),
        size: essayBytes.length,
        blob: { $type: "blob", ref: essayCid, mime: "application/json", size: essayBytes.length },
      },
    });
    await s.write({
      type: "arc/connect",
      key: "conn-topic-recap",
      to: city,
      body: { chan: topicRef, to: workRef },
    });
  });

  const opts: HostOptions = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  for (const bytes of blobs) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }

  const askPage = (uri: string, accept?: string) =>
    fetch(`${origin}/.well-known/pol-head/page`, {
      headers: { "x-original-uri": uri, ...(accept ? { accept } : {}) },
    });

  const recapShortCode = toHex(sha256(utf8(workRef))).slice(0, 10);
  const recapSlug = `cellular-reprogramming-vectors-${recapShortCode}`;
  const recapPath = `/archive/b/${recapSlug}`;
  const essayBlockRef = `article:${speaker.did}~open-protocol-archives`;
  const essayShortCode = toHex(sha256(utf8(essayBlockRef))).slice(0, 10);
  const essaySlug = `open-protocol-archives-${essayShortCode}`;
  const topicShortCode = toHex(sha256(utf8(topicRef))).slice(0, 10);
  const topicSlug = `epigenetics-aging-${topicShortCode}`;
  const emptyTopicShortCode = toHex(sha256(utf8(emptyTopicRef))).slice(0, 10);
  const eventChanCode = toHex(sha256(utf8(evRef))).slice(0, 10);
  const photoShortCode = toHex(sha256(utf8(photoRef))).slice(0, 10);
  const deckShortCode = toHex(sha256(utf8(deckRef))).slice(0, 10);

  const homeHtmlRes = await askPage("/", "text/html,application/xhtml+xml,*/*;q=0.8");
  expect(homeHtmlRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(homeHtmlRes.headers.get("vary")).toBe("Accept, User-Agent");
  const homeHtml = await homeHtmlRes.text();
  expect(homeHtml).toContain(`<link rel="alternate" type="text/markdown" href="${origin}/index.md">`);
  expect(homeHtml).toContain(`<link rel="alternate" type="application/atom+xml" href="${origin}/feed.xml">`);

  const wildcardHtmlRes = await askPage(recapPath, "*/*");
  expect(wildcardHtmlRes.headers.get("content-type")).toBe("text/html; charset=utf-8");
  const recapHtml = await wildcardHtmlRes.text();
  expect(recapHtml).toContain(`<link rel="alternate" type="text/markdown" href="${origin}${recapPath}.md">`);
  expect(recapHtml).toContain(`<link rel="alternate" type="application/atom+xml" href="${origin}/feed.xml">`);

  const recapZhHtml = await (await askPage(`${recapPath}?article=zh-Hans`)).text();
  expect(recapZhHtml).toContain(`<link rel="alternate" type="text/markdown" href="${origin}${recapPath}.md?article=zh-Hans">`);

  const miraHtml = await (await askPage("/@mira")).text();
  expect(miraHtml).toContain(`<link rel="alternate" type="text/markdown" href="${origin}/@mira.md">`);
  expect(miraHtml).toContain(`<link rel="alternate" type="application/atom+xml" href="${origin}/@mira/feed.xml">`);

  const rawPhotoHtml = await (await askPage(`/archive/b/${photoShortCode}`)).text();
  expect(rawPhotoHtml).not.toContain('type="text/markdown"');
  expect(rawPhotoHtml).not.toContain('type="application/atom+xml"');

  for (const res of [
    await askPage(`${recapPath}.md`),
    await askPage(recapPath, "text/markdown"),
    await askPage(recapPath, "text/markdown, text/html;q=0.8"),
    await askPage(`/plaza/work/${encodeURIComponent(workRef)}.md`),
  ]) {
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    expect(res.headers.get("vary")).toBe("Accept, User-Agent");
    const md = await res.text();
    expect(res.headers.get("x-markdown-tokens")).toBe(String(Math.max(1, Math.ceil(md.length / 4))));
    expect(md).toContain('title: "Cellular Reprogramming Vectors"');
    expect(md).toContain(`url: "${origin}${recapPath}"`);
    expect(md).toContain('language: "en"');
    expect(md).toContain('speakers:\n  - "Dr. Mira Lin"');
    expect(md).toContain("published: ");
    expect(md).toContain("# Cellular Reprogramming Vectors");
    expect(md).toContain(`Speaker: [Dr. Mira Lin](${origin}/@mira.md)`);
    expect(md).not.toContain("Editor: ");
    expect(md).toContain("## Pulse Kinetics");
    expect(md).toContain("### Dosage Thresholds");
    expect(md).toContain("**Controlled** expression windows bound dedifferentiation risk.");
    expect(md).toContain("- Preserve somatic lineage memory\n\n- Avoid teratoma formation");
    expect(md).toContain("1. Prime chromatin accessibility\n\n2. Withdraw vector before commitment loss");
    expect(md).toContain("> Age reversal and identity retention are separable.\n> — Dr. Mira Lin");
    expect(md).toContain("![Figure 1: Methylation clock trajectory.](slide:1)");
    expect(md).not.toContain("[0:12]");
  }

  const recapZhMd = await (await askPage(`${recapPath}.md?article=zh-Hans`)).text();
  expect(recapZhMd).toContain('title: "细胞重编程递送载体"');
  expect(recapZhMd).toContain(`url: "${origin}${recapPath}?article=zh-Hans"`);
  expect(recapZhMd).toContain('language: "zh-Hans"');
  expect(recapZhMd).toContain("## 瞬时脉冲动力学");

  const essayMd = await (await askPage(`/archive/b/${essaySlug}.md`)).text();
  expect(essayMd).toContain('author: "Kai Chen"');
  expect(essayMd).toContain("## Verifiable Provenance");

  const homeMd = await (await askPage("/index.md")).text();
  expect(homeMd).toContain("# Harbor Commons");
  expect(homeMd).toContain(`- [Events](${origin}/events.md)`);
  expect(homeMd).toContain(`- [Cellular Reprogramming Vectors](${origin}${recapPath}.md)`);

  const eventsMd = await (await askPage("/events.md")).text();
  expect(eventsMd).toContain("# Events");
  expect(eventsMd).toContain("Epigenetic Reprogramming Symposium");
  expect(eventsMd).not.toContain("Private Link-Only Salon");

  const eventDetailMd = await (await askPage(`/events/${encodeURIComponent(evRef)}.md`)).text();
  expect(eventDetailMd).toContain("# Epigenetic Reprogramming Symposium");
  expect(eventDetailMd).toContain("- **Where**: Auditorium Hall A");
  expect(eventDetailMd).toContain("## Agenda");
  expect(eventDetailMd).toContain(`Keynote — [Dr. Mira Lin](${origin}/@mira.md)`);

  const archiveMd = await (await askPage("/archive.md")).text();
  expect(archiveMd).toContain("# Archive");
  expect(archiveMd).toContain(`- [Epigenetics & Aging](${origin}/archive/c/${topicSlug}.md)`);

  const topicMd = await (await askPage(`/archive/c/${topicSlug}.md`)).text();
  expect(topicMd).toContain("# Epigenetics & Aging");
  expect(topicMd).toContain(`- [Cellular Reprogramming Vectors](${origin}${recapPath}.md)`);

  const archiveEventMd = await (await askPage(`/archive/e/${eventChanCode}.md`)).text();
  expect(archiveEventMd).toContain("# Epigenetic Reprogramming Symposium");

  const miraMd = await (await askPage("/@mira.md")).text();
  expect(miraMd).toContain('author: "Dr. Mira Lin"');
  expect(miraMd).toContain("# Dr. Mira Lin");
  expect(miraMd).toContain("## Lab Focus");
  expect(miraMd).toContain("https://orcid.org/0000-0002-1825-0097");
  expect(miraMd).toContain(`- [Cellular Reprogramming Vectors](${origin}${recapPath}.md)`);

  const miraNotesMd = await (await askPage("/@mira/notes.md")).text();
  expect(miraNotesMd).toContain("# Lab Notes");
  expect(miraNotesMd).toContain("Bench protocols and safety assays.");

  const kaiMd = await (await askPage("/@kai.md")).text();
  expect(kaiMd).toContain("# Kai Chen");
  expect(kaiMd).not.toContain(recapPath);
  expect(kaiMd).toContain("## Editorial Standards");
  expect(kaiMd).toContain("Primary sources and verifiable citations.");

  for (const deniedMd of [
    `/archive/b/${photoShortCode}.md`,
    `/archive/b/${deckShortCode}.md`,
    `/archive/c/${emptyTopicShortCode}.md`,
    `/events/${encodeURIComponent(secretEvRef)}.md`,
    "/@guestrev.md",
    "/@nobody.md",
    "/@mira/no-such-page.md",
  ]) {
    expect((await askPage(deniedMd)).status, deniedMd).toBe(404);
  }
  expect((await askPage(`/archive/b/${photoShortCode}`, "text/markdown")).status).toBe(404);

  for (const llmsRes of [await fetch(`${origin}/.well-known/pol-head/llms.txt`), await askPage("/llms.txt")]) {
    expect(llmsRes.status).toBe(200);
    expect(llmsRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const llms = await llmsRes.text();
    expect(llms.startsWith("# Harbor Commons\n\n> Open research city")).toBe(true);
    expect(llms).toContain(`Official website: ${origin}/`);
    expect(llms).toContain("## Overview");
    expect(llms).toContain(`- [Website](${origin}/): Canonical web home for Harbor Commons`);
    expect(llms).toContain(`- [JSON Feed](${origin}/feed.json): JSON Feed 1.1 stream of public works and events`);
    expect(llms).toContain(`- [Sitemap](${origin}/sitemap.xml): Complete public URL index`);
    expect(llms).toContain(`- [Agent Map](${origin}/.well-known/agent.json): Read-only machine page directory`);
    expect(llms).toContain("## Featured Works");
    expect(llms).toContain("## Events");
    expect(llms).toContain("## Resident Creators");
    expect(llms).toContain(`${origin}${recapPath}.md`);
    expect(llms).toContain(`${origin}/@mira.md`);
    expect(llms).toContain(`${origin}/@mira/llms.txt`);
    expect(llms).not.toContain(photoShortCode);
    expect(llms).not.toContain(deckShortCode);
    expect(llms).not.toContain("Private Link-Only Salon");
    expect(llms).not.toContain("guestrev");
  }

  const creatorLlmsRes = await askPage("/@mira/llms.txt");
  expect(creatorLlmsRes.status).toBe(200);
  expect(creatorLlmsRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
  const miraLlms = await creatorLlmsRes.text();
  expect(miraLlms.startsWith("# Dr. Mira Lin (@mira)\n\n> Epigenetic reprogramming researcher.")).toBe(true);
  expect(miraLlms).toContain("## Profile");
  expect(miraLlms).toContain(`${origin}/@mira.md`);
  expect(miraLlms).toContain(`${origin}/@mira/notes.md`);
  expect(miraLlms).toContain("https://orcid.org/0000-0002-1825-0097");
  expect(miraLlms).toContain("https://github.com/miralin");
  expect(miraLlms).toContain("https://x.com/miralin_bio");
  expect(miraLlms).toContain("https://www.linkedin.com/in/miralin");
  expect(miraLlms).toContain("## Works & Talks");
  expect(miraLlms).toContain(`${origin}${recapPath}.md`);

  expect((await askPage("/@guestrev/llms.txt")).status).toBe(404);
  expect((await askPage("/@nobody/llms.txt")).status).toBe(404);

  for (const feedXmlRes of [await fetch(`${origin}/.well-known/pol-head/feed.xml`), await askPage("/feed.xml")]) {
    expect(feedXmlRes.status).toBe(200);
    expect(feedXmlRes.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
    const xml = await feedXmlRes.text();
    expect(xml).toContain('<feed xmlns="http://www.w3.org/2005/Atom">');
    expect(xml).toContain("<title>Harbor Commons</title>");
    expect(xml).toContain(`${origin}${recapPath}`);
    expect(xml).toContain("Epigenetic Reprogramming Symposium");
    expect(xml).not.toContain("Whiteboard Kinetics Sketch");
    expect(xml).not.toContain("Private Link-Only Salon");
  }

  for (const feedJsonRes of [await fetch(`${origin}/.well-known/pol-head/feed.json`), await askPage("/feed.json")]) {
    expect(feedJsonRes.status).toBe(200);
    expect(feedJsonRes.headers.get("content-type")).toBe("application/feed+json; charset=utf-8");
    const feed = (await feedJsonRes.json()) as {
      version: string;
      title: string;
      items: Array<{ id: string; title: string; content_html?: string }>;
    };
    expect(feed.version).toBe("https://jsonfeed.org/version/1.1");
    expect(feed.title).toBe("Harbor Commons");
    expect(feed.items.some((i) => i.title === "Cellular Reprogramming Vectors" && i.content_html?.includes("Pulse Kinetics"))).toBe(true);
    expect(feed.items.some((i) => i.title === "Epigenetic Reprogramming Symposium")).toBe(true);
    expect(feed.items.some((i) => i.title === "Whiteboard Kinetics Sketch")).toBe(false);
  }

  const miraFeedXmlRes = await askPage("/@mira/feed.xml");
  expect(miraFeedXmlRes.status).toBe(200);
  expect(miraFeedXmlRes.headers.get("content-type")).toBe("application/atom+xml; charset=utf-8");
  const miraFeedXml = await miraFeedXmlRes.text();
  expect(miraFeedXml).toContain("<title>Dr. Mira Lin</title>");
  expect(miraFeedXml).toContain(`${origin}${recapPath}`);
  expect(miraFeedXml).not.toContain("Open Protocol Archives");

  const miraFeedJsonRes = await askPage("/@mira/feed.json");
  expect(miraFeedJsonRes.status).toBe(200);
  expect(miraFeedJsonRes.headers.get("content-type")).toBe("application/feed+json; charset=utf-8");
  const miraFeedJson = (await miraFeedJsonRes.json()) as { version: string; items: Array<{ title: string }> };
  expect(miraFeedJson.version).toBe("https://jsonfeed.org/version/1.1");
  expect(miraFeedJson.items.some((i) => i.title === "Cellular Reprogramming Vectors")).toBe(true);
  expect(miraFeedJson.items.some((i) => i.title === "Open Protocol Archives")).toBe(false);

  expect((await askPage("/@guestrev/feed.xml")).status).toBe(404);
  expect((await askPage("/@guestrev/feed.json")).status).toBe(404);
  expect((await askPage("/@nobody/feed.xml")).status).toBe(404);
  expect((await askPage("/@nobody/feed.json")).status).toBe(404);

  for (const agentRes of [await fetch(`${origin}/.well-known/pol-head/agent.json`), await askPage("/.well-known/agent.json")]) {
    expect(agentRes.status).toBe(200);
    expect(agentRes.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const agent = (await agentRes.json()) as {
      version: number;
      site: { name: string; description: string; url: string; actions: unknown[] };
      pages: Array<{ path: string; url: string; markdownUrl?: string; actions: unknown[] }>;
    };
    expect(agent.version).toBe(2);
    expect(agent.site).toEqual({
      name: "Harbor Commons",
      description: "A federated city for public talks and long-form writing.",
      url: `${origin}/`,
      actions: [],
    });
    expect(agent.pages.every((p) => Array.isArray(p.actions) && p.actions.length === 0)).toBe(true);
    expect(agent.pages.some((p) => p.path === "/" && p.markdownUrl === `${origin}/index.md`)).toBe(true);
    expect(agent.pages.some((p) => p.path === recapPath && p.markdownUrl === `${origin}${recapPath}.md`)).toBe(true);
    expect(agent.pages.some((p) => p.path === "/@mira" && p.markdownUrl === `${origin}/@mira.md`)).toBe(true);
    expect(agent.pages.some((p) => p.path.includes(photoShortCode))).toBe(false);
  }

  const bulkBlobs: Uint8Array[] = [];
  await granted(["arc/article"], async (s) => {
    for (let i = 1; i <= 28; i++) {
      const longPara = `Experiment batch ${i}: ${"epigenetic clock calibration across somatic tissues ".repeat(65)}`.slice(0, 3500);
      const bytes = utf8(
        JSON.stringify({
          lang: "en",
          title: `Bulk Study ${i}`,
          lead: `Summary for bulk study ${i}.`,
          sections: Array.from({ length: 7 }, (_, secIdx) => ({
            slide: 0,
            t: 0,
            title: `Chapter ${secIdx + 1} of Study ${i}`,
            paragraphs: [{ t: 0, text: longPara }],
          })),
        }),
      );
      const cid = blobCid(bytes);
      bulkBlobs.push(bytes);
      await s.write({
        type: "arc/article",
        key: `bulk-study-${i}`,
        to: city,
        body: {
          kind: "article",
          title: `Bulk Study ${i}`,
          lang: "en",
          file: cid.toString(),
          size: bytes.length,
          blob: { $type: "blob", ref: cid, mime: "application/json", size: bytes.length },
        },
      });
    }
  });
  for (const bytes of bulkBlobs) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }

  for (const fullRes of [await fetch(`${origin}/.well-known/pol-head/llms-full.txt`), await askPage("/llms-full.txt")]) {
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const fullText = await fullRes.text();
    expect(fullText.startsWith("# Harbor Commons\n\n> Open research city")).toBe(true);
    expect(Buffer.byteLength(fullText, "utf8")).toBeLessThan(512 * 1024);
    const includedBodies = fullText.match(/\n---\n\n# /g) ?? [];
    expect(includedBodies.length).toBeGreaterThan(0);
    expect(includedBodies.length).toBeLessThanOrEqual(25);
  }

  await granted([...NAME, "site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  for (const miraOffUri of ["/@mira.md", "/@mira/notes.md", "/@mira/llms.txt", "/@mira/feed.xml", "/@mira/feed.json"]) {
    expect((await askPage(miraOffUri)).status, miraOffUri).toBe(404);
  }
  expect((await askPage("/@mira", "text/markdown")).status).toBe(404);
  expect(await (await askPage("/llms.txt")).text()).not.toContain("/@mira.md");

  expect(await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, { name: "Harbor Commons", listed: false })).toBe("ok");
  for (const endpoint of ["llms.txt", "llms-full.txt", "feed.xml", "feed.json", "agent.json"]) {
    expect((await fetch(`${origin}/.well-known/pol-head/${endpoint}`)).status, endpoint).toBe(404);
  }
  for (const unlistedUri of [
    "/llms.txt",
    "/llms-full.txt",
    "/feed.xml",
    "/feed.json",
    "/.well-known/agent.json",
    "/@kai/llms.txt",
    "/@kai/feed.xml",
    "/@kai/feed.json",
    "/index.md",
    "/events.md",
    "/archive.md",
    `${recapPath}.md`,
    "/@kai.md",
  ]) {
    expect((await askPage(unlistedUri)).status, unlistedUri).toBe(404);
  }
  expect((await askPage("/", "text/markdown")).status).toBe(404);
});

test("G1 public original article eligibility, role attribution, site conflict fallback, companion photos, inline links, and 0-blob-read 100-work directory listing", async () => {
  await start(
    {},
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Default</title></head><body><main id="app"></main></body></html>',
  );
  const { buildPublicIndex, creditedWorksForDids, publicRoutePreview, resolveBlockWorkMeta } = await import("../src/public-preview.ts");
  const { inspectGardenSiteRoutes } = await import("@pol/app-kit/kinds");
  const { workCreditsPerson } = await import("../src/seo.ts");

  const lin = await person();
  const mei = await person();
  const edOnly = await person();
  const spOnly = await person();
  const otherLin = await person();
  const nextHolder = await person();
  const visitor = await person();

  for (const p of [lin, mei, edOnly, spOnly, otherLin, nextHolder]) {
    await signIn(p);
  }
  const appoint = async (did: string) => {
    await granted([ROLE_TYPE], async (s) => {
      const latest = (await readCity(s, city)).chain.at(-1)?.cid;
      return s.write({
        type: ROLE_TYPE,
        key: "coord",
        to: city,
        body: { who: did, kind: "coordinator", ok: true },
        prev: latest ? [latest] : [],
      });
    });
  };
  await signIn(lin, false);
  await appoint(lin.did);

  const blobs: Uint8Array[] = [];
  const makeMs = (lang: string, title: string, lead: string, extraParas: Record<string, unknown>[] = []) => {
    const bytes = utf8(
      JSON.stringify({
        lang,
        title,
        lead,
        sections: [
          {
            slide: 0,
            t: 0,
            paragraphs: [
              {
                t: 0,
                text: "Read related essay and external docs.",
                links: [
                  { start: 5, end: 18, href: "/@lin/articles" },
                  { start: 23, end: 36, href: "https://example.org/docs" },
                ],
              },
              ...extraParas,
            ],
          },
        ],
      }),
    );
    blobs.push(bytes);
    return { cid: blobCid(bytes), size: bytes.length };
  };

  await signIn(lin, false);
  await take("lin");
  const homeBytes = utf8("<!doctype html><title>Lin</title><h1>Lin</h1>");
  const homeCid = blobCid(homeBytes);
  blobs.push(homeBytes);
  const homeFile = {
    hash: homeCid.toString(),
    mime: "text/html",
    size: homeBytes.length,
    blob: { $type: "blob", ref: homeCid, mime: "text/html", size: homeBytes.length },
  };
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Lin", bio: "Essayist.", links: [] } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "static", files: { "/index.html": homeFile } } });
  });

  await signIn(mei, false);
  await take("mei");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Mei", bio: "Co-author.", links: [] } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
  });

  await signIn(otherLin, false);
  await granted([...NAME], (s) =>
    s.write({ type: "site/card", key: "card", to: city, body: { name: "Lin", bio: "Same name.", links: [] } }),
  );

  const inlinePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
    0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63,
    0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  const inlinePngCid = blobCid(inlinePng);
  blobs.push(inlinePng);
  const companionRef = `${lin.did}~walk-img-0`;
  const companionToken = toHex(sha256(utf8(companionRef)));

  const walkEn = makeMs("en", "Walking Home", "Evening walk notes.", [{ t: 1, kind: "figure", photo: companionToken, text: "Trail" }]);
  const walkHans = makeMs("zh-Hans", "山中归途", "山行随笔。");
  const walkHant = makeMs("zh-Hant", "山中歸途", "山行隨筆。");
  const pureCjk = makeMs("zh-Hans", "山中来信", "纯中文标题测试。");
  const coAuth = makeMs("en", "Two Voices", "Joint original article.");
  const editorWork = makeMs("en", "Edited Digest", "Editor credit only.");
  const speakerWork = makeMs("en", "Spoken Transcript", "Speaker credit only.");
  const trWork = makeMs("en", "Translated Essay", "Translator credit only.");
  const unapprovedWork = makeMs("en", "Unapproved Visitor Draft", "Should stay hidden.");

  await signIn(lin, false);
  await granted(["arc/file", "arc/article"], async (s) => {
    await s.write({
      type: "arc/file",
      key: "walk-img-0",
      to: city,
      body: {
        kind: "image",
        title: "Trail",
        w: 1,
        h: 1,
        file: {
          cid: inlinePngCid.toString(),
          type: "image/png",
          size: inlinePng.length,
          blob: { $type: "blob", ref: inlinePngCid, mime: "image/png", size: inlinePng.length },
        },
      },
    });
    await s.write({
      type: "arc/article",
      key: "walking-home:en",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "Walking Home",
        about: "Evening walk notes.",
        from: [companionRef],
        lang: "en",
        file: walkEn.cid.toString(),
        size: walkEn.size,
        blob: { $type: "blob", ref: walkEn.cid, mime: "application/json", size: walkEn.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "walking-home:zh-Hans",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "山中归途",
        about: "山行随笔。",
        from: [companionRef],
        lang: "zh-Hans",
        file: walkHans.cid.toString(),
        size: walkHans.size,
        blob: { $type: "blob", ref: walkHans.cid, mime: "application/json", size: walkHans.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "walking-home:zh-Hant",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "山中歸途",
        about: "山行隨筆。",
        from: [companionRef],
        lang: "zh-Hant",
        file: walkHant.cid.toString(),
        size: walkHant.size,
        blob: { $type: "blob", ref: walkHant.cid, mime: "application/json", size: walkHant.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "cjk-letter:zh-Hans",
      to: city,
      body: {
        kind: "article",
        work: "cjk-letter",
        title: "山中来信",
        about: "纯中文标题测试。",
        lang: "zh-Hans",
        file: pureCjk.cid.toString(),
        size: pureCjk.size,
        blob: { $type: "blob", ref: pureCjk.cid, mime: "application/json", size: pureCjk.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "two-voices:en",
      to: city,
      body: {
        kind: "article",
        work: "two-voices",
        title: "Two Voices",
        about: "Joint original article.",
        lang: "en",
        file: coAuth.cid.toString(),
        size: coAuth.size,
        blob: { $type: "blob", ref: coAuth.cid, mime: "application/json", size: coAuth.size },
        creator: [
          { did: lin.did, name: "Lin", roleName: "Author" },
          { did: mei.did, name: "Mei", roleName: "Author" },
        ],
      },
    });
    await s.write({
      type: "arc/article",
      key: "edited-digest:en",
      to: city,
      body: {
        kind: "article",
        work: "edited-digest",
        title: "Edited Digest",
        about: "Editor credit only.",
        lang: "en",
        file: editorWork.cid.toString(),
        size: editorWork.size,
        blob: { $type: "blob", ref: editorWork.cid, mime: "application/json", size: editorWork.size },
        creator: [{ did: edOnly.did, name: "Editor", roleName: "Editor" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "spoken-transcript:en",
      to: city,
      body: {
        kind: "article",
        work: "spoken-transcript",
        title: "Spoken Transcript",
        about: "Speaker credit only.",
        lang: "en",
        file: speakerWork.cid.toString(),
        size: speakerWork.size,
        blob: { $type: "blob", ref: speakerWork.cid, mime: "application/json", size: speakerWork.size },
        creator: [{ did: spOnly.did, name: "Speaker", roleName: "Speaker" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "translated-essay:en",
      to: city,
      body: {
        kind: "article",
        work: "translated-essay",
        title: "Translated Essay",
        about: "Translator credit only.",
        lang: "en",
        file: trWork.cid.toString(),
        size: trWork.size,
        blob: { $type: "blob", ref: trWork.cid, mime: "application/json", size: trWork.size },
        translator: [{ did: edOnly.did, name: "Translator" }],
        contributor: [{ did: spOnly.did, name: "Contributor" }],
      },
    });

    for (let i = 1; i <= 100; i++) {
      const bulk = makeMs("en", `Bulk Essay ${i}`, `Excerpt ${i}.`);
      await s.write({
        type: "arc/article",
        key: `bulk-g1-${i}:en`,
        to: city,
        body: {
          kind: "article",
          work: `bulk-g1-${i}`,
          title: `Bulk Essay ${i}`,
          about: `Excerpt ${i}.`,
          lang: "en",
          file: bulk.cid.toString(),
          size: bulk.size,
          blob: { $type: "blob", ref: bulk.cid, mime: "application/json", size: bulk.size },
          creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
        },
      });
    }
  });

  await signIn(visitor, false);
  await granted(["arc/article"], (s) =>
    s.write({
      type: "arc/article",
      key: "visitor-unapproved:en",
      to: city,
      body: {
        kind: "article",
        work: "visitor-unapproved",
        title: "Unapproved Visitor Draft",
        about: "Should stay hidden.",
        lang: "en",
        file: unapprovedWork.cid.toString(),
        size: unapprovedWork.size,
        blob: { $type: "blob", ref: unapprovedWork.cid, mime: "application/json", size: unapprovedWork.size },
        creator: [{ did: visitor.did, name: "Visitor", roleName: "Author" }],
      },
    }),
  );

  const storage = host.ctx.get("records")?.storage as HostOptions["storage"];
  const opts: HostOptions = {
    storage,
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  for (const bytes of blobs) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }

  const citiesSvc = host.ctx.get("cities");
  if (!citiesSvc) throw new Error("Missing cities service");
  const idx = buildPublicIndex(storage, city, citiesSvc.state(city), citiesSvc.terms(city));

  expect(idx.blocks.some((b) => b.item.ref === "work:visitor-unapproved")).toBe(false);

  const edBlock = idx.blocks.find((b) => b.item.ref === "work:edited-digest");
  const spBlock = idx.blocks.find((b) => b.item.ref === "work:spoken-transcript");
  const trBlock = idx.blocks.find((b) => b.item.ref === "work:translated-essay");
  if (!edBlock || !spBlock || !trBlock) throw new Error("Missing role test blocks");
  expect(workCreditsPerson(edBlock.item, new Set([edOnly.did, lin.did]))).toBe(false);
  expect(workCreditsPerson(spBlock.item, new Set([spOnly.did, lin.did]))).toBe(false);
  expect(workCreditsPerson(trBlock.item, new Set([edOnly.did, spOnly.did, lin.did]))).toBe(false);

  let blobReads = 0;
  const countingReadBlob = async (cid: Cid) => {
    blobReads += 1;
    const opened = await host.ctx.get("records")?.openBlob(cid);
    if (!opened) return undefined;
    try {
      return await opened.file.readFile();
    } finally {
      await opened.file.close();
    }
  };

  const linWorksFirst = await creditedWorksForDids(idx, new Set([lin.did]), countingReadBlob);
  expect(blobReads).toBe(0);
  expect(linWorksFirst).toHaveLength(103);

  const linWorksSecond = await creditedWorksForDids(idx, new Set([lin.did]), countingReadBlob);
  expect(blobReads).toBe(0);
  expect(linWorksSecond).toHaveLength(103);

  expect(await creditedWorksForDids(idx, new Set([otherLin.did]), countingReadBlob)).toEqual([]);
  expect(await creditedWorksForDids(idx, new Set([edOnly.did]), countingReadBlob)).toEqual([]);
  expect(await creditedWorksForDids(idx, new Set([spOnly.did]), countingReadBlob)).toEqual([]);
  expect(blobReads).toBe(0);

  const walkBlock = idx.blocks.find((b) => b.item.ref === "work:walking-home");
  const cjkBlock = idx.blocks.find((b) => b.item.ref === "work:cjk-letter");
  const coBlock = idx.blocks.find((b) => b.item.ref === "work:two-voices");
  if (!walkBlock || !cjkBlock || !coBlock) throw new Error("Missing expected article blocks");

  const walkMeta = await resolveBlockWorkMeta(walkBlock, idx, countingReadBlob);
  const cjkMeta = await resolveBlockWorkMeta(cjkBlock, idx, countingReadBlob);
  const coMeta = await resolveBlockWorkMeta(coBlock, idx, countingReadBlob);
  expect(blobReads).toBe(0);

  const walkCode = toHex(sha256(utf8("work:walking-home"))).slice(0, 10);
  const cjkCode = toHex(sha256(utf8("work:cjk-letter"))).slice(0, 10);
  const coCode = toHex(sha256(utf8("work:two-voices"))).slice(0, 10);

  expect(walkMeta).toMatchObject({
    slug: `walking-home-${walkCode}`,
    articleSlug: `walking-home-${walkCode}`,
    archivePath: `/archive/b/walking-home-${walkCode}`,
    primaryHandle: "lin",
    primaryPath: `/@lin/articles/walking-home-${walkCode}`,
  });
  expect(walkMeta.editions.map((e) => [e.lang, e.primaryPath])).toEqual([
    ["en", `/@lin/articles/walking-home-${walkCode}`],
    ["zh-Hans", `/@lin/articles/walking-home-${walkCode}?article=zh-Hans`],
    ["zh-Hant", `/@lin/articles/walking-home-${walkCode}?article=zh-Hant`],
  ]);

  expect(cjkMeta).toMatchObject({
    slug: cjkCode,
    articleSlug: cjkCode,
    archivePath: `/archive/b/${cjkCode}`,
    primaryHandle: "lin",
    primaryPath: `/@lin/articles/${cjkCode}`,
  });

  expect(coMeta.primaryHandle).toBeUndefined();
  expect(coMeta.primaryPath).toBe(`/archive/b/two-voices-${coCode}`);
  expect(await creditedWorksForDids(idx, new Set([mei.did]), countingReadBlob)).toMatchObject([
    { slug: `two-voices-${coCode}`, primaryPath: `/archive/b/two-voices-${coCode}` },
  ]);
  expect(blobReads).toBe(0);

  const conflictSite = inspectGardenSiteRoutes({
    did: lin.did,
    handle: "lin",
    index: { kind: "static", files: { "/index.html": homeFile, [`/articles/walking-home-${walkCode}.html`]: homeFile } },
  });
  const walkConflictMeta = await resolveBlockWorkMeta(
    walkBlock,
    { ...idx, resolveGardenSite: (d) => (d === lin.did ? conflictSite : undefined) },
    countingReadBlob,
  );
  expect(walkConflictMeta.primaryHandle).toBeUndefined();
  expect(walkConflictMeta.primaryPath).toBe(`/archive/b/walking-home-${walkCode}`);
  expect(blobReads).toBe(0);

  const preview = await publicRoutePreview(`/archive/b/walking-home-${walkCode}`, idx, countingReadBlob);
  expect(blobReads).toBe(1);
  expect(preview?.page.bodyHtml).toContain(`<img src="/.well-known/rasl/${inlinePngCid.toString()}"`);
  expect(preview?.page.bodyHtml).toContain('<a href="/@lin/articles">related essay</a>');
  expect(preview?.page.bodyHtml).toContain('<a href="https://example.org/docs">external docs</a>');

  await signIn(lin, false);
  await granted([...NAME], (s) => s.remove({ type: "garden/name", key: "lin", to: city }));
  await signIn(nextHolder, false);
  await take("lin");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "New Lin Holder", bio: "Different person.", links: [] } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
  });

  const idxAfterReassign = buildPublicIndex(storage, city, citiesSvc.state(city), citiesSvc.terms(city));
  expect(await creditedWorksForDids(idxAfterReassign, new Set([nextHolder.did]), countingReadBlob)).toEqual([]);
  const walkAfterReassign = idxAfterReassign.blocks.find((b) => b.item.ref === "work:walking-home");
  if (!walkAfterReassign) throw new Error("Missing walking-home after handle reassignment");
  const metaAfterReassign = await resolveBlockWorkMeta(walkAfterReassign, idxAfterReassign, countingReadBlob);
  expect(metaAfterReassign.primaryHandle).toBeUndefined();
  expect(metaAfterReassign.primaryPath).toBe(`/archive/b/walking-home-${walkCode}`);

  const feedRes = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": "/@lin/feed.json" },
  });
  expect(feedRes.status).toBe(200);
  const feedBody = (await feedRes.json()) as { items: Array<{ title: string }> };
  expect(feedBody.items).toEqual([]);
});

test("G2 /@handle/articles directory and /@handle/articles/<slug> standalone pages: SSR, browser <noscript>, crawler HTML, .md twins, path conflict protection, strict 404 isolation, and O(1) blob reads", async () => {
  await start(
    {},
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Default</title></head><body><main id="app"></main></body></html>',
  );
  const lin = await person();
  const mei = await person();
  const nosite = await person();
  const conflictOwner = await person();
  const nativeConflictOwner = await person();

  for (const p of [lin, mei, nosite, conflictOwner, nativeConflictOwner]) {
    await signIn(p);
  }
  const appoint = async (did: string) => {
    await granted([ROLE_TYPE], async (s) => {
      const latest = (await readCity(s, city)).chain.at(-1)?.cid;
      return s.write({
        type: ROLE_TYPE,
        key: "coord",
        to: city,
        body: { who: did, kind: "coordinator", ok: true },
        prev: latest ? [latest] : [],
      });
    });
  };
  await signIn(lin, false);
  await appoint(lin.did);

  const blobs: Uint8Array[] = [];
  const manuscriptCids = new Set<string>();
  const makeMs = (lang: string, title: string, lead: string, extraParas: Record<string, unknown>[] = []) => {
    const bytes = utf8(
      JSON.stringify({
        lang,
        title,
        lead,
        sections: [
          {
            title: "First Section",
            slide: 0,
            t: 0,
            paragraphs: [
              {
                t: 0,
                text: "Read related essay and external docs.",
                marks: [[0, 4]],
                links: [
                  { start: 5, end: 18, href: "/@lin/articles" },
                  { start: 23, end: 36, href: "https://example.org/docs" },
                ],
              },
              {
                t: 1,
                kind: "quote",
                text: "Walk slowly before dusk.",
                cite: "Field Journal",
              },
              {
                t: 2,
                kind: "point",
                text: "Ridge path",
              },
              {
                t: 3,
                kind: "point",
                text: "Pine gate",
              },
              ...extraParas,
            ],
          },
        ],
      }),
    );
    const cid = blobCid(bytes);
    blobs.push(bytes);
    manuscriptCids.add(cid.toString());
    return { cid, size: bytes.length };
  };

  const makeStaticFile = (htmlText: string) => {
    const bytes = utf8(htmlText);
    const cid = blobCid(bytes);
    blobs.push(bytes);
    return {
      hash: cid.toString(),
      mime: "text/html",
      size: bytes.length,
      blob: { $type: "blob", ref: cid, mime: "text/html", size: bytes.length },
    };
  };

  await signIn(lin, false);
  await take("lin");
  const linHomeFile = makeStaticFile(
    '<!doctype html><title>Lin Studio</title><meta name="description" content="Notes from the valley."><h1>Lin Studio</h1>',
  );
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Lin", bio: "Essayist in the hills.", links: [] } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "static", files: { "/index.html": linHomeFile } } });
  });

  await signIn(mei, false);
  await take("mei");
  await granted([...NAME, "site/index", "site/page"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Mei Garden", bio: "Botanical writer.", links: [] } });
    const homeRec = await s.write({
      type: "site/page",
      key: "home",
      to: city,
      body: { home: true, title: "Mei Garden", text: "Welcome to Mei Garden." },
    });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: { kind: "garden", root: "home", pages: ["home"], cids: [homeRec.toString()] },
    });
  });

  await signIn(nosite, false);
  await take("nosite");

  await signIn(conflictOwner, false);
  await take("conflict");
  const conflictHome = makeStaticFile("<!doctype html><title>Conflict Studio</title><h1>Conflict Studio</h1>");
  const conflictArticles = makeStaticFile("<!doctype html><title>Custom Static Articles</title><h1>My Handcrafted Archive</h1>");
  const conflictEssay = makeStaticFile("<!doctype html><title>Custom Static Essay</title><h1>Handcrafted Essay</h1>");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Conflict Studio", bio: "Static custom routes.", links: [] } });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: {
        kind: "static",
        files: {
          "/index.html": conflictHome,
          "/articles.html": conflictArticles,
          "/articles/custom-essay.html": conflictEssay,
        },
      },
    });
  });

  await signIn(nativeConflictOwner, false);
  await take("nativeconflict");
  await granted([...NAME, "site/index", "site/page"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Native Custom", bio: "Custom native page.", links: [] } });
    const homeRec = await s.write({
      type: "site/page",
      key: "home",
      to: city,
      body: { home: true, title: "Native Home", text: "Home text." },
    });
    const artRec = await s.write({
      type: "site/page",
      key: "articles",
      to: city,
      body: { title: "Native Custom Articles", text: "Native custom articles page text." },
    });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: {
        kind: "garden",
        root: "home",
        pages: ["home", "articles"],
        cids: [homeRec.toString(), artRec.toString()],
      },
    });
  });

  const inlinePng = new Uint8Array([
    0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00,
    0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, 0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, 0x08, 0xd7, 0x63,
    0xf8, 0xcf, 0xc0, 0x00, 0x00, 0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
    0x42, 0x60, 0x82,
  ]);
  const inlinePngCid = blobCid(inlinePng);
  blobs.push(inlinePng);
  const companionRef = `${lin.did}~g2-walk-img`;
  const companionToken = toHex(sha256(utf8(companionRef)));

  const walkEn = makeMs("en", "Walking Home", "Evening walk notes.", [{ t: 3, kind: "figure", photo: companionToken, text: "Trail" }]);
  const walkHans = makeMs("zh-Hans", "山中归途", "山行随笔。", [{ t: 3, kind: "figure", photo: companionToken, text: "山径" }]);
  const coAuth = makeMs("en", "Two Voices", "Joint original article.");
  const withdrawnMs = makeMs("en", "Withdrawn Essay", "Should not be served.");
  const recapMs = makeMs("en", "Salon Recap", "Event recap transcript.");
  const meiEssay = makeMs("en", "Garden Notes", "Botanical observations.");
  const conflictOrig = makeMs("en", "Conflict Owner Essay", "Published while static /articles.html exists.");
  const nativeConflictOrig = makeMs("en", "Native Conflict Essay", "Published while native articles page exists.");

  await signIn(lin, false);
  await granted(["arc/file", "arc/article", "arc/mark", "ev/event"], async (s) => {
    await s.write({
      type: "arc/file",
      key: "g2-walk-img",
      to: city,
      body: {
        kind: "image",
        title: "Trail",
        w: 1,
        h: 1,
        file: {
          cid: inlinePngCid.toString(),
          type: "image/png",
          size: inlinePng.length,
          blob: { $type: "blob", ref: inlinePngCid, mime: "image/png", size: inlinePng.length },
        },
      },
    });
    await s.write({
      type: "arc/article",
      key: "walking-home:en",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "Walking Home",
        about: "Evening walk notes.",
        from: [companionRef],
        lang: "en",
        file: walkEn.cid.toString(),
        size: walkEn.size,
        blob: { $type: "blob", ref: walkEn.cid, mime: "application/json", size: walkEn.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "walking-home:zh-Hans",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "山中归途",
        about: "山行随笔。",
        from: [companionRef],
        lang: "zh-Hans",
        file: walkHans.cid.toString(),
        size: walkHans.size,
        blob: { $type: "blob", ref: walkHans.cid, mime: "application/json", size: walkHans.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "two-voices:en",
      to: city,
      body: {
        kind: "article",
        work: "two-voices",
        title: "Two Voices",
        about: "Joint original article.",
        lang: "en",
        file: coAuth.cid.toString(),
        size: coAuth.size,
        blob: { $type: "blob", ref: coAuth.cid, mime: "application/json", size: coAuth.size },
        creator: [
          { did: lin.did, name: "Lin", roleName: "Author" },
          { did: mei.did, name: "Mei", roleName: "Author" },
        ],
      },
    });
    await s.write({
      type: "arc/article",
      key: "withdrawn-essay:en",
      to: city,
      body: {
        kind: "article",
        work: "withdrawn-essay",
        title: "Withdrawn Essay",
        about: "Should not be served.",
        lang: "en",
        file: withdrawnMs.cid.toString(),
        size: withdrawnMs.size,
        blob: { $type: "blob", ref: withdrawnMs.cid, mime: "application/json", size: withdrawnMs.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/mark",
      key: `${lin.did}~withdrawn-essay:en`,
      to: city,
      body: { to: "hide" },
    });
    await s.write({
      type: "ev/event",
      key: "salon",
      to: city,
      body: { title: "Valley Salon", start: 1_710_000_000_000, end: 1_710_003_600_000, place: "Hall", about: "Public talk." },
    });
    await s.write({
      type: "arc/article",
      key: "salon-recap:en",
      to: city,
      body: {
        kind: "recap",
        event: `${lin.did}~salon`,
        title: "Salon Recap",
        about: "Event recap transcript.",
        lang: "en",
        file: recapMs.cid.toString(),
        size: recapMs.size,
        blob: { $type: "blob", ref: recapMs.cid, mime: "application/json", size: recapMs.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Speaker" }],
      },
    });

    for (let i = 1; i <= 100; i++) {
      const bulk = makeMs("en", `Bulk G2 Essay ${i}`, `Bulk excerpt ${i}.`);
      await s.write({
        type: "arc/article",
        key: `bulk-g2-${i}:en`,
        to: city,
        body: {
          kind: "article",
          work: `bulk-g2-${i}`,
          title: `Bulk G2 Essay ${i}`,
          about: `Bulk excerpt ${i}.`,
          lang: "en",
          file: bulk.cid.toString(),
          size: bulk.size,
          blob: { $type: "blob", ref: bulk.cid, mime: "application/json", size: bulk.size },
          creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
        },
      });
    }
  });

  await signIn(mei, false);
  await granted(["arc/article"], (s) =>
    s.write({
      type: "arc/article",
      key: "garden-notes:en",
      to: city,
      body: {
        kind: "article",
        work: "garden-notes",
        title: "Garden Notes",
        about: "Botanical observations.",
        lang: "en",
        file: meiEssay.cid.toString(),
        size: meiEssay.size,
        blob: { $type: "blob", ref: meiEssay.cid, mime: "application/json", size: meiEssay.size },
        creator: [{ did: mei.did, name: "Mei", roleName: "Author" }],
      },
    }),
  );

  await signIn(conflictOwner, false);
  await granted(["arc/article"], (s) =>
    s.write({
      type: "arc/article",
      key: "conflict-orig:en",
      to: city,
      body: {
        kind: "article",
        work: "conflict-orig",
        title: "Conflict Owner Essay",
        about: "Published while static /articles.html exists.",
        lang: "en",
        file: conflictOrig.cid.toString(),
        size: conflictOrig.size,
        blob: { $type: "blob", ref: conflictOrig.cid, mime: "application/json", size: conflictOrig.size },
        creator: [{ did: conflictOwner.did, name: "Conflict Studio", roleName: "Author" }],
      },
    }),
  );

  await signIn(nativeConflictOwner, false);
  await granted(["arc/article"], (s) =>
    s.write({
      type: "arc/article",
      key: "native-conflict-orig:en",
      to: city,
      body: {
        kind: "article",
        work: "native-conflict-orig",
        title: "Native Conflict Essay",
        about: "Published while native articles page exists.",
        lang: "en",
        file: nativeConflictOrig.cid.toString(),
        size: nativeConflictOrig.size,
        blob: { $type: "blob", ref: nativeConflictOrig.cid, mime: "application/json", size: nativeConflictOrig.size },
        creator: [{ did: nativeConflictOwner.did, name: "Native Custom", roleName: "Author" }],
      },
    }),
  );

  const storage = host.ctx.get("records")?.storage as HostOptions["storage"];
  const opts: HostOptions = {
    storage,
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  for (const bytes of blobs) {
    await vi.waitFor(async () =>
      expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
    );
  }

  const walkCode = toHex(sha256(utf8("work:walking-home"))).slice(0, 10);
  const coCode = toHex(sha256(utf8("work:two-voices"))).slice(0, 10);
  const withdrawnCode = toHex(sha256(utf8("work:withdrawn-essay"))).slice(0, 10);
  const meiCode = toHex(sha256(utf8("work:garden-notes"))).slice(0, 10);
  const bulk50Code = toHex(sha256(utf8("work:bulk-g2-50"))).slice(0, 10);
  const walkSlug = `walking-home-${walkCode}`;
  const coSlug = `two-voices-${coCode}`;
  const withdrawnSlug = `withdrawn-essay-${withdrawnCode}`;
  const meiSlug = `garden-notes-${meiCode}`;
  const bulk50Slug = `bulk-g2-50-${bulk50Code}`;

  const askHead = (uri: string, extraHeaders: Record<string, string> = {}) =>
    fetch(`${origin}/.well-known/pol-head/page`, {
      headers: { "x-original-uri": uri, ...extraHeaders },
    });
  const botHeaders = { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" };

  const recordsSvc = host.ctx.get("records");
  if (!recordsSvc) throw new Error("Missing records service");
  let openedManuscriptBlobs = 0;
  const origOpenBlob = recordsSvc.openBlob.bind(recordsSvc);
  vi.spyOn(recordsSvc, "openBlob").mockImplementation(async (cid: Cid) => {
    if (manuscriptCids.has(cid.toString())) openedManuscriptBlobs += 1;
    return origOpenBlob(cid);
  });

  openedManuscriptBlobs = 0;
  const dirBrowserRes = await askHead("/@lin/articles");
  expect(dirBrowserRes.status).toBe(200);
  expect(openedManuscriptBlobs).toBe(0);
  const dirBrowserHtml = await dirBrowserRes.text();
  expect(dirBrowserHtml).toContain("Lin");
  expect(dirBrowserHtml).toContain(`href="${origin}/@lin/articles"`);
  expect(dirBrowserHtml).toContain(`/@lin/feed.xml?scope=articles`);
  expect(dirBrowserHtml).toContain('<main id="app"></main>');
  expect(dirBrowserHtml).toContain("<noscript>");
  expect(dirBrowserHtml).toContain(`/@lin/articles/${walkSlug}`);
  expect(dirBrowserHtml).toContain(`/archive/b/${coSlug}`);
  expect(dirBrowserHtml).not.toContain("Salon Recap");
  expect(dirBrowserHtml).not.toContain("Withdrawn Essay");

  const dirBotRes = await askHead("/@lin/articles", botHeaders);
  expect(dirBotRes.status).toBe(200);
  const dirBotHtml = await dirBotRes.text();
  expect(dirBotHtml).toContain('<article data-pol-ssr="1">');
  expect(dirBotHtml).toContain(`/@lin/articles/${walkSlug}`);
  expect(dirBotHtml).toContain(`/archive/b/${coSlug}`);

  const dirMdRes = await askHead("/@lin/articles.md");
  expect(dirMdRes.status).toBe(200);
  expect(dirMdRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(await dirMdRes.text()).toContain("Walking Home");

  openedManuscriptBlobs = 0;
  const bulk50Res = await askHead(`/@lin/articles/${bulk50Slug}`);
  expect(bulk50Res.status).toBe(200);
  expect(openedManuscriptBlobs).toBe(1);
  expect(await bulk50Res.text()).toContain("Bulk G2 Essay 50");

  openedManuscriptBlobs = 0;
  const artEnRes = await askHead(`/@lin/articles/${walkSlug}`);
  expect(artEnRes.status).toBe(200);
  expect(openedManuscriptBlobs).toBe(1);
  const artEnHtml = await artEnRes.text();
  expect(artEnHtml).toContain("<title>Walking Home");
  expect(artEnHtml).toContain('property="og:type" content="article"');
  expect(artEnHtml).toContain('property="article:published_time"');
  expect(artEnHtml).toContain('property="article:modified_time"');
  expect(artEnHtml).toContain(`<link rel="canonical" href="${origin}/@lin/articles/${walkSlug}">`);
  expect(artEnHtml).toContain(`<link rel="alternate" hreflang="en" href="${origin}/@lin/articles/${walkSlug}">`);
  expect(artEnHtml).toContain(`<link rel="alternate" hreflang="zh-Hans" href="${origin}/@lin/articles/${walkSlug}?article=zh-Hans">`);
  expect(artEnHtml).toContain(`<link rel="alternate" hreflang="x-default" href="${origin}/@lin/articles/${walkSlug}">`);
  expect(artEnHtml).toContain(`"@type":"Article"`);
  expect(artEnHtml).toContain(`"@type":"BreadcrumbList"`);
  expect(artEnHtml).toContain("<noscript>");
  expect(artEnHtml).toContain(`/.well-known/rasl/${inlinePngCid.toString()}`);
  expect(artEnHtml).toContain("<figcaption>Trail</figcaption>");
  expect(artEnHtml).toContain("<h2>First Section</h2>");
  expect(artEnHtml).toContain("<blockquote><p>Walk slowly before dusk.</p><cite>Field Journal</cite></blockquote>");
  expect(artEnHtml).toContain("<ul><li>Ridge path</li><li>Pine gate</li></ul>");

  const artExplicitDefaultRes = await askHead(`/@lin/articles/${walkSlug}?article=en`);
  expect(artExplicitDefaultRes.status).toBe(200);
  expect(await artExplicitDefaultRes.text()).toContain(`<link rel="canonical" href="${origin}/@lin/articles/${walkSlug}">`);

  const artZhBotRes = await askHead(`/@lin/articles/${walkSlug}?article=zh-Hans`, botHeaders);
  expect(artZhBotRes.status).toBe(200);
  const artZhBotHtml = await artZhBotRes.text();
  expect(artZhBotHtml).toContain('<html lang="zh-Hans">');
  expect(artZhBotHtml).toContain("<title>山中归途");
  expect(artZhBotHtml).toContain(`<link rel="canonical" href="${origin}/@lin/articles/${walkSlug}?article=zh-Hans">`);
  expect(artZhBotHtml).toContain("<h1>山中归途</h1>");
  expect(artZhBotHtml).toContain("<figcaption>山径</figcaption>");

  const artZhMdRes = await askHead(`/@lin/articles/${walkSlug}.md?article=zh-Hans`);
  expect(artZhMdRes.status).toBe(200);
  const artZhMd = await artZhMdRes.text();
  expect(artZhMd).toContain("# 山中归途");
  expect(artZhMd).toContain(`/.well-known/rasl/${inlinePngCid.toString()}`);

  const meiDirRes = await askHead("/@mei/articles", botHeaders);
  expect(meiDirRes.status).toBe(200);
  expect(await meiDirRes.text()).toContain(`/@mei/articles/${meiSlug}`);
  const meiArtRes = await askHead(`/@mei/articles/${meiSlug}`, botHeaders);
  expect(meiArtRes.status).toBe(200);
  expect(await meiArtRes.text()).toContain("<h1>Garden Notes</h1>");

  const conflictDirHtml = await (await askHead("/@conflict/articles")).text();
  expect(conflictDirHtml).toContain("<title>Custom Static Articles</title>");
  const conflictSubHtml = await (await askHead("/@conflict/articles/custom-essay")).text();
  expect(conflictSubHtml).toContain("<title>Custom Static Essay</title>");

  const nativeConflictHtml = await (await askHead("/@nativeconflict/articles", botHeaders)).text();
  expect(nativeConflictHtml).toContain("Native Custom Articles");
  expect(nativeConflictHtml).not.toContain("Native Conflict Essay");

  for (const badPath of [
    "/@lin/articles/no-such-slug",
    `/@lin/articles/${withdrawnSlug}`,
    `/@lin/articles/${coSlug}`,
    `/@mei/articles/${walkSlug}`,
    "/@nosite/articles",
    `/@nosite/articles/${walkSlug}`,
    `/@lin/articles/${walkSlug}/extra`,
  ]) {
    expect((await askHead(badPath)).status, badPath).toBe(404);
    expect((await askHead(badPath, botHeaders)).status, `bot ${badPath}`).toBe(404);
    expect((await askHead(`${badPath}.md`)).status, `md ${badPath}`).toBe(404);
  }

  await signIn(mei, false);
  await granted(["site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  await vi.waitFor(async () => expect((await askHead("/@mei/articles")).status).toBe(404));
  expect((await askHead(`/@mei/articles/${meiSlug}`)).status).toBe(404);
  expect((await askHead(`/@mei/articles/${meiSlug}`, botHeaders)).status).toBe(404);
});

test("G4 live host canonical consolidation, ?scope=articles with 56 newer non-articles, feed <id> stability across title/body/translation/reopen, 0-blob-read warm feed cache, and full invalidation matrix", async () => {
  await start(
    {},
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Default</title></head><body><main id="app"></main></body></html>',
  );
  expect(
    await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, {
      name: "Harbor Commons",
      tagline: "Open research city",
      about: "Public talks and essays.",
    }),
  ).toBe("ok");

  const lin = await person();
  const mei = await person();
  const guestAuthor = await person();
  const nextHolder = await person();
  for (const p of [lin, mei, nextHolder]) await signIn(p);
  await signIn(lin, false);
  await appoint(lin.did);

  const storage = host.ctx.get("records")?.storage as HostOptions["storage"];
  const blobOpts: HostOptions = {
    storage,
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  const pendingBlobs: Uint8Array[] = [];
  const flushBlobs = async () => {
    for (const bytes of pendingBlobs.splice(0)) {
      const cid = blobCid(bytes);
      await vi.waitFor(async () => expect(await putBlob(blobOpts, cid, new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"));
    }
  };
  const makeMs = (lang: string, title: string, lead: string, bodyText: string) => {
    const bytes = utf8(
      JSON.stringify({
        lang,
        title,
        lead,
        sections: [{ slide: 0, t: 0, title: "Section One", paragraphs: [{ t: 0, text: bodyText }] }],
      }),
    );
    const cid = blobCid(bytes);
    pendingBlobs.push(bytes);
    return { cid, size: bytes.length };
  };

  await signIn(lin, false);
  await take("lin");
  const homeHtmlBytes = utf8(
    '<!doctype html><title>Lin Studio</title><meta name="description" content="Field essays."><h1>Lin Studio</h1>',
  );
  const homeHtmlCid = blobCid(homeHtmlBytes);
  pendingBlobs.push(homeHtmlBytes);
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Lin Studio", bio: "Field essays.", links: [] } });
    await s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: {
        kind: "static",
        files: {
          "/index.html": {
            hash: homeHtmlCid.toString(),
            mime: "text/html",
            size: homeHtmlBytes.length,
            blob: { $type: "blob", ref: homeHtmlCid, mime: "text/html", size: homeHtmlBytes.length },
          },
        },
      },
    });
  });
  await flushBlobs();

  await signIn(guestAuthor, false);
  await take("guestpen");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "Guest Pen", bio: "Visiting writer." } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
  });

  const walkV1 = makeMs("en", "Walking Home", "First dusk walk.", "Initial ridge paragraph.");
  const cjkFirstZh = makeMs("zh-Hans", "山中来信", "纯中文首发。", "第一封山中来信正文。");
  const recapMs = makeMs("en", "Harbor Talk Recap", "Talk notes.", "Recap transcript body.");

  await signIn(lin, false);
  await granted(["arc/article", "ev/event"], async (s) => {
    await s.write({
      type: "arc/article",
      key: "walking-home:en",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "Walking Home",
        about: "First dusk walk.",
        lang: "en",
        file: walkV1.cid.toString(),
        size: walkV1.size,
        blob: { $type: "blob", ref: walkV1.cid, mime: "application/json", size: walkV1.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "cjk-first:zh-Hans",
      to: city,
      body: {
        kind: "article",
        work: "cjk-first",
        title: "山中来信",
        about: "纯中文首发。",
        lang: "zh-Hans",
        file: cjkFirstZh.cid.toString(),
        size: cjkFirstZh.size,
        blob: { $type: "blob", ref: cjkFirstZh.cid, mime: "application/json", size: cjkFirstZh.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    for (let i = 1; i <= 28; i++) {
      await s.write({
        type: "ev/event",
        key: `newer-ev-${i}`,
        to: city,
        body: {
          title: `Newer Gathering ${i}`,
          start: 1_850_000_000_000 + i * 1000,
          end: 1_850_003_600_000 + i * 1000,
          tz: "UTC",
          place: "Hall",
          about: "Event summary.",
        },
      });
      await s.write({
        type: "arc/article",
        key: `newer-recap-${i}:en`,
        to: city,
        body: {
          kind: "recap",
          work: `newer-recap-${i}`,
          event: `${lin.did}~newer-ev-${i}`,
          title: `Newer Recap ${i}`,
          about: "Talk notes.",
          lang: "en",
          file: recapMs.cid.toString(),
          size: recapMs.size,
          blob: { $type: "blob", ref: recapMs.cid, mime: "application/json", size: recapMs.size },
          creator: [{ did: lin.did, name: "Lin", roleName: "Speaker" }],
        },
      });
    }
  });
  await flushBlobs();

  const askHead = (uri: string, extraHeaders: Record<string, string> = {}) =>
    fetch(`${origin}/.well-known/pol-head/page`, {
      headers: { "x-original-uri": uri, ...extraHeaders },
    });
  const askSitemap = async () => (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();

  const walkCode = toHex(sha256(utf8("work:walking-home"))).slice(0, 10);
  const walkInitialSlug = `walking-home-${walkCode}`;
  const cjkCode = toHex(sha256(utf8("work:cjk-first"))).slice(0, 10);

  const linHomeHtml = await (await askHead("/@lin")).text();
  expect(linHomeHtml).toContain(`<link rel="alternate" type="application/atom+xml" href="${origin}/@lin/feed.xml">`);
  expect(linHomeHtml).toContain(`<link rel="alternate" type="application/feed+json" href="${origin}/@lin/feed.json">`);

  const linArticlesHtml = await (await askHead("/@lin/articles")).text();
  expect(linArticlesHtml).toContain(`<link rel="alternate" type="application/atom+xml" href="${origin}/@lin/feed.xml?scope=articles">`);
  expect(linArticlesHtml).toContain(`<link rel="alternate" type="application/feed+json" href="${origin}/@lin/feed.json?scope=articles">`);

  const archiveConsolidationHtml = await (await askHead(`/archive/b/${walkInitialSlug}`)).text();
  expect(archiveConsolidationHtml).toContain(`<link rel="canonical" href="${origin}/@lin/articles/${walkInitialSlug}">`);
  const plazaConsolidationHtml = await (await askHead(`/plaza/work/${walkInitialSlug}`)).text();
  expect(plazaConsolidationHtml).toContain(`<link rel="canonical" href="${origin}/@lin/articles/${walkInitialSlug}">`);

  const sitemapInitial = await askSitemap();
  expect(sitemapInitial).toContain(`<loc>${origin}/@lin/articles</loc>`);
  expect(sitemapInitial).toContain(`<loc>${origin}/@lin/articles/${walkInitialSlug}</loc>`);
  expect(sitemapInitial).not.toContain(`<loc>${origin}/archive/b/${walkInitialSlug}</loc>`);

  const articlesFeedRes1 = await askHead("/@lin/feed.json?scope=articles");
  expect(articlesFeedRes1.status).toBe(200);
  const articlesFeed1 = (await articlesFeedRes1.json()) as {
    feed_url: string;
    items: Array<{ id: string; url: string; title: string; content_html?: string; date_published: string; date_modified: string }>;
  };
  expect(articlesFeed1.feed_url).toBe(`${origin}/@lin/feed.json?scope=articles`);
  expect(articlesFeed1.items).toHaveLength(2);
  const walkEntry1 = articlesFeed1.items.find((i) => i.title === "Walking Home");
  const cjkEntry1 = articlesFeed1.items.find((i) => i.title === "山中来信");
  expect(walkEntry1).toBeDefined();
  expect(cjkEntry1).toBeDefined();
  expect(walkEntry1?.id).toBe(`${origin}/archive/b/${walkInitialSlug}`);
  expect(walkEntry1?.url).toBe(`${origin}/@lin/articles/${walkInitialSlug}`);
  expect(walkEntry1?.id).not.toContain("did:");
  expect(cjkEntry1?.id).toBe(`${origin}/archive/b/${cjkCode}`);
  expect(cjkEntry1?.url).toBe(`${origin}/@lin/articles/${cjkCode}`);

  const walkV2 = makeMs("en", "Walking Home After Rain", "Updated dusk walk.", "Revised ridge paragraph after rain.");
  const walkHans = makeMs("zh-Hans", "雨后归途", "雨后山径。", "雨后山谷正文。");
  const cjkAddedEn = makeMs("en", "Mountain Letter", "English edition added later.", "Translated mountain letter.");

  await granted(["arc/article"], async (s) => {
    await s.write({
      type: "arc/article",
      key: "walking-home:en",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "Walking Home After Rain",
        about: "Updated dusk walk.",
        lang: "en",
        file: walkV2.cid.toString(),
        size: walkV2.size,
        blob: { $type: "blob", ref: walkV2.cid, mime: "application/json", size: walkV2.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "walking-home:zh-Hans",
      to: city,
      body: {
        kind: "article",
        work: "walking-home",
        title: "雨后归途",
        about: "雨后山径。",
        lang: "zh-Hans",
        file: walkHans.cid.toString(),
        size: walkHans.size,
        blob: { $type: "blob", ref: walkHans.cid, mime: "application/json", size: walkHans.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
    await s.write({
      type: "arc/article",
      key: "cjk-first:en",
      to: city,
      body: {
        kind: "article",
        work: "cjk-first",
        title: "Mountain Letter",
        about: "English edition added later.",
        lang: "en",
        file: cjkAddedEn.cid.toString(),
        size: cjkAddedEn.size,
        blob: { $type: "blob", ref: cjkAddedEn.cid, mime: "application/json", size: cjkAddedEn.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    });
  });
  await flushBlobs();

  const walkUpdatedSlug = `walking-home-after-rain-${walkCode}`;
  const cjkUpdatedSlug = `mountain-letter-${cjkCode}`;

  const articlesFeed2 = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as typeof articlesFeed1;
  expect(articlesFeed2.items).toHaveLength(2);
  const walkEntry2 = articlesFeed2.items.find((i) => i.title === "Walking Home After Rain");
  const cjkEntry2 = articlesFeed2.items.find((i) => i.title === "Mountain Letter");
  expect(walkEntry2?.id).toBe(walkEntry1?.id);
  expect(walkEntry2?.url).toBe(`${origin}/@lin/articles/${walkUpdatedSlug}`);
  expect(walkEntry2?.content_html).toContain("Revised ridge paragraph after rain.");
  expect(cjkEntry2?.id).toBe(cjkEntry1?.id);
  expect(cjkEntry2?.url).toBe(`${origin}/@lin/articles/${cjkUpdatedSlug}`);

  await granted(["arc/mark"], (s) =>
    s.write({
      type: "arc/mark",
      key: "work:walking-home",
      to: city,
      body: { to: "hide" },
    }),
  );
  expect((await askHead(`/@lin/articles/${walkUpdatedSlug}`)).status).toBe(404);
  expect((await askHead(`/archive/b/${walkUpdatedSlug}`)).status).toBe(404);
  const feedWhileHidden = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as typeof articlesFeed1;
  expect(feedWhileHidden.items.map((i) => i.title)).toEqual(["Mountain Letter"]);
  expect(await askSitemap()).not.toContain(walkCode);

  await granted(["arc/mark"], (s) =>
    s.write({
      type: "arc/mark",
      key: "work:walking-home",
      to: city,
      body: { to: "open" },
    }),
  );
  expect((await askHead(`/@lin/articles/${walkUpdatedSlug}`)).status).toBe(200);
  const feedAfterReopen = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as typeof articlesFeed1;
  const walkReopened = feedAfterReopen.items.find((i) => i.title === "Walking Home After Rain");
  expect(walkReopened?.id).toBe(walkEntry1?.id);
  expect(walkReopened?.url).toBe(`${origin}/@lin/articles/${walkUpdatedSlug}`);

  const { archiveCreatorKey } = await import("@pol/app-kit/kinds");
  await granted(["arc/sharer"], (s) =>
    s.write({
      type: "arc/sharer",
      key: archiveCreatorKey(`${lin.did}~cjk-first:en`, true),
      to: city,
      body: {
        credits: {
          creator: [
            { did: lin.did, name: "Lin", roleName: "Author" },
            { did: mei.did, name: "Mei", roleName: "Author" },
          ],
        },
      },
    }),
  );
  const cjkArchiveAfterCoauthor = await (await askHead(`/archive/b/${cjkUpdatedSlug}`)).text();
  expect(cjkArchiveAfterCoauthor).toContain(`<link rel="canonical" href="${origin}/archive/b/${cjkUpdatedSlug}">`);
  expect((await askHead(`/@lin/articles/${cjkUpdatedSlug}`)).status).toBe(404);

  await granted(["arc/mark"], (s) =>
    s.write({
      type: "arc/mark",
      key: "work:cjk-first",
      to: city,
      body: { to: "drop" },
    }),
  );
  expect((await askHead(`/archive/b/${cjkUpdatedSlug}`)).status).toBe(404);

  const bulkMs = makeMs("en", "Bulk Perf Article", "Warm cache probe.", "Body text for cache test.");
  await granted(["arc/article"], async (s) => {
    for (let i = 1; i <= 60; i++) {
      await s.write({
        type: "arc/article",
        key: `bulk-g4-${i}:en`,
        to: city,
        body: {
          kind: "article",
          work: `bulk-g4-${i}`,
          title: `Bulk Perf Article ${i}`,
          about: "Warm cache probe.",
          lang: "en",
          file: bulkMs.cid.toString(),
          size: bulkMs.size,
          blob: { $type: "blob", ref: bulkMs.cid, mime: "application/json", size: bulkMs.size },
          creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
        },
      });
    }
  });
  await flushBlobs();

  const recordsSvc = host.ctx.get("records");
  if (!recordsSvc) throw new Error("Missing records service");
  let openedBlobs = 0;
  const origOpenBlob = recordsSvc.openBlob.bind(recordsSvc);
  const spy = vi.spyOn(recordsSvc, "openBlob").mockImplementation(async (cid: Cid) => {
    openedBlobs += 1;
    return origOpenBlob(cid);
  });

  await askHead("/@lin/feed.xml?scope=articles");
  await askSitemap();
  openedBlobs = 0;
  const warmFeedXml1 = await (await askHead("/@lin/feed.xml?scope=articles")).text();
  const warmFeedXml2 = await (await askHead("/@lin/feed.xml?scope=articles")).text();
  await askSitemap();
  expect(openedBlobs).toBe(0);
  const entryIds = [...warmFeedXml2.matchAll(/<entry\b[\s\S]*?<id>([^<]+)<\/id>/g)].map((m) => m[1]);
  expect(entryIds).toHaveLength(50);
  expect(new Set(entryIds).size).toBe(50);
  expect(warmFeedXml1).toBe(warmFeedXml2);
  spy.mockRestore();

  await granted(["site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { kind: "static", off: true } }));
  expect((await askHead("/@lin/feed.xml?scope=articles")).status).toBe(404);
  expect((await askHead("/@lin/feed.json")).status).toBe(404);
  expect((await askHead("/@lin/llms.txt")).status).toBe(404);
  expect((await askHead(`/@lin/articles/${walkUpdatedSlug}`)).status).toBe(404);
  const archiveFallbackWhenClosed = await (await askHead(`/archive/b/${walkUpdatedSlug}`)).text();
  expect(archiveFallbackWhenClosed).toContain(`<link rel="canonical" href="${origin}/archive/b/${walkUpdatedSlug}">`);
  expect(await askSitemap()).toContain(`<loc>${origin}/archive/b/${walkUpdatedSlug}</loc>`);
  expect(await askSitemap()).not.toContain(`/@lin/articles`);

  await granted(["site/index"], (s) =>
    s.write({
      type: "site/index",
      key: "site",
      to: city,
      body: {
        kind: "static",
        files: {
          "/index.html": {
            hash: homeHtmlCid.toString(),
            mime: "text/html",
            size: homeHtmlBytes.length,
            blob: { $type: "blob", ref: homeHtmlCid, mime: "text/html", size: homeHtmlBytes.length },
          },
        },
      },
    }),
  );
  await take("lin-valley");
  expect((await askHead("/@lin/feed.xml?scope=articles")).status).toBe(404);
  expect((await askHead("/@lin-valley/feed.xml?scope=articles")).status).toBe(200);
  const renamedArchiveHtml = await (await askHead(`/archive/b/${walkUpdatedSlug}`)).text();
  expect(renamedArchiveHtml).toContain(`<link rel="canonical" href="${origin}/@lin-valley/articles/${walkUpdatedSlug}">`);

  await signIn(nextHolder, false);
  await take("lin");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "New Lin", bio: "Unrelated person." } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
  });
  const reassignedFeed = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as { items: unknown[] };
  expect(reassignedFeed.items).toEqual([]);
  expect((await askHead(`/@lin/articles/${walkUpdatedSlug}`)).status).toBe(404);

  await signIn(lin, false);
  await granted([GARDEN_REVOKE_TYPE], (s) =>
    s.write({ type: GARDEN_REVOKE_TYPE, key: guestAuthor.did, to: city, body: { reason: "revoked guest" } }),
  );
  expect((await askHead("/@guestpen/feed.xml?scope=articles")).status).toBe(404);
  expect((await askHead("/@guestpen/articles")).status).toBe(404);
});
