import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import { bodyCid, fromHex, recordCid, secretKeySigner, signRecord } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { logCommands } from "../src/commands.ts";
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
    expect(giveRes.error.nextStep).toBe("Use log.export to copy the records as JSON.");
  }
  const takeRes = await dst.model.commands.transfer.run({ direction: "take" });
  expect(takeRes).toMatchObject({
    ok: false,
    error: { code: "unavailable", nextStep: "Use log.import to load records from JSON." },
  });
});

test("log commands declare ret schemas, enforce runtime ret validation, and paginate query and verify", async () => {
  const dev = await makeDevice();
  for (const spec of Object.values(dev.model.commands)) {
    expect(spec.ret?.type).toBe("map");
  }

  for (const [idx, key] of (["k1", "k2", "k3"] as const).entries()) {
    const body = { text: key };
    const header = await signRecord({ by: ALICE, to: CITY, type: "note/text", key, at: T + idx, body: bodyCid(body) }, alice);
    await dev.ctx.store.accept(header, body);
  }

  const all = await dev.model.commands.query.run({});
  expect(all.ok).toBe(true);
  if (!all.ok) return;
  expect(all.data.records).toHaveLength(3);
  expect(all.data.nextCursor).toBeUndefined();
  const cids = all.data.records.map((r) => r.id);

  const q1 = await dev.model.commands.query.run({ limit: 2 });
  expect(q1.ok).toBe(true);
  if (!q1.ok) return;
  expect(q1.data.total).toBe(3);
  expect(q1.data.records.map((r) => r.id)).toEqual(cids.slice(0, 2));
  expect(q1.data.nextCursor).toBe(cids[1]);

  const q2 = await dev.model.commands.query.run({ limit: 2, cursor: q1.data.nextCursor ?? "" });
  expect(q2.ok).toBe(true);
  if (!q2.ok) return;
  expect(q2.data.records.map((r) => r.id)).toEqual(cids.slice(2));
  expect(q2.data.nextCursor).toBeUndefined();

  const stubbed: ReturnType<typeof logCommands> = Reflect.apply(logCommands, undefined, [
    {
      check: async () => ({
        passed: 0,
        unchecked: 0,
        failed: [
          { id: "f1", type: "note/text", why: "bad sig 1" },
          { id: "f2", type: "note/text", why: "bad sig 2" },
          { id: "f3", type: "note/text", why: "bad sig 3" },
        ],
      }),
      exportText: async () => JSON.parse("123"),
    },
  ]);

  const v1 = await stubbed.verify.run({ limit: 2 });
  expect(v1.ok).toBe(true);
  if (!v1.ok) return;
  expect(v1.data.failed.map((f) => f.id)).toEqual(["f1", "f2"]);
  expect(v1.data.nextCursor).toBe("f2");

  const v2 = await stubbed.verify.run({ limit: 2, cursor: v1.data.nextCursor ?? "" });
  expect(v2.ok).toBe(true);
  if (!v2.ok) return;
  expect(v2.data.failed.map((f) => f.id)).toEqual(["f3"]);
  expect(v2.data.nextCursor).toBeUndefined();

  const rejected = await stubbed.export.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
