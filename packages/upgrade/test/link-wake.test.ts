import { KeyService, LinkService, MemoryDb, RecordClient } from "@pol/device";
import { encode, secretKeySigner } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { UpgradeService, WRITES } from "../src/device.ts";
import { RECARRY_MS, stepOf } from "../src/model.ts";
import type { OldEntry } from "../src/old.ts";
import { parseOldKey } from "../src/oldKey.ts";
import { keyStringOf } from "./key-text.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ORIGIN = "http://host.test";

let ctx: Context | undefined;

afterEach(async () => {
  await ctx?.fiber.dispose();
  ctx = undefined;
});

test("UpgradeService wakes the model only on down -> up transitions for the active link origin, ignoring retrying -> up blips", async () => {
  const seed = new Uint8Array(32).fill(11);
  const parsed = parseOldKey(keyStringOf(seed));
  if (!("old" in parsed)) throw new Error(parsed.reason);
  const entry: OldEntry = {
    id: parsed.old.id,
    v: 2,
    name: "Ada",
    sign: { privateKey: { type: "seed", seed } },
  };

  let polls = 0;
  ctx = new Context();
  const device = ctx;
  const db = new MemoryDb();
  device.on("store/db", () => db);
  device.on("store/is-key", async () => true);
  device.on("link/fetch", async (request) => {
    const { pathname } = new URL(request.url);
    if (pathname === "/.well-known/pol-city") {
      return new Response(JSON.stringify({ did: CITY }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (pathname === "/.well-known/zu-recs") {
      if (request.method === "POST") {
        return new Response(encode({ stat: {} }).slice(), { status: 200, headers: { "content-type": "application/cbor" } });
      }
      polls += 1;
      return new Response(encode({ recs: [], blocks: {} }).slice(), { status: 200, headers: { "content-type": "application/cbor" } });
    }
    if (pathname.startsWith(`/.well-known/pol-upgrade/person/${entry.id}`)) {
      polls += 1;
      return new Response(
        JSON.stringify({
          id: entry.id,
          name: "Ada",
          member: true,
          roles: [],
          records: 0,
          waiting: 0,
          office: 0,
          link: { state: "none" },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (pathname.startsWith(`/.well-known/pol-upgrade/link/${entry.id}`)) {
      polls += 1;
      return new Response(JSON.stringify({ state: "none" }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response("not found", { status: 404 });
  });

  await device.use(KeyService, { sensitive: [] });
  await device.use(LinkService, {
    origin: ORIGIN,
    deadlineMs: 400,
    downAfterMs: 30,
    retryBaseMs: 5,
    retryMaxMs: 20,
    probe: "/.well-known/zu-svc",
  });
  await device.use(RecordClient, { directory: "http://directory.test", dev: true, keep: "memory", name: "upgrade-wake" });
  await device.intercept("keys", { types: WRITES }).use(UpgradeService, { v02City: "v02-city", recarryMs: RECARRY_MS });

  const model = device.upgrade.model({
    city: CITY,
    async submit() {},
    async isCurrentKey() {
      return true;
    },
    async keep(held) {
      device.keys.load({ did: held.did, signer: secretKeySigner(held.secret) });
    },
    olds: async () => [entry],
    readOld: async () => [],
  });

  await model.begin(entry);
  expect(stepOf(model.getSnapshot(), "identity")?.state).toBe("done");
  expect(stepOf(model.getSnapshot(), "identity")?.detail.link).not.toBe("linked");
  expect(polls).toBeGreaterThan(0);

  const afterBegin = polls;

  device.emit("link/state", "retrying", "up", ORIGIN);
  device.emit("link/state", "up", "retrying", ORIGIN);
  device.emit("link/state", "up", "down", "http://other-city.test");
  await new Promise((resolve) => setTimeout(resolve, 40));
  expect(polls).toBe(afterBegin);

  device.emit("link/state", "up", "down", ORIGIN);
  await vi.waitFor(() => expect(polls).toBeGreaterThan(afterBegin));
});
