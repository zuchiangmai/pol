// The city index against a real development directory over HTTP and a few
// sites: a city whose site confirms its DID is found by its name, its handle
// and its site; a DID with no city service, a site that says another DID, a
// city its coordinators took off the list and a site that never answers are
// not. With the directory gone the index answers from what it read; a city
// whose site stops answering stays listed for keepMs, then is not.

import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { MemoryDirectory } from "@pol/devdir";
import { listen } from "@pol/host";
import {
  createGenesis,
  type PlcOperation,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  secretKeySigner,
  submitOperation,
  updateOperation,
} from "@pol/zu";
import { afterEach, beforeEach, expect, test } from "vitest";
import { CityIndex, siteOrigin } from "../src/index.ts";

const url = (s: Server): string => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;

let servers: Server[] = [];
let directory: string;
let dirServer: Server;
let clock = 1_000_000;

async function serve(handler: (req: Request) => Promise<Response> | Response): Promise<string> {
  const server = await listen(async (req) => handler(req), 0);
  servers.push(server);
  return url(server);
}

const close = (server: Server): Promise<void> =>
  new Promise((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  });

/** A site whose host says this of its city at pol-city. */
function site(card: () => Record<string, unknown>): Promise<string> {
  return serve((req) =>
    new URL(req.url).pathname === "/.well-known/pol-city" ? Response.json(card()) : new Response("not found", { status: 404 }),
  );
}

/** Makes a did:zu on the directory, with these services and handles; returns it with what updates it. */
async function identity(services: PlcOperation["services"], handles: string[] = []) {
  const rotation = rotationKey("p256", randomRotationSecret("p256"));
  const { did, op } = await createGenesis({ rotation, zuKeys: [secretKeySigner(randomSecretKey()).pub], services, handles });
  await submitOperation(directory, did, op);
  return { did, op, rotation };
}

const index = (via?: Record<string, string>): CityIndex =>
  new CityIndex({
    directory,
    recheckMs: 3_600_000,
    retryMs: 60_000,
    keepMs: 3 * 86_400_000,
    timeoutMs: 2_000,
    parallel: 4,
    now: () => clock,
    ...(via ? { via } : {}),
  });

beforeEach(async () => {
  servers = [];
  clock = 1_000_000;
  dirServer = await listen(new MemoryDirectory().handler, 0);
  directory = url(dirServer);
});

afterEach(async () => {
  await Promise.all([...servers, dirServer].filter((s) => s.listening).map(close));
});

test("a city whose site confirms its DID is found by name, handle and site; the others are not", async () => {
  let did = "";
  const good = await site(() => ({ did, name: "清迈", about: "Zuzalu 在清迈的城", listed: true }));
  did = (await identity({ pol: { type: "city", endpoint: good } }, ["chiangmai.zuzalu.example"])).did;
  // A person: no city service.
  await identity({});
  // A site that runs another city.
  const liar = await site(() => ({ did, name: "冒名" }));
  await identity({ pol: { type: "city", endpoint: liar } });
  // A city its coordinators took off the list.
  let hiddenDid = "";
  const hidden = await site(() => ({ did: hiddenDid, name: "不公开的城", listed: false }));
  hiddenDid = (await identity({ pol: { type: "city", endpoint: hidden } })).did;
  // A site nobody answers at.
  await identity({ pol: { type: "city", endpoint: "http://127.0.0.1:9" } });
  // Not an address a city may have.
  await identity({ pol: { type: "city", endpoint: "ftp://example.com" } });

  const cities = index();
  expect(await cities.readDirectory()).toBe(6);
  await cities.checkSites();
  const found = { did, name: "清迈", about: "Zuzalu 在清迈的城", origin: good, handle: "chiangmai.zuzalu.example" };
  expect(cities.search("")).toEqual([found]);
  expect(cities.search("清迈")).toEqual([found]);
  expect(cities.search("ＣＨＩＡＮＧＭＡＩ")).toEqual([found]);
  expect(cities.search(new URL(good).host)).toEqual([found]);
  expect(cities.search("zuzalu")).toEqual([found]);
  expect(cities.search("冒名")).toEqual([]);
  expect(cities.search("不公开")).toEqual([]);

  // Over HTTP, as the page asks it.
  const res = await cities.handler(new Request("http://index.example/cities?q=%E6%B8%85&limit=5"));
  expect(res.headers.get("access-control-allow-origin")).toBe("*");
  expect(await res.json()).toEqual({ cities: [found] });
  expect((await cities.handler(new Request("http://index.example/cities?limit=0"))).status).toBe(400);
  expect((await cities.handler(new Request("http://index.example/other"))).status).toBe(404);
});

test("a city whose site says it is closed is not listed (zumind 0184); opened again, it is", async () => {
  let did = "";
  let closed: number | undefined = 1_700_000_000_000;
  const at = await site(() => ({ did, name: "海边村", listed: true, ...(closed === undefined ? {} : { closed }) }));
  did = (await identity({ pol: { type: "city", endpoint: at } })).did;
  const cities = index();
  await cities.readDirectory();
  await cities.checkSites();
  expect(cities.search("")).toEqual([]);
  closed = undefined;
  clock += 3_600_000;
  await cities.checkSites();
  expect(cities.search("").map((c) => c.did)).toEqual([did]);
});

test("the best match comes first: the name itself, then names that start with it, then names that hold it", async () => {
  const names = ["新清迈", "清迈", "清迈二城"];
  for (const name of names) {
    let did = "";
    const at = await site(() => ({ did, name }));
    did = (await identity({ pol: { type: "city", endpoint: at } })).did;
  }
  const cities = index();
  await cities.readDirectory();
  await cities.checkSites();
  expect(cities.search("清迈").map((c) => c.name)).toEqual(["清迈", "清迈二城", "新清迈"]);
  expect(cities.search("清迈", 1).map((c) => c.name)).toEqual(["清迈"]);
});

test("it reads on from where it stopped, and a city that moves its site is asked again", async () => {
  let did = "";
  let name = "旧址";
  const first = await site(() => ({ did, name }));
  const made = await identity({ pol: { type: "city", endpoint: first } });
  did = made.did;
  const cities = index();
  await cities.readDirectory();
  await cities.checkSites();
  expect(cities.search("").map((c) => c.origin)).toEqual([first]);

  // Kept and taken back: it goes on from the same operation.
  const again = index();
  expect(again.restore(JSON.parse(JSON.stringify(cities.save())))).toBe(true);
  expect(again.position).toBe(1);
  expect(again.restore({ cursor: "x" })).toBe(false);

  name = "新址";
  const second = await site(() => ({ did, name }));
  await submitOperation(
    directory,
    did,
    await updateOperation(made.op, { services: { pol: { type: "city", endpoint: second } } }, made.rotation),
  );
  expect(await again.readDirectory()).toBe(1);
  // Not listed at the new site until that site has confirmed it.
  expect(again.search("")).toEqual([]);
  await again.checkSites();
  expect(again.search("")).toEqual([{ did, name: "新址", origin: second }]);
});

test("offline, it answers from what it read; a site that stops answering is listed for keepMs, then not", async () => {
  let did = "";
  const at = await site(() => ({ did, name: "清迈" }));
  did = (await identity({ pol: { type: "city", endpoint: at } })).did;
  const cities = index();
  await cities.readDirectory();
  await cities.checkSites();

  // The directory is gone: reading it fails, and the cities read before are still found.
  await close(dirServer);
  await expect(cities.readDirectory()).rejects.toThrow();
  expect(cities.search("清迈").map((c) => c.name)).toEqual(["清迈"]);

  // The site is gone too: asked again later, it still lists what the site said, until keepMs has passed.
  await Promise.all(servers.map(close));
  clock += 86_400_000;
  await cities.checkSites();
  expect(cities.search("清迈").map((c) => c.name)).toEqual(["清迈"]);
  clock += 3 * 86_400_000;
  await cities.checkSites();
  expect(cities.search("清迈")).toEqual([]);
});

test("a site that did not answer is asked again after retryMs, doubling while it fails, not after recheckMs", async () => {
  let did = "";
  let up = false;
  const at = await serve((req) =>
    up && new URL(req.url).pathname === "/.well-known/pol-city"
      ? Response.json({ did, name: "晚起的城" })
      : new Response("starting", { status: 502 }),
  );
  did = (await identity({ pol: { type: "city", endpoint: at } })).did;
  const cities = index();
  await cities.readDirectory();
  // As on the preview: the index asks while the city's host is still starting.
  await cities.checkSites();
  expect(cities.search("")).toEqual([]);
  // Twice in a row: the next wait is two retries long.
  clock += 60_000;
  await cities.checkSites();
  up = true;
  clock += 60_000;
  await cities.checkSites();
  expect(cities.search("")).toEqual([]);
  clock += 60_000;
  await cities.checkSites();
  expect(cities.search("").map((c) => c.name)).toEqual(["晚起的城"]);
});

test("a site is asked at another address when `via` says so, and listed at its own", async () => {
  let did = "";
  const local = await site(() => ({ did, name: "本机的城" }));
  did = (await identity({ pol: { type: "city", endpoint: "https://city.example" } })).did;
  const cities = index({ "https://city.example": local });
  await cities.readDirectory();
  await cities.checkSites();
  expect(cities.search("本机")).toEqual([{ did, name: "本机的城", origin: "https://city.example" }]);
});

test("a city's site is https, or http on this computer", () => {
  expect(siteOrigin("https://zuchiangmai.com/anything")).toBe("https://zuchiangmai.com");
  expect(siteOrigin("http://localhost:4102")).toBe("http://localhost:4102");
  expect(siteOrigin("http://zuchiangmai.com")).toBeUndefined();
  expect(siteOrigin("not an address")).toBeUndefined();
});
