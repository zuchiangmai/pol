// Checking records in the Pod (数据舱: 全部核对, importing a .car) asks the directory once for each signer, through
// the store's resolver that the device shares, not once for each record; an import keeps its records a page at a time.

import { boot, type Profile } from "@pol/boot";
import { MemoryDirectory } from "@pol/devdir";
import { deviceModules, identityOf } from "@pol/device";
import {
  bodyCid,
  createGenesis,
  fromHex,
  randomRotationSecret,
  randomSecretKey,
  rotationKey,
  type Signer,
  secretKeySigner,
  signRecord,
} from "@pol/zu";
import { afterEach, expect, test, vi } from "vitest";
import { PodService } from "../src/index.ts";

const DIR = "http://dir.test";
const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const T0 = 1_795_100_000_000;

const running: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const stop of running.splice(0)) await stop();
  vi.unstubAllGlobals();
});

async function device() {
  const profile: Profile = {
    name: "test-pod-check",
    kind: "device",
    layers: [
      {
        source: "test",
        patches: [
          { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: [] } } },
          { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: "http://127.0.0.1:9" } } },
          { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: DIR, keep: "memory" } } },
          { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: CITY, label: "A城" } } },
          { op: "insert", row: { id: "pod", name: "@pol/pod", config: { anchor: CITY }, intercept: { keys: { types: ["me/box"] } } } },
        ],
      },
    ],
  };
  const app = await boot(profile, [], { modules: { ...deviceModules, "@pol/pod": async () => PodService } });
  running.push(() => app.dispose());
  return app;
}

test("全部核对 and an import ask the directory once for each signer, and an import keeps its records in one write", async () => {
  const directory = new MemoryDirectory(() => T0);
  const asked: string[] = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    asked.push(String(input));
    return directory.handler(new Request(String(input), init));
  });
  const people: { did: string; signer: Signer }[] = [];
  for (let i = 0; i < 5; i++) {
    const signer = secretKeySigner(randomSecretKey());
    const { did, op } = await createGenesis({ rotation: rotationKey("p256", randomRotationSecret("p256")), zuKeys: [signer.pub] });
    expect(directory.submit(did, op)).toBeUndefined();
    people.push({ did, signer });
  }
  const records = [];
  for (const [i, p] of people.entries()) {
    for (let k = 0; k < 4; k++) {
      const body = { title: `${i}.${k}` };
      const header = await signRecord(
        { by: p.did, to: CITY, type: "note/item", key: `n${k}`, at: T0 + i * 10 + k, body: bodyCid(body) },
        p.signer,
      );
      records.push({ header, body });
    }
  }

  const a = await device();
  a.ctx.keys.load(identityOf(people[0]?.did as string, fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60")));
  expect((await a.ctx.store.acceptAll(records)).every((t) => t === "kept")).toBe(true);
  expect(asked).toHaveLength(5);
  const checked = await a.ctx.pod.verifyAll();
  expect(checked.passed).toBeGreaterThanOrEqual(20);
  expect(checked.failed).toEqual([]);
  // The store read every signer's keys already: checking them all again asks nothing.
  expect(asked).toHaveLength(5);

  const chunks = await a.ctx.pod.exportCar({ scope: "all", includeLocalData: false });
  const car = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    car.set(c, at);
    at += c.length;
  }
  const b = await device();
  let batches = 0;
  b.ctx.on("store/batch", () => {
    batches += 1;
  });
  const imported = await b.ctx.pod.importArchive(car, { syncToCity: false });
  expect(imported.refused).toEqual([]);
  expect(imported.recordsKept).toBeGreaterThanOrEqual(20);
  expect(asked).toHaveLength(10);
  expect(batches).toBe(1);
});
