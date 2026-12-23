import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import CitiesService from "@pol/host/cities";
import { CityServiceHub, KeyState } from "@pol/svc-kit";
import {
  bodyCid,
  claimCode,
  encode,
  INVITE_TYPE,
  ROLE_TYPE,
  randomSecretKey,
  recordCid,
  resolveSeatDid,
  SEAT_CLAIM_TYPE,
  seatDid,
  seatInviteKey,
  seatLock,
  secretKeySigner,
  sha256,
  signRecord,
  utf8,
  type ValueMap,
} from "@pol/zu";
import { Context, Service } from "cordis";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import {
  type ActiveGrantPurse,
  activeGrantMicrosFor,
  Config,
  collectActiveGrants,
  GRANT_TYPE,
  LedgerBook,
  nextUtcMonthMs,
  zutalkProvider,
} from "../src/index.ts";
import { moneySource } from "../src/meters.ts";
import { transcribeSonioxFile } from "../src/upstreams.ts";

const CITY = "did:zu:cityaaaaaaaaaaaaaaaaaaaa";
const COORD = "did:zu:coordaaaaaaaaaaaaaaaaaaa";
const RESIDENT = "did:zu:residaaaaaaaaaaaaaaaaaaa";
const GUEST = "did:zu:guestaaaaaaaaaaaaaaaaaaa";
const STRANGER = "did:zu:strangeraaaaaaaaaaaaaaaa";

let dir: string | undefined;

afterEach(() => {
  if (dir) {
    rmSync(dir, { recursive: true, force: true });
    dir = undefined;
  }
});

function defaultConfig(overrides: Record<string, unknown> = {}) {
  const res = Config["~standard"].validate(overrides);
  if (res instanceof Promise || "issues" in res) throw new Error("invalid config");
  return res.value;
}

async function readInitBody(init: RequestInit | undefined): Promise<Uint8Array> {
  const b = init?.body;
  if (!b) return new Uint8Array(0);
  if (typeof b === "string") return new TextEncoder().encode(b);
  if (b instanceof Uint8Array) return b;
  if (b instanceof ReadableStream) {
    const chunks: Uint8Array[] = [];
    const reader = b.getReader();
    let total = 0;
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      chunks.push(next.value);
      total += next.value.byteLength;
    }
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const c of chunks) {
      merged.set(c, offset);
      offset += c.byteLength;
    }
    return merged;
  }
  return new Uint8Array(0);
}

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeWavBytes(durationSeconds: number): Uint8Array {
  const sampleRate = 16_000;
  const byteRate = sampleRate * 2;
  const dataBytes = Math.max(2, Math.round(durationSeconds * byteRate));
  const out = new Uint8Array(44 + dataBytes);
  const view = new DataView(out.buffer);
  out.set([0x52, 0x49, 0x46, 0x46], 0);
  view.setUint32(4, 36 + dataBytes, true);
  out.set([0x57, 0x41, 0x56, 0x45], 8);
  out.set([0x66, 0x6d, 0x74, 0x20], 12);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  out.set([0x64, 0x61, 0x74, 0x61], 36);
  view.setUint32(40, dataBytes, true);
  return out;
}

async function putGrant(storage: Storage, cents: number, until: number, to = GUEST, key = "g1", at = 1_000) {
  const signer = secretKeySigner(randomSecretKey());
  const body: ValueMap = { to, cents, until };
  const bCid = bodyCid(body);
  const header = await signRecord({ by: COORD, to: CITY, type: GRANT_TYPE, key, at, prev: [], body: bCid }, signer);
  const cid = recordCid(header);
  const store = storage.person(COORD);
  store.putBody(bCid, encode(body));
  store.put(cid, encode(header), header);
  return cid.toString();
}

test("LedgerBook preserves budget conservation across reserve, warm, extend, settle, rollback, async charge/refund, and month boundaries", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 5_000_000 }),
      fc.integer({ min: 0, max: 5_000_000 }),
      fc.integer({ min: 0, max: 4_000_000 }),
      fc.array(
        fc.oneof(
          fc.record({ op: fc.constant("reserve" as const), lanes: fc.integer({ min: 1, max: 4 }), warm: fc.boolean() }),
          fc.record({ op: fc.constant("extend" as const), idx: fc.nat({ max: 8 }), count: fc.integer({ min: 1, max: 4 }) }),
          fc.record({ op: fc.constant("settle" as const), idx: fc.nat({ max: 8 }), usedS: fc.integer({ min: 0, max: 50_000 }) }),
          fc.record({ op: fc.constant("rollback" as const), idx: fc.nat({ max: 8 }) }),
          fc.record({ op: fc.constant("async" as const), seconds: fc.integer({ min: 1, max: 7_200 }), refund: fc.boolean() }),
          fc.record({ op: fc.constant("ai" as const), micros: fc.integer({ min: 0, max: 1_000 }) }),
          fc.record({ op: fc.constant("tick" as const), deltaMs: fc.integer({ min: 1_000, max: 12 * 86_400_000 }) }),
        ),
        { maxLength: 40 },
      ),
      (grant1Micros, grant2Micros, residentMonthlyMicros, steps) => {
        const tmp = mkdtempSync(join(tmpdir(), "pol-zutalk-pbt-"));
        try {
          const startMs = Date.UTC(2026, 10, 20, 1, 0, 0);
          let nowMs = startMs;
          const g1Until = startMs + 15 * 86_400_000;
          const g2Until = startMs + 90 * 86_400_000;
          const activeGrants = (atMs: number): ActiveGrantPurse[] => {
            const list: ActiveGrantPurse[] = [];
            if (grant1Micros > 0 && g1Until > atMs) {
              list.push({ id: "cid-g1", by: COORD, to: RESIDENT, key: "g1", at: startMs, micros: grant1Micros, until: g1Until });
            }
            if (grant2Micros > 0 && g2Until > atMs) {
              list.push({ id: "cid-g2", by: COORD, to: RESIDENT, key: "g2", at: startMs, micros: grant2Micros, until: g2Until });
            }
            return list;
          };

          const book = new LedgerBook(join(tmp, "ledger.json"), { microsPerSecond: 50, now: () => nowMs });
          const sessions: string[] = [];
          const tokens: Array<{ session: string; token: string }> = [];

          for (const step of steps) {
            const monthBefore = nextUtcMonthMs(nowMs);
            const grantsNow = activeGrants(nowMs);
            if (step.op === "tick") {
              nowMs += step.deltaMs;
              book.expireStale(nowMs);
            } else if (step.op === "reserve") {
              const r = book.reserveLive({
                asker: RESIDENT,
                isResident: true,
                grants: grantsNow,
                residentMonthlyMicros,
                lanes: step.lanes,
                count: step.lanes,
                warm: step.warm,
                nowMs,
              });
              if (r.ok) {
                sessions.push(r.session);
                tokens.push({ session: r.session, token: r.claimToken });
              }
            } else if (step.op === "extend" && sessions.length > 0) {
              const session = sessions[step.idx % sessions.length] as string;
              const r = book.extendLive({
                asker: RESIDENT,
                sessionId: session,
                isResident: true,
                grants: grantsNow,
                residentMonthlyMicros,
                count: step.count,
                nowMs,
              });
              if (r.ok) {
                tokens.push({ session, token: r.claimToken });
              }
            } else if (step.op === "rollback" && tokens.length > 0) {
              const picked = tokens.splice(step.idx % tokens.length, 1)[0];
              if (picked) book.rollbackClaim(picked.session, picked.token);
            } else if (step.op === "settle" && sessions.length > 0) {
              const session = sessions[step.idx % sessions.length] as string;
              const first = book.settleSession(RESIDENT, session, step.usedS, nowMs);
              const second = book.settleSession(RESIDENT, session, step.usedS + 999, nowMs);
              if (first.ok) {
                expect(second.ok).toBe(true);
                if (second.ok) expect(second.alreadyClosed).toBe(true);
              }
            } else if (step.op === "async") {
              const receipt = book.chargeAsync(
                { asker: RESIDENT, isResident: true, grants: grantsNow, residentMonthlyMicros, nowMs },
                step.seconds,
                28,
              );
              if (receipt && step.refund) {
                book.refundAsync(RESIDENT, receipt);
              }
            } else if (step.op === "ai") {
              const receipt = book.chargeAi(
                { asker: RESIDENT, isResident: true, grants: grantsNow, residentMonthlyMicros, nowMs },
                step.micros,
              );
              expect(receipt.totalMicros).toBeLessThanOrEqual(step.micros);
            }

            const grantsAfter = activeGrants(nowMs);
            const activeTotal = grantsAfter.reduce((sum, g) => sum + g.micros, 0);
            const snap = book.balance({
              asker: RESIDENT,
              isResident: true,
              grants: grantsAfter,
              residentMonthlyMicros,
              nowMs,
            });
            expect(snap.left).toBe(snap.residentFree + snap.grantFree);
            expect(snap.residentFree).toBeGreaterThanOrEqual(0);
            expect(snap.residentFree).toBeLessThanOrEqual(residentMonthlyMicros);
            expect(snap.grantFree).toBeGreaterThanOrEqual(0);
            expect(snap.grantFree).toBeLessThanOrEqual(activeTotal);
            if (nextUtcMonthMs(nowMs) === monthBefore) {
              expect(snap.left).toBeLessThanOrEqual(residentMonthlyMicros + activeTotal);
            }
          }
        } finally {
          rmSync(tmp, { recursive: true, force: true });
        }
      },
    ),
    { numRuns: 100 },
  );
}, 15_000);

test("expired grants never swallow newly issued grants, monthly base resets on UTC month rollover, and abandoned sessions charge reservation until reconciled", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-expiry-"));
  const storage = new Storage(dir);
  try {
    let nowMs = Date.UTC(2026, 10, 28, 4, 0, 0);
    let mintedCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (init?.method === "POST" && url.pathname === "/v1/auth/temporary-api-key") {
        mintedCount += 1;
        return jsonResponse(201, { api_key: `temp-key-${mintedCount}` });
      }
      return jsonResponse(404, {});
    };

    await putGrant(storage, 18, nowMs + 86_400_000, GUEST, "g-first", nowMs - 1_000);

    const svc = zutalkProvider({
      config: defaultConfig({ sonioxBase: "https://soniox.test" }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-master-key", () => nowMs),
      aiKeys: new KeyState("ds-key", () => nowMs),
      is: (asker, who) => (who === "resident" ? asker === RESIDENT : who === "coordinator" ? asker === COORD : false),
      maySignGrant: (by) => by === COORD,
      now: () => nowMs,
      fetcher,
    });

    const firstLive = await svc.call("live", { lanes: 2, count: 2 }, { asker: GUEST, to: CITY });
    await svc.call("settle", { session: String(firstLive.session), usedSeconds: 3_600 }, { asker: GUEST, to: CITY });
    const depleted = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    expect(depleted.left).toBe(0);

    nowMs += 2 * 86_400_000;
    await putGrant(storage, 500, nowMs + 30 * 86_400_000, GUEST, "g-second", nowMs);
    const renewedQuota = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    expect(renewedQuota.left).toBe(5_000_000);
    expect(renewedQuota.grantTotal).toBe(5_000_000);
    expect(renewedQuota.grantLeft).toBe(5_000_000);

    const novQuota = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(novQuota.left).toBe(3_600_000);
    expect(novQuota.monthlyLimit).toBe(3_600_000);
    expect(novQuota.monthlyLeft).toBe(3_600_000);

    const warmLive = await svc.call("live", { lanes: 3, count: 3, warm: true }, { asker: RESIDENT, to: CITY });
    expect(Number(warmLive.sessionCapS)).toBe(900);
    expect(warmLive.sonioxUsed).toBe(1);
    await svc.call("settle", { session: String(warmLive.session), usedSeconds: 0 }, { asker: RESIDENT, to: CITY });
    const afterWarmRefund = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(afterWarmRefund.left).toBe(3_600_000);
    expect(afterWarmRefund.sonioxUsed).toBe(0);

    const abandoned = await svc.call("live", { lanes: 1, count: 1 }, { asker: RESIDENT, to: CITY });
    const abandonedSession = String(abandoned.session);
    nowMs = Date.UTC(2026, 10, 30, 18, 0, 0);
    const afterTtl = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(afterTtl.left).toBe(3_600_000 - 1_800 * 50);

    const lateReconcile = await svc.call("settle", { session: abandonedSession, usedSeconds: 600 }, { asker: RESIDENT, to: CITY });
    expect(lateReconcile.alreadyClosed).toBe(false);
    expect(lateReconcile.left).toBe(3_600_000 - 600 * 50);

    nowMs = Date.UTC(2026, 11, 1, 0, 0, 1);
    const decQuota = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(decQuota.left).toBe(3_600_000);
    expect(decQuota.monthlyUsed).toBe(0);
  } finally {
    storage.close();
  }
});

test("zutalk provider mints live keys, rolls back upstream errors without burning quota, settles idempotently, and serves coordinator overview", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-live-"));
  const storage = new Storage(dir);
  try {
    let failMint = false;
    let mintedCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const raw = await readInitBody(init);
      if (init?.method === "POST" && url.pathname === "/v1/auth/temporary-api-key") {
        if (failMint) return jsonResponse(503, { message: "down" });
        mintedCount += 1;
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
        expect(parsed.usage_type).toBe("transcribe_websocket");
        expect(parsed.single_use).toBe(true);
        return jsonResponse(201, { api_key: `temp-key-${mintedCount}` });
      }
      return jsonResponse(404, {});
    };

    const nowMs = Date.UTC(2026, 10, 28, 4, 0, 0);
    await putGrant(storage, 100, nowMs + 86_400_000, GUEST, "g1", nowMs - 1_000);

    const sttKeys = new KeyState("soniox-master-key", () => nowMs);
    const aiKeys = new KeyState("ds-key", () => nowMs);

    const svc = zutalkProvider({
      config: defaultConfig({ sonioxBase: "https://soniox.test" }),
      storage,
      city: CITY,
      sttKeys,
      aiKeys,
      is: (asker, who) => (who === "resident" ? asker === RESIDENT || asker === COORD : who === "coordinator" ? asker === COORD : false),
      maySignGrant: (by) => by === COORD,
      now: () => nowMs,
      fetcher,
    });

    expect(svc.allows?.(RESIDENT)).toBe(true);
    expect(svc.allows?.(GUEST)).toBe(true);
    expect(svc.allows?.(STRANGER)).toBe(false);

    const before = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    expect(before.left).toBe(1_000_000);
    expect(before.maxAsyncPerUser).toBe(5);
    expect(before.sonioxLimit).toBe(1_000_000);
    expect(before.aiLimit).toBe(1_000_000);
    expect(before.sttReady).toBe(true);
    expect(before.aiReady).toBe(true);

    failMint = true;
    await expect(svc.call("live", { lanes: 2, count: 2 }, { asker: GUEST, to: CITY })).rejects.toMatchObject({ word: "busy" });
    const afterFail = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    expect(afterFail.left).toBe(1_000_000);
    expect(afterFail.sonioxUsed).toBe(0);

    failMint = false;
    const leased = await svc.call("live", { lanes: 2, count: 2 }, { asker: GUEST, to: CITY });
    expect(leased.keys).toEqual(["temp-key-1", "temp-key-2"]);
    expect(typeof leased.session).toBe("string");
    expect(leased.sonioxUsed).toBe(1);
    expect(leased.sonioxLimit).toBe(1_000_001);
    expect(leased.aiLimit).toBe(1_000_000);
    expect(Number(leased.sessionCapS)).toBe(1_800);

    const sessionId = String(leased.session);
    const renewed = await svc.call("live", { session: sessionId, count: 1 }, { asker: GUEST, to: CITY });
    expect(renewed.keys).toEqual(["temp-key-3"]);
    expect(renewed.sonioxUsed).toBe(1);

    const settled = await svc.call("settle", { session: sessionId, usedSeconds: 120 }, { asker: GUEST, to: CITY });
    expect(settled.alreadyClosed).toBe(false);
    expect(settled.left).toBe(1_000_000 - 120 * 50);

    const settledAgain = await svc.call("settle", { session: sessionId, usedSeconds: 9_999 }, { asker: GUEST, to: CITY });
    expect(settledAgain.alreadyClosed).toBe(true);
    expect(settledAgain.left).toBe(1_000_000 - 120 * 50);

    await expect(svc.call("overview", {}, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({ word: "deny" });
    const overview = await svc.call("overview", {}, { asker: COORD, to: CITY });
    expect(overview).toMatchObject({
      sttReady: true,
      aiReady: true,
      residentMonthlyMicros: 3_600_000,
      microsPerSecond: 50,
      asyncMicrosPerSecond: 28,
      monthLiveSeconds: 120,
      monthLiveMicros: 6_000,
      monthActiveUsers: 1,
      openLanes: 0,
      recipientUsage: [
        {
          did: GUEST,
          grantTotalMicros: 1_000_000,
          grantUsedMicros: 6_000,
          grantLeftMicros: 994_000,
          monthlyUsedMicros: 0,
          liveSeconds: 120,
          liveMicros: 6_000,
          asyncSeconds: 0,
          asyncMicros: 0,
          aiCalls: 0,
          openLanes: 0,
          lastUsedAt: nowMs,
        },
      ],
    });

    const unconfiguredSvc = zutalkProvider({
      config: defaultConfig(),
      storage,
      city: CITY,
      sttKeys: new KeyState(undefined),
      aiKeys: new KeyState(undefined),
      is: (asker, who) => (who === "resident" ? asker === RESIDENT : false),
      maySignGrant: () => false,
      now: () => nowMs,
      fetcher,
    });
    expect(unconfiguredSvc.allows?.(RESIDENT)).toBe(true);
    expect(unconfiguredSvc.allows?.(STRANGER)).toBe(false);
    const unconfiguredQuota = await unconfiguredSvc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(unconfiguredQuota).toMatchObject({
      left: 3_600_000,
      isResident: true,
      sttReady: false,
      aiReady: false,
    });

    const hub = new CityServiceHub({
      root: dir,
      city: CITY,
      fetcher: async () => jsonResponse(200, { models: [] }),
    });
    await hub.setCredentials("soniox", { key: "hub-soniox-key" });
    const hubSvc = zutalkProvider({
      config: defaultConfig(),
      storage,
      city: CITY,
      sttKeys: new KeyState(undefined),
      aiKeys: new KeyState(undefined),
      hub,
      is: (asker, who) => (who === "resident" ? asker === RESIDENT : false),
      maySignGrant: () => false,
      now: () => nowMs,
      fetcher,
    });
    const hubQuota = await hubSvc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(hubQuota.sttReady).toBe(true);
  } finally {
    storage.close();
  }
});

test("zutalk provider charges async WAV uploads by audio duration, refunds exact pools and daily count on upstream failure, and deletes files", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-async-"));
  const storage = new Storage(dir);
  try {
    const deletedPaths: string[] = [];
    let uploadedBytes = 0;
    let failUpstream = false;
    let receivedTranscriptionReq: Record<string, unknown> | undefined;

    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const raw = await readInitBody(init);
      if (init?.method === "POST" && url.pathname === "/v1/files") {
        if (failUpstream) return jsonResponse(502, { message: "bad gateway" });
        uploadedBytes = raw.byteLength;
        return jsonResponse(201, { id: "file-99" });
      }
      if (init?.method === "POST" && url.pathname === "/v1/transcriptions") {
        receivedTranscriptionReq = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
        return jsonResponse(201, { id: "job-77" });
      }
      if ((!init?.method || init.method === "GET") && url.pathname === "/v1/transcriptions/job-77") {
        return jsonResponse(200, { status: "completed" });
      }
      if ((!init?.method || init.method === "GET") && url.pathname === "/v1/transcriptions/job-77/transcript") {
        return jsonResponse(200, {
          tokens: [
            { text: "Hello ", start_ms: 100, end_ms: 400, speaker: "1", language: "en" },
            { text: "你好", start_ms: 500, end_ms: 900, speaker: 2, language: "zh" },
            { text: "skip-trans", start_ms: 500, end_ms: 900, translation_status: "translation" },
          ],
        });
      }
      if (init?.method === "DELETE") {
        deletedPaths.push(url.pathname);
        return new Response(null, { status: 204 });
      }
      return jsonResponse(404, {});
    };

    const nowMs = Date.UTC(2026, 10, 28, 4, 0, 0);
    await putGrant(storage, 100, nowMs + 86_400_000, RESIDENT, "res-grant", nowMs - 1_000);

    const svc = zutalkProvider({
      config: defaultConfig({ sonioxBase: "https://soniox.test", pollMs: 10, residentMonthlyMicros: 500 }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState(undefined),
      is: (asker, who) => who === "resident" && asker === RESIDENT,
      maySignGrant: (by) => by === COORD,
      now: () => nowMs,
      fetcher,
      sleep: async () => {},
    });

    const tenSecWav = makeWavBytes(10);
    failUpstream = true;
    const failedStart = await svc.call("upload", { chunk: tenSecWav, done: true }, { asker: RESIDENT, to: CITY });
    await svc.idle();
    const failedJob = await svc.call("job", { job: String(failedStart.job) }, { asker: RESIDENT, to: CITY });
    expect(failedJob.done).toBe(true);
    expect(typeof failedJob.failed).toBe("string");

    const afterRefund = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(afterRefund.monthlyLeft).toBe(500);
    expect(afterRefund.grantLeft).toBe(1_000_000);
    expect(afterRefund.sonioxUsed).toBe(0);

    failUpstream = false;
    const mid = 2_000;
    const first = await svc.call("upload", { chunk: tenSecWav.subarray(0, mid), done: false }, { asker: RESIDENT, to: CITY });
    const jobId = String(first.job);
    const second = await svc.call(
      "upload",
      {
        job: jobId,
        chunk: tenSecWav.subarray(mid),
        done: true,
        model: "stt-async-v6",
        spoken: ["en", "zh"],
        topic: "Governance",
        terms: ["Zuzalu", "Cordis"],
        general: [{ key: "domain", value: "protocol" }],
        text: "Weekly sync",
        pairs: [{ source: "城", target: "city" }],
      },
      { asker: RESIDENT, to: CITY },
    );
    expect(second.job).toBe(jobId);
    await svc.idle();

    const finished = await svc.call("job", { job: jobId }, { asker: RESIDENT, to: CITY });
    expect(finished).toEqual({
      done: true,
      model: "stt-async-v6",
      tokens: [
        { text: "Hello ", startMs: 100, endMs: 400, speaker: "1", language: "en" },
        { text: "你好", startMs: 500, endMs: 900, speaker: "2", language: "zh" },
      ],
    });
    const afterSuccess = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(afterSuccess.left).toBe(1_000_500 - 10 * 28);
    expect(afterSuccess.monthlyLeft).toBe(500 - 280);
    expect(afterSuccess.grantLeft).toBe(1_000_000);
    expect(afterSuccess.sonioxUsed).toBe(1);

    expect(uploadedBytes).toBeGreaterThan(tenSecWav.byteLength);
    expect(receivedTranscriptionReq?.model).toBe("stt-async-v6");
    expect(receivedTranscriptionReq?.enable_language_identification).toBe(true);
    expect(receivedTranscriptionReq?.enable_speaker_diarization).toBe(true);
    expect(deletedPaths).toEqual(["/v1/transcriptions/job-77", "/v1/files/file-99"]);

    const tmpDir = join(dir, "zutalk-tmp");
    if (existsSync(tmpDir)) {
      expect(readdirSync(tmpDir)).toEqual([]);
    }
  } finally {
    storage.close();
  }
});

test("zutalk provider generates titles and translates lines with the city's DeepSeek ai key and retries 400 without thinking", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-ai-"));
  const storage = new Storage(dir);
  try {
    let rejectThinkingOnce = true;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const raw = await readInitBody(init);
      const parsed = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
      if (url.pathname === "/deepseek/chat/completions") {
        if (rejectThinkingOnce && parsed.thinking !== undefined) {
          rejectThinkingOnce = false;
          return jsonResponse(400, { error: { message: "thinking unsupported" } });
        }
        const messages = parsed.messages as Array<{ content?: string }> | undefined;
        const sys = messages?.[0]?.content ?? "";
        if (sys.includes("concise, natural titles")) {
          return jsonResponse(200, {
            model: "deepseek-flash",
            choices: [
              {
                finish_reason: "stop",
                message: {
                  content: JSON.stringify({
                    titles: ['  "Chiang Mai Node Sync"  ', "Chiang Mai Node Sync", "Quota Architecture"],
                    tags: [
                      { label: "Zu-Svc", at_ms: 99_000 },
                      { label: "Soniox", at_ms: -5 },
                    ],
                  }),
                },
              },
            ],
          });
        }
        return jsonResponse(200, {
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  lines: [{ id: 0, unclear: false, facts: ["40"], to: { en: "", zh: "每天40次" } }],
                }),
              },
            },
          ],
        });
      }
      return jsonResponse(404, {});
    };

    const svc = zutalkProvider({
      config: defaultConfig({
        aiBase: "https://ai.test/deepseek",
      }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState("ds-key"),
      is: (asker, who) => who === "resident" && asker === RESIDENT,
      maySignGrant: () => false,
      fetcher,
    });

    const titled = await svc.call(
      "titles",
      { spoken: ["en"], topicHint: "infra", excerpt: "[00:01] 40 per day", maxMs: 5_000 },
      { asker: RESIDENT, to: CITY },
    );
    expect(titled).toEqual({
      model: "deepseek-flash",
      titles: ["Chiang Mai Node Sync", "Quota Architecture"],
      tags: [
        { label: "Zu-Svc", atMs: 5_000 },
        { label: "Soniox", atMs: 0 },
      ],
    });

    const translated = await svc.call(
      "translate",
      {
        into: ["en", "zh"],
        topic: "Quota",
        lines: [{ id: 0, speaker: "1", lang: "en", text: "40 times per day" }],
      },
      { asker: RESIDENT, to: CITY },
    );
    expect(translated).toEqual({
      model: "deepseek-flash",
      answers: [{ id: 0, unclear: false, facts: ["40"], to: { en: "", zh: "每天40次" } }],
    });

    const quotaAfterAi = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(quotaAfterAi.left).toBe(3_600_000 - 250 - 50);
    expect(quotaAfterAi.aiUsed).toBe(2);
    expect(quotaAfterAi.aiLimit).toBe(1_000_002);
  } finally {
    storage.close();
  }
});

test("zutalk provider unifies daily limits under duration balance, charges AI into resident/grant pools, and preserves moneySource totals", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-ai-billing-"));
  const storage = new Storage(dir);
  try {
    let failAi = false;
    let mintedCount = 0;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/auth/temporary-api-key") {
        mintedCount += 1;
        return jsonResponse(201, { api_key: `k-${mintedCount}` });
      }
      if (url.pathname === "/v1/files") return jsonResponse(201, { id: "f1" });
      if (url.pathname === "/v1/transcriptions") return jsonResponse(201, { id: "j1" });
      if (url.pathname === "/v1/transcriptions/j1") return jsonResponse(200, { status: "completed" });
      if (url.pathname === "/v1/transcriptions/j1/transcript") {
        return jsonResponse(200, { tokens: [{ text: "hi", start_ms: 0, end_ms: 500 }] });
      }
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.pathname === "/deepseek/chat/completions") {
        if (failAi) return jsonResponse(502, { error: { message: "bad" } });
        const raw = await readInitBody(init);
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as { messages?: Array<{ content?: string }> };
        const sys = parsed.messages?.[0]?.content ?? "";
        if (sys.includes("concise, natural titles")) {
          return jsonResponse(200, {
            model: "deepseek-flash",
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ titles: ["Sync"], tags: [] }) } }],
          });
        }
        return jsonResponse(200, {
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify({ lines: [{ id: 0, unclear: false, facts: [], to: { zh: "好" } }] }) },
            },
          ],
        });
      }
      return jsonResponse(404, {});
    };

    const nowMs = Date.UTC(2026, 10, 28, 4, 0, 0);
    await putGrant(storage, 1, nowMs + 86_400_000, GUEST, "g-early", nowMs - 2_000);
    await putGrant(storage, 100, nowMs + 2 * 86_400_000, GUEST, "g-late", nowMs - 1_000);

    const ledger = new LedgerBook(join(dir, "ledger.json"), { microsPerSecond: 50, now: () => nowMs });
    const svc = zutalkProvider({
      config: defaultConfig({
        sonioxBase: "https://soniox.test",
        aiBase: "https://ai.test/deepseek",
        pollMs: 10,
        residentMonthlyMicros: 300,
        sonioxPerDay: 1,
        citySonioxPerDay: 1,
        aiPerDay: 1,
        cityAiPerDay: 1,
        aiMicrosPerKChars: 250,
        titleMicros: 250,
      }),
      storage,
      city: CITY,
      ledger,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState("ds-key"),
      is: (asker, who) => (who === "resident" ? asker === RESIDENT || asker === COORD : who === "coordinator" ? asker === COORD : false),
      maySignGrant: (by) => by === COORD,
      now: () => nowMs,
      fetcher,
      sleep: async () => {},
    });

    const gLive1 = await svc.call("live", { lanes: 1, count: 1, warm: true }, { asker: GUEST, to: CITY });
    await svc.call("settle", { session: String(gLive1.session), usedSeconds: 0 }, { asker: GUEST, to: CITY });
    const gLive2 = await svc.call("live", { lanes: 1, count: 1, warm: true }, { asker: GUEST, to: CITY });
    await svc.call("settle", { session: String(gLive2.session), usedSeconds: 0 }, { asker: GUEST, to: CITY });
    const secondUpload = await svc.call("upload", { chunk: makeWavBytes(1), done: true }, { asker: GUEST, to: CITY });
    expect(typeof secondUpload.job).toBe("string");
    await svc.idle();

    await svc.call("titles", { excerpt: "guest grant order", maxMs: 1_000 }, { asker: GUEST, to: CITY });
    const guestQuota = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    const guestGrants = guestQuota.grants as Array<{ id: string; key: string; usedMicros: number; leftMicros: number }>;
    const earlyGrantId = String(guestGrants[0]?.id ?? "");
    const lateGrantId = String(guestGrants[1]?.id ?? "");
    expect(guestGrants.map((g) => [g.key, g.usedMicros])).toEqual([
      ["g-early", 278],
      ["g-late", 0],
    ]);
    ledger.chargeAi(
      {
        asker: GUEST,
        isResident: false,
        grants: [
          { id: earlyGrantId, by: COORD, to: GUEST, key: "g-early", at: nowMs - 2_000, micros: 10_000, until: nowMs + 86_400_000 },
          { id: lateGrantId, by: COORD, to: GUEST, key: "g-late", at: nowMs - 1_000, micros: 1_000_000, until: nowMs + 2 * 86_400_000 },
        ],
        residentMonthlyMicros: 300,
        nowMs,
      },
      10_000,
    );
    const guestAfterOverflow = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    const grantsAfterOverflow = guestAfterOverflow.grants as Array<{ key: string; usedMicros: number; leftMicros: number }>;
    expect(grantsAfterOverflow.map((g) => [g.key, g.usedMicros, g.leftMicros])).toEqual([
      ["g-early", 10_000, 0],
      ["g-late", 278, 999_722],
    ]);

    const longText = "a".repeat(4_500);
    await svc.call(
      "translate",
      { into: ["zh"], lines: [{ id: 0, speaker: "1", lang: "en", text: longText }] },
      { asker: RESIDENT, to: CITY },
    );
    const resAfterTranslate = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(resAfterTranslate.left).toBe(0);

    await expect(svc.call("titles", { excerpt: "more speech", maxMs: 1_000 }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({
      word: "quota",
    });
    await expect(
      svc.call("translate", { into: ["zh"], lines: [{ id: 0, speaker: "1", lang: "en", text: "hi" }] }, { asker: RESIDENT, to: CITY }),
    ).rejects.toMatchObject({ word: "quota" });

    failAi = true;
    await expect(svc.call("titles", { excerpt: "should not charge", maxMs: 1_000 }, { asker: COORD, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });
    expect((await svc.call("quota", {}, { asker: COORD, to: CITY })).left).toBe(300);

    failAi = false;
    await svc.call("titles", { excerpt: "coord call 1", maxMs: 1_000 }, { asker: COORD, to: CITY });
    await svc.call("translate", { into: ["zh"], lines: [{ id: 0, speaker: "1", lang: "en", text: "tiny" }] }, { asker: COORD, to: CITY });
    const coordAfterTwo = await svc.call("quota", {}, { asker: COORD, to: CITY });
    expect(coordAfterTwo.left).toBe(0);
    expect(coordAfterTwo.monthlyUsed).toBe(300);

    const freeCfg = zutalkProvider({
      config: defaultConfig({ aiBase: "https://ai.test/deepseek", aiMicrosPerKChars: 0, titleMicros: 0 }),
      storage,
      city: CITY,
      ledger,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState("ds-key"),
      is: (asker, who) => who === "resident" && asker === RESIDENT,
      maySignGrant: () => false,
      now: () => nowMs,
      fetcher,
    });
    await expect(freeCfg.call("titles", { excerpt: "zero cost ok", maxMs: 1_000 }, { asker: RESIDENT, to: CITY })).resolves.toHaveProperty(
      "titles",
    );

    const overview = await svc.call("overview", {}, { asker: COORD, to: CITY });
    expect(overview.monthAiCalls).toBe(6);
    expect(overview.monthAiMicros).toBe(10_850);
    const source = moneySource(
      ledger,
      (t) =>
        t <= nowMs
          ? [
              { id: earlyGrantId, by: COORD, to: GUEST, key: "g-early", at: nowMs - 2_000, micros: 10_000, until: nowMs + 86_400_000 },
              { id: lateGrantId, by: COORD, to: GUEST, key: "g-late", at: nowMs - 1_000, micros: 1_000_000, until: nowMs + 2 * 86_400_000 },
            ]
          : [],
      () => 300,
    );
    expect(source.spentMicros?.(RESIDENT, nowMs)).toBe(300);
    expect(source.spentMicros?.(COORD, nowMs)).toBe(300);
    expect(source.spentMicros?.(GUEST, nowMs)).toBe(10_278);
    expect(source.cityUsed(nowMs)).toBe(10_878);
  } finally {
    storage.close();
  }
});

test("zutalk provider enforces multi-slot per-user and city concurrency for async uploads and AI calls", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-parallel-slots-"));
  const storage = new Storage(dir);
  try {
    let releaseSoniox!: () => void;
    const sonioxBlocker = new Promise<void>((resolve) => {
      releaseSoniox = resolve;
    });
    let releaseAi!: () => void;
    const aiBlocker = new Promise<void>((resolve) => {
      releaseAi = resolve;
    });

    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/files") return jsonResponse(201, { id: "f-slot" });
      if (url.pathname === "/v1/transcriptions") return jsonResponse(201, { id: "j-slot" });
      if (url.pathname === "/v1/transcriptions/j-slot") {
        await sonioxBlocker;
        return jsonResponse(200, { status: "completed" });
      }
      if (url.pathname === "/v1/transcriptions/j-slot/transcript") {
        return jsonResponse(200, { tokens: [{ text: "ok", start_ms: 0, end_ms: 200 }] });
      }
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.pathname === "/deepseek/chat/completions") {
        await aiBlocker;
        const raw = await readInitBody(init);
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as { messages?: Array<{ content?: string }> };
        const sys = parsed.messages?.[0]?.content ?? "";
        if (sys.includes("concise, natural titles")) {
          return jsonResponse(200, {
            model: "deepseek-flash",
            choices: [{ finish_reason: "stop", message: { content: JSON.stringify({ titles: ["Slot"], tags: [] }) } }],
          });
        }
        return jsonResponse(200, {
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: { content: JSON.stringify({ lines: [{ id: 0, unclear: false, facts: [], to: { zh: "槽" } }] }) },
            },
          ],
        });
      }
      return jsonResponse(404, {});
    };

    const nowMs = Date.UTC(2026, 10, 28, 4, 0, 0);
    const svc = zutalkProvider({
      config: defaultConfig({
        sonioxBase: "https://soniox.test",
        aiBase: "https://ai.test/deepseek",
        pollMs: 10,
        maxAsyncPerUser: 2,
        maxAsyncRunning: 3,
        maxAiPerUser: 2,
        maxAiRunning: 3,
      }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState("ds-key"),
      is: (asker, who) => who === "resident" && (asker === RESIDENT || asker === COORD),
      maySignGrant: () => false,
      now: () => nowMs,
      fetcher,
      sleep: async () => {},
    });

    const wav = makeWavBytes(2);
    const openUploads: string[] = [];
    for (let i = 0; i < 4; i++) {
      const opened = await svc.call("upload", { chunk: wav.subarray(0, 100), done: false }, { asker: RESIDENT, to: CITY });
      openUploads.push(String(opened.job));
    }
    await expect(svc.call("upload", { chunk: wav.subarray(0, 100), done: false }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });

    const [open0 = "", open1 = "", open2 = ""] = openUploads;
    const u1 = await svc.call("upload", { job: open0, chunk: wav.subarray(100), done: true }, { asker: RESIDENT, to: CITY });
    const u2 = await svc.call("upload", { job: open1, chunk: wav.subarray(100), done: true }, { asker: RESIDENT, to: CITY });
    expect(u1.job).toBe(open0);
    expect(u2.job).toBe(open1);
    await expect(
      svc.call("upload", { job: open2, chunk: wav.subarray(100), done: true }, { asker: RESIDENT, to: CITY }),
    ).rejects.toMatchObject({ word: "busy" });
    await expect(svc.call("upload", { chunk: wav, done: true }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({ word: "busy" });

    const u3 = await svc.call("upload", { chunk: wav, done: true }, { asker: COORD, to: CITY });
    expect(typeof u3.job).toBe("string");
    await expect(svc.call("upload", { chunk: wav, done: true }, { asker: COORD, to: CITY })).rejects.toMatchObject({ word: "busy" });

    const ai1 = svc.call("titles", { excerpt: "a", maxMs: 500 }, { asker: RESIDENT, to: CITY });
    const ai2 = svc.call(
      "translate",
      { into: ["zh"], lines: [{ id: 0, speaker: "1", lang: "en", text: "a" }] },
      { asker: RESIDENT, to: CITY },
    );
    await expect(svc.call("titles", { excerpt: "b", maxMs: 500 }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({ word: "busy" });
    const ai3 = svc.call("titles", { excerpt: "c", maxMs: 500 }, { asker: COORD, to: CITY });
    await expect(svc.call("titles", { excerpt: "d", maxMs: 500 }, { asker: COORD, to: CITY })).rejects.toMatchObject({ word: "busy" });

    releaseAi();
    await Promise.all([ai1, ai2, ai3]);

    releaseSoniox();
    await svc.idle();
  } finally {
    storage.close();
  }
});

test("transcribeSonioxFile steps polling progressively 1.5s -> 3s -> 5s in production and scales cleanly for fast test pollMs", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-poll-backoff-"));
  const wavPath = join(dir, "sample.wav");
  const { writeFileSync } = await import("node:fs");
  writeFileSync(wavPath, makeWavBytes(1));

  const runSchedule = async (pollMs: number): Promise<number[]> => {
    const tmpWav = join(dir as string, `sample-${pollMs}.wav`);
    writeFileSync(tmpWav, makeWavBytes(1));
    let polls = 0;
    const sleeps: number[] = [];
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/files") return jsonResponse(201, { id: "f-poll" });
      if (url.pathname === "/v1/transcriptions") return jsonResponse(201, { id: "j-poll" });
      if (url.pathname === "/v1/transcriptions/j-poll") {
        polls += 1;
        return jsonResponse(200, { status: polls >= 10 ? "completed" : "processing" });
      }
      if (url.pathname === "/v1/transcriptions/j-poll/transcript") {
        return jsonResponse(200, { tokens: [{ text: "ok", start_ms: 0, end_ms: 100 }] });
      }
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return jsonResponse(404, {});
    };
    await transcribeSonioxFile({
      base: "https://soniox.test",
      key: "k",
      wavPath: tmpWav,
      jobName: "poll-test",
      context: { model: "stt-async-v6", spoken: [], topic: "", terms: [], general: [], text: "", pairs: [] },
      waitMs: 60_000,
      pollMs,
      fetcher,
      sleep: async (ms) => {
        sleeps.push(ms);
      },
    });
    return sleeps;
  };

  expect(await runSchedule(1_500)).toEqual([1_500, 1_500, 3_000, 3_000, 3_000, 3_000, 5_000, 5_000, 5_000]);
  expect(await runSchedule(10)).toEqual([10, 10, 20, 20, 20, 20, 40, 40, 40]);
});

test("talk/grant written to did:seat:<cid> grants access, balance, and overview accounting to claimer after seat/claim", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-seat-"));
  class Records extends Service {
    readonly storage: Storage;
    constructor(ctx: Context, config: { dir: string }) {
      super(ctx, "records");
      this.storage = new Storage(config.dir);
    }
  }
  const ctx = new Context();
  await ctx.use(Records, { dir });
  await ctx.use(CitiesService);

  const storage = ctx.get("records")?.storage as Storage;
  const cities = ctx.get("cities") as CitiesService;
  const signer = secretKeySigner(randomSecretKey());
  const nowMs = Date.now();

  const put = async (by: string, type: string, key: string, body: ValueMap, prev: ReturnType<typeof recordCid>[] = [], at = nowMs) => {
    const header = await signRecord({ by, to: CITY, type, key, at, prev, body: bodyCid(body) }, signer);
    const cid = recordCid(header);
    const store = storage.person(by);
    store.putBody(bodyCid(body), encode(body));
    store.put(cid, encode(header), header);
    return cid;
  };

  try {
    const join = await put(COORD, ROLE_TYPE, "r1", { who: COORD, kind: "resident", ok: true }, [], nowMs - 5_000);
    const admit = await put(CITY, ROLE_TYPE, "r2", { who: COORD, kind: "resident", ok: true }, [join], nowMs - 4_000);
    await put(CITY, ROLE_TYPE, "r3", { who: COORD, kind: "coordinator", ok: true }, [admit], nowMs - 3_000);

    const secret = utf8("zutalk-seat-secret-token-1234567");
    const inviteCid = await put(
      COORD,
      INVITE_TYPE,
      seatInviteKey("guest-seat"),
      { hash: sha256(secret), seat: seatLock(secret), until: nowMs + 86_400_000 },
      [],
      nowMs - 2_000,
    );
    const standIn = seatDid(inviteCid.toString());
    await put(COORD, GRANT_TYPE, "seat-talk-grant", { to: standIn, cents: 250, until: nowMs + 86_400_000 }, [], nowMs - 1_000);

    const resolveDid = (did: string) => resolveSeatDid(cities.state(CITY), did);
    const svc = zutalkProvider({
      config: defaultConfig({ residentMonthlyMicros: 0 }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState("ds-key"),
      is: (asker, who) => who === "coordinator" && asker === COORD,
      maySignGrant: (by) => by === COORD,
      resolveDid,
      now: () => nowMs,
    });

    expect(svc.allows?.(GUEST)).toBe(false);
    expect(activeGrantMicrosFor(storage, CITY, (by) => by === COORD, GUEST, nowMs, resolveDid)).toBe(0);

    await put(GUEST, SEAT_CLAIM_TYPE, inviteCid.toString(), { code: claimCode(secret) }, [], nowMs - 500);

    expect(resolveDid(standIn)).toBe(GUEST);
    expect(svc.allows?.(GUEST)).toBe(true);
    expect(activeGrantMicrosFor(storage, CITY, (by) => by === COORD, GUEST, nowMs, resolveDid)).toBe(2_500_000);
    expect(collectActiveGrants(storage, CITY, (by) => by === COORD, nowMs, undefined, resolveDid).map((g) => g.to)).toEqual([GUEST]);

    const quota = await svc.call("quota", {}, { asker: GUEST, to: CITY });
    expect(quota.grantTotal).toBe(2_500_000);
    expect(quota.grantLeft).toBe(2_500_000);

    const overview = await svc.call("overview", {}, { asker: COORD, to: CITY });
    expect(overview.recipientUsage).toEqual([
      expect.objectContaining({ did: GUEST, grantTotalMicros: 2_500_000, grantLeftMicros: 2_500_000 }),
    ]);
  } finally {
    storage.close();
    await ctx.fiber.dispose();
  }
});

test("translate bisects batch on finish_reason length or malformed JSON instead of failing busy, and handles >120k tokens + strictHints + webhook", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-12h-features-"));
  const storage = new Storage(dir);
  try {
    let receivedBody: Record<string, unknown> | undefined;
    let webhookWoken = false;
    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/auth/temporary-api-key") return jsonResponse(201, { api_key: "k-live" });
      if (url.pathname === "/v1/files") return jsonResponse(201, { id: "f-long" });
      if (url.pathname === "/v1/transcriptions") {
        const raw = await readInitBody(init);
        receivedBody = JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>;
        return jsonResponse(201, { id: "j-long" });
      }
      if (url.pathname === "/v1/transcriptions/j-long") {
        return jsonResponse(200, { status: webhookWoken ? "completed" : "processing" });
      }
      if (url.pathname === "/v1/transcriptions/j-long/transcript") {
        const tokens = Array.from({ length: 130_000 }, (_, i) => ({ text: "w", start_ms: i * 10, end_ms: i * 10 + 5 }));
        return jsonResponse(200, { tokens });
      }
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      if (url.pathname === "/deepseek/chat/completions") {
        const raw = await readInitBody(init);
        const parsed = JSON.parse(new TextDecoder().decode(raw)) as {
          max_tokens?: number;
          messages?: Array<{ content?: string }>;
        };
        expect(parsed.max_tokens).toBe(8_192);
        const userMsg = JSON.parse(parsed.messages?.[1]?.content ?? "{}") as {
          lines: Array<{ id: number; line: { text: string } }>;
        };
        if (userMsg.lines.length > 2) {
          return jsonResponse(200, {
            model: "deepseek-flash",
            choices: [{ finish_reason: "length", message: { content: '{"lines":[{"id":0' } }],
          });
        }
        return jsonResponse(200, {
          model: "deepseek-flash",
          choices: [
            {
              finish_reason: "stop",
              message: {
                content: JSON.stringify({
                  lines: userMsg.lines.map((l) => ({ id: l.id, unclear: false, facts: [], to: { zh: `译-${l.id}` } })),
                }),
              },
            },
          ],
        });
      }
      return jsonResponse(404, {});
    };

    const { writeFileSync } = await import("node:fs");
    const wavPath = join(dir, "long.wav");
    writeFileSync(wavPath, makeWavBytes(2));
    const tokens = await transcribeSonioxFile({
      base: "https://soniox.test",
      key: "k",
      wavPath,
      jobName: "long-job",
      context: { model: "stt-async-v6", spoken: ["en"], strictHints: true, topic: "", terms: [], general: [], text: "", pairs: [] },
      waitMs: 60_000,
      pollMs: 500,
      fetcher,
      sleep: async () => {},
      webhook: {
        url: "https://city.example/.well-known/zutalk-webhook/long-job",
        headerName: "x-zutalk-webhook",
        headerValue: "sec-123",
        async waitNext() {
          webhookWoken = true;
        },
        dispose() {},
      },
    });
    expect(tokens).toHaveLength(130_000);
    expect(receivedBody?.language_hints_strict).toBe(true);
    expect(receivedBody?.webhook_url).toBe("https://city.example/.well-known/zutalk-webhook/long-job");
    expect(receivedBody?.webhook_auth_header_name).toBe("x-zutalk-webhook");
    expect(receivedBody?.webhook_auth_header_value).toBe("sec-123");

    const nowMs = Date.UTC(2026, 10, 28, 4, 0, 0);
    const ledger = new LedgerBook(join(dir, "ledger.json"), { microsPerSecond: 50, now: () => nowMs });
    const svc = zutalkProvider({
      config: defaultConfig({
        sonioxBase: "https://soniox.test",
        aiBase: "https://ai.test/deepseek",
        residentMonthlyMicros: 90_000,
      }),
      storage,
      city: CITY,
      ledger,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState("ds-key"),
      is: (asker, who) => who === "resident" && asker === RESIDENT,
      maySignGrant: () => false,
      now: () => nowMs,
      fetcher,
      sleep: async () => {},
    });

    const out = await svc.call(
      "translate",
      {
        into: ["zh"],
        lines: [
          { id: 0, speaker: "1", lang: "en", text: "a" },
          { id: 1, speaker: "1", lang: "en", text: "b" },
          { id: 2, speaker: "1", lang: "en", text: "c" },
          { id: 3, speaker: "1", lang: "en", text: "d" },
        ],
      },
      { asker: RESIDENT, to: CITY },
    );
    expect(out.answers).toEqual([
      { id: 0, unclear: false, facts: [], to: { zh: "译-0" } },
      { id: 1, unclear: false, facts: [], to: { zh: "译-1" } },
      { id: 2, unclear: false, facts: [], to: { zh: "译-2" } },
      { id: 3, unclear: false, facts: [], to: { zh: "译-3" } },
    ]);

    await svc.call("live", { lanes: 1, count: 1 }, { asker: RESIDENT, to: CITY });
    await expect(svc.call("upload", { chunk: makeWavBytes(1), done: true }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });
  } finally {
    storage.close();
  }
});

test("hub.chat receives 90s translate timeout, 30m rolling live window leaves refine headroom, idle warm releases on demand, and unpayable jobs fail quota", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-rolling-quota-"));
  const storage = new Storage(dir);
  try {
    const hubTimeouts: number[] = [];
    const fakeHub = {
      keyOf: () => "soniox-hub-key",
      aiChain: () => [{ provider: "deepseek", model: "deepseek-chat" }],
      async chat(req: { timeoutMs?: number; messages: ReadonlyArray<{ content: string }> }) {
        hubTimeouts.push(req.timeoutMs ?? 0);
        let userPayload: { lines?: Array<{ id: number }> } | undefined;
        try {
          userPayload = JSON.parse(req.messages[1]?.content ?? "{}") as { lines?: Array<{ id: number }> };
        } catch {
          userPayload = undefined;
        }
        if (userPayload?.lines) {
          return {
            provider: "DeepSeek",
            model: "deepseek-chat",
            text: JSON.stringify({
              lines: userPayload.lines.map((l) => ({ id: l.id, unclear: false, facts: [], to: { zh: `译-${l.id}` } })),
            }),
          };
        }
        return {
          provider: "DeepSeek",
          model: "deepseek-chat",
          text: JSON.stringify({ titles: ["Panel Recap"], tags: [{ label: "Panel", at_ms: 0 }] }),
        };
      },
    };

    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      if (url.pathname === "/v1/auth/temporary-api-key") return jsonResponse(201, { api_key: "k-live" });
      if (url.pathname === "/v1/files") return jsonResponse(201, { id: "f-1" });
      if (url.pathname === "/v1/transcriptions") return jsonResponse(201, { id: "j-1" });
      if (url.pathname === "/v1/transcriptions/j-1") return jsonResponse(200, { status: "completed" });
      if (url.pathname === "/v1/transcriptions/j-1/transcript") {
        return jsonResponse(200, { tokens: [{ text: "hello", start_ms: 0, end_ms: 500, speaker: "1", language: "en" }] });
      }
      if (init?.method === "DELETE") return new Response(null, { status: 204 });
      return jsonResponse(404, {});
    };

    const nowMs = Date.UTC(2026, 11, 11, 7, 0, 0);
    await putGrant(storage, 30, nowMs + 86_400_000, GUEST, "g-rolling", nowMs - 1_000);

    const svc = zutalkProvider({
      config: defaultConfig({
        sonioxBase: "https://soniox.test",
        residentMonthlyMicros: 120_000,
        asyncMicrosPerSecond: 2_800,
      }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-key", () => nowMs),
      aiKeys: new KeyState("ds-key", () => nowMs),
      hub: fakeHub as never,
      is: (asker, who) => (who === "resident" ? asker === RESIDENT : false),
      maySignGrant: (by) => by === COORD,
      now: () => nowMs,
      fetcher,
      sleep: async () => {},
    });

    await svc.call(
      "translate",
      { into: ["zh"], lines: [{ id: 0, speaker: "1", lang: "en", text: "Hello world" }] },
      { asker: GUEST, to: CITY },
    );
    await svc.call("titles", { spoken: ["en"], excerpt: "Hello world", maxMs: 1_000 }, { asker: GUEST, to: CITY });
    expect(hubTimeouts).toEqual([90_000, 30_000]);

    const live = await svc.call("live", { lanes: 2, count: 2 }, { asker: GUEST, to: CITY });
    expect(Number(live.sessionCapS)).toBe(1_800);
    expect(Number(live.left)).toBeGreaterThan(100_000);

    const uploaded = await svc.call("upload", { chunk: makeWavBytes(2), done: true }, { asker: GUEST, to: CITY });
    expect(typeof uploaded.job).toBe("string");
    await svc.idle();

    const warm = await svc.call("live", { lanes: 2, count: 2, warm: true }, { asker: RESIDENT, to: CITY });
    expect(Number(warm.left)).toBe(30_000);
    const residentUpload = await svc.call("upload", { chunk: makeWavBytes(20), done: true }, { asker: RESIDENT, to: CITY });
    expect(typeof residentUpload.job).toBe("string");
    await svc.idle();

    const afterWarmRelease = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(afterWarmRelease.left).toBe(120_000 - 20 * 2_800);
    expect(afterWarmRelease.sonioxUsed).toBe(1);

    await svc.call("live", { lanes: 2, count: 2 }, { asker: RESIDENT, to: CITY });
    await expect(svc.call("upload", { chunk: makeWavBytes(10), done: true }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({
      word: "busy",
    });
    await expect(svc.call("upload", { chunk: makeWavBytes(30), done: true }, { asker: RESIDENT, to: CITY })).rejects.toMatchObject({
      word: "quota",
    });
  } finally {
    storage.close();
  }
});
