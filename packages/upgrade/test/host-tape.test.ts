// The host's upgrade with a recording and a picture in the archive: the files
// pass keeps every file the city's reading names (a part's audio V0.2 kept,
// the take's transcript it made of V0.2's sentences, a picture V0.2 wrote
// into its record), says what it stored and held, and a part whose bytes V0.2
// did not keep still reads, naming them by CID alone.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readTranscript } from "@pol/app-kit";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import { blobPath, blobSize } from "@pol/host";
import type CitiesService from "@pol/host/cities";
import { base64Encode, Cid, decode, sha256, toHex, utf8, type ValueMap } from "@pol/zu";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import type { Report } from "../src/host.ts";
import { blobCidOf, isReadingBody } from "../src/records.ts";
import { type Entry, fingerprint, signV3 } from "../src/v02.ts";
import { type OldCity, oldCity, writeKeep } from "./city.ts";

let dir: string;
let host: App | undefined;
let old: OldCity;
let origin: string;
let ports: [number, number];
const audio = utf8("five minutes of sound");
const audioHash = toHex(sha256(audio));
const lostHash = toHex(sha256(utf8("never kept")));
const picture = utf8("a picture written into the record");
const pictureHash = toHex(sha256(picture));
const ids: Record<string, string> = {};

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

async function start(): Promise<void> {
  origin = `http://127.0.0.1:${ports[0]}`;
  const directory = `http://127.0.0.1:${ports[1]}`;
  host = await boot(profiles.dev, [
    {
      source: "test",
      patches: [
        { op: "config", id: "log", config: { level: 0 } },
        { op: "config", id: "devdir", config: { port: ports[1], hostname: "127.0.0.1", file: join(dir, "directory.jsonl") } },
        { op: "config", id: "http", config: { port: ports[0], hostname: "127.0.0.1", origins: [] } },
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
}

async function report(after = 0): Promise<Report> {
  let got: Report | undefined;
  await vi.waitFor(
    async () => {
      const res = await fetch(`${origin}/.well-known/pol-upgrade/report`);
      expect(res.status).toBe(200);
      got = (await res.json()) as Report;
      expect(got.at).toBeGreaterThan(after);
    },
    { timeout: 15_000, interval: 50 },
  );
  return got as Report;
}

beforeAll(async () => {
  old = await oldCity();
  // A resident records the city's event; the first part's file V0.2 kept, the second's it did not.
  const who = old.people.resident;
  let clock = 1_770_000_000_000;
  const put = async (name: string, tag: string, type: string, body: unknown, links: string[] = []): Promise<string> => {
    clock += 60_000;
    const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    ids[name] = fingerprint(entry);
    old.tags.set(tag, [...(old.tags.get(tag) ?? []), JSON.stringify(await signV3(who.signer, entry))]);
    return ids[name] as string;
  };
  const event = old.ids.event as string;
  const et = `ev:${event.slice(0, 16)}`;
  const pt = `polis:${old.city.slice(0, 16)}`;
  const take = await put("take", et, "tape/take", { mime: "audio/webm", started: clock }, [event]);
  await put("part-0", et, "tape/part", { n: 0, file: audioHash, size: audio.length, t0: 0, dur: 300_000, mime: "audio/webm", lv: "1" }, [
    take,
  ]);
  await put("part-1", et, "tape/part", { n: 1, file: lostHash, size: 10, t0: 300_000, dur: 60_000, mime: "audio/webm", lv: "2" }, [take]);
  await put("text", et, "tape/text", { segs: [{ t: 1000, d: 900, sp: "1", text: "开场" }] }, [take]);
  await put("end", et, "tape/end", {}, [take]);
  await put("audio", pt, "arc/block", { kind: "audio", title: "录音 · 一场活动", take, dur: 360_000 }, [take]);
  await put("picture", pt, "arc/block", {
    kind: "image",
    title: "手绘",
    src: `data:image/png;base64,${base64Encode(picture)}`,
    w: 4,
    h: 3,
  });
  old.files.set(audioHash, audio);
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-tape-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
});

afterAll(async () => {
  await host?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("the files the city's reading names are kept, the transcript made of V0.2's sentences among them, and a part whose file V0.2 did not keep still reads", async () => {
  await start();
  const first = await report();
  // The picture of city.ts, the part's audio, the take's transcript, and the picture written into its record.
  expect(first.files).toEqual({ stored: 10, held: 0, failed: 0, missing: 0 }); // and city.ts's six of sites, cards and a podcast
  // One recording, one record (app-kit kinds/tape.ts).
  expect(first.as.byType).toMatchObject({ "tape/take": 1, "arc/file": 1 });
  expect(Object.keys(first.as.byType).filter((type) => type.startsWith("tape/"))).toEqual(["tape/take"]);
  expect(first.as.failed).toBe(0);

  const cities = host?.ctx.get("cities") as CitiesService;
  const storage = host?.ctx.get("records")?.storage;
  const store = storage?.existing(cities.city() as string);
  // The readings of the recording's records and of the archive's, each of its record's own type (zumind 0165).
  const entries = [...(store?.select({ type: "tape/*" }) ?? []), ...(store?.select({ type: "arc/*" }) ?? [])]
    .filter(({ header }) => header.body !== null)
    .map(({ header }) => ({ type: header.type, body: decode(store?.getBody(header.body as never) as Uint8Array) as ValueMap }))
    .filter((e) => isReadingBody(e.body));
  const take = entries.find((e) => e.type === "tape/take")?.body as ValueMap;
  const parts = take.parts as ValueMap[];
  expect(parts.map((p) => [p.file, p.blob !== undefined])).toEqual([
    [blobCidOf(audioHash).toString(), true],
    [blobCidOf(lostHash).toString(), false],
  ]);
  const note = entries.find((e) => e.type === "arc/item" && String((e.body.v02 as ValueMap).key).startsWith("tape-"));
  expect(note?.body.title).toBe("录音 · 一场活动");
  // The host holds the bytes by CID: the kept ones, and not the one V0.2 did not keep.
  const root = storage?.root as string;
  expect(blobSize(root, blobCidOf(audioHash))).toBe(audio.length);
  expect(blobSize(root, blobCidOf(pictureHash))).toBe(picture.length);
  expect(blobSize(root, blobCidOf(lostHash))).toBeUndefined();
  // The transcript too, by the CID the take names: V0.2's sentence, read back from the bytes the host keeps.
  const text = take.text as ValueMap;
  const kept = readFileSync(blobPath(root, Cid.parse(String(text.file))));
  expect(readTranscript(new Uint8Array(kept))?.segs.map((x) => x.text)).toEqual(["开场"]);

  // Again over the same data: everything is held already, nothing new is signed.
  await host?.dispose();
  await start();
  const second = await report(first.at);
  expect(second.files).toEqual({ stored: 0, held: 10, failed: 0, missing: 0 });
  expect(second.as.signed).toBe(0);
}, 60_000);
