import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { grantKey, SOCIAL_GRANT_TYPE } from "@pol/contract/svc/social";
import { profiles } from "@pol/profiles";
import {
  authorize,
  bodyCid,
  type Cid,
  callService,
  createGenesis,
  decode,
  encode,
  hasRole,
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

const ENV = ["X_CLIENT_ID", "X_CLIENT_SECRET", "INS_APP_ID", "INS_APP_SECRET", "NEYNAR_API_KEY"] as const;
const saved = ENV.map((k) => [k, process.env[k]] as const);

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

async function start(appoint: string[]): Promise<void> {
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
        { op: "disabled", id: "social", disabled: false },
      ],
    },
  ]);
  city = host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  vi.unstubAllGlobals();
  for (const [k, v] of saved) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  rmSync(dir, { recursive: true, force: true });
});

const chain = () => host?.ctx.get("cities")?.chain(city).chain ?? [];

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

async function deliverGrant(signer: Person, key: string, body: ValueMap | null, prev: Cid[] = [], at = Date.now()): Promise<Cid> {
  const bCid = body ? bodyCid(body) : null;
  const header = await signRecord({ by: signer.did, to: city, type: SOCIAL_GRANT_TYPE, key, at, prev, body: bCid }, signer.signer);
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    headers: { "content-type": "application/cbor" },
    body: encode({ recs: [header], blocks: body && bCid ? { [bCid.toString()]: body } : {} }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  const cid = recordCid(header);
  expect(stat[cid.toString()]).toBe("ok");
  return cid;
}

async function call(who: Person, service: string, name: string, input: ValueMap): Promise<ValueMap> {
  const url = `${origin}/.well-known/zu-svc/${service}/${name}?to=${encodeURIComponent(city)}`;
  return callService(origin, service, name, input, { to: city, authorization: await authorize(who.did, url, who.signer) });
}

test("host enforces social/grant delegation end-to-end across HTTP, audits operator DID, and blocks after tombstone", async () => {
  for (const k of ENV) delete process.env[k];
  dir = mkdtempSync(join(tmpdir(), "pol-social-delegated-host-"));
  ports = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;

  const real = globalThis.fetch;
  const postedAuths: string[] = [];
  let tweetSeq = 0;
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.x.com/2/oauth2/token") {
      return new Response(JSON.stringify({ access_token: "longevity-token", refresh_token: "longevity-refresh", expires_in: 7200 }));
    }
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return new Response(JSON.stringify({ data: { id: "x-longevity", username: "longevity_org", name: "Longevity" } }));
    }
    if (url === "https://api.x.com/2/tweets") {
      postedAuths.push(new Headers(init?.headers).get("authorization") ?? "");
      tweetSeq += 1;
      return new Response(JSON.stringify({ data: { id: `tw-${tweetSeq}` } }));
    }
    if (url.startsWith("https://")) throw new TypeError(`no network to ${url} in this test`);
    return real(input, init);
  });

  const [ada, sael, mallory] = [await person(), await person(), await person()];
  await start([ada.did]);
  await Promise.all([ada.publish(), sael.publish(), mallory.publish()]);
  const state = () => host?.ctx.get("cities")?.state(city);
  await join_(ada);
  await vi.waitFor(() => expect(hasRole(state() as NonNullable<ReturnType<typeof state>>, ada.did, "coordinator")).toBe(true));
  await join_(sael);
  await vi.waitFor(() => expect(state()?.residents.has(sael.did)).toBe(true));
  await join_(mallory);
  await vi.waitFor(() => expect(state()?.residents.has(mallory.did)).toBe(true));

  await call(ada, "x", "key", { name: "clientId", key: "city-client-id" });
  await call(ada, "x", "key", { name: "clientSecret", key: "city-client-secret" });
  const auth = await call(ada, "x", "auth", {});
  await fetch(`${origin}/.well-known/pol-social/callback/x?code=ok&state=${encodeURIComponent(String(auth.state))}`, {
    redirect: "manual",
  });

  expect(await call(sael, "x", "state", {})).toMatchObject({ on: false, accounts: [] });
  await expect(
    call(sael, "x", "publish", { posts: [{ text: "ungranted" }], owner: "delegated", holder: ada.did, account: "x-longevity" }),
  ).rejects.toMatchObject({ err: "deny", status: 403 });

  const baseAt = Date.now();
  const gKey = grantKey("x", ada.did, "x-longevity");
  await deliverGrant(
    mallory,
    gKey,
    {
      platform: "x",
      holder: ada.did,
      account: "x-longevity",
      shared: true,
      members: [mallory.did],
      roles: [],
    },
    [],
    baseAt,
  );
  expect(await call(mallory, "x", "state", {})).toMatchObject({ accounts: [] });
  await expect(
    call(mallory, "x", "publish", { posts: [{ text: "spoof" }], owner: "delegated", holder: ada.did, account: "x-longevity" }),
  ).rejects.toMatchObject({ err: "deny", status: 403 });

  const grantCid = await deliverGrant(
    ada,
    gKey,
    {
      platform: "x",
      holder: ada.did,
      account: "x-longevity",
      handle: "longevity_org",
      shared: true,
      members: [sael.did],
      roles: [],
    },
    [],
    baseAt + 1,
  );

  expect(await call(sael, "x", "state", {})).toMatchObject({
    on: false,
    accounts: [{ id: "x-longevity", handle: "longevity_org", name: "Longevity", owner: "delegated", holder: ada.did, broken: false }],
  });

  const sent = await call(sael, "x", "publish", {
    posts: [{ text: "hello from longevity" }],
    owner: "delegated",
    holder: ada.did,
    account: "x-longevity",
  });
  expect(sent).toEqual({
    items: [{ id: "tw-1", url: "https://x.com/longevity_org/status/tw-1" }],
  });
  expect(postedAuths).toEqual(["Bearer longevity-token"]);

  await call(sael, "x", "schedule", {
    id: "sched-host-1",
    runAt: Date.now() + 120_000,
    posts: [{ text: "queued delegated" }],
    owner: "delegated",
    holder: ada.did,
    account: "x-longevity",
  });
  expect(await call(sael, "x", "queue", {})).toMatchObject({
    jobs: [{ id: "sched-host-1", owner: "delegated", holder: ada.did, account: "x-longevity", status: "queued" }],
  });

  const safeCity = city.replace(/[^A-Za-z0-9._-]/g, "_");
  const auditLines = readFileSync(join(dir, "social", safeCity, "audit.jsonl"), "utf8")
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Record<string, unknown>);
  expect(auditLines.map((e) => ({ action: e.action, by: e.by, holder: e.holder, account: e.account }))).toEqual([
    { action: "publish", by: sael.did, holder: ada.did, account: "x-longevity" },
    { action: "schedule", by: sael.did, holder: ada.did, account: "x-longevity" },
  ]);

  await deliverGrant(ada, gKey, null, [grantCid], baseAt + 2);
  expect(await call(sael, "x", "state", {})).toMatchObject({ accounts: [] });
  await expect(
    call(sael, "x", "publish", { posts: [{ text: "after revoke" }], owner: "delegated", holder: ada.did, account: "x-longevity" }),
  ).rejects.toMatchObject({ err: "deny", status: 403 });
});
