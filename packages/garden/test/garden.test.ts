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
