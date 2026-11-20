// A measurement, not a test: a device that holds N records its city's host has lost (taken as delivered here)
// gives them to the host again, while three watchers read again on every change, as apps do: the city, then
// their records. It prints the requests, the watcher calls and the time it took.
//
//   node packages/device/test/measure-redeliver.ts [N]

import { ALICE, alice, BOB, bob, CITY, city, type Made, make, rig, T } from "./rig.ts";

const N = Number(process.argv[2] ?? 1_700);
const SET = { to: CITY, type: "ev/*" };
const SIGNERS = [
  [alice, ALICE],
  [bob, BOB],
  [city, CITY],
] as const;

const recs: Made[] = [];
for (let i = 0; i < N; i++) {
  const [signer, did] = SIGNERS[i % 3] as (typeof SIGNERS)[number];
  recs.push(await make(signer, { by: did, to: CITY, type: "ev/event", key: `e${i}`, at: T + i }, { text: `event ${i}` }));
}

const r = await rig({ city: true, sync: { page: 100, tickMs: 5_000 } });
const device = r.device;
// The set is read once (the host holds none of it), then the records are kept here as if the host had given them.
await device.store.query(SET);
await device.city.refresh();
await device.store.acceptAll(recs.map((m) => (m.body ? { header: m.header, body: m.body } : { header: m.header })));
await new Promise((resolve) => setTimeout(resolve, 50));

let calls = 0;
let reading = 0;
for (let i = 0; i < 3; i++) {
  device.store.watch({}, () => {
    calls += 1;
    reading += 1;
    void (async () => {
      await device.city.refresh();
      await device.store.query(SET);
    })().finally(() => {
      reading -= 1;
    });
  });
}

const before = r.calls.length;
const started = performance.now();
await device.sync.now(SET);
for (;;) {
  await new Promise((resolve) => setTimeout(resolve, 5));
  if (device.sync.status().pending === 0 && !device.sync.status().syncing && reading === 0) break;
}
const elapsed = performance.now() - started;

const by = new Map<string, number>();
for (const call of r.calls.slice(before)) by.set(call, (by.get(call) ?? 0) + 1);
const held = (
  await Promise.all([ALICE, BOB, CITY].map(async (did) => r.storage.existing(did)?.select({ type: "ev/event" }).length ?? 0))
).reduce((a, b) => a + b, 0);
console.log(`records to deliver again: ${N}`);
console.log(`records the host holds afterwards: ${held}`);
console.log(`requests: ${[...by].map(([call, n]) => `${call} ${n}`).join(", ")}`);
console.log(`watcher calls: ${calls} (three watchers)`);
console.log(`elapsed: ${Math.round(elapsed)} ms`);
await r.stop();
