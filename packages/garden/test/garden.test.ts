import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCanvas } from "@napi-rs/canvas";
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

async function followPublic(siteOrigin: string, uri: string, headers: Record<string, string> = {}): Promise<Response> {
  let current = uri;
  for (let hop = 0; hop < 6; hop++) {
    const res = current.startsWith("/@")
      ? await fetch(`${siteOrigin}/.well-known/pol-garden/site/${current.slice(2)}`, { headers, redirect: "manual" })
      : await fetch(`${siteOrigin}/.well-known/pol-head/page`, {
          headers: { "x-original-uri": current, ...headers },
          redirect: "manual",
        });
    if (res.status !== 301) return res;
    const location = res.headers.get("location");
    if (!location) return res;
    current =
      location.startsWith("http://") || location.startsWith("https://")
        ? `${new URL(location).pathname}${new URL(location).search}`
        : location;
  }
  throw new Error(`redirect loop for ${uri}`);
}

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
  expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
  expect(res.headers.get("content-security-policy")).not.toMatch(/allow-same-origin/);
  const bodyText = await res.text();
  expect(res.headers.get("content-length")).toBe(String(Buffer.byteLength(bodyText, "utf8")));
  expect(bodyText).toContain("hello");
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
    utf8(`<title>River</title>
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
  const fetchPublic = (urlOrPath: string, init?: RequestInit) => {
    const rel = urlOrPath.startsWith(origin) ? urlOrPath.slice(origin.length) : urlOrPath;
    if (rel.startsWith("/@")) {
      return fetch(`${origin}/.well-known/pol-garden/site/${rel.slice(2)}`, init);
    }
    if (rel.startsWith("/.well-known/")) {
      return fetch(`${origin}${rel}`, init);
    }
    return followPublic(origin, rel, init?.headers as Record<string, string> | undefined);
  };
  const page = async (path: string) => (await fetchPublic(path)).text();
  const home = await page("/@reader?ref=source");
  expect(home).toContain("<title>River</title>");
  expect(home).toContain('<base href="/@reader/" target="_top">');
  expect(home).toContain('<div class="portrait">');
  expect(home).not.toContain("garden-articles");
  expect(home).toContain('property="og:site_name" content="River"');
  expect(home).toContain('property="og:description" content="Trees &amp; rivers."');
  expect(home).toContain(`property="og:url" content="${origin}/@reader"`);
  expect(home).toContain('name="twitter:title" content="River"');
  const picture = /property="og:image" content="([^"]+)"/.exec(home)?.[1] ?? "";
  expect(picture).not.toContain("data:image/");
  expect(picture).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/@reader\/_og\/home-[0-9a-f]{16}\.png$/);
  const response = await fetchPublic(picture);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("image/png");
  const pngBytes = new Uint8Array(await response.arrayBuffer());
  expect(pngBytes.byteLength).toBeGreaterThan(100);
  expect((await fetchPublic(picture, { method: "HEAD" })).headers.get("content-length")).toBe(String(pngBytes.byteLength));
  expect((await fetchPublic(`${picture}old`)).status).toBe(404);
  expect((await fetchPublic("/@reader/missing")).status).toBe(404);
  const sub = await page("/@reader/writing");
  expect(sub).toContain('<base target="_top">');
  expect(sub).toContain('property="og:type" content="article"');
  expect(sub).toContain('property="og:title" content="Rain &amp; roots"');
  expect(sub).toContain('property="og:description" content="&lt;Water&gt;"');
  expect(sub).toContain(`property="og:url" content="${origin}/@reader/writing"`);
  expect(sub).toContain(`property="og:image" content="${origin}/@reader/art/cover.png"`);
  expect(sub).toContain('name="twitter:image"');
  const subImgRes = await fetchPublic(`${origin}/@reader/art/cover.png`);
  expect(subImgRes.status).toBe(200);
  expect(new Uint8Array(await subImgRes.arrayBuffer())).toEqual(image);
  const author = await person();
  await signIn(author);
  await claim(seat);
  await vi.waitFor(async () => expect(await page("/@reader")).toContain("<title>River</title>"));
  await granted(SEAT_TYPES, (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  await vi.waitFor(async () => expect((await fetchPublic("/@reader")).status).toBe(404));
  expect((await fetchPublic(picture)).status).toBe(404);
  expect(await page("/")).not.toContain("River");
});

test("a city-signed 4-file theme fills an unclaimed visa: templates stay private, fonts load cross-origin, links leave the frame", async () => {
  await start();
  const issuer = await person();
  await signIn(issuer);
  await appoint(issuer.did);
  const seat = await visa("andy");
  const files: Record<string, ValueMap> = {};
  const blobs: Uint8Array[] = [];
  const add = (path: string, bytes: Uint8Array, mime: string) => {
    const ref = blobCid(bytes);
    files[path] = { hash: ref.toString(), mime, size: bytes.length, blob: { $type: "blob", ref, mime, size: bytes.length } };
    blobs.push(bytes);
  };
  add(
    "/home.html",
    utf8(
      '<!doctype html><html lang="en"><head><link rel="stylesheet" href="{{&site.basePath}}/assets/site.css"></head><body><h1 class="andy-home">{{profile.name}}</h1><a class="andy-feed" href="{{&site.feedXmlHref}}">RSS</a></body></html>',
    ),
    "text/html",
  );
  add(
    "/post.html",
    utf8('<!doctype html><html><body><article class="andy-post">{{post.title}}{{{post.bodyHtml}}}</article></body></html>'),
    "text/html",
  );
  add("/index.html", utf8("<!doctype html><title>Preview</title><p>preview only</p>"), "text/html");
  add("/assets/site.css", utf8("@font-face{font-family:A;src:url(/@andy/assets/a.woff2)}"), "text/css");
  add("/assets/a.woff2", Uint8Array.from([0x77, 0x4f, 0x46, 0x32, 1, 2, 3, 4]), "font/woff2");
  await asCity([{ type: "site/index", key: seatKey(seat, "site"), body: { kind: "static", files } }], blobs);

  const site = (path: string) => fetch(`${origin}/.well-known/pol-garden/site/${path}`);
  await vi.waitFor(async () => expect(await (await site("andy")).text()).toContain('class="andy-home"'));
  const home = await site("andy");
  const homeHtml = await home.text();
  expect(homeHtml).toContain('<base target="_top">');
  expect(homeHtml).toContain('href="/@andy/assets/site.css"');
  expect(homeHtml).toContain('href="/@andy/feed.xml"');
  expect(homeHtml).not.toContain("preview only");
  expect(home.headers.get("access-control-allow-origin")).toBeNull();
  for (const raw of ["andy/home.html", "andy/post.html"]) expect((await site(raw)).status).toBe(404);
  const font = await site("andy/assets/a.woff2");
  expect(font.status).toBe(200);
  expect(font.headers.get("content-type")).toBe("font/woff2");
  expect(font.headers.get("access-control-allow-origin")).toBe("*");
  expect((await site("andy/assets/site.css")).headers.get("access-control-allow-origin")).toBe("*");

  const { buildPublicIndex } = await import("../src/public-preview.ts");
  const storage = host.ctx.get("records")?.storage;
  const citiesSvc = host.ctx.get("cities");
  if (!storage || !citiesSvc) throw new Error("Missing host services");
  const idx = buildPublicIndex(storage, city, citiesSvc.state(city), citiesSvc.terms(city));
  expect(idx.resolveGardenSite?.(seatDid(seat))).toMatchObject({ handle: "andy", active: true });
});

test("a published homepage lists events added later, in the words and selection its owner chose", async () => {
  await start();
  const [alice, bob] = [await person(), await person()];
  await signIn(bob);
  await signIn(alice);
  await appoint(alice.did);
  await take("alice");
  const home = utf8(
    "<!doctype html><html><body>{{#hasEvents}}{{#events}}<p>{{title}}|{{date}}|{{place}}|{{note}}</p>{{/events}}{{/hasEvents}}</body></html>",
  );
  const ref = blobCid(home);
  const files = {
    "/home.html": {
      hash: ref.toString(),
      mime: "text/html",
      size: home.length,
      blob: { $type: "blob", ref, mime: "text/html", size: home.length },
    },
  };
  const publish = (events?: ValueMap) =>
    granted(["site/index"], (s) =>
      s.write({ type: "site/index", key: "site", to: city, body: { kind: "static", files, ...(events ? { events } : {}) } }),
    );
  const event = (key: string, title: string, start: number, more: ValueMap = {}) => ({
    type: "ev/event",
    key,
    to: city,
    body: { title, start, end: start + 3_600_000, tz: "Asia/Tokyo", place: "Hall", about: "", scope: "public", ...more },
  });
  const listed = async () => {
    const html = await (await fetch(`${origin}/.well-known/pol-garden/site/alice`)).text();
    return [...html.matchAll(/<p>([^<]*)<\/p>/g)].map(([, row]) => row).sort();
  };
  await publish();
  const opts: HostOptions = {
    storage: host.ctx.get("records")?.storage as HostOptions["storage"],
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
  };
  await vi.waitFor(async () => expect(await putBlob(opts, ref, new Blob([home.slice()]).stream(), home.length)).toBe("stored"));
  await vi.waitFor(async () => expect((await fetch(`${origin}/.well-known/pol-garden/site/alice`)).status).toBe(200));
  expect(await listed()).toEqual([]);

  const late = Date.UTC(2027, 0, 2, 20);
  await granted(["ev/event"], async (s) => {
    await s.write(event("walk", "Morning walk", late));
    await s.write(event("dinner", "Dinner", late));
  });
  await signIn(bob, false);
  await granted(["ev/event"], async (s) => {
    await s.write(event("forum", "Forum", late, { agenda: [{ at: 0, title: "Opening", who: "Alice", by: alice.did }] }));
    await s.write(event("other", "Someone else", late));
  });
  await vi.waitFor(async () =>
    expect(await listed()).toEqual(["Dinner|2027-01-03|Hall|", "Forum|2027-01-03|Hall|", "Morning walk|2027-01-03|Hall|"]),
  );

  await signIn(alice, false);
  await publish({
    [`${alice.did}~dinner`]: { hidden: true },
    [`${alice.did}~walk`]: { title: "Dawn walk", place: "River", date: "January", note: "Bring water" },
  });
  await vi.waitFor(async () => expect(await listed()).toEqual(["Dawn walk|January|River|Bring water", "Forum|2027-01-03|Hall|"]));
});

function webpVp8x(w: number, h: number): Uint8Array {
  return Uint8Array.from(createCanvas(w, h).toBuffer("image/webp"));
}

test("public archive galleries follow visible event placements, including empty events and removals", async () => {
  await start();
  const author = await person();
  await signIn(author);
  const ref = (key: string) => `${author.did}~${key}`;
  const path = (key: string) => `/archive/e/${toHex(sha256(utf8(ref(key)))).slice(0, 10)}`;
  const gallery = async (key: string) => (await host.ctx.bail("head/preview", path(key)))?.gallery;
  const picture = webpVp8x(32, 24);
  const secret = webpVp8x(31, 27);
  const legacy = Uint8Array.from(createCanvas(20, 15).toBuffer("image/png"));
  const pictures = new Map([
    ["photo", picture],
    ["private", secret],
    ["other-photo", legacy],
  ]);
  const photo = (key: string, event: string, extra: ValueMap = {}) => {
    const bytes = pictures.get(key) ?? utf8(key);
    const cid = blobCid(bytes);
    return {
      type: "arc/file",
      key,
      to: city,
      body: {
        kind: "image",
        title: key,
        event,
        file: {
          cid: cid.toString(),
          type: "image/webp",
          name: "private-source-name.jpg",
          size: bytes.length,
          blob: { $type: "blob", ref: cid, mime: "image/webp", size: bytes.length },
        },
        ...extra,
      },
    };
  };
  await granted(["ev/event", "arc/file", "arc/mark", "arc/connect", "arc/item"], async (s) => {
    for (const [key, scope] of [
      ["talk", "public"],
      ["other", "public"],
      ["invite", "link"],
      ["members", "polis"],
    ] as const) {
      await s.write({
        type: "ev/event",
        key,
        to: city,
        body: { title: key, scope, start: 1_796_000_000_000, end: 1_796_003_600_000, place: "Hall", about: "" },
      });
    }
    const uploadHref = "/events/talk-talk/upload";
    await vi.waitFor(async () => expect(await gallery("talk")).toEqual({ event: ref("talk"), title: "talk", uploadHref, items: [] }));
    expect(await gallery("invite")).toBeUndefined();
    expect(await gallery("members")).toBeUndefined();
    const detail = await host.ctx.bail("head/preview", `/events/${encodeURIComponent(ref("talk"))}`);
    expect(`${detail?.canonicalPath}/upload`).toBe(uploadHref);
    expect(detail?.gallery).toBeUndefined();
    await s.write(photo("photo", ref("talk")));
    await s.write(photo("private", ref("talk"), { private: true }));
    await s.write(photo("hidden", ref("talk")));
    await s.write({ type: "arc/mark", key: ref("hidden"), to: city, body: { to: "hide" } });
    await s.write(photo("other-photo", ref("other")));
    await s.write(photo("shared", ref("other")));
    await s.write({ type: "arc/connect", key: "add", to: city, body: { chan: ref("talk"), to: ref("shared") } });
    await s.write({
      type: "arc/item",
      key: "notes",
      to: city,
      body: { kind: "note", event: ref("talk"), title: "Notes", text: "Full notes" },
    });
    await vi.waitFor(async () => {
      const album = await gallery("talk");
      expect(album?.uploadHref).toBe(uploadHref);
      const items = album?.items;
      expect(items?.map((item) => item.title).sort()).toEqual(["Notes", "photo", "shared"]);
      expect(items?.find((item) => item.title === "photo")).toEqual({
        title: "photo",
        href: `/archive/b/photo-${toHex(sha256(utf8(ref("photo")))).slice(0, 10)}`,
        photo: expect.stringMatching(/\/photo\.webp$/),
      });
      expect(items?.find((item) => item.title === "Notes")).toEqual({ title: "Notes", href: expect.stringMatching(/^\/archive\/b\//) });
    });
    const opts = {
      storage: host.ctx.get("records")?.storage as HostOptions["storage"],
      keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
      maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
    };
    const cid = blobCid(picture);
    for (const bytes of [...pictures.values(), utf8("shared")]) {
      await vi.waitFor(async () =>
        expect(await putBlob(opts, blobCid(bytes), new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"),
      );
    }
    const url = origin + (await gallery("talk"))?.items.find((item) => item.title === "photo")?.photo;
    const response = await fetch(url);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(response.headers.get("content-disposition")).toContain('inline; filename="photo.webp"');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(picture);
    const head = await fetch(url, { method: "HEAD" });
    expect(head.headers.get("content-disposition")).toBe(response.headers.get("content-disposition"));
    expect(head.headers.get("content-length")).toBe(String(picture.length));
    expect((await head.arrayBuffer()).byteLength).toBe(0);
    expect((await fetch(url, { headers: { "if-none-match": `"${cid}"` } })).status).toBe(304);
    const legacyUrl = origin + (await gallery("other"))?.items.find((i) => i.title === "other-photo")?.photo;
    const corrected = await fetch(legacyUrl);
    expect(corrected.url.endsWith("/other-photo.png")).toBe(true);
    expect(corrected.headers.get("content-type")).toBe("image/png");
    expect(corrected.headers.get("content-disposition")).toContain('filename="other-photo.png"');
    expect(new Uint8Array(await corrected.arrayBuffer())).toEqual(legacy);
    const privateUrl = url.replace(cid.toString(), blobCid(secret).toString());
    expect((await fetch(privateUrl)).status).toBe(404);
    const blockId = (key: string) => toHex(sha256(utf8(ref(key))));
    expect((await fetch(privateUrl.replace(blockId("photo"), blockId("private")))).status).toBe(404);
    const invalid = (await gallery("talk"))?.items.find((i) => i.title === "shared")?.photo;
    expect((await fetch(origin + invalid)).status).toBe(404);
    const raw = await fetch(`${origin}/.well-known/rasl/${cid}`);
    expect(raw.headers.get("content-type")).toBe("application/octet-stream");
    expect(new Uint8Array(await raw.arrayBuffer())).toEqual(picture);
    await s.write({ type: "arc/connect", key: "remove", to: city, body: { chan: ref("talk"), to: ref("photo"), off: true } });
    await vi.waitFor(async () => expect((await gallery("talk"))?.items.map((item) => item.title).sort()).toEqual(["Notes", "shared"]));
    await s.write({ type: "arc/mark", key: ref("photo"), to: city, body: { to: "hide" } });
    await vi.waitFor(async () => expect((await fetch(url, { headers: { "if-none-match": `"${cid}"` } })).status).toBe(404));
  });
  const attendee = await person();
  await signIn(attendee, false);
  await granted(["ev/join", "arc/file"], async (s) => {
    await s.write({ type: "ev/join", key: ref("talk"), to: city, body: {}, confirmed: true });
    await s.write({ ...photo("submitted", ref("talk")), confirmed: true });
  });
  expect((await gallery("talk"))?.items.map((item) => item.title).sort()).toEqual(["Notes", "shared"]);
  await signIn(author, false);
  await granted(["arc/mark"], (s) => s.write({ type: "arc/mark", key: `${attendee.did}~submitted`, to: city, body: { to: "open" } }));
  await vi.waitFor(async () => expect((await gallery("talk"))?.items.some((item) => item.title === "submitted")).toBe(true));
});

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

  const page = async (path: string) =>
    path.startsWith("/@")
      ? (await fetch(`${origin}/.well-known/pol-garden/site/${path.slice(2)}`)).text()
      : (await followPublic(origin, path)).text();
  const ivan = await page("/@ivanmorgunov");
  expect(ivan).toContain('name="twitter:card" content="summary_large_image"');
  const ivanImg = /property="og:image" content="([^"]+)"/.exec(ivan)?.[1] ?? "";
  expect(ivanImg).toBe(`${origin}/@ivanmorgunov/cover.webp`);
  const ivanRes = await fetch(`${origin}/.well-known/pol-garden/site/${ivanImg.slice(`${origin}/@`.length)}`);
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

  const rawPhotoBytes = webpVp8x(800, 600);
  const chartCid = blobCid(rawPhotoBytes).toString();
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
            { t: 7000, kind: "figure", slide: 1, cid: chartCid, text: "Figure 1: Methylation clock trajectory across pulse cycles." },
          ],
        },
      ],
    }),
  );
  const enCid = blobCid(enManuscriptBytes);
  blobs.push(enManuscriptBytes);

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
  const fetchPage = (uri: string, ua: string | undefined = BOT_UA) => followPublic(origin, uri, ua ? { "user-agent": ua } : {});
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

  const staleArchive = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": `/archive/b/${recapShortCode}`, "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(staleArchive.status).toBe(301);
  expect(staleArchive.headers.get("location")).toBe(expectedCanonicalPath);
  const staleArchiveZh = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": `/archive/b/${recapShortCode}?article=zh-Hans`, "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(staleArchiveZh.status).toBe(301);
  expect(staleArchiveZh.headers.get("location")).toBe(`${expectedCanonicalPath}?article=zh-Hans`);
  const canonicalArchive = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": expectedCanonicalPath, "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(canonicalArchive.status).toBe(200);
  const canonicalArchiveZh = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": `${expectedCanonicalPath}?article=zh-Hans`, "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(canonicalArchiveZh.status).toBe(200);
  const trailingEvents = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": "/events/", "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(trailingEvents.status).toBe(301);
  expect(trailingEvents.headers.get("location")).toBe("/events");
  const gardenLangCity = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": `${expectedCanonicalPath}?garden-lang=zh`, "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(gardenLangCity.status).toBe(301);
  expect(gardenLangCity.headers.get("location")).toBe(`${expectedCanonicalPath}?article=zh`);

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
  const images = [...recapEnHtml.matchAll(/<img src="([^"]+)" width="(\d+)" height="(\d+)"/g)];
  expect(images.map(([, , w, h]) => [w, h])).toEqual([
    ["1280", "720"],
    ["800", "600"],
  ]);
  for (const [i, bytes] of [coverBytes, rawPhotoBytes].entries()) {
    const src = images[i]?.[1] ?? "";
    expect(src).toContain(`/${blobCid(bytes)}/`);
    expect(src).toMatch(/\.webp\?lang=en$/);
    expect(recapEnHtml).toContain(`<a download href="${src}"`);
    const response = await fetch(origin + src);
    expect(response.headers.get("content-type")).toBe("image/webp");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  }
  expect(recapEnHtml).toContain("<figcaption>Figure 1: Methylation clock trajectory across pulse cycles.</figcaption></figure>");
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
  const eventCanonicalPath = /<link rel="canonical" href="[^"]+(\/events\/[^"]+)">/.exec(eventDetailHtml)?.[1];
  expect(eventCanonicalPath).toBeDefined();
  const eventSlugPrefix = "/events/epigenetic-reprogramming-symposium-";
  const eventShortCode = eventCanonicalPath?.startsWith(eventSlugPrefix) ? eventCanonicalPath.slice(eventSlugPrefix.length) : undefined;
  const shortEvent = await fetch(`${origin}/.well-known/pol-head/page`, {
    headers: { "x-original-uri": `/events/${eventShortCode}`, "user-agent": BOT_UA },
    redirect: "manual",
  });
  expect(shortEvent.status).toBe(301);
  expect(shortEvent.headers.get("location")).toBe(eventCanonicalPath);
  expect(eventDetailHtml).toContain("Auditorium Hall A");
  expect(eventDetailHtml).toContain(`<a href="${expectedCanonicalPath}">Cellular Reprogramming Vectors</a>`);
  const eventNode = parseJsonLd(eventDetailHtml)["@graph"].find((n) => n["@type"] === "Event");
  expect(eventNode).toMatchObject({
    "@type": "Event",
    name: "Epigenetic Reprogramming Symposium",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location: { "@type": "Place", name: "Auditorium Hall A", address: "Auditorium Hall A" },
    isPartOf: { "@id": `${origin}/#website` },
    organizer: {
      "@type": "Person",
      "@id": `${origin}/@mira#person`,
      name: "Dr. Mira Lin",
      url: `${origin}/@mira`,
    },
    performer: [
      {
        "@type": "Person",
        "@id": `${origin}/@mira#person`,
        name: "Dr. Mira Lin",
        url: `${origin}/@mira`,
      },
    ],
  });
  expect(eventDetailHtml).toContain('Hosted by <a href="/@mira">Dr. Mira Lin</a>');
  expect(eventDetailHtml).toContain('Speakers: <a href="/@mira">Dr. Mira Lin</a>');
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
    isPartOf: { "@id": `${origin}/#website` },
    organizer: {
      "@type": "Person",
      "@id": `${origin}/@mira#person`,
      name: "Dr. Mira Lin",
      url: `${origin}/@mira`,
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
    isPartOf: { "@id": `${origin}/#website` },
    organizer: {
      "@type": "Person",
      "@id": `${origin}/@mira#person`,
      name: "Dr. Mira Lin",
      url: `${origin}/@mira`,
    },
  });

  const miraRes = await fetchPage("/@mira");
  expect(miraRes.status).toBe(200);
  expect(miraRes.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
  expect(miraRes.headers.get("content-security-policy")).not.toMatch(/allow-same-origin/);
  expect(miraRes.headers.get("content-security-policy")).toContain("allow-top-navigation-by-user-activation");
  expect(miraRes.headers.get("content-security-policy")).not.toMatch(/allow-top-navigation(?!-by-user-activation)/);
  expect(miraRes.headers.get("x-llms-txt")).toBe("/@mira/llms.txt");
  expect(miraRes.headers.get("link")).toContain('</@mira/llms.txt>; rel="llms-txt"');
  const miraHtml = await miraRes.text();
  expect(miraHtml).toContain("<title>Dr. Mira Lin</title>");
  expect(miraHtml).toContain('<meta name="robots" content="max-image-preview:large">');
  expect(miraHtml).toContain("&lt;/article&gt;&lt;script&gt;alert(9)&lt;/script&gt;");

  const miraRecapRes = await fetchPage("/@mira/cellular-reprogramming-vectors");
  expect(miraRecapRes.status).toBe(200);
  const miraRecapHtml = await miraRecapRes.text();
  expect(miraRecapHtml).toContain("<title>Cellular Reprogramming Vectors</title>");
  expect(miraRecapHtml).toContain(`<link rel="canonical" href="${origin}${expectedCanonicalPath}">`);

  const miraLd = parseJsonLd(miraHtml);
  expect(miraLd["@graph"]).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ "@type": "WebSite", "@id": `${origin}/@mira#website`, url: `${origin}/@mira` }),
      expect.objectContaining({ "@type": "ProfilePage", mainEntity: { "@id": `${origin}/@mira#person` } }),
      expect.objectContaining({
        "@type": "Person",
        "@id": `${origin}/@mira#person`,
        name: "Dr. Mira Lin",
        identifier: speaker.did,
        url: `${origin}/@mira`,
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

  expect((await fetchPage("/@smoke-check")).status).toBe(404);
  expect((await fetchPage("/@test")).status).toBe(404);
  const miraMissingSubRes = await fetchPage("/@mira/no-such-subpage");
  expect(miraMissingSubRes.status).toBe(404);
  expect(miraMissingSubRes.headers.get("x-robots-tag")).toBe("noindex");
  const cityMissingRes = await fetchPage("/does-not-exist-xyz");
  expect(cityMissingRes.status).toBe(404);
  expect(cityMissingRes.headers.get("x-robots-tag")).toBe("noindex");
  const cityMissingHtml = await cityMissingRes.text();
  expect(cityMissingHtml).toContain("<title>Harbor Commons</title>");
  expect(cityMissingHtml).toContain('<meta name="robots" content="noindex">');
  expect(cityMissingHtml).not.toContain('<link rel="canonical"');

  const sitemapIndexBefore = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapIndexBefore).toContain("<sitemapindex");
  expect(sitemapIndexBefore).toContain(`<loc>${origin}/sitemap-pages.xml</loc>`);
  expect(sitemapIndexBefore).toMatch(/<loc>[^<]*\/sitemap-pages\.xml<\/loc><lastmod>[^<]+<\/lastmod>/);
  expect(sitemapIndexBefore).toContain(`<loc>${origin}/sitemap-gardens.xml</loc>`);
  expect(sitemapIndexBefore).not.toContain(`/@mira/sitemap.xml`);
  expect(sitemapIndexBefore).not.toContain(`/@kai/sitemap.xml`);
  const gardensSitemapBefore = await (await fetch(`${origin}/.well-known/pol-head/sitemap-gardens.xml`)).text();
  expect(gardensSitemapBefore).toContain(`<loc>${origin}/@mira</loc>`);
  expect(gardensSitemapBefore).toContain(`<loc>${origin}/@kai</loc>`);

  const sitemapPagesBefore = await (await fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`)).text();
  expect(sitemapPagesBefore).toContain(`<loc>${origin}/</loc>`);
  expect(sitemapPagesBefore).toContain(`<loc>${origin}/events</loc>`);
  expect(sitemapPagesBefore).toContain(`<loc>${origin}/archive</loc>`);
  expect(sitemapPagesBefore).toContain(`<loc>${origin}/garden</loc>`);
  expect(sitemapPagesBefore).not.toContain(`<loc>${origin}${expectedCanonicalPath}</loc>`);
  const sitemapArchiveBefore = await (await fetch(`${origin}/.well-known/pol-head/sitemap-archive.xml`)).text();
  expect(sitemapArchiveBefore).toContain(`<loc>${origin}${expectedCanonicalPath}</loc>`);
  expect(sitemapArchiveBefore).toContain(`<loc>${origin}${expectedCanonicalPath}?article=zh-Hans</loc>`);
  expect(sitemapArchiveBefore).toContain(`<loc>${origin}/archive/c/epigenetics-aging-${topicShortCode}</loc>`);
  expect(sitemapArchiveBefore).not.toContain(emptyTopicShortCode);
  expect(sitemapArchiveBefore).not.toContain(`/archive/b/${photoShortCode}`);
  expect(sitemapArchiveBefore).not.toContain(`/archive/b/${deckShortCode}`);
  const gardenDirHtml = await (await fetchPage("/garden", undefined)).text();
  expect(gardenDirHtml).toContain('<a href="/@mira">');
  expect(gardenDirHtml).toContain('<a href="/@kai">');
  const gardenDirBotHtml = await (await fetchPage("/garden")).text();
  expect(gardenDirBotHtml).toContain('<a href="/@mira">');

  const miraSitemapBefore = await (await fetchPage("/@mira/sitemap.xml")).text();
  expect(miraSitemapBefore).toContain(`<loc>${origin}/@mira</loc>`);
  expect(miraSitemapBefore).toContain(`<loc>${origin}/@mira/notes</loc>`);
  expect(miraSitemapBefore).not.toContain("/404");
  expect(miraSitemapBefore).not.toContain(`/@mira/cellular-reprogramming-vectors`);

  await granted([...NAME, "site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  const sitemapAfterOff = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapAfterOff).not.toContain("/@mira/sitemap.xml");
  const gardensSitemapAfterOff = await (await fetch(`${origin}/.well-known/pol-head/sitemap-gardens.xml`)).text();
  expect(gardensSitemapAfterOff).not.toContain(`<loc>${origin}/@mira</loc>`);
  const miraOffRes = await fetchPage("/@mira");
  expect(miraOffRes.status).toBe(404);

  expect(await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, { name: "Harbor Commons", listed: false })).toBe("ok");
  const sitemapUnlisted = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapUnlisted).not.toContain("<sitemap>");
  const sitemapPagesUnlisted = await (await fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`)).text();
  expect(sitemapPagesUnlisted).not.toContain("<url>");
});

test("a legacy garden only collects public recaps matching its speaker, agenda and canonical URL", async () => {
  await start();
  const old = "a".repeat(64);
  const home = utf8("<html><body><p>Profile</p><footer><nav></nav></footer></body></html>");
  const ref = blobCid(home);
  const file = {
    hash: ref.toString(),
    mime: "text/html",
    size: home.length,
    blob: { $type: "blob", ref, mime: "text/html", size: home.length },
  };
  const legacy = (type: string, key: string, body: ValueMap) => ({
    type,
    key: toHex(sha256(utf8(`${old}\n${type}\n${key}`))),
    body: { ...body, v02: { id: "b".repeat(64), at: 1, by: old, key, from: ["b".repeat(64)] } },
  });
  await asCity(
    [legacy("garden/name", "olden", {}), legacy("site/index", "site", { kind: "static", files: { "/index.html": file } })],
    [home],
  );
  const page = async (path: string) => (await fetch(`${origin}/.well-known/pol-garden/site/olden/${path}`)).text();
  const who = "Mira Lin";
  const url = `${origin}/@olden`;
  const organizer = await person();
  await signIn(organizer);
  await appoint(organizer.did);
  const agenda = async (by: string) => {
    const start = 1700000000000;
    await granted(["ev/event"], (s) =>
      s.write({
        type: "ev/event",
        key: "forum",
        to: city,
        body: {
          title: "Forum",
          start,
          end: start + 3600000,
          place: "Hall",
          about: "",
          scope: "public",
          agenda: [{ at: start, who, by, title: "Talk" }],
        },
      }),
    );
  };
  const add = async (work: string, creator: ValueMap) => {
    const bytes = utf8(
      JSON.stringify({ lang: "en", title: work, sections: [{ t: 0, slide: 0, paragraphs: [{ t: 0, text: "A complete account." }] }] }),
    );
    const cid = blobCid(bytes);
    const body = {
      kind: "recap",
      work,
      title: work,
      event: `${organizer.did}~forum`,
      lang: "en",
      file: cid.toString(),
      size: bytes.length,
      creator: [{ name: who, roleName: "Speaker", url, ...creator }],
      blob: { $type: "blob", ref: cid, mime: "application/json", size: bytes.length },
    };
    await asCity([{ type: "arc/article", key: `${work}:en`, body }], [bytes]);
  };
  const did = `did:v02:${old}`;
  await agenda(did);
  await add("wrong-name", { name: "Someone else" });
  await add("wrong-origin", { url: "https://example.org/@olden" });
  await add("wrong-path", { url: `${url}-other` });
  await add("wrong-role", { roleName: "Editor" });
  await add("wrong-did", { did: organizer.did });
  expect(await page("")).not.toContain('href="/@olden/articles"');
  await add("matching-speaker", {});
  expect(await page("")).toContain('href="/@olden/articles"');
  const directory = await page("articles");
  expect(directory).toContain('href="/@olden/matching-speaker"');
  expect(directory).not.toContain("wrong-");
  expect(await page("matching-speaker")).toContain("A complete account.");
  await agenda(`did:v02:${"c".repeat(64)}`);
  expect(await page("")).not.toContain('href="/@olden/articles"');
  expect(await page("feed.json")).not.toContain("matching-speaker");
});

test("a public article page shows the city's newest edition as soon as the city signs it", async () => {
  await start({}, "<!doctype html><html><head><title>Default</title></head><body></body></html>");
  const cities = host.ctx.cities;
  const opts: HostOptions = {
    storage: host.ctx.records.storage,
    keys: host.ctx.did.resolver,
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  const publish = async (title: string, text: string): Promise<void> => {
    const bytes = utf8(
      JSON.stringify({ lang: "zh-Hans", title, lead: text, sections: [{ slide: 1, t: 0, title, paragraphs: [{ t: 0, text }] }] }),
    );
    const ref = blobCid(bytes);
    const body: ValueMap = {
      kind: "recap",
      work: "light-dose",
      title,
      lang: "zh-Hans",
      file: ref.toString(),
      size: bytes.length,
      blob: { $type: "blob", ref, mime: "application/json", size: bytes.length },
    };
    expect(await cities.put("arc/article", "light-dose:zh-Hans", body)).toBe("ok");
    expect(await putBlob(opts, ref, new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored");
  };
  const code = toHex(sha256(utf8("work:light-dose"))).slice(0, 10);
  const page = async (): Promise<string> =>
    (await followPublic(origin, `/archive/b/${code}?article=zh-Hans`, { "user-agent": "Googlebot/2.1" })).text();

  await publish("紅光劑量", "繁體正文");
  expect(await page()).toContain("繁體正文");

  await publish("红光剂量", "简体正文");
  const renewed = await page();
  expect(renewed).toContain("简体正文");
  expect(renewed).not.toContain("繁體正文");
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

  const rawPhotoBytes = webpVp8x(800, 600);
  const chartCid = blobCid(rawPhotoBytes).toString();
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
            { t: 19000, kind: "figure", slide: 1, cid: chartCid, text: "Figure 1: Methylation clock trajectory." },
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
    uri.startsWith("/@")
      ? fetch(`${origin}/.well-known/pol-garden/site/${uri.slice(2)}`, {
          headers: accept ? { accept } : {},
          redirect: "manual",
        })
      : followPublic(origin, uri, accept ? { accept } : {});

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

  const miraHomeRes = await askPage("/@mira");
  expect(miraHomeRes.headers.get("x-llms-txt")).toBe("/@mira/llms.txt");
  const miraHtml = await miraHomeRes.text();
  expect(miraHtml).toContain(`<link rel="alternate" type="application/rss+xml" title="Dr. Mira Lin" href="${origin}/@mira/feed.xml">`);
  expect(miraHtml).toContain(`<link rel="alternate" type="application/feed+json" title="Dr. Mira Lin" href="${origin}/@mira/feed.json">`);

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
    expect(md).toContain(`![Figure 1: Methylation clock trajectory.](${origin}/.well-known/rasl/${chartCid})`);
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

  for (const miraMdRes of [await askPage("/@mira.md"), await askPage("/@mira", "text/markdown")]) {
    expect(miraMdRes.status).toBe(200);
    expect(miraMdRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
    const miraMd = await miraMdRes.text();
    expect(miraMdRes.headers.get("x-markdown-tokens")).toBe(String(Math.max(1, Math.ceil(miraMd.length / 4))));
    expect(miraMd).toContain("> ## Content Index");
    expect(miraMd).toContain('authors:\n  - "Dr. Mira Lin"');
    expect(miraMd).toContain("# Dr. Mira Lin");
    expect(miraMd).toContain("https://www.linkedin.com/in/miralin");
    expect(miraMd).toContain(`- [Lab Notes](${origin}/@mira/notes.md)`);
    expect(miraMd).toContain(`- [Cellular Reprogramming Vectors](${origin}/@mira/cellular-reprogramming-vectors.md)`);
  }

  const miraNotesMd = await (await askPage("/@mira/notes.md")).text();
  expect(miraNotesMd).toContain("> ## Content Index");
  expect(miraNotesMd).toContain("# Lab Notes");
  expect(miraNotesMd).toContain("Bench protocols and safety assays.");

  const kaiMd = await (await askPage("/@kai.md")).text();
  expect(kaiMd).toContain("# Kai Chen");
  expect(kaiMd).not.toContain("cellular-reprogramming-vectors");
  expect(kaiMd).toContain("Editorial Standards");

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
  expect(miraLlms).toContain("## Pages");
  expect(miraLlms).toContain(`${origin}/@mira/notes.md`);
  expect(miraLlms).toContain("## Talks & Recaps");
  expect(miraLlms).toContain(`${origin}/@mira/cellular-reprogramming-vectors.md`);
  expect(miraLlms).toContain("## Optional");
  expect(miraLlms).toContain(`${origin}/@mira/llms-full.txt`);
  expect(miraLlms).toContain(`${origin}/@mira/feed.xml`);
  expect(miraLlms).toContain(`${origin}/@mira/sitemap.xml`);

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
  expect(miraFeedXmlRes.headers.get("content-type")).toBe("application/rss+xml; charset=utf-8");
  const miraFeedXml = await miraFeedXmlRes.text();
  expect(miraFeedXml).toContain("<rss ");
  expect(miraFeedXml).toContain("<title>Dr. Mira Lin</title>");
  expect(miraFeedXml).toContain('<guid isPermaLink="false">');
  expect(miraFeedXml).toContain(`${origin}/@mira/cellular-reprogramming-vectors`);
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
    "/index.md",
    "/events.md",
    "/archive.md",
    `${recapPath}.md`,
  ]) {
    expect((await askPage(unlistedUri)).status, unlistedUri).toBe(404);
  }
  expect((await askPage("/", "text/markdown")).status).toBe(404);
  expect((await askPage("/@kai")).headers.get("x-robots-tag")).toBe("noindex");
  expect((await askPage("/@kai/llms.txt")).headers.get("x-robots-tag")).toBe("noindex");
});

test("G1 public original article eligibility, role attribution, site conflict fallback, companion photos, inline links, and 0-blob-read 100-work directory listing", {
  timeout: 30_000,
}, async () => {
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
    primaryPath: "/@lin/walking-home",
  });
  expect(walkMeta.editions.map((e) => [e.lang, e.primaryPath])).toEqual([
    ["en", "/@lin/walking-home"],
    ["zh-Hans", "/@lin/walking-home?article=zh-Hans"],
    ["zh-Hant", "/@lin/walking-home?article=zh-Hant"],
  ]);

  expect(cjkMeta).toMatchObject({
    slug: cjkCode,
    articleSlug: cjkCode,
    archivePath: `/archive/b/${cjkCode}`,
    primaryHandle: "lin",
    primaryPath: "/@lin/shan-zhong-lai-xin",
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
    index: { kind: "static", files: { "/index.html": homeFile, "/walking-home.html": homeFile } },
  });
  const walkConflictMeta = await resolveBlockWorkMeta(
    walkBlock,
    { ...idx, resolveGardenSite: (d) => (d === lin.did ? conflictSite : undefined) },
    countingReadBlob,
  );
  expect(walkConflictMeta.primaryHandle).toBe("lin");
  expect(walkConflictMeta.primaryPath).toBe("/@lin/walking-home-2");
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

  const feedRes = await fetch(`${origin}/.well-known/pol-garden/site/lin/feed.json`);
  expect(feedRes.status).toBe(200);
  const feedBody = (await feedRes.json()) as { items: Array<{ title: string }> };
  expect(feedBody.items).toEqual([]);
});

test("G2 /@handle/articles directory and /@handle/articles/<slug> standalone pages: SSR, browser <noscript>, crawler HTML, .md twins, path conflict protection, strict 404 isolation, and O(1) blob reads", {
  timeout: 30_000,
}, async () => {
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
  const walkLegacySlug = `walking-home-${walkCode}`;
  const coArchiveSlug = `two-voices-${coCode}`;

  const askHead = (uri: string, extraHeaders: Record<string, string> = {}) =>
    uri.startsWith("/@")
      ? fetch(`${origin}/.well-known/pol-garden/site/${uri.slice(2)}`, {
          headers: extraHeaders,
          redirect: "manual",
        })
      : followPublic(origin, uri, extraHeaders);
  const botHeaders = { "user-agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" };

  const articlesRes = await askHead("/@lin/articles");
  expect(articlesRes.status).toBe(200);
  const articlesHtml = await articlesRes.text();
  expect(articlesHtml).toContain("<title>Articles - Lin</title>");
  expect(articlesHtml).toContain('href="/@lin/walking-home"');
  expect(articlesHtml).toContain("Salon Recap");
  expect(articlesHtml).not.toContain("Withdrawn Essay");
  const zhArticles = await (await askHead("/@lin/articles?article=zh-Hans")).text();
  expect(zhArticles).toContain("<title>文章 - Lin</title>");
  expect(zhArticles).toContain('href="/@lin/walking-home?article=zh-Hans"');
  const gardenLangArticles = await fetch(`${origin}/.well-known/pol-garden/site/lin/articles?garden-lang=zh`, {
    redirect: "manual",
  });
  expect(gardenLangArticles.status).toBe(301);
  expect(gardenLangArticles.headers.get("location")).toBe("/@lin/articles?article=zh-Hans");
  const zhFromGardenLang = await (await followPublic(origin, "/@lin/articles?garden-lang=zh")).text();
  expect(zhFromGardenLang).toContain("<title>文章 - Lin</title>");

  const legacySlugRedirect = await askHead(`/@lin/articles/${walkLegacySlug}`);
  expect(legacySlugRedirect.status).toBe(301);
  expect(legacySlugRedirect.headers.get("location")).toBe("/@lin/walking-home");

  const dirBrowserRes = await askHead("/@lin/tag/article");
  expect(dirBrowserRes.status).toBe(200);
  const dirBrowserHtml = await dirBrowserRes.text();
  expect(dirBrowserHtml).toContain("<title>Article - Lin</title>");
  expect(dirBrowserHtml).toContain(`href="${origin}/@lin/tag/article"`);
  expect(dirBrowserHtml).toContain(`/@lin/tag/article/feed.xml`);
  expect(dirBrowserHtml).toContain("/@lin/bulk-g2-essay-100");
  expect(dirBrowserHtml).toContain("Page 1 of 6");
  expect(dirBrowserHtml).not.toContain("Salon Recap");
  expect(dirBrowserHtml).not.toContain("Withdrawn Essay");

  const dirPage6Html = await (await askHead("/@lin/tag/article/page/6")).text();
  expect(dirPage6Html).toContain("/@lin/walking-home");
  expect(dirPage6Html).toContain("/@lin/two-voices");
  expect(dirPage6Html).not.toContain("Salon Recap");
  expect(dirPage6Html).not.toContain("Withdrawn Essay");

  const page1Redirect = await askHead("/@lin/page/1");
  expect(page1Redirect.status).toBe(301);
  expect(page1Redirect.headers.get("location")).toBe("/@lin");

  const page2Res = await askHead("/@lin/page/2");
  expect(page2Res.status).toBe(200);
  const page2Html = await page2Res.text();
  expect(page2Html).toContain("<title>Lin (Page 2)</title>");
  expect(page2Html).toContain(`<link rel="canonical" href="${origin}/@lin/page/2">`);
  expect(page2Html).toContain(`<link rel="prev" href="${origin}/@lin">`);
  expect(page2Html).not.toContain('property="og:title"');
  expect(page2Html).not.toContain("application/ld+json");

  const dirMdRes = await askHead("/@lin/tag/article.md");
  expect(dirMdRes.status).toBe(200);
  expect(dirMdRes.headers.get("content-type")).toBe("text/markdown; charset=utf-8");
  expect(await dirMdRes.text()).toContain("Walking Home");

  const bulk50Res = await askHead("/@lin/bulk-g2-essay-50");
  expect(bulk50Res.status).toBe(200);
  expect(await bulk50Res.text()).toContain("Bulk G2 Essay 50");

  const recordsSvc = host.ctx.get("records");
  if (!recordsSvc) throw new Error("Missing records service");
  let openedManuscriptBlobs = 0;
  const origOpenBlob = recordsSvc.openBlob.bind(recordsSvc);
  const openSpy = vi.spyOn(recordsSvc, "openBlob").mockImplementation(async (cid: Cid) => {
    if (manuscriptCids.has(cid.toString())) openedManuscriptBlobs += 1;
    return origOpenBlob(cid);
  });

  openedManuscriptBlobs = 0;
  const artEnRes = await askHead("/@lin/walking-home");
  expect(artEnRes.status).toBe(200);
  expect(openedManuscriptBlobs).toBe(0);
  openSpy.mockRestore();

  const artEnHtml = await artEnRes.text();
  expect(artEnHtml).toContain("<title>Walking Home</title>");
  expect(artEnHtml).toContain('property="og:type" content="article"');
  expect(artEnHtml).toContain('property="article:published_time"');
  expect(artEnHtml).toContain('property="article:modified_time"');
  expect(artEnHtml).toContain(`<link rel="canonical" href="${origin}/@lin/walking-home">`);
  expect(artEnHtml).toContain(`<link rel="alternate" hreflang="en" href="${origin}/@lin/walking-home">`);
  expect(artEnHtml).toContain(`<link rel="alternate" hreflang="zh-Hans" href="${origin}/@lin/walking-home?article=zh-Hans">`);
  expect(artEnHtml).toContain(`<link rel="alternate" hreflang="x-default" href="${origin}/@lin/walking-home">`);
  expect(artEnHtml).toContain(`"@type":"Article"`);
  expect(artEnHtml).toContain(`/.well-known/rasl/${inlinePngCid.toString()}`);
  expect(artEnHtml).toContain("<figcaption>Trail</figcaption>");
  expect(artEnHtml).toContain("<h2>First Section</h2>");
  expect(artEnHtml).toContain("<blockquote><p>Walk slowly before dusk.</p><cite>Field Journal</cite></blockquote>");
  expect(artEnHtml).toContain("<ul><li>Ridge path</li><li>Pine gate</li></ul>");

  const coAuthOnLinHtml = await (await askHead("/@lin/two-voices")).text();
  expect(coAuthOnLinHtml).toContain(`<link rel="canonical" href="${origin}/archive/b/${coArchiveSlug}">`);

  const artExplicitDefaultRes = await askHead("/@lin/walking-home?article=en");
  expect(artExplicitDefaultRes.status).toBe(200);
  expect(await artExplicitDefaultRes.text()).toContain(`<link rel="canonical" href="${origin}/@lin/walking-home">`);

  const artZhBotRes = await askHead("/@lin/walking-home?article=zh-Hans", botHeaders);
  expect(artZhBotRes.status).toBe(200);
  const artZhBotHtml = await artZhBotRes.text();
  expect(artZhBotHtml).toContain('<html lang="zh-Hans">');
  expect(artZhBotHtml).toContain("<title>山中归途</title>");
  expect(artZhBotHtml).toContain(`<link rel="canonical" href="${origin}/@lin/walking-home?article=zh-Hans">`);
  expect(artZhBotHtml).toContain("<h1>山中归途</h1>");
  expect(artZhBotHtml).toContain("<figcaption>山径</figcaption>");

  const artZhMdRes = await askHead("/@lin/walking-home.md?article=zh-Hans");
  expect(artZhMdRes.status).toBe(200);
  const artZhMd = await artZhMdRes.text();
  expect(artZhMd).toContain("# 山中归途");
  expect(artZhMd).toContain(`/.well-known/rasl/${inlinePngCid.toString()}`);

  const meiDirRes = await askHead("/@mei/tag/article", botHeaders);
  expect(meiDirRes.status).toBe(200);
  expect(await meiDirRes.text()).toContain("/@mei/garden-notes");
  const meiArtRes = await askHead("/@mei/garden-notes", botHeaders);
  expect(meiArtRes.status).toBe(200);
  expect(await meiArtRes.text()).toContain("<h1>Garden Notes</h1>");

  const conflictDirHtml = await (await askHead("/@conflict/articles")).text();
  expect(conflictDirHtml).toContain("<title>Custom Static Articles</title>");
  const conflictSubHtml = await (await askHead("/@conflict/articles/custom-essay")).text();
  expect(conflictSubHtml).toContain("<title>Custom Static Essay</title>");
  expect((await askHead("/@conflict/conflict-owner-essay")).status).toBe(200);

  const nativeConflictRedir = await askHead("/@nativeconflict/articles", botHeaders);
  expect(nativeConflictRedir.status).toBe(301);
  expect(nativeConflictRedir.headers.get("location")).toBe("/@nativeconflict/native-custom-articles");
  const nativeConflictHtml = await (await askHead("/@nativeconflict/native-custom-articles", botHeaders)).text();
  expect(nativeConflictHtml).toContain("Native Custom Articles");
  expect((await askHead("/@nativeconflict/native-conflict-essay")).status).toBe(200);

  for (const badPath of [
    "/@lin/no-such-slug",
    "/@lin/withdrawn-essay",
    "/@mei/walking-home",
    "/@nosite",
    "/@nosite/walking-home",
    "/@lin/walking-home/extra",
  ]) {
    expect((await askHead(badPath)).status, badPath).toBe(404);
    expect((await askHead(badPath, botHeaders)).status, `bot ${badPath}`).toBe(404);
    expect((await askHead(`${badPath}.md`)).status, `md ${badPath}`).toBe(404);
  }

  await signIn(mei, false);
  await granted(["site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { off: true } }));
  await vi.waitFor(async () => expect((await askHead("/@mei")).status).toBe(404));
  expect((await askHead("/@mei/garden-notes")).status).toBe(404);
  expect((await askHead("/@mei/garden-notes", botHeaders)).status).toBe(404);
});

test("G4 live host canonical consolidation, ?scope=articles with 56 newer non-articles, feed <id> stability across title/body/translation/reopen, 0-blob-read warm feed cache, and full invalidation matrix", {
  timeout: 30_000,
}, async () => {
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
    uri.startsWith("/@")
      ? fetch(`${origin}/.well-known/pol-garden/site/${uri.slice(2)}`, {
          headers: extraHeaders,
          redirect: "manual",
        })
      : followPublic(origin, uri, extraHeaders);
  const askSitemapIndex = async () => (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  const askSitemapPages = async () => (await fetch(`${origin}/.well-known/pol-head/sitemap-pages.xml`)).text();
  const askLinSitemap = async () => (await askHead("/@lin/sitemap.xml")).text();

  const walkCode = toHex(sha256(utf8("work:walking-home"))).slice(0, 10);
  const walkInitialSlug = `walking-home-${walkCode}`;
  const cjkCode = toHex(sha256(utf8("work:cjk-first"))).slice(0, 10);

  const linHomeHtml = await (await askHead("/@lin")).text();
  expect(linHomeHtml).toContain(`<link rel="alternate" type="application/rss+xml" title="Lin Studio" href="${origin}/@lin/feed.xml">`);
  expect(linHomeHtml).toContain(`<link rel="alternate" type="application/feed+json" title="Lin Studio" href="${origin}/@lin/feed.json">`);

  const linArticles = await askHead("/@lin/articles");
  expect(linArticles.status).toBe(200);
  expect(await linArticles.text()).toContain(`<link rel="canonical" href="${origin}/@lin/articles">`);

  const archiveConsolidationHtml = await (await askHead(`/archive/b/${walkInitialSlug}`)).text();
  expect(archiveConsolidationHtml).toContain(`<link rel="canonical" href="${origin}/@lin/walking-home">`);
  const plazaConsolidationHtml = await (await askHead(`/plaza/work/${walkInitialSlug}`)).text();
  expect(plazaConsolidationHtml).toContain(`<link rel="canonical" href="${origin}/@lin/walking-home">`);

  expect(await askSitemapIndex()).toContain(`<loc>${origin}/sitemap-gardens.xml</loc>`);
  expect(await askSitemapIndex()).not.toContain("/@lin/sitemap.xml");
  expect(await (await fetch(`${origin}/.well-known/pol-head/sitemap-gardens.xml`)).text()).toContain(`<loc>${origin}/@lin</loc>`);
  expect(await (await fetch(`${origin}/.well-known/pol-head/sitemap-garden-posts.xml`)).text()).toContain(
    `<loc>${origin}/@lin/walking-home</loc>`,
  );
  const linSitemapInitial = await askLinSitemap();
  expect(linSitemapInitial).toContain(`<loc>${origin}/@lin/walking-home</loc>`);
  expect(linSitemapInitial).toContain(`<loc>${origin}/@lin/shan-zhong-lai-xin</loc>`);
  expect(await askSitemapPages()).not.toContain(`<loc>${origin}/archive/b/${walkInitialSlug}</loc>`);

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
  expect(walkEntry1?.url).toBe(`${origin}/@lin/walking-home`);
  expect(walkEntry1?.id).not.toContain("did:");
  expect(cjkEntry1?.url).toBe(`${origin}/@lin/shan-zhong-lai-xin`);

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

  expect((await askHead("/@lin/walking-home")).status).toBe(200);
  const editedTitleRedir = await askHead("/@lin/walking-home-after-rain");
  expect(editedTitleRedir.status).toBe(301);
  expect(editedTitleRedir.headers.get("location")).toBe("/@lin/walking-home");
  const addedEnRedir = await askHead("/@lin/mountain-letter");
  expect(addedEnRedir.status).toBe(301);
  expect(addedEnRedir.headers.get("location")).toBe("/@lin/shan-zhong-lai-xin");

  const articlesFeed2 = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as typeof articlesFeed1;
  expect(articlesFeed2.items).toHaveLength(2);
  const walkEntry2 = articlesFeed2.items.find((i) => i.title === "Walking Home After Rain");
  const cjkEntry2 = articlesFeed2.items.find((i) => i.title === "Mountain Letter");
  expect(walkEntry2?.id).toBe(walkEntry1?.id);
  expect(walkEntry2?.url).toBe(`${origin}/@lin/walking-home`);
  expect(walkEntry2?.content_html).toContain("Revised ridge paragraph after rain.");
  expect(cjkEntry2?.id).toBe(cjkEntry1?.id);
  expect(cjkEntry2?.url).toBe(`${origin}/@lin/shan-zhong-lai-xin`);

  await granted(["arc/mark"], (s) =>
    s.write({
      type: "arc/mark",
      key: "work:walking-home",
      to: city,
      body: { to: "hide" },
    }),
  );
  expect((await askHead("/@lin/walking-home")).status).toBe(404);
  expect((await askHead(`/archive/b/${walkUpdatedSlug}`)).status).toBe(404);
  const feedWhileHidden = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as typeof articlesFeed1;
  expect(feedWhileHidden.items.map((i) => i.title)).toEqual(["Mountain Letter"]);
  expect(await askLinSitemap()).not.toContain("/@lin/walking-home");
  expect(await askSitemapPages()).not.toContain(walkCode);

  await granted(["arc/mark"], (s) =>
    s.write({
      type: "arc/mark",
      key: "work:walking-home",
      to: city,
      body: { to: "open" },
    }),
  );
  expect((await askHead("/@lin/walking-home")).status).toBe(200);
  const feedAfterReopen = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as typeof articlesFeed1;
  const walkReopened = feedAfterReopen.items.find((i) => i.title === "Walking Home After Rain");
  expect(walkReopened?.id).toBe(walkEntry1?.id);
  expect(walkReopened?.url).toBe(`${origin}/@lin/walking-home`);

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
  const cjkOnLinAfterCoauthor = await (await askHead("/@lin/shan-zhong-lai-xin")).text();
  expect(cjkOnLinAfterCoauthor).toContain(`<link rel="canonical" href="${origin}/archive/b/${cjkUpdatedSlug}">`);
  expect(await askLinSitemap()).not.toContain("/@lin/shan-zhong-lai-xin");

  await granted(["arc/mark"], (s) =>
    s.write({
      type: "arc/mark",
      key: "work:cjk-first",
      to: city,
      body: { to: "drop" },
    }),
  );
  expect((await askHead(`/archive/b/${cjkUpdatedSlug}`)).status).toBe(404);
  expect((await askHead("/@lin/shan-zhong-lai-xin")).status).toBe(404);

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

  const firstWarmFeedRes = await askHead("/@lin/feed.xml?scope=articles");
  const feedEtag = firstWarmFeedRes.headers.get("etag") ?? "";
  expect(feedEtag).not.toBe("");
  await askLinSitemap();
  await askSitemapPages();
  openedBlobs = 0;
  const notModRes = await askHead("/@lin/feed.xml?scope=articles", { "if-none-match": feedEtag });
  expect(notModRes.status).toBe(304);
  const warmFeedXml1 = await (await askHead("/@lin/feed.xml?scope=articles")).text();
  const warmFeedXml2 = await (await askHead("/@lin/feed.xml?scope=articles")).text();
  await askLinSitemap();
  expect(openedBlobs).toBe(0);
  const entryIds = [...warmFeedXml2.matchAll(/<item\b[\s\S]*?<guid[^>]*>([^<]+)<\/guid>/g)].map((m) => m[1]);
  expect(entryIds).toHaveLength(50);
  expect(new Set(entryIds).size).toBe(50);
  expect(warmFeedXml1).toBe(warmFeedXml2);
  spy.mockRestore();

  await granted(["site/index"], (s) => s.write({ type: "site/index", key: "site", to: city, body: { kind: "static", off: true } }));
  expect((await askHead("/@lin/feed.xml?scope=articles")).status).toBe(404);
  expect((await askHead("/@lin/feed.json")).status).toBe(404);
  expect((await askHead("/@lin/llms.txt")).status).toBe(404);
  expect((await askHead("/@lin/walking-home")).status).toBe(404);
  const archiveFallbackWhenClosed = await (await askHead(`/archive/b/${walkUpdatedSlug}`)).text();
  expect(archiveFallbackWhenClosed).toContain(`<link rel="canonical" href="${origin}/archive/b/${walkUpdatedSlug}">`);
  expect(await (await fetch(`${origin}/.well-known/pol-head/sitemap-archive.xml`)).text()).toContain(
    `<loc>${origin}/archive/b/${walkUpdatedSlug}</loc>`,
  );
  expect(await askSitemapIndex()).not.toContain("/@lin/sitemap.xml");
  expect(await (await fetch(`${origin}/.well-known/pol-head/sitemap-gardens.xml`)).text()).not.toContain(`<loc>${origin}/@lin</loc>`);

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
  expect((await askHead("/@lin-valley/walking-home")).status).toBe(200);
  const renamedArchiveHtml = await (await askHead(`/archive/b/${walkUpdatedSlug}`)).text();
  expect(renamedArchiveHtml).toContain(`<link rel="canonical" href="${origin}/@lin-valley/walking-home">`);

  await signIn(nextHolder, false);
  await take("lin");
  await granted([...NAME, "site/index"], async (s) => {
    await s.write({ type: "site/card", key: "card", to: city, body: { name: "New Lin", bio: "Unrelated person." } });
    await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
  });
  const reassignedFeed = (await (await askHead("/@lin/feed.json?scope=articles")).json()) as { items: unknown[] };
  expect(reassignedFeed.items).toEqual([]);
  expect((await askHead("/@lin/walking-home")).status).toBe(404);

  await signIn(lin, false);
  await granted([GARDEN_REVOKE_TYPE], (s) =>
    s.write({ type: GARDEN_REVOKE_TYPE, key: guestAuthor.did, to: city, body: { reason: "revoked guest" } }),
  );
  expect((await askHead("/@guestpen/feed.xml?scope=articles")).status).toBe(404);
  expect((await askHead("/@guestpen")).status).toBe(404);
});

test("open reserved-visa /@<handle>#<secret> static page forwards top-level invite hash into app-passport claim route and drops allow-top-navigation once claimed", async () => {
  await start();
  const { runInNewContext } = await import("node:vm");
  const { invitationLink, readInvitation } = await import("../../app-passport/src/invite.ts");

  const issuer = await person();
  await signIn(issuer);
  await appoint(issuer.did);

  const secret = new Uint8Array(32).fill(21);
  await granted([INVITE_TYPE], (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("invitee"),
      to: city,
      body: { hash: sha256(secret), seat: seatLock(secret), until: Date.now() + 9e6 },
    }),
  );

  const openRes = await fetch(`${origin}/.well-known/pol-garden/site/invitee`);
  expect(openRes.status).toBe(200);
  const openCsp = openRes.headers.get("content-security-policy") ?? "";
  expect(openCsp).toContain("sandbox allow-scripts");
  expect(openCsp).toContain("allow-top-navigation");
  const openHtml = await openRes.text();
  const scriptBody = /<script>([\s\S]*?)<\/script>/.exec(openHtml)?.[1] ?? "";
  expect(scriptBody).toContain("/passport/claim/@invitee");

  const fullInviteHref = invitationLink(origin, { city, cid: "", secret: toHex(secret), handle: "invitee" });
  const hashPart = `#${fullInviteHref.split("#")[1] ?? ""}`;
  let replacedTo = "";
  const topWin: Record<string, unknown> = {};
  topWin.window = topWin;
  topWin.top = topWin;
  topWin.decodeURIComponent = decodeURIComponent;
  topWin.location = {
    hash: hashPart,
    replace(target: string) {
      replacedTo = target;
    },
  };
  runInNewContext(scriptBody, topWin);
  expect(replacedTo).toBe(`/passport/claim/@invitee${hashPart}`);

  const parsedInvite = readInvitation(`${origin}${replacedTo}`, city);
  expect(parsedInvite).toEqual({ city, cid: "", secret: toHex(secret), handle: "invitee" });

  let anchorReplaced = "";
  const anchorWin: Record<string, unknown> = {};
  anchorWin.window = anchorWin;
  anchorWin.top = anchorWin;
  anchorWin.decodeURIComponent = decodeURIComponent;
  anchorWin.location = {
    hash: "#writing",
    replace(target: string) {
      anchorReplaced = target;
    },
  };
  runInNewContext(scriptBody, anchorWin);
  expect(anchorReplaced).toBe("");

  const inviteHolders = host.ctx.get("records")?.storage.holders({ type: INVITE_TYPE, to: city }) ?? [];
  let seatCid = "";
  for (const st of inviteHolders) {
    for (const r of st.atPath(INVITE_TYPE, seatInviteKey("invitee"))) {
      seatCid = r.cid.toString();
    }
  }
  expect(seatCid).not.toBe("");

  const claimant = await person();
  await signIn(claimant, false);
  await granted([SEAT_CLAIM_TYPE], (s) => s.write({ type: SEAT_CLAIM_TYPE, key: seatCid, to: city, body: { code: claimCode(secret) } }));
  await granted(["site/card"], (s) =>
    s.write({ type: "site/card", key: "card", to: city, body: { name: "Invitee Resident", bio: "Claimed." } }),
  );

  const claimedRes = await fetch(`${origin}/.well-known/pol-garden/site/invitee`);
  expect(claimedRes.status).toBe(200);
  expect(claimedRes.headers.get("content-security-policy") ?? "").toContain("allow-top-navigation-by-user-activation");
  expect(claimedRes.headers.get("content-security-policy") ?? "").not.toMatch(/allow-top-navigation(?!-by-user-activation)/);
  expect(await claimedRes.text()).not.toContain("/passport/claim/@invitee");
});

test("site/work taxonomy, #internal tags, site/curation + arc/order Set Series pages, and < 25 ms incremental host rebuild on 101st post", {
  timeout: 30_000,
}, async () => {
  await start();
  const { SITE_WORK_TYPE } = await import("@pol/app-kit/kinds");
  const lin = await person();
  await signIn(lin);
  await appoint(lin.did);
  await take("lin");

  const storage = host.ctx.get("records")?.storage as HostOptions["storage"];
  const blobOpts: HostOptions = {
    storage,
    keys: host.ctx.get("did")?.resolver as HostOptions["keys"],
    maxBlobTotalBytes: Number.MAX_SAFE_INTEGER,
  };
  const pending: Uint8Array[] = [];
  const flush = async () => {
    for (const bytes of pending.splice(0)) {
      const cid = blobCid(bytes);
      await vi.waitFor(async () => expect(await putBlob(blobOpts, cid, new Blob([bytes.slice()]).stream(), bytes.length)).toBe("stored"));
    }
  };
  const makeMs = (title: string, lead: string, body: string) => {
    const bytes = utf8(
      JSON.stringify({
        lang: "en",
        title,
        lead,
        sections: [{ slide: 0, t: 0, title: "Part", paragraphs: [{ t: 0, text: body }] }],
      }),
    );
    pending.push(bytes);
    return { cid: blobCid(bytes), size: bytes.length };
  };

  await granted(
    [...NAME, "site/index", "arc/channel", "arc/connect", "arc/order", "arc/article", SITE_WORK_TYPE, "site/curation"],
    async (s) => {
      await s.write({ type: "site/card", key: "card", to: city, body: { name: "Lin", bio: "Field researcher." } });
      await s.write({ type: "site/index", key: "site", to: city, body: { kind: "garden" } });
      await s.write({
        type: "arc/channel",
        key: "sleep-notes",
        to: city,
        body: { title: "Sleep Notes", about: "Chronobiology series.", owner: lin.did },
      });

      for (let i = 1; i <= 100; i++) {
        const ms = makeMs(`Field Study ${i}`, `Summary ${i}.`, `Body paragraph for study ${i}.`);
        await s.write({
          type: "arc/article",
          key: `study-${i}:en`,
          to: city,
          body: {
            kind: "article",
            work: `study-${i}`,
            title: `Field Study ${i}`,
            about: `Summary ${i}.`,
            lang: "en",
            file: ms.cid.toString(),
            size: ms.size,
            blob: { $type: "blob", ref: ms.cid, mime: "application/json", size: ms.size },
            creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
          },
        });
      }

      await s.write({
        type: SITE_WORK_TYPE,
        key: "study-1",
        to: city,
        body: {
          workRef: "work:study-1",
          slug: "first-sleep-essay",
          prevSlugs: ["legacy-sleep-1"],
          tags: ["Chronobiology", "#featured"],
        },
      });
      await s.write({
        type: "arc/connect",
        key: "c1",
        to: city,
        body: { chan: `${lin.did}~sleep-notes`, to: "work:study-1" },
      });
      await s.write({
        type: "arc/connect",
        key: "c2",
        to: city,
        body: { chan: `${lin.did}~sleep-notes`, to: "work:study-2" },
      });
      await s.write({
        type: "arc/order",
        key: `${lin.did}~sleep-notes`,
        to: city,
        body: { items: ["work:study-2", "work:study-1"] },
      });
      await s.write({
        type: "site/curation",
        key: "sleep-series",
        to: city,
        body: {
          title: "Sleep Architecture Series",
          slug: "sleep-series",
          note: "Two-part chronobiology sequence.",
          enabled: true,
          order: 1,
          channelRef: `${lin.did}~sleep-notes`,
          items: [],
        },
      });
    },
  );
  await flush();

  const warmHomeRes = await fetch(`${origin}/.well-known/pol-garden/site/lin`);
  expect(warmHomeRes.status).toBe(200);
  const warmHomeHtml = await warmHomeRes.text();
  expect(warmHomeHtml).toContain('data-section="featured"');
  expect(warmHomeHtml).toContain("tag-hash-featured");
  expect(warmHomeHtml).not.toContain("/@lin/tag/featured");

  expect((await fetch(`${origin}/.well-known/pol-garden/site/lin/tag/featured`)).status).toBe(404);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/lin/tag/chronobiology`)).status).toBe(200);

  const prevSlugRedir = await fetch(`${origin}/.well-known/pol-garden/site/lin/legacy-sleep-1`, { redirect: "manual" });
  expect(prevSlugRedir.status).toBe(301);
  expect(prevSlugRedir.headers.get("location")).toBe("/@lin/first-sleep-essay");
  expect(prevSlugRedir.headers.get("content-security-policy")).toBeNull();

  const legacyArticlesRedir = await fetch(`${origin}/.well-known/pol-garden/site/lin/articles/first-sleep-essay?lang=zh`, {
    redirect: "manual",
  });
  expect(legacyArticlesRedir.status).toBe(301);
  expect(legacyArticlesRedir.headers.get("location")).toBe("/@lin/first-sleep-essay?article=zh-Hans");
  expect(legacyArticlesRedir.headers.get("content-security-policy")).toBeNull();

  const post1Html = await (await fetch(`${origin}/.well-known/pol-garden/site/lin/first-sleep-essay`)).text();
  expect(post1Html).toContain("Sleep Architecture Series");
  expect(post1Html).toContain("/@lin/field-study-2");
  expect(post1Html).not.toContain('"keywords":"Article, Chronobiology, #featured"');
  expect(post1Html).not.toContain("#featured");

  const post1Md = await (await fetch(`${origin}/.well-known/pol-garden/site/lin/first-sleep-essay.md`)).text();
  expect(post1Md).toContain('  - "Chronobiology"');
  expect(post1Md).not.toContain("featured");

  const setHtml = await (await fetch(`${origin}/.well-known/pol-garden/site/lin/sleep-series`)).text();
  expect(setHtml).toContain('"@type":"Series"');
  const idxStudy2 = setHtml.indexOf("Field Study 2");
  const idxStudy1 = setHtml.indexOf("Field Study 1");
  expect(idxStudy2).toBeGreaterThan(-1);
  expect(idxStudy1).toBeGreaterThan(idxStudy2);

  const ms101 = makeMs("Field Study 101", "Incremental probe.", "Post 101 incremental body.");
  await granted(["arc/article"], (s) =>
    s.write({
      type: "arc/article",
      key: "study-101:en",
      to: city,
      body: {
        kind: "article",
        work: "study-101",
        title: "Field Study 101",
        about: "Incremental probe.",
        lang: "en",
        file: ms101.cid.toString(),
        size: ms101.size,
        blob: { $type: "blob", ref: ms101.cid, mime: "application/json", size: ms101.size },
        creator: [{ did: lin.did, name: "Lin", roleName: "Author" }],
      },
    }),
  );
  await flush();

  const t0 = performance.now();
  const incRes = await fetch(`${origin}/.well-known/pol-garden/site/lin/field-study-101`);
  const elapsedMs = performance.now() - t0;
  const compileMs = Number(incRes.headers.get("x-garden-compile-ms") ?? "999");
  console.info(`[garden-bench] 101st post incremental compileMs=${compileMs.toFixed(2)} ms, httpMs=${elapsedMs.toFixed(2)} ms`);
  expect(incRes.status).toBe(200);
  expect(await incRes.text()).toContain("Field Study 101");
  expect(compileMs).toBeLessThan(25);
  expect(elapsedMs).toBeLessThan(200);
});

test("two-tier /@<handle> profile gate, sola/account & ev/hosts invalidation, V0.2 site/card, Event JSON-LD organizer/performer, and city feed attribution", {
  timeout: 30_000,
}, async () => {
  await start(
    {},
    '<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Default</title></head><body><main id="app"></main></body></html>',
  );
  expect(
    await host.ctx.get("cities")?.put(CITY_CARD_TYPE, CITY_CARD_KEY, {
      name: "ZuChiangMai",
      tagline: "Pop-up city in Northern Thailand",
      about: "Community calendar, talks, and writings.",
    }),
  ).toBe("ok");

  const coord = await person();
  const solaHost = await person();
  const speakerNoCard = await person();
  const stubHolder = await person();
  const emptyHolder = await person();
  const cohostResident = await person();
  for (const p of [coord, solaHost, speakerNoCard, stubHolder, emptyHolder, cohostResident]) {
    await signIn(p);
  }
  await signIn(coord, false);
  await appoint(coord.did);

  await signIn(solaHost, false);
  await take("jasonryer");
  await signIn(speakerNoCard, false);
  await take("yajas");
  await signIn(stubHolder, false);
  await take("p251");
  await granted(["site/card"], (s) => s.write({ type: "site/card", key: "card", to: city, body: { name: "p251", bio: "", links: [] } }));
  await signIn(emptyHolder, false);
  await take("cobot03");
  await signIn(cohostResident, false);
  await take("emily26");

  await signIn(coord, false);
  const vegasSecret = new Uint8Array(32).fill(31);
  await granted(SEAT_TYPES, (s) =>
    s.write({
      type: INVITE_TYPE,
      key: seatInviteKey("vegas"),
      to: city,
      body: { hash: sha256(vegasSecret), seat: seatLock(vegasSecret), until: Date.now() + 9e6 },
    }),
  );

  const oldV02 = "a".repeat(64);
  await asCity([
    {
      type: "garden/name",
      key: toHex(sha256(utf8(`${oldV02}\ngarden/name\noldcard`))),
      body: { v02: { id: "c".repeat(64), at: 1, by: oldV02, key: "oldcard" } },
    },
    {
      type: "site/card",
      key: toHex(sha256(utf8(`${oldV02}\nsite/card\ncard`))),
      body: {
        name: "Legacy Bio Holder",
        bio: "Migrated V0.2 resident biography.",
        links: [],
        v02: { id: "d".repeat(64), at: 2, by: oldV02, key: "card" },
      },
    },
  ]);

  await granted(["sola/auto"], (s) => s.write({ type: "sola/auto", key: "zcm-group", to: city, body: { on: true, key: city } }));

  const now = Date.now();
  await asCity([
    {
      type: "ev/event",
      key: "sola-bio-talk",
      body: {
        title: "Longevity Biomarkers Workshop",
        start: now + 86_400_000,
        end: now + 90_000_000,
        tz: "UTC",
        place: "4Seas Hall",
        about: "Measuring biological age in the field.",
        scope: "public",
        src: { from: "sola", id: "sola-101", gid: "zcm-group", url: "https://app.sola.day/event/detail/101" },
        srcHosts: [
          { id: "sola-u-jason", name: "Jason Ryer", image: "", url: "" },
          { id: "sola-u-ext", name: "BioLabs Collective", image: "", url: "https://biolabs.example.org" },
        ],
        agenda: [{ at: 0, title: "Opening Keynote", who: "Yajas Verma", by: speakerNoCard.did }],
      },
    },
    {
      type: "ev/event",
      key: "sola-external-only",
      body: {
        title: "External Partner Meetup",
        start: now + 172_800_000,
        end: now + 176_400_000,
        tz: "UTC",
        place: "Garden Courtyard",
        about: "Hosted by an external visiting guest.",
        scope: "public",
        src: { from: "sola", id: "sola-102", gid: "zcm-group", url: "https://app.sola.day/event/detail/102" },
        srcHosts: [{ id: "sola-u-guest", name: "Sora Takahashi", image: "", url: "https://sora.example.org" }],
      },
    },
    {
      type: "ev/event",
      key: "official-townhall",
      body: {
        title: "ZuChiangMai Town Hall",
        start: now + 259_200_000,
        end: now + 262_800_000,
        tz: "UTC",
        place: "Main Pavilion",
        about: "Weekly city-wide town hall.",
        scope: "public",
        src: { from: "sola", id: "sola-103", gid: "zcm-group", url: "https://app.sola.day/event/detail/103" },
        srcHosts: [{ id: "sola-u-zcm", name: "ZuChiangMai", image: "", url: "" }],
      },
    },
    {
      type: "ev/event",
      key: "hostless-v02-takeover",
      body: {
        title: "Archived V0.2 Gathering",
        start: now - 86_400_000,
        end: now - 82_800_000,
        tz: "UTC",
        place: "Old Tea House",
        about: "Imported without any host attribution.",
        scope: "public",
      },
    },
  ]);
  await granted(["ev/review"], (s) => s.write({ type: "ev/review", key: `${city}~hostless-v02-takeover`, to: city, body: { ok: true } }));

  const fetchSite = (path: string) => fetch(`${origin}/.well-known/pol-garden/site/${path}`);
  const fetchHead = (uri: string, ua = "ClaudeBot/1.0") => followPublic(origin, uri, { "user-agent": ua });
  const parseLd = (html: string): Record<string, unknown> => {
    const raw = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "{}";
    return JSON.parse(raw) as Record<string, unknown>;
  };

  expect((await fetchSite("jasonryer")).status).toBe(404);
  expect((await fetchSite("cobot03")).status).toBe(404);
  expect((await fetchHead("/@cobot03")).status).toBe(404);

  const p251Res = await fetchSite("p251");
  expect(p251Res.status).toBe(200);
  expect(p251Res.headers.get("x-robots-tag")).toBe("noindex");
  const p251Html = await p251Res.text();
  expect(p251Html).toContain('<meta name="robots" content="noindex">');
  expect(await (await fetchSite("p251/sitemap.xml")).text()).not.toContain("<loc>");

  const vegasRes = await fetchSite("vegas");
  expect(vegasRes.status).toBe(200);
  expect(vegasRes.headers.get("x-robots-tag")).toBe("noindex");
  const vegasHtml = await vegasRes.text();
  expect(vegasHtml).toContain('<meta name="robots" content="noindex">');
  expect(vegasHtml).toContain("/passport/claim/@vegas");
  const vegasLd = parseLd(vegasHtml) as { "@graph": Record<string, unknown>[] };
  const vegasPerson = vegasLd["@graph"].find((n) => n["@type"] === "Person");
  expect(vegasPerson?.name).toBe("vegas");

  const yajasRes = await fetchSite("yajas");
  expect(yajasRes.status).toBe(200);
  expect(yajasRes.headers.get("x-robots-tag")).toBeNull();
  const yajasHtml = await yajasRes.text();
  expect(yajasHtml).not.toContain('<meta name="robots" content="noindex">');
  expect(yajasHtml).toContain("Longevity Biomarkers Workshop");
  const yajasLd = parseLd(yajasHtml) as { "@graph": Record<string, unknown>[] };
  const yajasPerson = yajasLd["@graph"].find((n) => n["@type"] === "Person");
  expect(yajasPerson?.name).toBe("Yajas Verma");

  const oldCardRes = await fetchSite("oldcard");
  expect(oldCardRes.status).toBe(200);
  expect(oldCardRes.headers.get("x-robots-tag")).toBeNull();
  expect(await oldCardRes.text()).toContain("Migrated V0.2 resident biography.");

  await granted(["sola/account"], (s) =>
    s.write({ type: "sola/account", key: "sola-u-jason", to: city, body: { from: "sola", who: solaHost.did, on: true } }),
  );

  const jasonRes = await fetchSite("jasonryer");
  expect(jasonRes.status).toBe(200);
  expect(jasonRes.headers.get("x-robots-tag")).toBeNull();
  const jasonHtml = await jasonRes.text();
  expect(jasonHtml).not.toContain('<meta name="robots" content="noindex">');
  expect(jasonHtml).toContain("Longevity Biomarkers Workshop");
  const jasonLd = parseLd(jasonHtml) as { "@graph": Record<string, unknown>[] };
  const jasonPerson = jasonLd["@graph"].find((n) => n["@type"] === "Person");
  expect(jasonPerson?.name).toBe("Jason Ryer");

  const jasonFeedJson = (await (await fetchSite("jasonryer/feed.json")).json()) as {
    items: Array<{ title: string; tags?: string[] }>;
  };
  expect(jasonFeedJson.items.some((i) => i.title === "Longevity Biomarkers Workshop" && i.tags?.includes("event"))).toBe(true);
  expect(await (await fetchSite("jasonryer/feed.xml")).text()).toContain("Longevity Biomarkers Workshop");

  expect((await fetchSite("emily26")).status).toBe(404);
  await granted(["ev/hosts"], (s) =>
    s.write({ type: "ev/hosts", key: `${city}~sola-external-only`, to: city, body: { hosts: [cohostResident.did] } }),
  );
  const emilyRes = await fetchSite("emily26");
  expect(emilyRes.status).toBe(200);
  expect(emilyRes.headers.get("x-robots-tag")).toBeNull();
  expect(await emilyRes.text()).toContain("External Partner Meetup");

  const sitemapIndex = await (await fetch(`${origin}/.well-known/pol-head/sitemap.xml`)).text();
  expect(sitemapIndex).toContain(`/sitemap-gardens.xml`);
  expect(sitemapIndex).not.toContain(`/@jasonryer/sitemap.xml`);
  const gardensSitemap = await (await fetch(`${origin}/.well-known/pol-head/sitemap-gardens.xml`)).text();
  expect(gardensSitemap).toContain(`/@jasonryer`);
  expect(gardensSitemap).toContain(`/@yajas`);
  expect(gardensSitemap).toContain(`/@emily26`);
  expect(gardensSitemap).toContain(`/@oldcard`);
  expect(gardensSitemap).not.toContain(`/@p251`);
  expect(gardensSitemap).not.toContain(`/@vegas`);
  expect(gardensSitemap).not.toContain(`/@cobot03`);

  const cityLlms = await (await fetchHead("/llms.txt")).text();
  expect(cityLlms).toContain(`/@jasonryer.md`);
  expect(cityLlms).toContain(`/@yajas.md`);
  expect(cityLlms).not.toContain(`/@p251.md`);
  expect(cityLlms).not.toContain(`/@vegas.md`);
  expect(cityLlms).not.toContain(`/@cobot03.md`);

  const solaBioHtml = await (await fetchHead(`/events/${encodeURIComponent(`${city}~sola-bio-talk`)}`)).text();
  expect(solaBioHtml).toContain(
    'Hosted by <a href="/@jasonryer">Jason Ryer</a>, <a href="https://biolabs.example.org">BioLabs Collective</a>',
  );
  expect(solaBioHtml).toContain('Speakers: <a href="/@yajas">Yajas Verma</a>');
  const solaBioLd = parseLd(solaBioHtml) as { "@graph": Record<string, unknown>[] };
  const solaBioEvent = solaBioLd["@graph"].find((n) => n["@type"] === "Event");
  expect(solaBioEvent).toMatchObject({
    "@type": "Event",
    isPartOf: { "@id": `${origin}/#website` },
    organizer: [
      { "@type": "Person", "@id": `${origin}/@jasonryer#person`, name: "Jason Ryer", url: `${origin}/@jasonryer` },
      { "@type": "Organization", name: "BioLabs Collective", url: "https://biolabs.example.org" },
    ],
    performer: [{ "@type": "Person", "@id": `${origin}/@yajas#person`, name: "Yajas Verma", url: `${origin}/@yajas` }],
  });

  const solaBioMd = await (await fetchHead(`/events/${encodeURIComponent(`${city}~sola-bio-talk`)}.md`)).text();
  expect(solaBioMd).toContain(`- **Hosted by**: [Jason Ryer](${origin}/@jasonryer.md), [BioLabs Collective](https://biolabs.example.org)`);
  expect(solaBioMd).toContain(`- **Speakers**: [Yajas Verma](${origin}/@yajas.md)`);

  await granted(["ev/hosts"], (s) =>
    s.write({ type: "ev/hosts", key: `${city}~sola-external-only`, to: city, body: { hosts: ["Sora Takahashi"] } }),
  );
  const extHtml = await (await fetchHead(`/events/${encodeURIComponent(`${city}~sola-external-only`)}`)).text();
  const extEvent = (parseLd(extHtml) as { "@graph": Record<string, unknown>[] })["@graph"].find((n) => n["@type"] === "Event");
  expect(extEvent?.organizer).toEqual({ "@type": "Person", name: "Sora Takahashi" });

  const officialHtml = await (await fetchHead(`/events/${encodeURIComponent(`${city}~official-townhall`)}`)).text();
  const officialEvent = (parseLd(officialHtml) as { "@graph": Record<string, unknown>[] })["@graph"].find((n) => n["@type"] === "Event");
  expect(officialEvent?.organizer).toEqual({
    "@type": "Organization",
    "@id": `${origin}/#organization`,
    name: "ZuChiangMai",
    url: `${origin}/`,
  });

  const hostlessHtml = await (await fetchHead(`/events/${encodeURIComponent(`${city}~hostless-v02-takeover`)}`)).text();
  const hostlessEvent = (parseLd(hostlessHtml) as { "@graph": Record<string, unknown>[] })["@graph"].find((n) => n["@type"] === "Event");
  expect(hostlessEvent).toBeDefined();
  expect(hostlessEvent).not.toHaveProperty("organizer");
  expect(hostlessEvent).not.toHaveProperty("performer");

  const cityFeedJson = (await (await fetchHead("/feed.json")).json()) as {
    authors?: unknown;
    items: Array<{ title: string; authors?: Array<{ name: string; url?: string }> }>;
  };
  expect(cityFeedJson.authors).toBeUndefined();
  const solaFeedItem = cityFeedJson.items.find((i) => i.title === "Longevity Biomarkers Workshop");
  expect(solaFeedItem?.authors).toEqual([
    { name: "Jason Ryer", url: `${origin}/@jasonryer` },
    { name: "BioLabs Collective", url: "https://biolabs.example.org" },
  ]);
  const officialFeedItem = cityFeedJson.items.find((i) => i.title === "ZuChiangMai Town Hall");
  expect(officialFeedItem?.authors).toEqual([{ name: "ZuChiangMai", url: `${origin}/` }]);
  const hostlessFeedItem = cityFeedJson.items.find((i) => i.title === "Archived V0.2 Gathering");
  expect(hostlessFeedItem).toBeDefined();
  expect(hostlessFeedItem?.authors).toBeUndefined();

  const cityFeedXml = await (await fetchHead("/feed.xml")).text();
  const feedHeaderBeforeFirstEntry = cityFeedXml.split("<entry")[0] ?? "";
  expect(feedHeaderBeforeFirstEntry).not.toContain("<author>");
});
