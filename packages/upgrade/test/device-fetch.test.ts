// What a device fetches of the city's reading (zumind 0159, 0165), through
// the shipped profiles: a host with the upgrade row on over a made-up V0.2
// city that holds a recording, and a device that reads the calendar and then
// a person's site. The readings are of the record's own type (ev/event,
// tape/take), so the device holds those of the events' class, then the cards
// and the pages, and never the recording's.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readCalendar, readSite } from "@pol/app-kit";
import { type App, boot, type Layer } from "@pol/boot";
import { profiles } from "@pol/cli";
import { deviceModules } from "@pol/bundle-device/modules";
import { type CityService, type RecordClient } from "@pol/device";
import type CitiesService from "@pol/host/cities";
import { decode, type ValueMap } from "@pol/zu";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { Report } from "../src/host.ts";
import { isReadingBody } from "../src/records.ts";
import { type Entry, fingerprint, signV3 } from "../src/v02.ts";
import { type OldCity, oldCity, writeKeep } from "./city.ts";

let dir: string;
let host: App | undefined;
let device: App | undefined;
let old: OldCity;
let origin: string;
let directory: string;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

beforeAll(async () => {
  old = await oldCity();
  // A resident records the city's event: a take, a part and its transcript.
  const who = old.people.resident;
  let clock = 1_770_000_000_000;
  const put = async (type: string, body: unknown, links: string[]): Promise<string> => {
    clock += 60_000;
    const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    const tag = `ev:${(old.ids.event as string).slice(0, 16)}`;
    old.tags.set(tag, [...(old.tags.get(tag) ?? []), JSON.stringify(await signV3(who.signer, entry))]);
    return fingerprint(entry);
  };
  const take = await put("tape/take", { mime: "audio/webm", started: clock }, [old.ids.event as string]);
  await put("tape/part", { n: 0, file: "f".repeat(64), size: 10, t0: 0, dur: 60_000, mime: "audio/webm", lv: "1" }, [take]);
  await put("tape/text", { segs: [{ t: 1000, d: 900, sp: "1", text: "开场" }] }, [take]);
  await put("tape/end", {}, [take]);

  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-fetch-"));
  const [hostPort, dirPort] = [await freePort(), await freePort()];
  origin = `http://127.0.0.1:${hostPort}`;
  directory = `http://127.0.0.1:${dirPort}`;
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: hostPort, hostname: "127.0.0.1", origins: [] } },
        { op: "config", id: "did", config: { data: join(dir, "data"), directory, dev: true } },
        { op: "config", id: "records", config: { data: join(dir, "data") } },
        { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual" } },
        {
          op: "config",
          id: "upgrade",
          config: { from: join(dir, "KEEP"), city: old.city, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
        },
        { op: "disabled", id: "upgrade", disabled: false },
      ],
    },
  ]);
});

afterAll(async () => {
  await device?.dispose();
  await host?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

const cityDid = (): string => (host?.ctx.get("cities") as CitiesService | undefined)?.city() as string;

test("a device that reads the calendar fetches the readings of the events' class and no others; a person's site, the cards and pages", async () => {
  // The host has signed the city's reading: of the events, of the recording, of a card and more.
  await vi.waitFor(
    async () => {
      const res = await fetch(`${origin}/.well-known/pol-upgrade/report`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as Report).as.failed).toBe(0);
    },
    { timeout: 15_000, interval: 50 },
  );
  const city = cityDid();
  const cityStore = host?.ctx.get("records")?.storage.existing(city);
  const onHost = new Set(
    (cityStore?.select({}) ?? [])
      .filter((r) => r.header.body !== null)
      .filter((r) => isReadingBody(decode(cityStore?.getBody(r.header.body as never) as Uint8Array) as ValueMap))
      .map((r) => r.header.type),
  );
  expect([...onHost].sort()).toEqual(expect.arrayContaining(["ev/event", "ev/join", "site/card", "tape/take"]));

  const layer: Layer = {
    source: "test",
    patches: [
      { op: "config", id: "log", config: { level: 0 } },
      ...["host", "confirm", "app-push", "app-workshop", "app-services", "app-passport", "garden"].map((id) => ({
        op: "disabled" as const,
        id,
        disabled: true,
      })),
      { op: "config", id: "link", config: { origin, deadlineMs: 2000, downAfterMs: 2000, retryBaseMs: 50, retryMaxMs: 200 } },
      { op: "config", id: "store", config: { directory, dev: true, keep: "memory", name: "fetch" } },
      { op: "config", id: "city", config: { city, label: "本城" } },
    ],
  };
  device = await boot(profiles.device, [layer], {
    modules: { ...deviceModules, "@pol/upgrade/device": () => import("../src/device.ts") },
  });
  const store = device.ctx.get("store") as RecordClient;
  const view = await (device.ctx.get("city") as CityService).refresh();
  /** The types of the city's readings this device holds; a query that names neither a writer nor a type fetches nothing. */
  const held = async (): Promise<string[]> =>
    [...new Set((await store.query({})).filter((r) => r.header.by === city && isReadingBody(r.body)).map((r) => r.header.type))].sort();
  expect(await held()).toEqual([]);

  // The calendar: every reading of the events' class the host holds, and nothing of the recording, the archive or the cards.
  await readCalendar(store, view);
  const events = [...onHost].filter((type) => type.startsWith("ev/")).sort();
  await vi.waitFor(async () => expect(await held()).toEqual(events), { timeout: 10_000, interval: 50 });
  expect(store.sets().map((set) => set.type)).toContain("ev/*");

  // A person's site: the cards and the pages come too; still no recording, no list of a site's files, no name, no podcast.
  await readSite(store, city, "did:zu:someone");
  const site = [...onHost].filter((type) => type === "site/card" || type === "site/page");
  expect(site).toContain("site/card");
  await vi.waitFor(async () => expect(await held()).toEqual([...events, ...site].sort()), { timeout: 10_000, interval: 50 });
  const others = ["tape/", "arc/", "site/index", "garden/", "pod/"];
  expect((await held()).some((type) => others.some((other) => type.startsWith(other)))).toBe(false);
}, 60_000);
