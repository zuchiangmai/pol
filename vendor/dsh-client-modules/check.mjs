import assert from "node:assert/strict";
import { test } from "node:test";
import { comboReference, createClientModuleSystem, parseBootManifest, ReleaseChangeGate } from "@deepseek-ai/dsh-client-modules/client";

test("the browser module graph registers chunks before first use and shares one materialization", async () => {
  const id = "@pol-view/clock";
  const rev = "s1";
  const url = comboReference([id], rev);
  const boot = { rev, entries: [{ id, rev, url }], batches: [{ phase: "application", rev, url, entries: [id] }] };
  assert.throws(() => parseBootManifest({ ...boot, batches: [] }), /no initial-load batch/);
  const target = { mode: "queue", pendingQueue: [] };
  const fetched = [];
  let calls = 0;
  const system = createClientModuleSystem(target, { id: "@deepseek-ai/dsh-client-modules", exports: {} }, {
    boot,
    staticModules: [],
    async loadBundle(reference) {
      fetched.push(reference);
      if (reference === url) {
        target.load({ id, deps: ["./client.clock.js"], factory: require => require("./client.clock.js") });
      } else {
        target.load({ id, chunk: "client.clock.js", factory: () => ({ count: ++calls }) });
      }
    },
  });
  await system.prefetch(id);
  assert.deepEqual(fetched, ["plugins/??@pol-view/clock/client.js&rev=s1", "plugins/@pol-view/clock/client.clock.js?rev=s1"]);
  assert.equal(calls, 0);
  const [bare, client] = await Promise.all([system.import(id), system.import(id + "/client")]);
  assert.equal(client, bare);
  assert.deepEqual(bare, { count: 1 });
  await system.dispose();
});

test("dismissing another release never admits its code into this page", () => {
  const page = { version: "1", commit: "a" };
  const host = { version: "1", commit: "b" };
  const gate = new ReleaseChangeGate(page);
  assert.equal(gate.observe(host), false);
  assert.deepEqual(gate.change.getSnapshot().host, host);
  gate.dismiss();
  assert.equal(gate.observe(host), false);
  assert.equal(gate.change.getSnapshot(), undefined);
  assert.equal(gate.observe(page), true);
});
