// The host's import of a V0.2 city with a Social Layer setup (sola-city.ts):
// the city signs one sola/skip for each Social Layer event V0.2's reviewers
// deleted or skipped, says so in the report, signs nothing of the settings
// itself (no reading of them: they wait for their signers), hands V0.2's
// verdict on them to devices, and a second run signs nothing new.

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import type CitiesService from "@pol/host/cities";
import { decode, type ValueMap } from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import type { Report } from "../src/host.ts";
import { isReadingBody } from "../src/records.ts";
import { solaCity } from "./sola-city.ts";

let dir: string;
let host: App | undefined;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

afterEach(async () => {
  await host?.dispose();
  host = undefined;
  rmSync(dir, { recursive: true, force: true });
});

test("the city skips what V0.2's reviewers deleted or skipped on Social Layer, once; settings wait for their signers", async () => {
  const made = await solaCity();
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-sola-"));
  mkdirSync(join(dir, "KEEP"), { recursive: true });
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "KEEP", "polis.jsonl"), made.lines.map((l) => `${l.raw}\n`).join(""));
  writeFileSync(join(dir, "roster.json"), JSON.stringify(made.roster));
  const [port, dirPort] = [await freePort(), await freePort()];
  const origin = `http://127.0.0.1:${port}`;
  const start = async (): Promise<void> => {
    host = await boot(profiles.dev, [
      {
        source: "test",
        patches: [
          { op: "config", id: "log", config: { level: 0 } },
          { op: "config", id: "devdir", config: { port: dirPort, hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
          { op: "config", id: "http", config: { port, hostname: "127.0.0.1", origins: [] } },
          { op: "config", id: "did", config: { data: join(dir, "data"), directory: `http://127.0.0.1:${dirPort}`, dev: true } },
          { op: "config", id: "records", config: { data: join(dir, "data") } },
          { op: "config", id: "cities", config: { keyFile: join(dir, "city.json"), create: true, endpoint: origin, admit: "manual" } },
          {
            op: "config",
            id: "upgrade",
            config: { from: join(dir, "KEEP"), city: made.city, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
          },
          { op: "disabled", id: "upgrade", disabled: false },
        ],
      },
    ]);
  };
  const report = async (): Promise<Report> => {
    let got: Report | undefined;
    await vi.waitFor(
      async () => {
        const res = await fetch(`${origin}/.well-known/pol-upgrade/report`);
        expect(res.status).toBe(200);
        got = (await res.json()) as Report;
      },
      { timeout: 15_000, interval: 50 },
    );
    return got as Report;
  };
  const cityDid = (): string => (host?.ctx.get("cities") as CitiesService | undefined)?.city() ?? "";
  const skipsSigned = (): { key: string; body: ValueMap }[] => {
    const store = host?.ctx.get("records")?.storage.existing(cityDid());
    return (store?.select({ type: "sola/skip" }) ?? [])
      .filter(({ header }) => header.by === cityDid() && header.to === cityDid())
      .map(({ header }) => ({ key: header.key, body: decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap }))
      .sort((a, b) => (a.key < b.key ? -1 : 1));
  };

  await start();
  const first = await report();
  expect(first.skips).toEqual({ deleted: 1, skipped: 2, series: 1, signed: 3, same: 0, failed: 0, known: true });
  expect(skipsSigned().map((x) => x.key)).toEqual(["s1", "s2", "s3"]);
  expect(skipsSigned().find((x) => x.key === "s3")?.body).toMatchObject({ series: "ser1", v02: { id: made.ids.taken } });
  // The settings are the signers' to sign again: no reading of them by the city.
  expect(Object.keys(first.as.byType).filter((t) => t.startsWith("sola/"))).toEqual([]);
  const store = host?.ctx.get("records")?.storage.existing(cityDid());
  const readings = (store?.select({}) ?? [])
    .filter(({ header }) => header.body !== null)
    .map(({ header }) => ({ header, body: decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap }))
    .filter(({ body }) => isReadingBody(body));
  expect(readings.length).toBeGreaterThan(0);
  for (const { header } of readings) expect(header.type).not.toMatch(/^sola\//);
  // What waits for the two coordinators and the curator.
  const convertOf = (id: string): number => first.people.find((p) => p.id === id)?.convert ?? -1;
  expect(convertOf(made.who.b)).toBeGreaterThanOrEqual(2); // the grant and the rule
  // Devices get V0.2's verdict on which settings counted.
  const items = (await (await fetch(`${origin}/.well-known/pol-upgrade/items`)).json()) as { sola: string[] | null };
  expect(items.sola).toEqual(made.roster.sola);

  await host?.dispose();
  await start();
  const second = await report();
  expect(second.skips).toEqual({ deleted: 1, skipped: 2, series: 1, signed: 0, same: 3, failed: 0, known: true });
  expect(skipsSigned()).toHaveLength(3);
}, 60_000);
