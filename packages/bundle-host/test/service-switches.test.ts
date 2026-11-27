// The city's services switched by its coordinators (zumind 0182) through the loader: the dev profile with `social`
// and `link` offered (social off by default, link on) over a temporary records root. A coordinator turns social on
// over HTTP and `x` answers at once, without a restart; a resident is refused; the city signs the choice; turning
// it off takes the service away; a restart over the same data keeps the choice; a row the operator did not offer is
// not switched; a post that came due while social was off is marked failed when it comes back, not sent late. And an
// offer naming a row the host does not have fails the row as it loads.

import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, audit, boot, type Patch } from "@pol/boot";
import { profiles } from "@pol/cli";
import { fileQueueStore, MISSED_WHILE_OFF } from "@pol/svc-social";
import {
  authorize,
  bodyCid,
  callService,
  createGenesis,
  decode,
  encode,
  type Header,
  hasRole,
  listServices,
  ROLE_TYPE,
  randomRotationSecret,
  randomSecretKey,
  recordCid,
  rotationKey,
  secretKeySigner,
  signRecord,
  submitOperation,
  type ValueMap,
} from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";

let dir: string;
let host: App | undefined;
let origin: string;
let directory: string;
let ports: [number, number];
let city: string;
let n = 0;

type Person = { did: string; signer: ReturnType<typeof secretKeySigner>; publish: () => Promise<void> };

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function person(): Promise<Person> {
  const signer = secretKeySigner(randomSecretKey());
  const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
  return { did, signer, publish: () => submitOperation(directory, did, op) };
}

async function setUp(): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-switches-"));
  ports = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;
}

const OFFER: Patch = { op: "config", id: "switch", config: { offer: { social: false, link: true } } };

async function start(appoint: string[], extra: Patch[] = [OFFER]): Promise<void> {
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: ports[1], hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open", appoint } },
        { op: "disabled", id: "link", disabled: false },
        ...extra,
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
});

const chain = () => host?.ctx.get("cities")?.chain(city).chain ?? [];
const has = (service: string): boolean => host?.ctx.get("svc")?.services.get(city, service) !== undefined;

/** Joins the city: signs a city/role after the chain's latest and hands it to the host, as a device does. */
async function join_(who: Person): Promise<void> {
  const body: ValueMap = { who: who.did, kind: "resident", ok: true };
  const latest = chain().at(-1)?.cid;
  const header = await signRecord(
    { by: who.did, to: city, type: ROLE_TYPE, key: `k${n++}`, at: Date.now(), prev: latest ? [latest] : [], body: bodyCid(body) },
    who.signer,
  );
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: { [bodyCid(body).toString()]: body } }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  expect(stat[recordCid(header).toString()]).toBe("ok");
}

/** A call through the host's service table over HTTP, signed by `who` for exactly this URL. */
async function call(who: Person, service: string, name: string, input: ValueMap): Promise<ValueMap> {
  const url = `${origin}/.well-known/zu-svc/${service}/${name}?to=${encodeURIComponent(city)}`;
  return callService(origin, service, name, input, { to: city, authorization: await authorize(who.did, url, who.signer) });
}

/** The services zu-svc lists for `who`. */
async function listed(who: Person): Promise<string[]> {
  const url = `${origin}/.well-known/zu-svc?to=${encodeURIComponent(city)}`;
  const got = await listServices(origin, { to: city, authorization: await authorize(who.did, url, who.signer) });
  return Object.keys(got.svcs).sort();
}

/** The city's pol/svc records as the host holds them, with their signer. */
async function choices(): Promise<{ by: string; key: string; body: ValueMap | undefined }[]> {
  const res = await fetch(`${origin}/.well-known/zu-recs?by=${encodeURIComponent(city)}&type=pol/svc&all`);
  const { recs, blocks = {} } = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks?: Record<string, ValueMap> };
  return recs.map((h) => ({ by: h.by, key: h.key, body: h.body === null ? undefined : blocks[h.body.toString()] }));
}

test("a coordinator switches social on and off over HTTP: no restart, city-signed, kept across a restart; a resident is refused", async () => {
  await setUp();
  const [ada, bob] = [await person(), await person()];
  await start([ada.did]);
  await Promise.all([ada.publish(), bob.publish()]);
  const state = () => host?.ctx.get("cities")?.state(city);
  await join_(ada);
  await vi.waitFor(() => expect(hasRole(state() as NonNullable<ReturnType<typeof state>>, ada.did, "coordinator")).toBe(true));
  await join_(bob);
  await vi.waitFor(() => expect(state()?.residents.has(bob.did)).toBe(true));

  // Offered and off by default: the platforms are not there.
  expect(has("x")).toBe(false);
  await expect(call(bob, "x", "state", {})).rejects.toMatchObject({ err: "none" });
  // The switch is for coordinators: listed to them only, and refused to a resident in the call that acts.
  expect(await listed(ada)).toContain("switch");
  expect(await listed(bob)).not.toContain("switch");
  await expect(call(bob, "switch", "list", {})).rejects.toMatchObject({ err: "deny", status: 403 });
  await expect(call(bob, "switch", "set", { id: "social", on: true })).rejects.toMatchObject({ err: "deny", status: 403 });
  expect(has("x")).toBe(false);
  expect(await choices()).toEqual([]);
  expect(await call(ada, "switch", "list", {})).toEqual({
    rows: [
      { id: "social", on: false },
      { id: "link", on: true },
    ],
  });

  // On, with no restart: the same host answers for x at once.
  const on = await call(ada, "switch", "set", { id: "social", on: true });
  expect(on.rows).toEqual([expect.objectContaining({ id: "social", on: true, by: ada.did }), { id: "link", on: true }]);
  expect(has("x")).toBe(true);
  expect(await call(bob, "x", "state", {})).toMatchObject({ authKind: "password" });
  // The choice is a record the city signed, readable by anyone, and it carries no secret.
  const signed = await choices();
  expect(signed).toEqual([{ by: city, key: "social", body: { on: true, by: ada.did } }]);

  // A row the operator did not offer is not the city's to switch.
  await expect(call(ada, "switch", "set", { id: "geo", on: true })).rejects.toMatchObject({ err: "fixed", status: 400 });
  expect(has("geo")).toBe(false);

  // Off takes the service away, and keeps what it holds: a post that comes due meanwhile waits on disk.
  await call(ada, "switch", "set", { id: "social", on: false });
  expect(has("x")).toBe(false);
  await expect(call(bob, "x", "state", {})).rejects.toMatchObject({ err: "none" });
  const queue = fileQueueStore(dir, city);
  const now = Date.now();
  const job = { platform: "x", by: bob.did, posts: [{ text: "hello" }], preview: "hello", status: "queued", createdAt: now } as const;
  queue.upsert({ ...job, id: "missed", runAt: now - 10 * 60_000 });
  queue.upsert({ ...job, id: "later", runAt: now + 3_600_000 });

  // On again: the post that came due while it was off is marked failed with the reason, not sent late; the later one waits.
  await call(ada, "switch", "set", { id: "social", on: true });
  expect(has("x")).toBe(true);
  const { jobs } = (await call(bob, "x", "queue", {})) as { jobs: { id: string; status: string; error?: string }[] };
  expect(jobs.map((j) => [j.id, j.status, j.error])).toEqual([
    ["missed", "failed", MISSED_WHILE_OFF],
    ["later", "queued", undefined],
  ]);

  // A restart over the same data root: the layer still says off, the city's latest choice says on.
  await host?.dispose();
  await start([ada.did]);
  expect(has("x")).toBe(true);
  expect(await call(ada, "switch", "list", {})).toEqual({
    rows: [expect.objectContaining({ id: "social", on: true, by: ada.did }), { id: "link", on: true }],
  });
  // Off, and off again after another restart; the link row, never chosen, stays as offered.
  await call(ada, "switch", "set", { id: "social", on: false });
  await host?.dispose();
  await start([ada.did]);
  expect(has("x")).toBe(false);
  expect(has("link")).toBe(true);
  expect(await call(ada, "switch", "list", {})).toEqual({
    rows: [expect.objectContaining({ id: "social", on: false, by: ada.did }), { id: "link", on: true }],
  });
  // Every choice stays in the city's records, each signed by the city.
  expect((await choices()).every((r) => r.by === city && r.key === "social")).toBe(true);
});

test("an offer naming a row the host does not have fails the switch row as it loads", async () => {
  await setUp();
  await start([], [{ op: "config", id: "switch", config: { offer: { social: true, telegraph: true } } }]);
  const failures = await audit(host?.loader as App["loader"], []);
  expect(failures).toEqual([expect.objectContaining({ id: "switch", reason: expect.stringContaining("telegraph, which is no row") })]);
  // Nothing was switched: social stays as the layer has it.
  expect(has("x")).toBe(false);
});

test("an offer of a row the host stands on fails the switch row as it loads", async () => {
  await setUp();
  await start([], [{ op: "config", id: "switch", config: { offer: { records: false } } }]);
  const failures = await audit(host?.loader as App["loader"], []);
  expect(failures).toEqual([expect.objectContaining({ id: "switch", reason: expect.stringContaining("a row the host stands on") })]);
  expect(host?.ctx.get("records")).toBeDefined();
});

test("shot offered with no browser on the machine: turning it on answers unready at once, leaves it off and signs nothing", async () => {
  await setUp();
  const ada = await person();
  const browser = join(dir, "no-such-browser");
  const offer: Patch[] = [
    { op: "config", id: "switch", config: { offer: { shot: false } } },
    { op: "config", id: "shot", config: { browser } },
  ];
  await start([ada.did], offer);
  await ada.publish();
  const state = () => host?.ctx.get("cities")?.state(city);
  await join_(ada);
  await vi.waitFor(() => expect(hasRole(state() as NonNullable<ReturnType<typeof state>>, ada.did, "coordinator")).toBe(true));
  expect(await call(ada, "switch", "list", {})).toEqual({ rows: [{ id: "shot", on: false }] });

  const t0 = Date.now();
  await expect(call(ada, "switch", "set", { id: "shot", on: true })).rejects.toMatchObject({
    err: "unready",
    status: 400,
    message: expect.stringContaining(`the browser ${browser} is missing or not executable`),
  });
  expect(Date.now() - t0).toBeLessThan(5_000);
  // Not half on: the row is off in the tree, no service, nothing failing, and no choice the machine cannot follow.
  expect(host?.loader.resolve("shot").options.disabled).toBe(true);
  expect(has("shot")).toBe(false);
  expect(await audit(host?.loader as App["loader"], [])).toEqual([]);
  expect(await call(ada, "switch", "list", {})).toEqual({ rows: [{ id: "shot", on: false }] });
  expect(await choices()).toEqual([]);

  // The operator installs a browser at that path (here a stand-in that prints about:blank as the start check asks):
  // the same call turns it on, and the city signs the choice.
  writeFileSync(browser, '#!/bin/sh\necho "<html><head></head><body></body></html>"\n');
  chmodSync(browser, 0o755);
  const on = await call(ada, "switch", "set", { id: "shot", on: true });
  expect(on.rows).toEqual([expect.objectContaining({ id: "shot", on: true, by: ada.did })]);
  expect(has("shot")).toBe(true);
  expect((await choices()).map((c) => c.body)).toEqual([{ on: true, by: ada.did }]);

  // The browser goes again; a restart over the same data follows the signed choice, finds the row will not start,
  // and leaves it off rather than on and missing.
  rmSync(browser);
  await host?.dispose();
  await start([ada.did], offer);
  expect(host?.loader.resolve("shot").options.disabled).toBe(true);
  expect(has("shot")).toBe(false);
  expect(await audit(host?.loader as App["loader"], [])).toEqual([]);
  expect(await call(ada, "switch", "list", {})).toEqual({ rows: [expect.objectContaining({ id: "shot", on: false, by: ada.did })] });
});
