// The cities row and its city's log, through the loader with the dev profile:
// the row opens the log of the city it operates with the classes of its
// config, pol-log and the city's public queries answer from it, unloading the
// row closes it, and what came meanwhile is in it once the row is back.

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import { bodyCid, decode, fromHex, type Header, recordCid, secretKeySigner, signRecord, type Value, type ValueMap } from "@pol/zu";
import { afterEach, expect, test } from "vitest";
import { deliver } from "../src/index.ts";

let dir: string;
let host: App | undefined;
let origin: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** A config the loader takes: JSON. */
type Fields = { readonly [key: string]: string | boolean | readonly string[] };

function citiesConfig(extra: Fields): Fields {
  return { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "open", ...extra };
}

async function start(extra: Fields): Promise<string> {
  dir = mkdtempSync(join(tmpdir(), "pol-city-log-row-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1" } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: dir, directory: `http://127.0.0.1:${dirPort}`, dev: true } },
        { op: "config", id: "records", config: { data: dir } },
        { op: "config", id: "cities", config: citiesConfig(extra) },
      ],
    },
  ]);
  return host.ctx.get("cities")?.city() as string;
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
});

async function get(path: string): Promise<{ status: number; body: Value }> {
  const res = await fetch(`${origin}/.well-known/${path}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  return { status: res.status, body: res.status === 200 ? decode(bytes) : new TextDecoder().decode(bytes) };
}

const typesOf = (answer: Value) => ((answer as ValueMap).recs as unknown as Header[]).map((h) => h.type);

test("the row opens its city's log, answers from it, closes it when unloaded, and fills it again for a new list", async () => {
  const city = await start({ public: ["ev", "pol"], name: "测试城" });
  const cities = host?.ctx.get("cities");
  const storage = host?.ctx.get("records")?.storage;
  if (!cities || !storage) throw new Error("no cities or records");
  await cities.settled();
  expect(storage.cityLog(city)?.classes).toEqual(["ev", "pol"]);

  expect(await cities.put("ev/event", "e1", { title: "读书会" })).toBe("ok");
  expect(await cities.put("note/memo", "m1", { text: "not public" })).toBe("ok");
  const first = await get(`pol-log?to=${city}`);
  expect(first.status).toBe(200);
  expect(typesOf(first.body)).toEqual(["pol/city", "ev/event"]);
  expect((first.body as ValueMap).classes).toEqual(["ev", "pol"]);
  expect((first.body as ValueMap).head).toBe("2");
  expect(Object.values((first.body as ValueMap).blocks as ValueMap)).toContainEqual({ title: "读书会" });
  const events = await get(`zu-recs?to=${city}&type=ev/*`);
  expect(typesOf(events.body)).toEqual(["ev/event"]);
  expect((await get(`pol-log?to=${city}&type=note/*`)).status).toBe(400);

  // Unloaded, the row closes the log: pol-log has no log of the city, and the record kept meanwhile is not collected.
  await host?.loader.update("cities", { disabled: true });
  await host?.loader.await();
  expect(storage.cityLog(city)).toBeUndefined();
  expect((await get(`pol-log?to=${city}`)).status).toBe(400);
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { secret: string };
  const body: ValueMap = { title: "while closed" };
  const signed = await signRecord(
    { by: city, to: city, type: "ev/event", key: "e2", at: Date.now(), body: bodyCid(body) },
    secretKeySigner(fromHex(keys.secret)),
  );
  const did = host?.ctx.get("did");
  if (!did) throw new Error("no did");
  const stat = await deliver({ storage, keys: did.resolver, dev: true }, { recs: [signed], blocks: { [bodyCid(body).toString()]: body } });
  expect(stat[recordCid(signed).toString()]).toBe("ok");

  // Back: the log was closed cleanly, and takes what came meanwhile.
  await host?.loader.update("cities", { disabled: false });
  await host?.loader.await();
  expect(storage.cityLog(city)?.opened).toBe("kept");
  const back = await get(`pol-log?to=${city}&after=2`);
  expect(typesOf(back.body)).toEqual(["ev/event"]);
  expect((back.body as ValueMap).head).toBe("3");

  // A new list of classes fills the log again, numbered after the old head.
  await host?.loader.update("cities", { config: citiesConfig({ public: ["ev"], name: "测试城" }) });
  await host?.loader.await();
  expect(storage.cityLog(city)?.opened).toBe("filled");
  const filled = await get(`pol-log?to=${city}&after=3`);
  expect(typesOf(filled.body)).toEqual(["ev/event", "ev/event"]);
  expect((filled.body as ValueMap).classes).toEqual(["ev"]);
  expect((await get(`pol-log?to=${city}&type=pol/city`)).status).toBe(400);
});

test("a class that is not one stops the row as it loads", async () => {
  await expect(start({ public: ["ev", "Ev/"] })).rejects.toThrow(/public/);
});
