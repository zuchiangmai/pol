// The move from v02/as (zumind 0159), through the shipped host profile: a
// city imported while every reading had that one type. The first run signs
// each reading under the type of the record it stands for and then removes
// the old entry, so the host discards the old body; an old entry the run did
// not compute is carried over as it was; the files the readings name stay.
// The second run signs nothing. Made-up city, fresh keys.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readEntry } from "@pol/app-kit";
import { type App, boot } from "@pol/boot";
import { profiles } from "@pol/cli";
import { blobSize, type PersonStore } from "@pol/host";
import type CitiesService from "@pol/host/cities";
import {
  base64Encode,
  bodyCid,
  type Cid,
  decode,
  encode,
  fromHex,
  type Header,
  recordCid,
  resolvePath,
  secretKeySigner,
  sha256,
  signRecord,
  toHex,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { convert } from "../src/convert.ts";
import { collect, withheld } from "../src/corpus.ts";
import { type Report, readKeep } from "../src/host.ts";
import { AS_BEFORE, asBody, asKey, asTypeOf, blobCidOf, isAsType, parseRoster, standIn } from "../src/records.ts";
import { type Entry, fingerprint, signV3 } from "../src/v02.ts";
import { type OldCity, oldCity, writeKeep } from "./city.ts";

let dir: string;
let host: App | undefined;
let old: OldCity;
let origin: string;
let ports: [number, number];
const audio = utf8("five minutes of sound");
const audioHash = toHex(sha256(audio));
const picture = utf8("a picture written into the record");
const pictureHash = toHex(sha256(picture));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => (typeof address === "object" && address !== null ? resolve(address.port) : reject(new Error("no port"))));
    });
  });
}

/** The host, with the upgrade row on or as the bundle ships it: off. */
async function start(upgrade: boolean): Promise<void> {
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
        ...(upgrade
          ? [
              {
                op: "config" as const,
                id: "upgrade",
                config: { from: join(dir, "KEEP"), city: old.city, roster: join(dir, "roster.json"), keyFile: join(dir, "city.json") },
              },
              { op: "disabled" as const, id: "upgrade", disabled: false },
            ]
          : []),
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

const cityDid = (): string => (host?.ctx.get("cities") as CitiesService | undefined)?.city() as string;
const cityStore = (): PersonStore => host?.ctx.get("records")?.storage.existing(cityDid()) as PersonStore;
/** What a path of the city refers to now, and the records current there. */
const pathOf = (type: string, key: string) =>
  resolvePath(cityStore().atPath(type, key), (id) => host?.ctx.get("records")?.storage.lookup(id));
/** Every path of the city's readings that refers to a record now: `<type> <key>` and the CID of its body. */
const readings = (): Map<string, string> => {
  const out = new Map<string, string>();
  for (const { header } of cityStore().select({})) {
    if (!isAsType(header.type)) continue;
    const top = pathOf(header.type, header.key).refersTo;
    if (top) out.set(`${header.type} ${header.key}`, String(top.header.body));
  }
  return out;
};

beforeAll(async () => {
  old = await oldCity();
  // A resident records the city's event and adds a picture written into its record: readings of three classes
  // (ev, arc, tape) beside the cards, and a file only a reading names.
  const who = old.people.resident;
  let clock = 1_770_000_000_000;
  const put = async (tag: string, type: string, body: unknown, links: string[] = []): Promise<string> => {
    clock += 60_000;
    const entry: Entry = { v: 3, type, by: who.id, key: `did:key:${who.signer.pub}`, deps: [], links, body, at: clock };
    old.tags.set(tag, [...(old.tags.get(tag) ?? []), JSON.stringify(await signV3(who.signer, entry))]);
    return fingerprint(entry);
  };
  const event = old.ids.event as string;
  const et = `ev:${event.slice(0, 16)}`;
  const pt = `polis:${old.city.slice(0, 16)}`;
  const take = await put(et, "tape/take", { mime: "audio/webm", started: clock }, [event]);
  await put(et, "tape/part", { n: 0, file: audioHash, size: audio.length, t0: 0, dur: 300_000, mime: "audio/webm", lv: "1" }, [take]);
  await put(et, "tape/text", { segs: [{ t: 1000, d: 900, sp: "1", text: "开场" }] }, [take]);
  await put(et, "tape/end", {}, [take]);
  await put(pt, "arc/block", { kind: "audio", title: "录音 · 一场活动", take, dur: 300_000 }, [take]);
  await put(pt, "arc/block", { kind: "image", title: "手绘", src: `data:image/png;base64,${base64Encode(picture)}`, w: 4, h: 3 });
  old.files.set(audioHash, audio);
  dir = mkdtempSync(join(tmpdir(), "pol-upgrade-move-"));
  ports = [await freePort(), await freePort()];
  writeKeep(join(dir, "KEEP"), old);
  mkdirSync(join(dir, "data"), { recursive: true });
  writeFileSync(join(dir, "roster.json"), JSON.stringify(old.roster));
});

afterAll(async () => {
  await host?.dispose();
  rmSync(dir, { recursive: true, force: true });
});

test("a city imported with v02/as: one run moves every reading to its own type and removes the old; a second run changes nothing", async () => {
  // The city exists, and the upgrade has not run with this version: its row is off.
  await start(false);
  const city = cityDid();
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { secret: string };
  const signer = secretKeySigner(fromHex(keys.secret));

  // The readings as an import before zumind 0159 signed them: the same keys and bodies, all of the type v02/as.
  const corpus = collect(readKeep(join(dir, "KEEP")));
  const roster = parseRoster(old.roster);
  const plan = convert(corpus, {
    city: old.city,
    cityDid: city,
    successor: standIn,
    withheld: withheld(corpus, roster.items),
    reading: true,
    kept: (hash) => old.files.get(hash)?.length,
    coordinators: new Set(roster.members.filter((m) => m.roles.includes("coordinator")).map((m) => m.id)),
    ...(roster.items ? { items: roster.items } : {}),
    ...(roster.trashed ? { trashed: roster.trashed } : {}),
  });
  const before = plan.done.map((c) => ({ stands: c.type, key: asKey(c.author, c.type, c.key), body: asBody(c, roster.listed) }));
  expect(new Set(before.map((x) => x.stands.split("/")[0]))).toEqual(new Set(["notice", "ev", "arc", "tape", "site", "garden", "pod"]));
  // One an earlier run signed that no run computes now: an event of a V0.2 record this KEEP does not hold.
  const event = before.find((x) => x.stands === "ev/event") as (typeof before)[number];
  const gone = "f".repeat(64);
  const ghost = {
    stands: "ev/event",
    key: asKey(String(event.body.author), "ev/event", `v02-${gone}`),
    body: {
      ...event.body,
      key: `v02-${gone}`,
      from: [gone],
      body: { ...(event.body.body as ValueMap), title: "以前导入过的一场", v02: { id: gone, at: 1 } },
    } as ValueMap,
  };
  // And one that never read as an entry: its body names no type.
  const junk = { stands: "", key: "junk", body: { note: "no type" } as ValueMap };
  const signed: { header: Header; body: ValueMap }[] = [];
  let at = Date.now() - 60_000;
  for (const x of [...before, ghost, junk]) {
    const header = await signRecord({ by: city, to: city, type: AS_BEFORE, key: x.key, at: at++, body: bodyCid(x.body) }, signer);
    signed.push({ header, body: x.body });
  }
  const blocks: ValueMap = {};
  for (const r of signed) blocks[bodyCid(r.body).toString()] = r.body;
  const res = await fetch(`${origin}/.well-known/zu-recs`, {
    method: "POST",
    body: encode({ recs: signed.map((r) => r.header), blocks }).slice(),
  });
  const { stat } = decode(new Uint8Array(await res.arrayBuffer())) as { stat: Record<string, string> };
  expect(new Set(Object.values(stat))).toEqual(new Set(["ok"]));
  expect(cityStore().select({ type: AS_BEFORE })).toHaveLength(before.length + 2);
  expect(readings().size).toBe(0);
  // The picture V0.2 wrote into its record is named by the old readings alone: the host holds its bytes for them.
  const put = await fetch(`${origin}/.well-known/zu-blob/${blobCidOf(pictureHash)}`, { method: "PUT", body: picture.slice() });
  expect(put.status).toBe(201);
  const root = host?.ctx.get("records")?.storage.root as string;

  // The first run with this version.
  await host?.dispose();
  await start(true);
  const first = await report();
  expect(first.as).toMatchObject({ signed: before.length, same: 0, failed: 0, stale: 1 });
  expect(first.as.old).toEqual({ removed: before.length + 2, gone: 0, carried: 1, failed: 0 });

  // The new types hold the readings: every old entry that read, at the same key, with the same body.
  const want = new Map([...before, ghost].map((x) => [`${asTypeOf(x.stands)} ${x.key}`, bodyCid(x.body).toString()]));
  expect(readings()).toEqual(want);
  // As the apps read them back (packages/app-kit kinds/v02.ts): each an entry of the type its header's stands for.
  for (const { cid, header } of cityStore().select({ type: "v02-ev/*" })) {
    const body = decode(cityStore().getBody(header.body as Cid) as Uint8Array);
    expect(readEntry({ cid, header, body }, city)?.type).toBe(header.type.slice("v02-".length));
  }
  expect(cityStore().select({ type: "v02-ev/*" }).length).toBeLessThan(want.size);

  // Each old record is followed by a removal at its path, and the host has discarded its body.
  for (const { header, body } of signed) {
    const was = recordCid(header);
    const { current, refersTo } = pathOf(AS_BEFORE, header.key);
    expect(refersTo).toBeNull();
    expect(current).toHaveLength(1);
    expect(current[0]?.header.body).toBeNull();
    expect(current[0]?.header.prev.map(String)).toEqual([was.toString()]);
    expect(cityStore().isGone(was)).toBe(true);
    // The bytes stay only where a reading under its new type has the same body.
    expect(cityStore().hasBody(bodyCid(body))).toBe(body !== junk.body);
  }
  // The files the readings name are still held: the picture only readings name, and the part's audio.
  expect(blobSize(root, blobCidOf(pictureHash))).toBe(picture.length);
  expect(blobSize(root, blobCidOf(audioHash))).toBe(audio.length);

  // The second run: nothing signed, nothing removed, the same records.
  const held = [...cityStore().headers()].length;
  await host?.dispose();
  await start(true);
  const second = await report(first.at);
  expect(second.as).toMatchObject({ signed: 0, same: before.length, failed: 0, stale: 1 });
  expect(second.as.old).toEqual({ removed: 0, gone: before.length + 2, carried: 0, failed: 0 });
  expect(second.archived.signed).toBe(0);
  expect([...cityStore().headers()].length).toBe(held);
  expect(readings()).toEqual(want);
  expect(blobSize(root, blobCidOf(pictureHash))).toBe(picture.length);
}, 90_000);
