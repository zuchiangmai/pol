import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import { bodyCid, fromHex, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import * as log from "../src/index.ts";
import type { LogModel } from "../src/model.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const T = 1_794_528_000_000;

const devices: Context[] = [];
afterEach(async () => {
  for (const ctx of devices.splice(0)) await ctx.fiber.dispose();
});

async function makeDevice() {
  const ctx = new Context();
  devices.push(ctx);
  ctx.on("store/is-key", async (by, pub) => by === ALICE && pub === alice.pub);
  await ctx.use(KeyService, { sensitive: [] });
  ctx.keys.load({ did: ALICE, signer: alice });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.use(ProjectionService);
  await ctx.use(log);
  const model = ctx.get("model.log") as LogModel;
  return { ctx, model };
}

test("log commands pass checkCommandSchemas and checkCommandsOffline", async () => {
  const { model } = await makeDevice();
  expect(checkCommandSchemas("log", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("log", model.commands)).toEqual([]);
});

test("log commands query, inspect, verify, export/import round-trip, and report structured errors", async () => {
  const src = await makeDevice();
  const body = { text: "hello log" };
  const header = await signRecord({ by: ALICE, to: CITY, type: "note/text", key: "a", at: T, body: bodyCid(body) }, alice);
  const cid = recordCid(header).toString();
  await src.ctx.store.accept(header, body);

  const queried = await src.model.commands.query.run({ type: "note/text", by: ALICE, limit: 10 });
  expect(queried.ok).toBe(true);
  if (!queried.ok) return;
  expect(queried.data.total).toBe(1);
  expect(queried.data.records[0]?.id).toBe(cid);

  const inspected = await src.model.commands.inspect.run({ id: cid });
  expect(inspected.ok).toBe(true);
  if (inspected.ok) expect(inspected.data.json).toContain("hello log");

  const missing = await src.model.commands.inspect.run({ id: "non-existent" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }

  const verified = await src.model.commands.verify.run({});
  expect(verified).toEqual({ ok: true, data: { passed: 1, failed: [], unchecked: 0 } });

  const exported = await src.model.commands.export.run({ kind: "mine" });
  expect(exported.ok).toBe(true);
  if (!exported.ok) return;

  const dst = await makeDevice();
  const imported = await dst.model.commands.import.run({ text: exported.data.text });
  expect(imported).toEqual({ ok: true, data: { kept: 1, held: 0, refused: [] } });

  const badImport = await dst.model.commands.import.run({ text: "not-json" });
  expect(badImport.ok).toBe(false);
  if (!badImport.ok) {
    expect(badImport.error.nextStep).toBeTruthy();
  }

  const giveRes = await dst.model.commands.transfer.run({ direction: "give" });
  expect(giveRes.ok).toBe(false);
  if (!giveRes.ok) {
    expect(giveRes.error.code).toBe("unavailable");
    expect(giveRes.error.nextStep).toBeTruthy();
  }
});
