import { checkCommandSchemas, checkCommandsOffline } from "@pol/app-kit/testing";
import { LISTING_TYPE, listingBody, WITHDRAWAL_TYPE } from "@pol/contract/market";
import { KeyService, ProjectionService, RecordClient } from "@pol/device";
import { bodyCid, fromHex, type RecordInput, ROLE_TYPE, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import { Context } from "cordis";
import { afterEach, expect, test } from "vitest";
import { pushCommands } from "../src/commands.ts";
import * as push from "../src/index.ts";
import type { PushModel } from "../src/model.ts";

const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const citySigner = secretKeySigner(fromHex("11".repeat(32)));
const aliceSigner = secretKeySigner(fromHex("22".repeat(32)));
const BUNDLE = `(require) => ({ inject: ["views"], grants: { data: { read: ["minutes/note"], write: ["minutes/note"] } }, apply(ctx) {} })`;

const contexts: Context[] = [];
afterEach(async () => {
  for (const ctx of contexts.splice(0)) await ctx.fiber.dispose();
});

async function keep(store: RecordClient, signer: typeof aliceSigner, input: Omit<RecordInput, "body">, body: ValueMap) {
  const header = await signRecord({ ...input, body: bodyCid(body) }, signer);
  await store.accept(header, body);
  return recordCid(header);
}

async function setup(resident = true) {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => {
    if (by === CITY) return pub === citySigner.pub;
    if (by === ALICE) return pub === aliceSigner.pub;
    return false;
  });
  await ctx.use(KeyService);
  ctx.keys.load({ did: ALICE, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  await ctx.use(ProjectionService);
  ctx.provide("services");
  ctx.set("services", { list: () => [], settled: async () => {} } as never);

  if (resident) {
    const t0 = Date.now() - 10_000;
    const join = await keep(
      ctx.store,
      aliceSigner,
      { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r0", at: t0 },
      { who: ALICE, kind: "resident", ok: true },
    );
    await keep(
      ctx.store,
      citySigner,
      { by: CITY, to: CITY, type: ROLE_TYPE, key: "r1", at: t0 + 1, prev: [join] },
      { who: ALICE, kind: "resident", ok: true },
    );
  }

  await ctx.intercept("keys", { types: [LISTING_TYPE, WITHDRAWAL_TYPE] }).use(push, { city: CITY, label: "ZuChiangMai" });
  const model = ctx.get("model.push") as PushModel;
  return { ctx, model };
}

test("push commands pass checkCommandSchemas and checkCommandsOffline with a dead host", async () => {
  const { model } = await setup(true);
  expect(checkCommandSchemas("push", model.commands)).toEqual([]);
  expect(await checkCommandsOffline("push", model.commands)).toEqual([]);
});

test("push commands inspect bytes/string, publish, list, release, unpublish, and return structured errors with nextStep", async () => {
  const { model } = await setup(true);

  const inspectedBytes = await model.commands.inspect.run({
    name: "minutes-1.0.0.js",
    bytes: new TextEncoder().encode(BUNDLE),
  });
  expect(inspectedBytes.ok).toBe(true);
  if (inspectedBytes.ok) expect(inspectedBytes.data.valid).toBe(true);

  const missingCode = await model.commands.inspect.run({ name: "empty.js" });
  expect(missingCode.ok).toBe(false);
  if (!missingCode.ok) {
    expect(missingCode.error.code).toBe("invalid");
    expect(missingCode.error.nextStep).toBeTruthy();
  }

  expect(model.commands.publish.confirm).toBe(true);
  expect(model.commands.release.confirm).toBe(true);
  expect(model.commands.unpublish.confirm).toBe(true);

  const published = await model.commands.publish.run({
    name: "minutes",
    title: "Minutes",
    summary: "Meeting notes",
    version: "1.0.0",
    bytes: new TextEncoder().encode(BUNDLE),
  });
  expect(published.ok).toBe(true);
  if (!published.ok) return;
  expect(published.data.name).toBe("minutes");

  const listed = await model.commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.apps.map((a) => ({ name: a.name, version: a.version, status: a.status }))).toEqual([
      { name: "minutes", version: "1.0.0", status: "published" },
    ]);
  }

  const released = await model.commands.release.run({
    app: "minutes",
    title: "Minutes",
    version: "1.0.1",
    notes: "Bug fixes",
    code: BUNDLE,
  });
  expect(released).toEqual({ ok: true, data: { id: published.data.id, version: "1.0.1" } });

  const dupVersion = await model.commands.release.run({
    app: "minutes",
    title: "Minutes",
    version: "1.0.0",
    code: `${BUNDLE}\n`,
  });
  expect(dupVersion.ok).toBe(false);
  if (!dupVersion.ok) {
    expect(dupVersion.error.code).toBe("conflict");
    expect(dupVersion.error.nextStep).toBeTruthy();
  }

  const withdrawn = await model.commands.unpublish.run({ app: "minutes" });
  expect(withdrawn).toEqual({ ok: true, data: { id: published.data.id, withdrawn: true } });

  const afterWithdraw = await model.commands.list.run({ status: "withdrawn" });
  expect(afterWithdraw.ok).toBe(true);
  if (afterWithdraw.ok) expect(afterWithdraw.data.apps.map((a) => a.name)).toEqual(["minutes"]);

  const restored = await model.commands.unpublish.run({ app: "minutes", withdraw: false });
  expect(restored).toEqual({ ok: true, data: { id: published.data.id, withdrawn: false } });
});

test("push publish returns forbidden with nextStep for non-resident", async () => {
  const { model } = await setup(false);
  const res = await model.commands.publish.run({
    name: "minutes",
    title: "Minutes",
    version: "1.0.0",
    code: BUNDLE,
  });
  expect(res.ok).toBe(false);
  if (!res.ok) {
    expect(res.error.code).toBe("forbidden");
    expect(res.error.nextStep).toBeTruthy();
  }
});

async function setupColdSeeded() {
  const ctx = new Context();
  contexts.push(ctx);
  ctx.on("store/is-key", async (by, pub) => {
    if (by === CITY) return pub === citySigner.pub;
    if (by === ALICE) return pub === aliceSigner.pub;
    return false;
  });
  await ctx.use(KeyService);
  ctx.keys.load({ did: ALICE, signer: aliceSigner });
  await ctx.use(RecordClient, { directory: "http://directory.test", dev: false, keep: "memory", name: "test" });
  const t0 = Date.now() - 10_000;
  const join = await keep(
    ctx.store,
    aliceSigner,
    { by: ALICE, to: CITY, type: ROLE_TYPE, key: "r0", at: t0 },
    { who: ALICE, kind: "resident", ok: true },
  );
  await keep(
    ctx.store,
    citySigner,
    { by: CITY, to: CITY, type: ROLE_TYPE, key: "r1", at: t0 + 1, prev: [join] },
    { who: ALICE, kind: "resident", ok: true },
  );
  await keep(
    ctx.store,
    aliceSigner,
    { by: ALICE, to: CITY, type: LISTING_TYPE, key: "minutes", at: t0 + 2 },
    listingBody({
      name: "minutes",
      title: "Minutes",
      summary: "Meeting notes",
      version: "1.0.0",
      notes: "",
      code: BUNDLE,
      grants: { data: { read: ["minutes/note"], write: ["minutes/note"] } },
      services: [],
      category: "工具",
      icon: "a-sheet",
      color: "blue",
    }),
  );
  ctx.store.want = () => new Promise<void>(() => {});
  await ctx.use(ProjectionService);
  ctx.provide("link");
  ctx.set("link", { state: "down", origin: "https://dead.test" } as never);
  ctx.provide("services");
  ctx.set("services", { list: () => [], settled: () => new Promise<void>(() => {}) } as never);
  await ctx.intercept("keys", { types: [LISTING_TYPE, WITHDRAWAL_TYPE] }).use(push, { city: CITY, label: "ZuChiangMai" });
  return ctx.get("model.push") as PushModel;
}

test("cold headless push commands hydrate locally with a dead host and no UI subscriber", async () => {
  const listed = await (await setupColdSeeded()).commands.list.run({});
  expect(listed.ok).toBe(true);
  if (listed.ok) {
    expect(listed.data.resident).toBe(true);
    expect(listed.data.apps.map((a) => ({ name: a.name, version: a.version, status: a.status }))).toEqual([
      { name: "minutes", version: "1.0.0", status: "published" },
    ]);
  }

  const released = await (await setupColdSeeded()).commands.release.run({
    app: "minutes",
    title: "Minutes",
    version: "1.0.1",
    code: BUNDLE,
  });
  expect(released.ok).toBe(true);
  if (released.ok) expect(released.data.version).toBe("1.0.1");

  const withdrawn = await (await setupColdSeeded()).commands.unpublish.run({ app: "minutes" });
  expect(withdrawn.ok).toBe(true);
  if (withdrawn.ok) expect(withdrawn.data.withdrawn).toBe(true);
});

test("push commands declare runtime-validated ret schemas and paginate list and inspect via limit and cursor", async () => {
  const { model } = await setup(true);
  for (const name of ["list", "inspect", "publish", "release", "unpublish"] as const) {
    expect(model.commands[name].ret).toBeDefined();
  }

  const multiBundle = `(require) => ({
    inject: ["views", "svc.ai", "svc.stt", "svc.art"],
    grants: { data: { read: ["minutes/note"], write: ["minutes/note"] } },
    types: [
      { type: "minutes/a", word: "A", reach: "public", growth: "event" },
      { type: "minutes/b", word: "B", reach: "public", growth: "state" }
    ],
    apply(ctx) {}
  })`;

  const insp1 = await model.commands.inspect.run({ name: "multi.js", code: multiBundle, limit: 2 });
  expect(insp1.ok).toBe(true);
  if (insp1.ok) {
    expect(insp1.data.services).toEqual(["ai", "stt"]);
    expect(insp1.data.types).toEqual(["minutes/a", "minutes/b"]);
    expect(insp1.data.nextCursor).toBe("2");
    const insp2 = await model.commands.inspect.run({
      name: "multi.js",
      code: multiBundle,
      limit: 2,
      cursor: insp1.data.nextCursor ?? "",
    });
    expect(insp2.ok).toBe(true);
    if (insp2.ok) {
      expect(insp2.data.services).toEqual(["art"]);
      expect(insp2.data.types).toEqual([]);
      expect(insp2.data.nextCursor).toBeUndefined();
    }
  }

  for (const slug of ["alpha", "beta", "gamma"]) {
    const pub = await model.commands.publish.run({
      name: slug,
      title: slug.toUpperCase(),
      version: "1.0.0",
      code: BUNDLE,
    });
    expect(pub.ok).toBe(true);
  }

  const page1 = await model.commands.list.run({ limit: 2 });
  expect(page1.ok).toBe(true);
  if (page1.ok) {
    expect(page1.data.apps).toHaveLength(2);
    expect(page1.data.nextCursor).toBe(page1.data.apps[1]?.id);
    const page2 = await model.commands.list.run({ limit: 2, cursor: page1.data.nextCursor ?? "" });
    expect(page2.ok).toBe(true);
    if (page2.ok) {
      expect(page2.data.apps).toHaveLength(1);
      expect(page2.data.nextCursor).toBeUndefined();
      expect([...page1.data.apps, ...page2.data.apps].map((a) => a.name).sort()).toEqual(["alpha", "beta", "gamma"]);
    }
  }

  const brokenId: string = JSON.parse("123");
  const broken = pushCommands({
    snapshot: () => ({
      city: CITY,
      label: "ZuChiangMai",
      loaded: true,
      resident: true,
      myName: "",
      apps: [],
      services: [],
      error: undefined,
    }),
    inspect: async () => ({ file: "x.js", size: 1, text: "", manifest: undefined }),
    publish: async () => brokenId,
    release: async () => {},
    withdraw: async () => {},
  });
  const badOut = await broken.publish.run({ name: "bad", title: "Bad", version: "1.0.0", code: BUNDLE });
  expect(badOut.ok).toBe(false);
  if (!badOut.ok) expect(badOut.error.code).toBe("invalid");
});
