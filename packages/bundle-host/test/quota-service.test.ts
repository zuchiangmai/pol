import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { QUOTA_GRANT_TYPE, QUOTA_LOG_TYPE } from "@pol/contract/svc/quota";
import { profiles } from "@pol/profiles";
import {
  authorize,
  bodyCid,
  type Cid,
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

async function start(appoint: string[]): Promise<void> {
  dir = mkdtempSync(join(tmpdir(), "pol-quota-svc-"));
  const ports: [number, number] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;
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

async function send(
  who: Person,
  type: string,
  key: string,
  body: ValueMap | null,
  prev: Cid[],
): Promise<{ stat: string | undefined; cid: Cid }> {
  const header = await signRecord(
    { by: who.did, to: city, type, key, at: Date.now(), prev, body: body === null ? null : bodyCid(body) },
    who.signer,
  );
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: body === null ? {} : { [bodyCid(body).toString()]: body } }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  const cid = recordCid(header);
  return { stat: stat[cid.toString()], cid };
}

async function post(who: Person, type: string, body: ValueMap, prev: boolean): Promise<string | undefined> {
  const latest = prev ? chain().at(-1)?.cid : undefined;
  return (await send(who, type, `k${n++}`, body, latest ? [latest] : [])).stat;
}

async function call(who: Person, name: string, input: ValueMap): Promise<ValueMap> {
  const url = `${origin}/.well-known/zu-svc/quota/${name}?to=${encodeURIComponent(city)}`;
  return callService(origin, "quota", name, input, { to: city, authorization: await authorize(who.did, url, who.signer) });
}

async function listed(who: Person): Promise<string[]> {
  const url = `${origin}/.well-known/zu-svc?to=${encodeURIComponent(city)}`;
  const got = await listServices(origin, { to: city, authorization: await authorize(who.did, url, who.signer) });
  return Object.keys(got.svcs);
}

async function logged(): Promise<ValueMap[]> {
  const res = await fetch(`${origin}/.well-known/zu-recs?by=${encodeURIComponent(city)}&type=${QUOTA_LOG_TYPE}&all`);
  const { recs, blocks = {} } = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks?: Record<string, ValueMap> };
  return recs.flatMap((h) => (h.body === null ? [] : [blocks[h.body.toString()] as ValueMap]));
}

test("coordinators read and change every quota over zu-svc, each change city-signed into the log; grants only count from coordinators", async () => {
  const [ada, bob] = [await person(), await person()];
  await start([ada.did]);
  await Promise.all([ada.publish(), bob.publish()]);
  const state = () => host?.ctx.get("cities")?.state(city);
  expect(await post(ada, ROLE_TYPE, { who: ada.did, kind: "resident", ok: true }, true)).toBe("ok");
  await vi.waitFor(() => expect(hasRole(state() as NonNullable<ReturnType<typeof state>>, ada.did, "coordinator")).toBe(true));
  expect(await post(bob, ROLE_TYPE, { who: bob.did, kind: "resident", ok: true }, true)).toBe("ok");
  await vi.waitFor(() => expect(state()?.residents.has(bob.did)).toBe(true));

  const probe = host?.ctx.use({
    name: "probe",
    inject: ["quota"],
    apply(ctx) {
      ctx.quota.meter({ service: "probe", id: "calls", label: "Probe calls", unit: "calls", window: "day", perPerson: 3 }).take(bob.did, 3);
    },
  });
  await probe;

  expect(await listed(ada)).toContain("quota");
  expect(await listed(bob)).toContain("quota");
  await expect(call(bob, "ai-usage", {})).resolves.toMatchObject({ balance: { held: 0, pending: 0, spent: 0 } });
  await expect(call(bob, "ai-usage", { did: ada.did })).rejects.toMatchObject({ err: "bad", status: 400 });
  await expect(call(bob, "ai-budgets", { key: ada.did })).rejects.toMatchObject({ err: "deny", status: 403 });
  const budgets = await call(ada, "ai-budgets", { key: "coordinator" });
  const edit = {
    key: bob.did,
    month: Number(budgets.month),
    revision: Number(budgets.revision),
    clear: false,
    next: false,
    currency: "USD",
    amount: 900_000,
  };
  await expect(call(ada, "preview-ai-budget", edit)).resolves.toMatchObject({ changed: 2, paused: 1, cityAfter: 0, saved: false });
  await expect(call(ada, "set-ai-budget", edit)).resolves.toMatchObject({ changed: 2, paused: 1, cityAfter: 0, saved: true });
  await expect(call(ada, "set-ai-budget", edit)).resolves.toMatchObject({ conflict: true, saved: false });
  await expect(call(bob, "ai-usage", {})).resolves.toMatchObject({ balance: { limit: 900_000, source: "personal" } });
  await expect(call(bob, "overview", {})).rejects.toMatchObject({ err: "deny", status: 403 });
  await expect(call(bob, "reset", { did: bob.did })).rejects.toMatchObject({ err: "deny", status: 403 });

  const overview = (await call(ada, "overview", {})) as { meters: { key: string; full: number; cityUsed: number }[] };
  expect(overview.meters.find((m) => m.key === "probe.calls")).toMatchObject({ full: 1, cityUsed: 3 });
  expect(overview.meters.map((m) => m.key)).toContain("garden.records");

  const raised = (await call(ada, "set-limit", { meter: "probe.calls", perPerson: 5 })) as {
    meters: { key: string; perPerson: number; overridden: boolean }[];
  };
  expect(raised.meters.find((m) => m.key === "probe.calls")).toMatchObject({ perPerson: 5, overridden: true });
  await expect(call(ada, "set-limit", { meter: "probe.none", perPerson: 5 })).rejects.toMatchObject({ err: "none" });

  const cleared = (await call(ada, "reset", { did: bob.did })) as { meters: { key: string; used: number; full: boolean }[] };
  expect(cleared.meters.find((m) => m.key === "probe.calls")).toMatchObject({ used: 0, full: false });
  expect(await logged()).toEqual(
    expect.arrayContaining([
      { by: ada.did, act: "limit", meter: "probe.calls", perPerson: 5 },
      expect.objectContaining({ by: ada.did, act: "reset", to: bob.did }),
    ]),
  );

  const until = Date.now() + 3_600_000;
  const grant = { to: bob.did, service: "probe", meter: "calls", amount: 4, until };
  expect(await post(bob, QUOTA_GRANT_TYPE, grant, false)).not.toBe("ok");
  expect(await post(ada, QUOTA_GRANT_TYPE, grant, false)).toBe("ok");
  const held = (await call(ada, "person", { did: bob.did })) as {
    meters: { key: string; limit: number; granted: number }[];
    grants: { by: string; amount: number }[];
  };
  expect(held.meters.find((m) => m.key === "probe.calls")).toMatchObject({ limit: 9, granted: 4 });
  expect(held.grants).toEqual([expect.objectContaining({ by: ada.did, amount: 4 })]);

  await probe?.dispose();
  const gone = (await call(ada, "overview", {})) as { meters: { key: string }[] };
  expect(gone.meters.map((m) => m.key)).not.toContain("probe.calls");
});

test("a grant counts until it ends if its signer was a coordinator when signing, even after stepping down; removing it takes it off at once", async () => {
  const [ada, cat, bob] = [await person(), await person(), await person()];
  await start([ada.did, cat.did]);
  await Promise.all([ada.publish(), cat.publish(), bob.publish()]);
  const state = () => host?.ctx.get("cities")?.state(city);
  const coordinator = (p: Person) => hasRole(state() as NonNullable<ReturnType<typeof state>>, p.did, "coordinator");
  for (const p of [ada, cat]) {
    expect(await post(p, ROLE_TYPE, { who: p.did, kind: "resident", ok: true }, true)).toBe("ok");
    await vi.waitFor(() => expect(coordinator(p)).toBe(true));
  }
  expect(await post(bob, ROLE_TYPE, { who: bob.did, kind: "resident", ok: true }, true)).toBe("ok");
  await vi.waitFor(() => expect(state()?.residents.has(bob.did)).toBe(true));
  const probe = host?.ctx.use({
    name: "probe",
    inject: ["quota"],
    apply(ctx) {
      ctx.quota.meter({ service: "probe", id: "calls", label: "Probe calls", unit: "calls", window: "day", perPerson: 3 });
    },
  });
  await probe;
  const limit = async (): Promise<number | undefined> =>
    ((await call(cat, "person", { did: bob.did })) as { meters: { key: string; limit: number }[] }).meters.find(
      (m) => m.key === "probe.calls",
    )?.limit;
  const inEffect = async (): Promise<unknown> => ((await call(cat, "overview", {})) as { grants: unknown }).grants;

  const until = Date.now() + 3_600_000;
  const given = await send(ada, QUOTA_GRANT_TYPE, "g1", { to: bob.did, service: "probe", meter: "calls", amount: 4, until }, []);
  expect(given.stat).toBe("ok");
  expect(await limit()).toBe(7);
  expect(await inEffect()).toBe(1);

  expect(await post(ada, ROLE_TYPE, { who: ada.did, kind: "coordinator", ok: false }, true)).toBe("ok");
  await vi.waitFor(() => expect(coordinator(ada)).toBe(false));
  expect(await limit()).toBe(7);
  expect((await send(ada, QUOTA_GRANT_TYPE, "g2", { to: bob.did, service: "probe", meter: "calls", amount: 2, until }, [])).stat).not.toBe(
    "ok",
  );
  expect(await limit()).toBe(7);

  expect((await send(ada, QUOTA_GRANT_TYPE, "g1", null, [given.cid])).stat).toBe("ok");
  expect(await limit()).toBe(3);
  expect(await inEffect()).toBe(0);
  await probe?.dispose();
});
