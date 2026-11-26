// The social platforms' application credentials (zumind 0179) through the loader: the `social` row of the dev
// profile turned on over a temporary records root, with no social environment variables. A coordinator sets X's
// client id and secret through the service table over HTTP; the `x` service turns to OAuth at once, its browser
// callback exchanges the code with the city's credentials, the city logs the change, and the row turned off and on
// again still has them. A resident is refused. X itself is a stand-in behind a fake fetch.

import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import {
  authorize,
  bodyCid,
  callService,
  createGenesis,
  decode,
  encode,
  type Header,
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

/** The city's pol/keys records as the host holds them. */
async function keyLog(): Promise<{ key: string; body: ValueMap | undefined }[]> {
  const res = await fetch(`${origin}/.well-known/zu-recs?by=${encodeURIComponent(city)}&type=pol/keys&all`);
  const { recs, blocks = {} } = decode(new Uint8Array(await res.arrayBuffer())) as { recs: Header[]; blocks?: Record<string, ValueMap> };
  return recs.map((h) => ({ key: h.key, body: h.body === null ? undefined : blocks[h.body.toString()] }));
}

test("a coordinator's X credentials, kept by the loaded social row: OAuth at once, the callback uses them, logged, and kept across a reload", async () => {
  for (const k of ENV) delete process.env[k];
  dir = mkdtempSync(join(tmpdir(), "pol-social-keys-"));
  ports = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${ports[0]}`;
  directory = `http://127.0.0.1:${ports[1]}`;

  // X behind a stand-in; every other request (this host, its directory) goes out as it would.
  const real = globalThis.fetch;
  const tokenAsks: { authorization: string; form: URLSearchParams }[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://api.x.com/2/oauth2/token") {
      tokenAsks.push({
        authorization: new Headers(init?.headers).get("authorization") ?? "",
        form: new URLSearchParams(String(init?.body)),
      });
      return new Response(JSON.stringify({ access_token: "user-token", refresh_token: "user-refresh", expires_in: 7200 }));
    }
    if (url.startsWith("https://api.x.com/2/users/me")) {
      return new Response(JSON.stringify({ data: { id: "42", username: "ada_x", name: "Ada" } }));
    }
    if (url.startsWith("https://")) throw new TypeError(`no network to ${url} in this test`);
    return real(input, init);
  });

  const [ada, bob] = [await person(), await person()];
  await start([ada.did]);
  await Promise.all([ada.publish(), bob.publish()]);
  const state = () => host?.ctx.get("cities")?.state(city);
  await join_(ada);
  // The city admits Ada and makes her coordinator after her join; Bob joins after that, on the chain as it is then.
  await vi.waitFor(() => expect(hasRole(state() as NonNullable<ReturnType<typeof state>>, ada.did, "coordinator")).toBe(true));
  await join_(bob);
  await vi.waitFor(() => expect(state()?.residents.has(bob.did)).toBe(true));

  // No environment, nothing set: residents are offered no OAuth.
  expect(await call(bob, "x", "state", {})).toMatchObject({ authKind: "password" });

  // A resident who is no coordinator is refused through the service table, for setting and for reading.
  await expect(call(bob, "x", "key", { name: "clientId", key: "bob-id" })).rejects.toMatchObject({ err: "deny", status: 403 });
  await expect(call(bob, "x", "keys", {})).rejects.toMatchObject({ err: "deny", status: 403 });

  await call(ada, "x", "key", { name: "clientId", key: "city-client-id" });
  const set = await call(ada, "x", "key", { name: "clientSecret", key: "city-client-secret" });
  expect(set).toEqual({
    keys: [
      { name: "clientId", key: "unknown", from: "city" },
      { name: "clientSecret", key: "unknown", from: "city" },
    ],
  });
  expect(JSON.stringify(set)).not.toContain("city-client");

  // The same loaded plugin: OAuth now, with the city's client id.
  expect(await call(bob, "x", "state", {})).toMatchObject({ authKind: "oauth" });
  const auth = await call(bob, "x", "auth", {});
  const authorizeUrl = new URL(String(auth.url));
  expect(authorizeUrl.origin + authorizeUrl.pathname).toBe("https://x.com/i/oauth2/authorize");
  expect(authorizeUrl.searchParams.get("client_id")).toBe("city-client-id");
  expect(String(auth.url)).not.toContain("city-client-secret");

  // The browser comes back from X: the host exchanges the code with the city's client id and secret.
  const back = await fetch(`${origin}/.well-known/pol-social/callback/x?code=the-code&state=${encodeURIComponent(String(auth.state))}`, {
    redirect: "manual",
  });
  expect(back.status).toBe(302);
  expect(back.headers.get("location")).toBe(`${origin}/settings/hall/services?connected=x`);
  expect(tokenAsks).toHaveLength(1);
  expect(tokenAsks[0]?.authorization).toBe(`Basic ${Buffer.from("city-client-id:city-client-secret").toString("base64")}`);
  expect(tokenAsks[0]?.form.get("client_id")).toBe("city-client-id");
  expect(tokenAsks[0]?.form.get("code")).toBe("the-code");
  expect(await call(bob, "x", "state", {})).toMatchObject({ on: true, account: { handle: "ada_x" } });

  // The city logs who changed X's credentials, never the credentials.
  await vi.waitFor(async () => expect((await keyLog()).filter((r) => r.key === "x").length).toBeGreaterThan(0));
  const logged = (await keyLog()).filter((r) => r.key === "x");
  expect(logged.at(-1)?.body).toEqual({ by: ada.did, on: true });
  expect(JSON.stringify(logged)).not.toContain("city-client");

  // The row turned off and on again: a new plugin over the same records root still has them.
  await host?.loader.update("social", { disabled: true });
  expect(host?.ctx.get("svc")?.services.get(city, "x")).toBeUndefined();
  await host?.loader.update("social", { disabled: false });
  expect(await call(ada, "x", "keys", {})).toEqual({
    keys: [
      { name: "clientId", key: "unknown", from: "city" },
      { name: "clientSecret", key: "unknown", from: "city" },
    ],
  });
  expect(await call(bob, "x", "state", {})).toMatchObject({ authKind: "oauth" });
  const again = await call(bob, "x", "auth", {});
  expect(new URL(String(again.url)).searchParams.get("client_id")).toBe("city-client-id");
});
