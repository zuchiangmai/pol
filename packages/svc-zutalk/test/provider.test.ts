import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Storage } from "@pol/host";
import { KeyState, usageBook } from "@pol/svc-kit";
import { bodyCid, encode, randomSecretKey, recordCid, secretKeySigner, signRecord, type ValueMap } from "@pol/zu";
import fc from "fast-check";
import { afterEach, expect, test } from "vitest";
import { Config, GRANT_TYPE, LedgerBook, zutalkProvider } from "../src/index.ts";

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

async function putGrant(storage: Storage, cents: number, until: number, to = GUEST, key = "g1", at = 1_000) {
  const signer = secretKeySigner(randomSecretKey());
  const body: ValueMap = { to, cents, until };
  const bCid = bodyCid(body);
  const header = await signRecord({ by: COORD, to: CITY, type: GRANT_TYPE, key, at, prev: [], body: bCid }, signer);
  const cid = recordCid(header);
  const store = storage.person(COORD);
  store.putBody(bCid, encode(body));
  store.put(cid, encode(header), header);
}

test("LedgerBook preserves budget conservation across arbitrary reserve, extend, settle, rollback, and TTL expiry sequences", () => {
  fc.assert(
    fc.property(
      fc.integer({ min: 0, max: 5_000_000 }),
      fc.integer({ min: 0, max: 2_000_000 }),
      fc.array(
        fc.oneof(
          fc.record({ op: fc.constant("reserve" as const), lanes: fc.integer({ min: 1, max: 4 }) }),
          fc.record({ op: fc.constant("extend" as const), idx: fc.nat({ max: 8 }), count: fc.integer({ min: 1, max: 4 }) }),
          fc.record({ op: fc.constant("settle" as const), idx: fc.nat({ max: 8 }), usedS: fc.integer({ min: 0, max: 50_000 }) }),
          fc.record({ op: fc.constant("rollback" as const), idx: fc.nat({ max: 8 }) }),
          fc.record({ op: fc.constant("tick" as const), deltaMs: fc.integer({ min: 1_000, max: 8 * 3_600_000 }) }),
        ),
        { maxLength: 40 },
      ),
      (grantMicros, residentDailyMicros, steps) => {
        const tmp = mkdtempSync(join(tmpdir(), "pol-zutalk-pbt-"));
        try {
          let nowMs = Date.UTC(2026, 10, 28, 1, 0, 0);
          const book = new LedgerBook(join(tmp, "ledger.json"), { microsPerSecond: 50, now: () => nowMs });
          const sessions: string[] = [];
          const tokens: Array<{ session: string; token: string }> = [];

          for (const step of steps) {
            const dayId = Math.floor(nowMs / 86_400_000);
            if (step.op === "tick") {
              nowMs += step.deltaMs;
              book.expireStale(nowMs);
            } else if (step.op === "reserve") {
              const r = book.reserveLive({
                asker: RESIDENT,
                isResident: true,
                activeGrantMicros: grantMicros,
                residentDailyMicros,
                lanes: step.lanes,
                count: step.lanes,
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
                activeGrantMicros: grantMicros,
                residentDailyMicros,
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
            }

            const snap = book.balance({
              asker: RESIDENT,
              isResident: true,
              activeGrantMicros: grantMicros,
              residentDailyMicros,
              nowMs,
            });
            expect(snap.left).toBeGreaterThanOrEqual(0);
            const currentDay = Math.floor(nowMs / 86_400_000);
            if (currentDay === dayId) {
              expect(snap.left).toBeLessThanOrEqual(grantMicros + residentDailyMicros);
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

test("zutalk provider mints live keys, rolls back upstream errors without burning quota, and settles idempotently", async () => {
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
      is: (asker, who) => (who === "resident" ? asker === RESIDENT : who === "coordinator" ? asker === COORD : false),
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
  } finally {
    usage.close();
    storage.close();
  }
});

test("zutalk provider streams chunked WAV upload, preserves token language and context, and deletes local and Soniox files", async () => {
  dir = mkdtempSync(join(tmpdir(), "pol-zutalk-async-"));
  const storage = new Storage(dir);
  const usage = usageBook(dir, CITY, "zutalk");
  try {
    const deletedPaths: string[] = [];
    let uploadedBytes = 0;
    let receivedTranscriptionReq: Record<string, unknown> | undefined;

    const fetcher: typeof fetch = async (input, init) => {
      const url = new URL(String(input));
      const raw = await readInitBody(init);
      if (init?.method === "POST" && url.pathname === "/v1/files") {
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

    const svc = zutalkProvider({
      config: defaultConfig({ sonioxBase: "https://soniox.test", pollMs: 10 }),
      storage,
      city: CITY,
      sttKeys: new KeyState("soniox-key"),
      aiKeys: new KeyState(undefined),
      usage,
      is: (asker, who) => who === "resident" && asker === RESIDENT,
      maySignGrant: () => false,
      fetcher,
      sleep: async () => {},
    });

    const headerChunk = new Uint8Array(48);
    headerChunk.set([1, 2, 3, 4], 0);
    const first = await svc.call("upload", { chunk: headerChunk, done: false }, { asker: RESIDENT, to: CITY });
    const jobId = String(first.job);
    const second = await svc.call(
      "upload",
      {
        job: jobId,
        chunk: new Uint8Array([5, 6, 7, 8]),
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
    expect(uploadedBytes).toBeGreaterThan(56);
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
