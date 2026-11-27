// garden end to end: a host from the dev profile operating an open city, and
// a device from the shipped profile. A resident or a visitor takes a name
// with a signed record and the host answers for it; the same name from
// someone else is refused where the record is kept; with no 花园 on the device the page at /@name says there is no
// garden; and a person over their quota has their next record refused.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot, type Layer } from "@pol/boot";
import { deviceModules } from "@pol/bundle-device/modules";
import { profiles } from "@pol/cli";
import { type RecordClient, readCity } from "@pol/device";
import { deliver, type HostOptions, putBlob } from "@pol/host";
import {
  bodyCid,
  Cid,
  createGenesis,
  fromHex,
  type Header,
  RAW,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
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

async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  await submitOperation(directory, did, op);
  return { did, signer };
}

/** Signs in as `who`; with `join`, they ask to join the open city and are admitted. */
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

async function start(garden: Record<string, number | string> = {}): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-garden-"));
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
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open" } },
        { op: "config", id: "garden", config: garden },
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
  await device.ctx.plugin(Dialog);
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
  // The same name from another resident is refused where the record is kept, and the name stays hers.
  const bob = await person();
  await signIn(bob);
  await expect(take("ada")).rejects.toMatchObject({ word: "deny" });
  expect(await garden?.find("ada")).toBe(ada.did);
  // A name that is not one, and a reserved one.
  await expect(take("A")).rejects.toThrow();
  await expect(take("admin")).rejects.toMatchObject({ word: "bad" });
  // He takes one, then another: the first is let go.
  await take("bob");
  await take("bobby");
  expect(await garden?.find("bob")).toBeUndefined();
  expect(await garden?.find("bobby")).toBe(bob.did);
  // Removing the record gives the name back.
  await granted(NAME, (s) => s.remove({ type: "garden/name", key: "bobby", to: city }));
  expect(await garden?.find("bobby")).toBeUndefined();

  // Someone who is not a resident takes a name too (zumind 0161), and keeps records within the smaller quota.
  const guest = await person();
  await signIn(guest, false);
  await take("guest");
  expect(await garden?.find("guest")).toBe(guest.did);
  await granted(NAME, (s) => s.write({ type: "site/page", key: "a", to: city, body: { title: "a", text: "b" } }));
  expect(await garden?.mine()).toMatchObject({ name: "guest", resident: false, quota: 10_000_000 });
});

test("a person over their quota has their next record refused, and can still remove", async () => {
  await start({ quota: 1, guestQuota: 1_000_000 });
  const ada = await person();
  // Admitted with room to spare as a guest; as a resident she is over the 1-byte quota at once.
  await signIn(ada);
  await expect(
    granted(NAME, (s) => s.write({ type: "site/page", key: "a", to: city, body: { title: "a", text: "b" } })),
  ).rejects.toMatchObject({
    word: "full",
  });
  expect((await device.ctx.get("garden")?.mine())?.quota).toBe(1);
  await granted([ROLE_TYPE, ...NAME], (s) => s.remove({ type: "site/page", key: "a", to: city }));
});

// ---- what the city keeps from V0.2 (packages/upgrade): a name held for its owner, and an uploaded site

/** Signs records as the city and keeps them on the host, as the upgrade does (packages/upgrade host.ts keepAsCity). */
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
  // A reading as the upgrade signs it (zumind 0165): of the record's own type, its v02 naming the author and the key.
  const entry = (type: string, key: string, body: ValueMap): { type: string; key: string; body: ValueMap } => ({
    type,
    key: toHex(sha256(utf8(`${old}\n${type}\n${key}`))),
    body: { ...body, v02: { id: "b".repeat(64), at: 1, by: old, key, from: ["b".repeat(64)] } },
  });
  // What is not read: a reading of the types readings had before. It holds a name for nobody, and the city's
  // readings, whose keys are no names, take none.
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
  // Streamed from the blob's file, with its length told beforehand.
  expect(res.headers.get("content-length")).toBe(String(html.length));
  expect(await res.text()).toContain("hello");
  expect((await fetch(`${origin}/.well-known/pol-garden/site/olden/nothing.css`)).status).toBe(404);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/nobody/`)).status).toBe(404);

  // Another resident cannot take it.
  const bob = await person();
  await signIn(bob);
  await expect(take("olden")).rejects.toMatchObject({ word: "deny" });

  // The city says who continues the old identity: the name leads there, and that person signs it before admission.
  const ada = await person();
  await asCity([{ type: "v02/link", key: old, body: { id: old, did: ada.did } }]);
  expect(await garden?.find("olden")).toBe(ada.did);
  expect(await garden?.of(ada.did)).toMatchObject({ name: "olden" });
  await signIn(ada, false);
  await take("olden");
  expect(await garden?.find("olden")).toBe(ada.did);
  // Their uploaded site is still served under the name: the city's copy stands until they sign their own.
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
  // Before the city keeps anything of theirs, the address is no one's.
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
  // An address with too few or too many digits, or one of somebody else, leads nowhere.
  expect(await garden?.find(short.slice(0, 15))).toBeUndefined();
  expect(await garden?.find("fedcba9876543210")).toBeUndefined();
  const res = await fetch(`${origin}/.well-known/pol-garden/site/${short}/`);
  expect(res.status).toBe(200);
  expect(res.headers.get("content-security-policy")).toMatch(/^sandbox allow-scripts/);
  expect(await res.text()).toContain("from V0.2");

  // Nobody else can take the address as a name.
  const bob = await person();
  await signIn(bob);
  await expect(take(short)).rejects.toMatchObject({ word: "deny" });

  // Once the city says who continues them, the address leads there, and their site goes with it.
  const ada = await person();
  await asCity([{ type: "v02/link", key: old, body: { id: old, did: ada.did } }]);
  expect(await garden?.find(short)).toBe(ada.did);
  expect((await fetch(`${origin}/.well-known/pol-garden/site/${short}/index.html`)).status).toBe(200);
});
