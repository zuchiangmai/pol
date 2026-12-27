import { mkdtempSync, rmSync } from "node:fs";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { description as agent } from "@pol/contract/svc/demos";
import { memoryLimits, Quota, QuotaLedger } from "@pol/svc-kit";
import {
  authorize,
  bodyCid,
  CAP_GRANT_TYPE,
  type Cid,
  callService,
  type Description,
  decode,
  descriptionProblem,
  diffWithHost,
  encode,
  fromHex,
  fromJson,
  type Header,
  HOLD_BACK_MS,
  listServices,
  multikeyToDidKey,
  NegentropyStorage,
  NonceStore,
  type RecordInput,
  recordCid,
  type Signer,
  secretKeySigner,
  service,
  signRecord,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { vector } from "../../zu/test/vectors.ts";
import {
  askingDid,
  type CallContext,
  createHandler,
  deliver,
  LiveBus,
  listen,
  type Provider,
  provider,
  requireDid,
  Services,
  Storage,
  SvcFailure,
  staticKeys,
  Unauthorized,
} from "../src/index.ts";
import AuthService from "../src/plugins/auth.ts";
import DidService from "../src/plugins/did.ts";
import HttpService from "../src/plugins/http.ts";
import RecordsService from "../src/plugins/records.ts";
import SvcService from "../src/plugins/registry.ts";

const alice = secretKeySigner(fromHex("9d61b19deffd5a60ba844af492ec2cc44449c5697b326919703bac031cae7f60"));
const bob = secretKeySigner(fromHex("4ccd089b28ff96da9db6c346ec114e0f5b8a319f35aba624da8cf6ed4fb8a6fb"));
const assistantA = secretKeySigner(fromHex("c5aa8df43f9f837bedb7442f31dcb7b166d38535076f094b85ce3a2e0b4458f7"));
const assistantB = secretKeySigner(fromHex("f5e5767cf153319517630f226876b86c8160cc583bc013744c6bf255f5cc0ee5"));

const ALICE = "did:zu:ewvi7nxzyoun6zhxrhs64oiz";
const BOB = "did:zu:bobbobbobbobbobbobbobbob";
const CITY = "did:zu:q4cm5j2xk7hvn3oaz6t2wplb";
const OTHER_CITY = "did:zu:aaaaaaaaaaaaaaaaaaaaaaaa";
const ASSISTANT_A = multikeyToDidKey(assistantA.pub);
const ASSISTANT_B = multikeyToDidKey(assistantB.pub);

const stt = fromJson(vector("svc.json").valid[0].description) as Description;
const ref = { $link: "bafkreibm6jg3ux5qumhcn2b3flc3tyu6dmlb4xa7u5bf44yegnrjhc4yeq" };

const llmDesc = service({
  $type: "svc",
  v: 1,
  name: "llm",
  doc: "Answers prompts and summarizes text.",
  calls: {
    chat: {
      args: { type: "map", req: ["prompt"], fields: { prompt: { type: "string" } } },
      ret: { type: "map", req: ["reply", "asker"], fields: { reply: { type: "string" }, asker: { type: "string" } } },
    },
    admin: {
      args: { type: "map" },
      ret: { type: "map", req: ["ok"], fields: { ok: { type: "boolean" } } },
    },
  },
});

async function makeRecord(signer: Signer, input: Omit<RecordInput, "body">, body: ValueMap | null) {
  const header = await signRecord({ ...input, body: body ? bodyCid(body) : null }, signer);
  const cid = recordCid(header);
  return { header, body, cid, id: cid.toString() };
}

describe("zu-svc did:key + cap/grant pass authentication and verification", () => {
  let root: string;
  let nowMs: number;
  let storage: Storage;
  let live: LiveBus;
  let services: Services;
  let server: Server | undefined;
  let host: string;
  let residents: Set<string>;
  let coordinators: Set<string>;
  let seenContexts: CallContext[];
  let quota: Quota;

  const keys = staticKeys({
    [ALICE]: [alice.pub],
    [BOB]: [bob.pub],
  });

  async function storeRecord(made: { header: Header; body: ValueMap | null; id: string }) {
    const blocks: ValueMap = {};
    if (made.body) blocks[bodyCid(made.body).toString()] = made.body;
    const stat = await deliver({ storage, keys, live }, decode(encode({ recs: [made.header], blocks })));
    expect(stat[made.id]).toBe("ok");
  }

  async function issuePass(opts: {
    by?: string;
    bySigner?: Signer;
    to?: string | undefined;
    key?: string;
    at?: number;
    prev?: Cid[];
    who?: string;
    can: string[];
    end?: number;
  }) {
    const body: ValueMap = {
      who: opts.who ?? ASSISTANT_A,
      can: opts.can,
      ...(opts.end !== undefined ? { end: opts.end } : {}),
    };
    const hasTo = "to" in opts ? opts.to : CITY;
    const rec = await makeRecord(
      opts.bySigner ?? alice,
      {
        by: opts.by ?? ALICE,
        ...(hasTo !== undefined ? { to: hasTo } : {}),
        type: CAP_GRANT_TYPE,
        key: opts.key ?? "pass-1",
        at: opts.at ?? nowMs,
        ...(opts.prev ? { prev: opts.prev } : {}),
      },
      body,
    );
    await storeRecord(rec);
    return rec;
  }

  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "pol-svc-cap-"));
    nowMs = Date.now();
    storage = new Storage(root, { now: () => nowMs });
    live = new LiveBus();
    services = new Services();
    residents = new Set([ALICE, BOB]);
    coordinators = new Set([ALICE]);
    seenContexts = [];

    quota = new Quota({
      ledger: new QuotaLedger(join(root, "quota.sqlite")),
      limits: memoryLimits(),
      grants: () => [],
      residents: () => residents,
      now: () => nowMs,
    });
    const { meter: sttMeter } = quota.register({
      service: "stt",
      id: "jobs",
      label: "STT jobs",
      unit: "jobs",
      window: "day",
      perPerson: 2,
      perCity: 10,
    });
    const { meter: llmMeter } = quota.register({
      service: "llm",
      id: "calls",
      label: "LLM calls",
      unit: "calls",
      window: "day",
      perPerson: 5,
      perCity: 20,
    });

    const sttProv: Provider = {
      description: stt,
      allows: (asker) => asker !== undefined && residents.has(asker),
      wards: {
        start: {
          roles: ["resident"],
          allows: (asker) => asker !== undefined && residents.has(asker),
        },
      },
      async call(call, input, ctx) {
        seenContexts.push(ctx);
        if (call === "start") {
          if (!ctx.asker) throw new SvcFailure("deny");
          sttMeter.take(ctx.asker, 1);
          return { job: `job-${seenContexts.length}` };
        }
        return { done: true, text: `done:${String(input.job)}` };
      },
    };

    const llmProv = provider(
      llmDesc,
      {
        async chat(input, ctx) {
          seenContexts.push(ctx);
          if (!ctx.asker) throw new SvcFailure("deny");
          llmMeter.take(ctx.asker, 1);
          return { reply: `echo:${input.prompt}`, asker: ctx.asker };
        },
        async admin(_input, ctx) {
          seenContexts.push(ctx);
          return { ok: true };
        },
      },
      (asker) => asker !== undefined && residents.has(asker),
      {
        admin: {
          roles: ["coordinator"],
          allows: (asker) => asker !== undefined && coordinators.has(asker),
          reason: "only coordinators may run admin",
        },
      },
    );

    services.load(CITY, sttProv);
    services.load(CITY, llmProv);

    server = await listen(createHandler({ storage, keys, live, services }), 0);
    host = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    if (server) {
      const srv = server;
      server = undefined;
      await new Promise<void>((r) => srv.close(() => r()));
    }
    quota.ledger.close();
    storage.close();
    rmSync(root, { recursive: true, force: true });
  });

  test("checks a delegated demos/threads-subscribe pass (including historical agent/* alias) again before each event", async () => {
    const pass = await issuePass({ can: ["demos/threads-subscribe"], end: nowMs + 10_000 });
    const legacyPass = await issuePass({ key: "pass-legacy-agent", can: ["agent/*"], end: nowMs + 10_000 });
    services.load(CITY, {
      description: agent,
      allows: (asker) => asker === ALICE,
      call: async () => ({}),
      watches: {
        async *"threads-subscribe"(_args, ctx) {
          seenContexts.push(ctx);
          const snapshot = {
            threadId: "thr_1",
            state: "running",
            cursor: 1,
            messages: [],
            events: [],
          };
          yield { ...snapshot, live: { phase: "streaming", text: "first" } };
          nowMs += 11_000;
          yield { ...snapshot, live: { phase: "streaming", text: "secret" } };
        },
      },
    });
    const authorization = await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid });
    const res = await fetch(new URL("/.well-known/zu-svc/demos/threads-subscribe", host), {
      method: "POST",
      headers: { authorization, accept: "text/event-stream", "content-type": "application/cbor" },
      body: encode({ threadId: "thr_1" }).slice(),
    });
    const text = await res.text();
    expect(seenContexts).toEqual([{ asker: ALICE, holder: ASSISTANT_A, cap: pass.id, to: CITY }]);
    expect(text).toContain("first");
    expect(text).toContain('event: error\ndata: "deny"');
    expect(text).not.toContain("secret");

    nowMs -= 11_000;
    const legacyAuth = await authorize(ASSISTANT_A, host, assistantA, { cap: legacyPass.cid });
    const legacyRes = await fetch(new URL("/.well-known/zu-svc/demos/threads-subscribe", host), {
      method: "POST",
      headers: { authorization: legacyAuth, accept: "text/event-stream", "content-type": "application/cbor" },
      body: encode({ threadId: "thr_1" }).slice(),
    });
    const legacyText = await legacyRes.text();
    expect(legacyRes.status).toBe(200);
    expect(legacyText).toContain("first");
    expect(legacyText).toContain('event: error\ndata: "deny"');
    expect(legacyText).not.toContain("secret");
  });

  test("rejects did:key statement without cap with 401 on svcCall and svcList", async () => {
    const authNoCap = await authorize(ASSISTANT_A, host, assistantA);
    await expect(callService(host, "stt", "start", fromJson({ ref }) as never, { authorization: authNoCap })).rejects.toMatchObject({
      status: 401,
    });
    await expect(listServices(host, { authorization: authNoCap })).rejects.toMatchObject({
      status: 401,
    });
  });

  test("allows exact service/call and service/* passes, records giver/holder/cap in CallContext, and charges quota to giver", async () => {
    const pass = await issuePass({ can: ["stt/start", "llm/*"] });
    const input = fromJson({ ref }) as never;

    const res1 = await callService(host, "stt", "start", input, {
      authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
    });
    expect(res1).toEqual({ job: "job-1" });
    expect(seenContexts[0]).toEqual({
      asker: ALICE,
      holder: ASSISTANT_A,
      cap: pass.id,
      to: CITY,
    });

    const chatRes = await callService(
      host,
      "llm",
      "chat",
      { prompt: "hello" },
      { authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }) },
    );
    expect(chatRes).toEqual({ reply: "echo:hello", asker: ALICE });
    expect(seenContexts[1]).toEqual({
      asker: ALICE,
      holder: ASSISTANT_A,
      cap: pass.id,
      to: CITY,
    });

    const adminRes = await callService(
      host,
      "llm",
      "admin",
      {},
      { authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }) },
    );
    expect(adminRes).toEqual({ ok: true });

    await callService(host, "stt", "start", input, {
      authorization: await authorize(ALICE, host, alice),
    });

    await expect(
      callService(host, "stt", "start", input, {
        authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
      }),
    ).rejects.toMatchObject({ err: "full", status: 429 });

    const people = quota.people();
    const aliceRow = people.find((p) => p.did === ALICE);
    expect(aliceRow?.full).toContain("stt.jobs");
    expect(people.find((p) => p.did === ASSISTANT_A)).toBeUndefined();
  });

  test("denies disallowed calls, expired end, wrong who, and wrong city to with 403 deny", async () => {
    const scopedPass = await issuePass({ key: "p-scoped", can: ["stt/get"] });
    await expect(
      callService(host, "stt", "start", fromJson({ ref }) as never, {
        authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: scopedPass.cid }),
      }),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    expect(
      await callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: scopedPass.cid }),
        },
      ),
    ).toEqual({ done: true, text: "done:j1" });

    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(ASSISTANT_B, host, assistantB, { cap: scopedPass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(BOB, host, bob, { cap: scopedPass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    const expiringPass = await issuePass({ key: "p-exp", can: ["stt/get"], end: nowMs + 10_000 });
    expect(
      await callService(
        host,
        "stt",
        "get",
        { job: "j2" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: expiringPass.cid }),
        },
      ),
    ).toEqual({ done: true, text: "done:j2" });

    nowMs += 10_000;
    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j2" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: expiringPass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });
    await expect(
      listServices(host, {
        authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: expiringPass.cid }),
      }),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    const wrongCityPass = await issuePass({ key: "p-city", to: OTHER_CITY, can: ["stt/get"] });
    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j3" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: wrongCityPass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    const globalPass = await issuePass({ key: "p-no-to", to: undefined, can: ["stt/get"] });
    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j3" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: globalPass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });
  });

  test("rejects replaced passes, removed passes, and held-back passes with 403 deny", async () => {
    const v1 = await issuePass({ key: "p-lifecycle", at: nowMs, can: ["stt/start", "stt/get"] });
    expect(
      await callService(host, "stt", "start", fromJson({ ref }) as never, {
        authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: v1.cid }),
      }),
    ).toHaveProperty("job");

    const v2 = await issuePass({
      key: "p-lifecycle",
      at: nowMs + 1,
      prev: [v1.cid],
      can: ["stt/get"],
    });

    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: v1.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    await expect(
      callService(host, "stt", "start", fromJson({ ref }) as never, {
        authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: v2.cid }),
      }),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    expect(
      await callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: v2.cid }),
        },
      ),
    ).toEqual({ done: true, text: "done:j1" });

    const tombstone = await makeRecord(
      alice,
      {
        by: ALICE,
        to: CITY,
        type: CAP_GRANT_TYPE,
        key: "p-lifecycle",
        at: nowMs + 2,
        prev: [v2.cid],
      },
      null,
    );
    await storeRecord(tombstone);

    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: v2.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j1" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: tombstone.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    const futurePass = await issuePass({
      key: "p-future",
      at: nowMs + HOLD_BACK_MS + 30_000,
      can: ["stt/get"],
    });
    await expect(
      callService(
        host,
        "stt",
        "get",
        { job: "j-future" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: futurePass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    nowMs += 30_001;
    expect(
      await callService(
        host,
        "stt",
        "get",
        { job: "j-future" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: futurePass.cid }),
        },
      ),
    ).toEqual({ done: true, text: "done:j-future" });
  });

  test("enforces late-binding giver standing when giver loses role or leaves city without touching pass", async () => {
    const pass = await issuePass({ key: "p-standing", can: ["llm/*"] });

    expect(
      await callService(
        host,
        "llm",
        "admin",
        {},
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
        },
      ),
    ).toEqual({ ok: true });

    coordinators.delete(ALICE);
    await expect(
      callService(
        host,
        "llm",
        "admin",
        {},
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });

    expect(
      await callService(
        host,
        "llm",
        "chat",
        { prompt: "still resident" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
        },
      ),
    ).toEqual({ reply: "echo:still resident", asker: ALICE });

    residents.delete(ALICE);
    await expect(
      callService(
        host,
        "llm",
        "chat",
        { prompt: "left city" },
        {
          authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
        },
      ),
    ).rejects.toMatchObject({ err: "deny", status: 403 });
  });

  test("narrows GET /.well-known/zu-svc to calls allowed by both the pass and the giver standing", async () => {
    const pass = await issuePass({ key: "p-list", can: ["stt/get", "llm/*"] });

    const listed1 = await listServices(host, {
      authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
    });
    expect(Object.keys(listed1.svcs).sort()).toEqual(["llm", "stt"]);
    const sttNarrowed = listed1.blocks[listed1.svcs.stt?.toString() as string] as Description;
    const llmFull = listed1.blocks[listed1.svcs.llm?.toString() as string] as Description;
    expect(descriptionProblem(sttNarrowed)).toBeUndefined();
    expect(Object.keys(sttNarrowed.calls)).toEqual(["get"]);
    expect(Object.keys(llmFull.calls).sort()).toEqual(["admin", "chat"]);

    coordinators.delete(ALICE);
    const listed2 = await listServices(host, {
      authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
    });
    const llmNarrowed = listed2.blocks[listed2.svcs.llm?.toString() as string] as Description;
    expect(descriptionProblem(llmNarrowed)).toBeUndefined();
    expect(Object.keys(llmNarrowed.calls)).toEqual(["chat"]);

    residents.delete(ALICE);
    const listed3 = await listServices(host, {
      authorization: await authorize(ASSISTANT_A, host, assistantA, { cap: pass.cid }),
    });
    expect(Object.keys(listed3.svcs)).toEqual([]);
  });

  test("blocks pass statements from reading private me/* records or authenticating on non-service endpoints", async () => {
    const pass = await issuePass({ key: "p-priv", can: ["stt/*", "llm/*"] });
    const priv = await makeRecord(
      alice,
      { by: ALICE, type: "me/box", key: "secret-1", at: nowMs + 1 },
      { v: 1, box: new Uint8Array([9, 9, 9]) },
    );
    const pub = await makeRecord(alice, { by: ALICE, to: CITY, type: "ev/event", key: "ev-1", at: nowMs + 2 }, { title: "Open" });
    await storeRecord(priv);
    await storeRecord(pub);

    const recsExplicitUrl = `${host}/.well-known/zu-recs?by=${ALICE}&type=me/box`;
    const recsExplicitRes = await fetch(recsExplicitUrl, {
      headers: { authorization: await authorize(ASSISTANT_A, recsExplicitUrl, assistantA, { cap: pass.cid }) },
    });
    expect(recsExplicitRes.status).toBe(401);

    const giverWithCapRes = await fetch(recsExplicitUrl, {
      headers: { authorization: await authorize(ALICE, recsExplicitUrl, alice, { cap: pass.cid }) },
    });
    expect(giverWithCapRes.status).toBe(401);

    const recsBroadUrl = `${host}/.well-known/zu-recs?by=${ALICE}&all`;
    const recsBroadRes = await fetch(recsBroadUrl, {
      headers: { authorization: await authorize(ASSISTANT_A, recsBroadUrl, assistantA, { cap: pass.cid }) },
    });
    expect(recsBroadRes.status).toBe(401);

    await expect(
      diffWithHost(`${host}/.well-known/zu-diff`, { by: ALICE, type: "me/box" }, NegentropyStorage.of([]), {
        fetch: async (input, init) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          const headers = new Headers(init?.headers);
          headers.set("authorization", await authorize(ASSISTANT_A, url, assistantA, { cap: pass.cid }));
          return fetch(input, { ...init, headers });
        },
      }),
    ).rejects.toThrow();

    const liveUrlExplicit = `${host}/.well-known/zu-live?by=${ALICE}&type=me/box`;
    const liveRes = await fetch(liveUrlExplicit, {
      headers: { authorization: await authorize(ASSISTANT_A, liveUrlExplicit, assistantA, { cap: pass.cid }) },
    });
    expect(liveRes.status).toBe(401);

    const packUrl = `${host}/.well-known/zu-pack`;
    const packRes = await fetch(packUrl, {
      method: "POST",
      headers: {
        "content-type": "application/cbor",
        authorization: await authorize(ASSISTANT_A, packUrl, assistantA, { cap: pass.cid }),
      },
      body: encode({ cids: [priv.id, pub.id] }).slice(),
    });
    expect(packRes.status).toBe(401);

    const authOpts = { isCurrentKey: keys.isCurrentKey, nonces: new NonceStore() };
    const passReq = new Request(recsExplicitUrl, {
      headers: { authorization: await authorize(ASSISTANT_A, recsExplicitUrl, assistantA, { cap: pass.cid }) },
    });
    await expect(askingDid(passReq, authOpts)).rejects.toBeInstanceOf(Unauthorized);
    await expect(requireDid(passReq, authOpts)).rejects.toBeInstanceOf(Unauthorized);
  });

  test("verifies cap/grant passes through Cordis SvcService + RecordsService plugin stack", async () => {
    class SilentHttp extends HttpService {
      override async *[Service.init](): AsyncGenerator<() => void, void, unknown> {
        yield () => {};
      }
    }
    const pluginDir = mkdtempSync(join(tmpdir(), "pol-svc-plugin-"));
    const ctx = new Context();
    try {
      await ctx.use(SilentHttp, { port: 0, hostname: "127.0.0.1", origins: ["https://city.test"] });
      await ctx.use(DidService, {
        data: pluginDir,
        directory: "https://plc.test",
        dev: true,
        ttlMs: 60_000,
        maxStaleMs: 86_400_000,
        maxStaleAuthMs: 86_400_000,
        timeoutMs: 5_000,
      });
      await ctx.use(AuthService, {
        relayRooms: 16,
        relayBytes: 1_048_576,
        relayPerClient: 4,
      });
      await ctx.use(RecordsService, {
        data: pluginDir,
        maxOpenStores: 16,
        newPeopleBurst: 16,
        newPeoplePerHour: 16,
      });
      await ctx.use(SvcService);

      ctx.svc.provide(
        CITY,
        provider(llmDesc, {
          async chat(input, callCtx) {
            return { reply: input.prompt, asker: `${callCtx.asker}|${callCtx.holder}` };
          },
          async admin() {
            return { ok: true };
          },
        }),
      );

      const passBody: ValueMap = { who: ASSISTANT_A, can: ["llm/chat"] };
      const passHeader = await signRecord(
        { by: ALICE, to: CITY, type: CAP_GRANT_TYPE, key: "cordis-pass", at: Date.now(), body: bodyCid(passBody) },
        alice,
      );
      const passCid = recordCid(passHeader);
      const stat = await deliver(
        { storage: ctx.records.storage, keys },
        decode(encode({ recs: [passHeader], blocks: { [bodyCid(passBody).toString()]: passBody } })),
      );
      expect(stat[passCid.toString()]).toBe("ok");

      const out = await callService(
        "https://city.test",
        "llm",
        "chat",
        { prompt: "via-cordis" },
        {
          authorization: await authorize(ASSISTANT_A, "https://city.test", assistantA, { cap: passCid }),
          fetch: (input, init) => ctx.http.answer(new Request(input, init)),
        },
      );
      expect(out).toEqual({ reply: "via-cordis", asker: `${ALICE}|${ASSISTANT_A}` });
    } finally {
      await ctx.fiber.dispose();
      rmSync(pluginDir, { recursive: true, force: true });
    }
  });
});
