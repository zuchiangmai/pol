// The move to readings of the record's own type (zumind 0165), through the
// shipped host profile: a city imported while readings had the types
// v02-<class>/<kind> (zumind 0159), and before that v02/as. The first run
// signs each reading under its record's own type, its body the author's with
// v02 naming the author, and then removes the old entry, so the host
// discards the old body; an old entry the run did not compute is carried
// over as it was; the files the readings name stay. The second run signs
// nothing. Made-up city, fresh keys.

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
import {
  AS_BEFORE,
  asBody,
  asBodyFromBefore,
  asKey,
  asTypeBefore,
  blobCidOf,
  isReadingBody,
  parseRoster,
  standIn,
} from "../src/records.ts";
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
    if (header.by !== cityDid() || header.type.startsWith("v02")) continue;
    const top = pathOf(header.type, header.key).refersTo;
    if (!top || top.header.body === null) continue;
    const body = decode(cityStore().getBody(top.header.body) as Uint8Array) as ValueMap;
    if (isReadingBody(body)) out.set(`${header.type} ${header.key}`, String(top.header.body));
  }
  return out;
};
/** Every record of the city of the types readings had before that still refers to something. */
const oldStanding = (): number =>
  cityStore()
    .select({})
    .filter(({ header }) => header.type === AS_BEFORE || header.type.startsWith("v02-"))
    .filter(({ header }) => pathOf(header.type, header.key).refersTo !== null).length;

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

test("a city imported with the types readings had before: one run moves every reading to its record's own type and removes the old; a second run changes nothing", async () => {
  // The city exists, and the upgrade has not run with this version: its row is off.
  await start(false);
  const city = cityDid();
  const keys = JSON.parse(readFileSync(join(dir, "city.json"), "utf8")) as { secret: string };
  const signer = secretKeySigner(fromHex(keys.secret));

  // The readings as an import of zumind 0159 signed them: the same keys, of the types v02-<class>/<kind>, each body
  // { type, key, author, at, body, from, listed? }.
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
  const wasBody = (c: (typeof plan.done)[number]): ValueMap => {
    const now = asBody(c, roster.listed);
    const v02 = now.v02 as ValueMap;
    return {
      type: c.type,
      key: c.key,
      author: c.author,
      at: v02.at as number,
      body: c.body,
      from: [...c.from],
      ...(typeof v02.listed === "boolean" ? { listed: v02.listed } : {}),
    };
  };
  const before = plan.done.map((c) => ({
    type: asTypeBefore(c.type),
    stands: c.type,
    key: asKey(c.author, c.type, c.key),
    body: wasBody(c),
    now: asBody(c, roster.listed),
  }));
  // Readings of many classes, V0.2's history among them (zumind 0166).
  expect([...new Set(before.map((x) => x.stands.split("/")[0]))].sort()).toEqual(
    expect.arrayContaining(["arc", "ev", "garden", "notice", "pod", "polis", "site", "tape"]),
  );
  // One an earlier run (before zumind 0159) signed as v02/as that no run computes now: an event of a V0.2 record
  // this KEEP does not hold.
  const event = before.find((x) => x.stands === "ev/event") as (typeof before)[number];
  const gone = "f".repeat(64);
  const ghostBody = {
    ...event.body,
    key: `v02-${gone}`,
    from: [gone],
    body: { ...(event.body.body as ValueMap), title: "以前导入过的一场", v02: { id: gone, at: 1 } },
  } as ValueMap;
  const ghost = {
    type: AS_BEFORE,
    stands: "ev/event",
    key: asKey(String(event.body.author), "ev/event", `v02-${gone}`),
    body: ghostBody,
    now: asBodyFromBefore(ghostBody)?.body as ValueMap,
  };
  // And one that never read as an entry: its body names no type.
  const junk = { type: AS_BEFORE, stands: "", key: "junk", body: { note: "no type" } as ValueMap, now: undefined };
  const signed: { header: Header; body: ValueMap }[] = [];
  let at = Date.now() - 60_000;
  for (const x of [...before, ghost, junk]) {
    const header = await signRecord({ by: city, to: city, type: x.type, key: x.key, at: at++, body: bodyCid(x.body) }, signer);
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
  expect(oldStanding()).toBe(before.length + 2);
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

  // The records' own types hold the readings: every old entry that read, at the same key, in the new shape.
  const want = new Map([...before, ghost].map((x) => [`${x.stands} ${x.key}`, bodyCid(x.now as ValueMap).toString()]));
  expect(readings()).toEqual(want);
  // As the apps read them back (packages/app-kit kinds/v02.ts): each an entry of its own type, by its author.
  for (const { cid, header } of cityStore().select({ type: "ev/*" })) {
    if (header.body === null) continue;
    const body = decode(cityStore().getBody(header.body as Cid) as Uint8Array);
    if (isReadingBody(body as ValueMap)) expect(readEntry({ cid, header, body }, city)?.type).toBe(header.type);
  }
  expect(oldStanding()).toBe(0);

  // Each old record is followed by a removal at its path, and the host has discarded its body.
  for (const { header, body } of signed) {
    const was = recordCid(header);
    const { current, refersTo } = pathOf(header.type, header.key);
    expect(refersTo).toBeNull();
    expect(current).toHaveLength(1);
    expect(current[0]?.header.body).toBeNull();
    expect(current[0]?.header.prev.map(String)).toEqual([was.toString()]);
    expect(cityStore().isGone(was)).toBe(true);
    // The old shape is no reading's body now: its bytes go.
    expect(cityStore().hasBody(bodyCid(body))).toBe(false);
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
