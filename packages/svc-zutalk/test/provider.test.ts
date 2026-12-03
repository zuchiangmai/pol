import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { CityServiceHub, KeyState, usageBook } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { type ActiveGrantPurse, Config, GRANT_TYPE, LedgerBook, nextUtcMonthMs, zutalkProvider } from "../src/index.ts";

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
});

test("expired grants never swallow newly issued grants, monthly base resets on UTC month rollover, and abandoned sessions charge reservation until reconciled", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-expiry-"));
  const storage = new Storage(dir);
  const usage = usageBook(dir, CITY, "zutalk");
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

    await putGrant(storage, 100, nowMs + 86_400_000, GUEST, "g-first", nowMs - 1_000);

    const svc = zutalkProvider({
      config: defaultConfig({ sonioxBase: "https://soniox.test" }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-master-key", () => nowMs),
      aiKeys: new KeyState("ds-key", () => nowMs),
      usage,
      is: (asker, who) => (who === "resident" ? asker === RESIDENT : who === "coordinator" ? asker === COORD : false),
      maySignGrant: (by) => by === COORD,
      now: () => nowMs,
      fetcher,
    });

    const firstLive = await svc.call("live", { lanes: 2, count: 2 }, { asker: GUEST, to: CITY });
    await svc.call("settle", { session: String(firstLive.session), usedSeconds: 20_000 }, { asker: GUEST, to: CITY });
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
    expect(afterTtl.left).toBe(3_600_000 - 10_800 * 50);

    const lateReconcile = await svc.call("settle", { session: abandonedSession, usedSeconds: 600 }, { asker: RESIDENT, to: CITY });
    expect(lateReconcile.alreadyClosed).toBe(false);
    expect(lateReconcile.left).toBe(3_600_000 - 600 * 50);

    nowMs = Date.UTC(2026, 11, 1, 0, 0, 1);
    const decQuota = await svc.call("quota", {}, { asker: RESIDENT, to: CITY });
    expect(decQuota.left).toBe(3_600_000);
    expect(decQuota.monthlyUsed).toBe(0);
  } finally {
    usage.close();
    storage.close();
  }
});

test("zutalk provider mints live keys, rolls back upstream errors without burning quota, settles idempotently, and serves coordinator overview", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-live-"));
  const storage = new Storage(dir);
  const usage = usageBook(dir, CITY, "zutalk");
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
      usage,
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
    expect(Number(leased.sessionCapS)).toBe(10_000);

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
    usage.close();
    storage.close();
  }
});

test("zutalk provider charges async WAV uploads by audio duration, refunds exact pools and daily count on upstream failure, and deletes files", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-async-"));
  const storage = new Storage(dir);
  const usage = usageBook(dir, CITY, "zutalk");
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
      usage,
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
    usage.close();
    storage.close();
  }
});

test("zutalk provider generates titles and translates lines with the city's DeepSeek ai key and retries 400 without thinking", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-ai-"));
  const storage = new Storage(dir);
  const usage = usageBook(dir, CITY, "zutalk");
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
      usage,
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
  } finally {
    usage.close();
    storage.close();
  }
});
