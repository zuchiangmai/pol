// An independent check: hoytech/negentropy's own JavaScript implementation, copied
// unchanged into vectors/upstream/negentropy/ (see vectors/README.md), reconciles
// against ours. Both run in lockstep on the same messages, and every message must
// be the same byte for byte. Timestamps stay below 2^30, because that code uses
// 32-bit integer operations (zumind 0068).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";
import { describe, expect, test } from "vitest";
import { Negentropy, type NegentropyItem, NegentropyStorage, toHex } from "../src/index.ts";

interface UpstreamStorage {
  insert(timestamp: number, id: Uint8Array): void;
  seal(): void;
}

interface UpstreamNegentropy {
  wantUint8ArrayOutput: boolean;
  initiate(): Promise<Uint8Array>;
  reconcile(message: Uint8Array): Promise<[Uint8Array | null, Uint8Array[], Uint8Array[]]>;
}

interface Upstream {
  Negentropy: new (storage: UpstreamStorage, frameSizeLimit?: number) => UpstreamNegentropy;
  NegentropyStorageVector: new () => UpstreamStorage;
}

/** Loads the CommonJS file as it is, without a package.json or a change to it. */
function loadUpstream(): Upstream {
  const file = fileURLToPath(new URL("../../../vectors/upstream/negentropy/Negentropy.js", import.meta.url));
  const wrapper = runInThisContext(`(function (module, exports, require) {${readFileSync(file, "utf8")}\n})`, { filename: file });
  const mod = { exports: {} as Upstream };
  wrapper(mod, mod.exports, createRequire(file));
  return mod.exports;
}

const upstream = loadUpstream();

function theirs(items: NegentropyItem[], frameSizeLimit: number): UpstreamNegentropy {
  const storage = new upstream.NegentropyStorageVector();
  for (const item of items) storage.insert(Number(item.timestamp), item.id);
  storage.seal();
  const ne = new upstream.Negentropy(storage, frameSizeLimit);
  ne.wantUint8ArrayOutput = true;
  return ne;
}

function random(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sets(seed: number, shared: number, onlyClient: number, onlyServer: number, timeSpan: number) {
  const rand = random(seed);
  const item = (): NegentropyItem => {
    const id = new Uint8Array(32);
    for (let i = 0; i < 32; i++) id[i] = Math.floor(rand() * 256);
    return { timestamp: Math.floor(rand() * timeSpan), id };
  };
  const both = Array.from({ length: shared }, item);
  const mine = Array.from({ length: onlyClient }, item);
  const other = Array.from({ length: onlyServer }, item);
  return {
    client: [...both, ...mine],
    server: [...both, ...other],
    onlyClient: new Set(mine.map((i) => toHex(i.id))),
    onlyServer: new Set(other.map((i) => toHex(i.id))),
  };
}

/** Our client and theirs read the same answers; our responder and theirs answer the same messages. */
async function lockstep(client: NegentropyItem[], server: NegentropyItem[], frameSizeLimit: number) {
  const ourClient = new Negentropy(NegentropyStorage.of(client), frameSizeLimit);
  const theirClient = theirs(client, frameSizeLimit);
  const ourServerSet = NegentropyStorage.of(server);
  const theirServer = theirs(server, frameSizeLimit);
  const ours = { have: new Set<string>(), need: new Set<string>() };
  const their = { have: new Set<string>(), need: new Set<string>() };

  let message: Uint8Array | null = ourClient.initiate();
  expect(toHex(message)).toBe(toHex(await theirClient.initiate()));
  let rounds = 0;
  while (message !== null) {
    rounds++;
    const answer = new Negentropy(ourServerSet, frameSizeLimit).respond(message);
    const [theirAnswer] = await theirServer.reconcile(message);
    expect(toHex(answer)).toBe(toHex(theirAnswer as Uint8Array));

    const step = ourClient.reconcile(answer);
    const [theirNext, theirHave, theirNeed] = await theirClient.reconcile(answer);
    expect(step.output === null ? null : toHex(step.output)).toBe(theirNext === null ? null : toHex(theirNext));
    for (const id of step.have) ours.have.add(toHex(id));
    for (const id of step.need) ours.need.add(toHex(id));
    for (const id of theirHave) their.have.add(toHex(id));
    for (const id of theirNeed) their.need.add(toHex(id));
    message = step.output;
  }
  expect(ours).toEqual(their);
  return { ...ours, rounds };
}

/** One implementation on each side, without the other's messages to lean on. */
async function crossed(client: NegentropyItem[], server: NegentropyItem[], frameSizeLimit: number) {
  const result = (have: Set<string>, need: Set<string>) => ({ have, need });

  // our client, their server
  const ne = new Negentropy(NegentropyStorage.of(client), frameSizeLimit);
  const theirServer = theirs(server, frameSizeLimit);
  const a = result(new Set(), new Set());
  let message: Uint8Array | null = ne.initiate();
  while (message !== null) {
    const [answer] = await theirServer.reconcile(message);
    const step = ne.reconcile(answer as Uint8Array);
    for (const id of step.have) a.have.add(toHex(id));
    for (const id of step.need) a.need.add(toHex(id));
    message = step.output;
  }

  // their client, our server
  const theirClient = theirs(client, frameSizeLimit);
  const ourServerSet = NegentropyStorage.of(server);
  const b = result(new Set(), new Set());
  let theirMessage: Uint8Array | null = await theirClient.initiate();
  while (theirMessage !== null) {
    const answer = new Negentropy(ourServerSet, frameSizeLimit).respond(theirMessage);
    const [next, have, need] = await theirClient.reconcile(answer);
    for (const id of have) b.have.add(toHex(id));
    for (const id of need) b.need.add(toHex(id));
    theirMessage = next;
  }
  return [a, b];
}

describe("against hoytech/negentropy's JavaScript implementation", { timeout: 120_000 }, () => {
  test.each([
    // shared, only client, only server, time span, frame size limit
    [0, 0, 0, 1000, 0],
    [0, 0, 500, 1000, 0],
    [0, 700, 0, 1000, 0],
    [3000, 0, 0, 2 ** 30, 0],
    [31, 1, 1, 2 ** 30, 0],
    [40, 5, 9, 3, 0],
    [2000, 30, 70, 2 ** 30, 0],
    [12_000, 150, 250, 2 ** 30, 0],
    [10_000, 100, 150, 2 ** 30, 4096],
    [3000, 2000, 2500, 2 ** 30, 4096],
    [8000, 2000, 10, 20, 60_000],
  ])(
    "%i shared, %i only ours, %i only theirs, timestamps below %i, frame limit %i",
    async (shared, onlyClient, onlyServer, span, limit) => {
      const s = sets(shared + onlyClient * 3 + onlyServer * 7, shared, onlyClient, onlyServer, span);
      const r = await lockstep(s.client, s.server, limit);
      expect(r.have).toEqual(s.onlyClient);
      expect(r.need).toEqual(s.onlyServer);
      if (shared >= 3000 && onlyClient + onlyServer > 0) expect(r.rounds).toBeGreaterThanOrEqual(limit === 4096 ? 10 : 2);

      for (const side of await crossed(s.client, s.server, limit)) {
        expect(side.have).toEqual(s.onlyClient);
        expect(side.need).toEqual(s.onlyServer);
      }
    },
  );
});
