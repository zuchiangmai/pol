import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import {
  bodyCid,
  fromHex,
  INVITE_TYPE,
  type RecordInput,
  ROLE_TYPE,
  recordCid,
  secretKeySigner,
  sha256,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test, vi } from "vitest";
import { passportCommands } from "../src/commands.ts";
import * as passport from "../src/index.ts";
import { invitationLink } from "../src/index.ts";
import type { PassportModel } from "../src/model.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const citySigner = secretKeySigner(fromHex("11".repeat(32)));
const aliceSigner = secretKeySigner(fromHex("22".repeat(32)));
const bobSigner = secretKeySigner(fromHex("33".repeat(32)));

const contexts: Context[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

async function keep(store: RecordClient, signer: typeof aliceSigner, input: Omit<RecordInput, "body">, body: ValueMap) {
  const header = await signRecord({ ...input, body: bodyCid(body) }, signer);
  await store.accept(header, body);
  return recordCid(header);
}

async function setup(signedIn = true): Promise<{ ctx: Context; store: RecordClient; model: PassportModel }> {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => {
    if (by === CITY) return pub === citySigner.pub;
    if (by === ALICE) return pub === aliceSigner.pub;
    if (by === BOB) return pub === bobSigner.pub;
    return false;
  });
  await ctx.use(KeyService);
  if (signedIn) ctx.keys.load({ did: ALICE, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.use(ProjectionService);
  await ctx.intercept("keys", { types: [ROLE_TYPE, passport.PASSPORT_TYPE] }).use(passport, {
    city: CITY,
    label: "ZuChiangMai",
    heldKey: "",
  });
  const model = ctx.get("model.passport");
  if (!model) throw new Error("missing model.passport");
  return { ctx, store: ctx.store, model };
}

test("passport commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  const { model } = await setup(true);
  expect(checkCommandSchemas("passport", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("passport", model.commands)).toEqual([]);
});

test("passport commands inspect holder, visas, @handle lookup, proof code, joinWith, take, and structured errors", async () => {
  const { store, model } = await setup(true);
  const t0 = Date.now() - 10_000;
  const aliceJoin = await keep(
    store,
    aliceSigner,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r0", at: t0 },
    { who: ALICE, kind: "resident", ok: true },
  );
  const aliceAdmit = await keep(
    store,
    citySigner,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r1", at: t0 + 1, prev: [aliceJoin] },
    { who: ALICE, kind: "resident", ok: true },
  );
  const aliceCoord = await keep(
    store,
    citySigner,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r2", at: t0 + 2, prev: [aliceAdmit] },
    { who: ALICE, kind: "coordinator", ok: true },
  );
  const bobJoin = await keep(
    store,
    bobSigner,
    { by: BOB, to: CITY, type: ROLE_TYPE, key: "r3", at: t0 + 3, prev: [aliceCoord] },
    { who: BOB, kind: "resident", ok: true },
  );
  await keep(
    store,
    aliceSigner,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r4", at: t0 + 4, prev: [bobJoin] },
    { who: BOB, kind: "resident", ok: true },
  );
  await keep(store, bobSigner, { by: BOB, to: CITY, type: "garden/name", key: "bob", at: t0 + 2 }, {});
  await keep(store, bobSigner, { by: BOB, to: CITY, type: "site/card", key: "card", at: t0 + 3 }, { name: "Bob", bio: "", links: [] });

  await vi.waitFor(async () => {
    const shown = await model.commands.show.run({});
    expect(shown.ok).toBe(true);
    if (shown.ok) expect(shown.data.visas.some((v) => v.city === CITY && v.kind === "resident")).toBe(true);
  });

  const visas = await model.commands.listVisas.run({ kind: "resident" });
  expect(visas.ok).toBe(true);
  if (visas.ok) expect(visas.data.visas.map((v) => v.city)).toEqual([CITY]);

  const byHandle = await model.commands.show.run({ who: "@bob" });
  expect(byHandle.ok).toBe(true);
  if (byHandle.ok) {
    expect(byHandle.data.holder.did).toBe(BOB);
    expect(byHandle.data.holder.name).toBe("Bob");
    expect(byHandle.data.visas[0]?.handle).toBe("bob");
  }

  const missing = await model.commands.show.run({ who: "@nobody" });
  expect(missing.ok).toBe(false);
  if (!missing.ok) {
    expect(missing.error.code).toBe("not_found");
    expect(missing.error.nextStep).toBeTruthy();
  }

  const proof = await model.commands.code.run({ city: CITY });
  expect(proof.ok).toBe(true);
  if (proof.ok) {
    const scanned = await model.commands.take.run({ text: proof.data.code });
    expect(scanned.ok).toBe(true);
    if (scanned.ok) {
      expect(scanned.data.kind).toBe("met");
      expect(scanned.data.met?.who).toBe(ALICE);
    }
  }

  const secret = fromHex("aa".repeat(32));
  const invCid = await keep(
    store,
    citySigner,
    { by: CITY, to: CITY, type: INVITE_TYPE, key: "inv1", at: t0 + 4 },
    { hash: sha256(secret), single: true },
  );
  const link = invitationLink("https://zuchiangmai.com", { city: CITY, cid: invCid.toString(), secret: "aa".repeat(32) });
  const joined = await model.commands.joinWith.run({ code: link });
  expect(joined.ok).toBe(true);

  const badJoin = await model.commands.joinWith.run({ code: "not-an-invite" });
  expect(badJoin.ok).toBe(false);
  if (!badJoin.ok) {
    expect(badJoin.error.code).toBe("invalid");
    expect(badJoin.error.nextStep).toBeTruthy();
  }

  const badTake = await model.commands.take.run({ text: "os:ticket:123" });
  expect(badTake.ok).toBe(false);
  if (!badTake.ok) {
    expect(badTake.error.code).toBe("invalid");
    expect(badTake.error.nextStep).toBeTruthy();
  }

  expect(model.commands.leave.confirm).toBe(true);
  const left = await model.commands.leave.run({ city: CITY });
  expect(left).toEqual({ ok: true, data: { city: CITY, left: true } });
});

test("passport code and leave return forbidden with nextStep when signed out", async () => {
  const { model } = await setup(false);
  const shown = await model.commands.show.run({});
  expect(shown.ok).toBe(true);

  const proof = await model.commands.code.run({});
  expect(proof.ok).toBe(false);
  if (!proof.ok) {
    expect(proof.error.code).toBe("forbidden");
    expect(proof.error.nextStep).toBeTruthy();
  }

  const left = await model.commands.leave.run({ city: CITY });
  expect(left.ok).toBe(false);
  if (!left.ok) {
    expect(left.error.code).toBe("forbidden");
    expect(left.error.nextStep).toBeTruthy();
  }
});

test("cold headless passport commands hydrate immediately with a dead host and return not_found for missing invite or seat", async () => {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => {
    if (by === CITY) return pub === citySigner.pub;
    if (by === ALICE) return pub === aliceSigner.pub;
    if (by === BOB) return pub === bobSigner.pub;
    return false;
  });
  await ctx.use(KeyService);
  ctx.keys.load({ did: ALICE, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  const t0 = Date.now() - 10_000;
  const aliceJoin = await keep(
    ctx.store,
    aliceSigner,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r0", at: t0 },
    { who: ALICE, kind: "resident", ok: true },
  );
  const aliceAdmit = await keep(
    ctx.store,
    citySigner,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r1", at: t0 + 1, prev: [aliceJoin] },
    { who: ALICE, kind: "resident", ok: true },
  );
  const bobJoin = await keep(
    ctx.store,
    bobSigner,
    { by: BOB, to: CITY, type: ROLE_TYPE, key: "r2", at: t0 + 2, prev: [aliceAdmit] },
    { who: BOB, kind: "resident", ok: true },
  );
  await keep(
    ctx.store,
    citySigner,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r3", at: t0 + 3, prev: [bobJoin] },
    { who: BOB, kind: "resident", ok: true },
  );
  await keep(ctx.store, bobSigner, { by: BOB, to: CITY, type: "garden/name", key: "bob", at: t0 + 4 }, {});
  await keep(ctx.store, bobSigner, { by: BOB, to: CITY, type: "site/card", key: "card", at: t0 + 5 }, { name: "Bob", bio: "", links: [] });
  ctx.store.want = () => new Promise<void>(() => {});
  await ctx.use(ProjectionService);
  ctx.provide("link");
  ctx.set("link", { state: "down", origin: "https://dead.test" } as never);
  ctx.provide("sync");
  ctx.set("sync", { now: () => new Promise<void>(() => {}), want: () => new Promise<void>(() => {}) } as never);

  await ctx.intercept("keys", { types: [ROLE_TYPE, passport.PASSPORT_TYPE] }).use(passport, {
    city: CITY,
    label: "ZuChiangMai",
    heldKey: "",
  });
  const model = ctx.get("model.passport");
  if (!model) throw new Error("missing model.passport");

  const firstShow = await model.commands.show.run({});
  expect(firstShow.ok).toBe(true);
  if (firstShow.ok) {
    expect(firstShow.data.visas.some((v) => v.city === CITY && v.kind === "resident")).toBe(true);
  }

  const visas = await model.commands.listVisas.run({ kind: "resident" });
  expect(visas.ok).toBe(true);
  if (visas.ok) expect(visas.data.visas.map((v) => v.city)).toEqual([CITY]);

  const byHandle = await model.commands.show.run({ who: "@bob" });
  expect(byHandle.ok).toBe(true);
  if (byHandle.ok) expect(byHandle.data.holder.did).toBe(BOB);

  const missingClaim = await model.commands.claimInvite.run({ city: CITY });
  expect(missingClaim.ok).toBe(false);
  if (!missingClaim.ok) {
    expect(missingClaim.error.code).toBe("not_found");
    expect(missingClaim.error.nextStep).toBeTruthy();
  }

  const missingSeat = await model.commands.acceptReserved.run({ city: CITY, keepHandle: false });
  expect(missingSeat.ok).toBe(false);
  if (!missingSeat.ok) {
    expect(missingSeat.error.code).toBe("not_found");
    expect(missingSeat.error.nextStep).toBeTruthy();
  }
});

test("passport commands declare ret schemas, enforce runtime ret validation, and paginate show and listVisas", async () => {
  const { model } = await setup(true);
  for (const spec of Object.values(model.commands)) {
    expect(spec.ret?.type).toBe("map");
  }

  const mkPage = (city: string, name: string) => ({
    city,
    name,
    about: "",
    hue: 120,
    kind: "resident" as const,
    coordinator: false,
    here: city === "did:zu:c1",
    handle: "alice",
    from: 1_700_000_000_000,
    until: undefined,
    inviter: "",
    busy: false,
    error: "",
    offline: false,
  });

  const cmds = passportCommands({
    booklet: () => ({
      holder: { did: ALICE, name: "Alice" },
      pages: [mkPage("did:zu:c1", "C1"), mkPage("did:zu:c2", "C2"), mkPage("did:zu:c3", "C3")],
      now: 1_700_000_000_000,
    }),
    held: () => null,
    lookup: () => undefined,
    code: async () => "proof",
    joinWith: async () => ({ city: CITY, state: "resident" }),
    claim: async () => undefined,
    settle: async () => undefined,
    ask: async () => undefined,
    take: async () => ({ kind: "city", city: CITY }),
    leave: async () => {},
    signedIn: () => true,
  });

  const s1 = await cmds.show.run({ limit: 2 });
  expect(s1.ok).toBe(true);
  if (!s1.ok) return;
  expect(s1.data.visas.map((v) => v.city)).toEqual(["did:zu:c1", "did:zu:c2"]);
  expect(s1.data.nextCursor).toBe("did:zu:c2");

  const s2 = await cmds.show.run({ limit: 2, cursor: s1.data.nextCursor ?? "" });
  expect(s2.ok).toBe(true);
  if (!s2.ok) return;
  expect(s2.data.visas.map((v) => v.city)).toEqual(["did:zu:c3"]);
  expect(s2.data.nextCursor).toBeUndefined();

  const v1 = await cmds.listVisas.run({ limit: 2 });
  expect(v1.ok).toBe(true);
  if (!v1.ok) return;
  expect(v1.data.visas.map((v) => v.city)).toEqual(["did:zu:c1", "did:zu:c2"]);
  expect(v1.data.nextCursor).toBe("did:zu:c2");

  const v2 = await cmds.listVisas.run({ limit: 2, cursor: v1.data.nextCursor ?? "" });
  expect(v2.ok).toBe(true);
  if (!v2.ok) return;
  expect(v2.data.visas.map((v) => v.city)).toEqual(["did:zu:c3"]);
  expect(v2.data.nextCursor).toBeUndefined();

  const broken: ReturnType<typeof passportCommands> = Reflect.apply(passportCommands, undefined, [
    {
      signedIn: () => true,
      code: async () => JSON.parse("123"),
    },
  ]);
  const rejected = await broken.code.run({});
  expect(rejected.ok).toBe(false);
  if (!rejected.ok) expect(rejected.error.code).toBe("invalid");
});
