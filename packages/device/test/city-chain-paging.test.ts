import type { HeldRecord, RecordQuery } from "@pol/contract/records";
import { bodyCid, INVITE_TYPE, ROLE_TYPE, recordCid, sha256, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import fc from "fast-check";
import { afterEach, expect, test, vi } from "vitest";
import { CityService, type CityView } from "../src/city.ts";
import { ALICE, alice, BOB, bob, CITY, city, make, type Rig, rig, T } from "./rig.ts";

vi.setConfig({ testTimeout: 30_000 });

let activeRig: Rig | undefined;

afterEach(async () => {
  await activeRig?.stop();
  activeRig = undefined;
});

async function heldRecord(
  signer: typeof alice,
  input: { by: string; to: string; type: string; key: string; at: number; prev?: ReturnType<typeof recordCid>[] },
  body: ValueMap,
): Promise<HeldRecord> {
  const header = await signRecord({ ...input, body: bodyCid(body) }, signer);
  return { cid: recordCid(header), header, body };
}

type Op =
  | { readonly tag: "bob-join" }
  | { readonly tag: "bob-admit" }
  | { readonly tag: "alice-curator"; readonly ok: boolean }
  | { readonly tag: "bob-invited" };

async function buildChain(ops: readonly Op[]): Promise<{ roles: HeldRecord[]; invites: HeldRecord[] }> {
  const roles: HeldRecord[] = [];
  const invites: HeldRecord[] = [];
  const joinAlice = await heldRecord(
    alice,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "join-a", at: T },
    {
      who: ALICE,
      kind: "resident",
      ok: true,
    },
  );
  roles.push(joinAlice);
  const admitAlice = await heldRecord(
    city,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "admit-a", at: T + 1, prev: [joinAlice.cid] },
    { who: ALICE, kind: "resident", ok: true },
  );
  roles.push(admitAlice);
  const coordAlice = await heldRecord(
    city,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "coord-a", at: T + 2, prev: [admitAlice.cid] },
    { who: ALICE, kind: "coordinator", ok: true },
  );
  roles.push(coordAlice);

  let bobJoinCid: ReturnType<typeof recordCid> | undefined;
  let step = 3;
  for (const op of ops) {
    const head = roles[roles.length - 1] as HeldRecord;
    const at = T + step;
    step += 1;
    if (op.tag === "bob-join") {
      const r = await heldRecord(
        bob,
        { by: BOB, to: CITY, type: ROLE_TYPE, key: `op-${step}`, at, prev: [head.cid] },
        {
          who: BOB,
          kind: "resident",
          ok: true,
        },
      );
      bobJoinCid = r.cid;
      roles.push(r);
    } else if (op.tag === "bob-admit") {
      const prev = bobJoinCid ? [head.cid, bobJoinCid] : [head.cid];
      const r = await heldRecord(
        city,
        { by: CITY, to: CITY, type: ROLE_TYPE, key: `op-${step}`, at, prev },
        {
          who: BOB,
          kind: "resident",
          ok: true,
        },
      );
      roles.push(r);
    } else if (op.tag === "alice-curator") {
      const r = await heldRecord(
        city,
        { by: CITY, to: CITY, type: ROLE_TYPE, key: `op-${step}`, at, prev: [head.cid] },
        {
          who: ALICE,
          kind: "curator",
          ok: op.ok,
        },
      );
      roles.push(r);
    } else {
      const secret = new Uint8Array(16).fill(step);
      const inv = await heldRecord(
        alice,
        { by: ALICE, to: CITY, type: INVITE_TYPE, key: `inv-${step}`, at },
        {
          hash: sha256(secret),
        },
      );
      invites.push(inv);
      const r = await heldRecord(
        bob,
        { by: BOB, to: CITY, type: ROLE_TYPE, key: `op-${step}`, at: at + 1, prev: [head.cid, inv.cid] },
        { who: BOB, kind: "resident", ok: true, code: secret },
      );
      step += 1;
      roles.push(r);
    }
  }
  return { roles, invites };
}

test("truncated or gapped governance chains stay unloaded until genesis connects", async () => {
  const opArb: fc.Arbitrary<Op> = fc.oneof(
    fc.constant<Op>({ tag: "bob-join" }),
    fc.constant<Op>({ tag: "bob-admit" }),
    fc.record({ tag: fc.constant<"alice-curator">("alice-curator"), ok: fc.boolean() }),
    fc.constant<Op>({ tag: "bob-invited" }),
  );

  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 5 }), fc.integer({ min: 1, max: 7 }), async (ops, rawCut) => {
      const { roles, invites } = await buildChain(ops);
      const cut = ((rawCut - 1) % (roles.length - 1)) + 1;
      let heldRoles = roles.slice(cut);

      const ctx = new Context();
      ctx.provide("store");
      ctx.provide("keys");
      ctx.set("keys", { did: () => ALICE });
      ctx.set("store", {
        query: async (q: RecordQuery) => (q.type === ROLE_TYPE ? heldRoles : q.type === INVITE_TYPE ? invites : []),
      });

      const svc = new CityService(ctx, { city: CITY, label: "本城", freshMs: 5_000 });
      const snapshots: CityView[] = [];
      const off = svc.source.subscribe(() => snapshots.push(svc.source.getSnapshot()));

      ctx.emit("store/batch", heldRoles.map((r) => r.header) as never);
      const partial = await svc.settled();
      expect(partial.loaded).toBe(false);
      expect(partial.resident).toBe(false);

      if (cut >= 2) {
        heldRoles = [roles[0] as HeldRecord, ...roles.slice(cut)];
        ctx.emit("store/batch", [(roles[0] as HeldRecord).header] as never);
        const gapped = await svc.settled();
        expect(gapped.loaded).toBe(false);
      }

      heldRoles = roles;
      ctx.emit("store/batch", roles.slice(0, cut).map((r) => r.header) as never);
      const whole = await svc.settled();
      off();

      expect(whole.loaded).toBe(true);
      expect(whole.resident).toBe(true);
      expect(whole.roles).toContain("coordinator");
      expect(snapshots.filter((s) => s.loaded).every((s) => s.resident)).toBe(true);
    }),
    { numRuns: 25 },
  );
});

test("cold-boot multi-page city/role sync reads all pages before loaded and works offline after reload", async () => {
  activeRig = await rig({ city: true, sync: { page: 2, firstReadMs: 2_000 } });
  const r1 = await make(
    alice,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r1", at: T },
    {
      who: ALICE,
      kind: "resident",
      ok: true,
    },
  );
  const r2 = await make(
    city,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r2", at: T + 1, prev: [recordCid(r1.header)] },
    {
      who: ALICE,
      kind: "resident",
      ok: true,
    },
  );
  const r3 = await make(
    city,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r3", at: T + 2, prev: [recordCid(r2.header)] },
    {
      who: ALICE,
      kind: "curator",
      ok: true,
    },
  );
  const r4 = await make(
    bob,
    { by: BOB, to: CITY, type: ROLE_TYPE, key: "r4", at: T + 3, prev: [recordCid(r3.header)] },
    {
      who: BOB,
      kind: "resident",
      ok: true,
    },
  );
  const r5 = await make(
    city,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r5", at: T + 4, prev: [recordCid(r4.header)] },
    { who: BOB, kind: "resident", ok: true },
  );
  await activeRig.hostGets(r1, r2, r3, r4, r5);

  const seen: CityView[] = [];
  const off = activeRig.device.city.source.subscribe(() => seen.push(activeRig?.device.city.source.getSnapshot() as CityView));
  const refreshed = await activeRig.device.city.refresh();
  off();

  expect(refreshed.loaded).toBe(true);
  expect(refreshed.resident).toBe(true);
  expect(refreshed.roles).toEqual(["curator"]);
  expect(refreshed.residents).toEqual(expect.arrayContaining([ALICE, BOB]));
  expect(seen.filter((s) => s.loaded).every((s) => s.resident)).toBe(true);

  activeRig.online(false);
  const reopened = await activeRig.reopen();
  reopened.city.now();
  const offlineView = await reopened.city.refresh();
  expect(offlineView.loaded).toBe(true);
  expect(offlineView.resident).toBe(true);
  expect(offlineView.roles).toEqual(["curator"]);
});

test("when later city/role pages are delayed past firstReadMs, loaded stays false until genesis arrives", async () => {
  let holdRest = true;
  let sawFirstPage = false;
  activeRig = await rig({
    city: true,
    sync: { page: 2, firstReadMs: 1_500 },
    intercept: async (call, url) => {
      if (call === "GET zu-recs" && url.searchParams.get("type") === ROLE_TYPE) {
        if (!url.searchParams.has("from")) sawFirstPage = true;
        else if (holdRest) await new Promise<void>(() => {});
      }
      return undefined;
    },
  });
  const r1 = await make(
    alice,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r1", at: T },
    {
      who: ALICE,
      kind: "resident",
      ok: true,
    },
  );
  const r2 = await make(
    city,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r2", at: T + 1, prev: [recordCid(r1.header)] },
    {
      who: ALICE,
      kind: "resident",
      ok: true,
    },
  );
  const r3 = await make(
    bob,
    { by: BOB, to: CITY, type: ROLE_TYPE, key: "r3", at: T + 2, prev: [recordCid(r2.header)] },
    {
      who: BOB,
      kind: "resident",
      ok: true,
    },
  );
  await activeRig.hostGets(r1, r2, r3);

  const mid = await activeRig.device.city.refresh();
  expect(sawFirstPage).toBe(true);
  expect(mid.loaded).toBe(false);
  expect(mid.resident).toBe(false);

  holdRest = false;
  await vi.waitFor(
    () => {
      const now = activeRig?.device.city.now();
      expect(now?.loaded).toBe(true);
      expect(now?.resident).toBe(true);
    },
    { timeout: 10_000 },
  );
});
