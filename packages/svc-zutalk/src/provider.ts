import { randomBytes } from "node:crypto";
import { appendFileSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Storage } from "@pol/host";
import {
  Allowance,
  asArray,
  asFailure,
  asObject,
  type CityServiceHub,
  type KeyState,
  type Provider,
  provider,
  Running,
  SvcFailure,
  type UsageBook,
  type Who,
} from "@pol/svc-kit";
import { Cid, decode, resolvePath, type Value, type ValueMap } from "@pol/zu";
import { description } from "./contract.ts";
import { LedgerBook, nextUtcMidnightMs } from "./ledger.ts";
import {
  generateTitlesWithAi,
  mintSonioxKeys,
  type TranscribeContext,
  transcribeSonioxFile,
  translateBatchWithAi,
  type ZutalkToken,
} from "./upstreams.ts";

const GRANT_TYPE = "talk/grant";
const MICROS_PER_CENT = 10_000;
const MAX_UPLOAD_CHUNK_BYTES = 6 * 1024 * 1024;
const MAX_BATCH_LINES = 40;
const MAX_CONTEXT_LINES = 20;
const UPLOAD_IDLE_TTL_MS = 30 * 60_000;

interface UploadJob {
  readonly id: string;
  readonly asker: string;
  readonly wavPath: string;
  size: number;
  updatedAt: number;
  started: boolean;
  done: boolean;
  failed?: string;
  model?: string;
  tokens?: ZutalkToken[];
}

/** Validated runtime configuration for `@pol/svc-zutalk`. */
export interface ZutalkServiceConfig {
  readonly server: string;
  readonly retryMs: number;
  readonly timeoutMs: number;
  readonly who: Who;
  readonly sonioxBase: string;
  readonly sonioxKeyEnv: string;
  readonly asyncModel: string;
  readonly aiBase: string;
  readonly aiModel: string;
  readonly aiKeyEnv: string;
  readonly microsPerSecond: number;
  readonly residentDailyMicros: number;
  readonly asyncSliceMicros: number;
  readonly sonioxPerDay: number;
  readonly citySonioxPerDay: number;
  readonly aiPerDay: number;
  readonly cityAiPerDay: number;
  readonly maxOpenLanes: number;
  readonly maxMintConcurrency: number;
  readonly maxAsyncRunning: number;
  readonly maxAiRunning: number;
  readonly maxAudioBytes: number;
  readonly waitMs: number;
  readonly pollMs: number;
  readonly keepMs: number;
}

/** Options passed to `zutalkProvider`. */
export interface ZutalkProviderOptions {
  readonly config: ZutalkServiceConfig;
  readonly storage: Storage;
  readonly city: string;
  readonly sttKeys: KeyState;
  readonly aiKeys: KeyState;
  readonly hub?: CityServiceHub;
  readonly usage?: UsageBook;
  is(asker: string | undefined, who: Who): boolean;
  maySignGrant(by: string, at: number): boolean;
  readonly now?: () => number;
  readonly fetcher?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly warn?: (message: string) => void;
}

function isValueMap(value: Value | undefined): value is ValueMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) && !Cid.isCid(value);
}

/** Sums active `talk/grant` micro-dollars (`cents * 10_000`) granted to `recipient` in `city` at `nowMs`. */
export function activeGrantMicrosFor(
  storage: Storage,
  city: string,
  maySign: (by: string, at: number) => boolean,
  recipient: string,
  nowMs: number,
): number {
  let total = 0;
  for (const store of storage.holders({ type: GRANT_TYPE, to: city })) {
    const keys = new Set<string>();
    for (const { header } of store.select({ type: GRANT_TYPE, to: city })) {
      keys.add(header.key);
    }
    for (const key of keys) {
      const top = resolvePath(store.atPath(GRANT_TYPE, key), storage.lookup).current[0];
      if (!top || top.header.to !== city || top.header.body === null) continue;
      const at = Number(top.header.at);
      if (!Number.isSafeInteger(at) || !maySign(store.did, at)) continue;
      const bytes = store.getBody(top.header.body);
      if (!bytes) continue;
      let decoded: Value;
      try {
        decoded = decode(bytes);
      } catch {
        continue;
      }
      if (!isValueMap(decoded)) continue;
      const { to, cents, until } = decoded;
      if (
        to === recipient &&
        typeof cents === "number" &&
        Number.isSafeInteger(cents) &&
        cents > 0 &&
        typeof until === "number" &&
        until > nowMs
      ) {
        total += cents * MICROS_PER_CENT;
      }
    }
  }
  return total;
}

function asStrings(raw: unknown, maxItems: number, maxLen = 64): string[] {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: string[] = [];
  for (const item of arr) {
    if (typeof item === "string" && item.trim() !== "") {
      out.push(item.trim().slice(0, maxLen));
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function asKvList(raw: unknown, maxItems: number): Array<{ key: string; value: string }> {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: Array<{ key: string; value: string }> = [];
  for (const item of arr) {
    const o = asObject(item);
    if (o && typeof o.key === "string" && typeof o.value === "string") {
      out.push({ key: o.key.slice(0, 64), value: o.value.slice(0, 256) });
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function asPairList(raw: unknown, maxItems: number): Array<{ source: string; target: string }> {
  const arr = asArray(raw);
  if (!arr) return [];
  const out: Array<{ source: string; target: string }> = [];
  for (const item of arr) {
    const o = asObject(item);
    if (o && typeof o.source === "string" && typeof o.target === "string") {
      out.push({ source: o.source.slice(0, 128), target: o.target.slice(0, 128) });
      if (out.length >= maxItems) break;
    }
  }
  return out;
}

function safeKey(city: string): string {
  return encodeURIComponent(city);
}

/** Builds the `zutalk` provider for `zu-svc`, exposing `idle()` for deterministic test draining. */
export function zutalkProvider(opts: ZutalkProviderOptions): Provider & { idle(): Promise<void> } {
  const { config, storage, city, sttKeys, aiKeys, is } = opts;
  const now = opts.now ?? Date.now;
  const fetcher = opts.fetcher ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  const ledgerPath = join(storage.root, "zutalk", `${safeKey(city)}-ledger.json`);
  const tmpDir = join(storage.root, "zutalk-tmp");
  const ledger = new LedgerBook(ledgerPath, {
    microsPerSecond: config.microsPerSecond,
    maxOpenLanes: config.maxOpenLanes,
    now,
    ...(opts.warn ? { warn: opts.warn } : {}),
  });

  const sonioxDay = new Allowance(86_400_000, now, opts.usage && { book: opts.usage, name: "soniox-day" });
  const aiDay = new Allowance(86_400_000, now, opts.usage && { book: opts.usage, name: "ai-day" });
  const memSonioxUsed = new Map<string, { win: number; count: number }>();
  const memAiUsed = new Map<string, { win: number; count: number }>();
  const mintGate = new Running(config.maxMintConcurrency);
  const aiGate = new Running(config.maxAiRunning);

  const noteUsed = (map: Map<string, { win: number; count: number }>, asker: string, nowMs: number) => {
    const win = Math.floor(nowMs / 86_400_000);
    const prev = map.get(asker);
    map.set(asker, { win, count: prev && prev.win === win ? prev.count + 1 : 1 });
  };

  const readUsed = (bookName: string, map: Map<string, { win: number; count: number }>, asker: string, nowMs: number): number => {
    const win = Math.floor(nowMs / 86_400_000);
    if (opts.usage) {
      return opts.usage.load(bookName, win).get(`p:${asker}`) ?? 0;
    }
    const prev = map.get(asker);
    return prev && prev.win === win ? prev.count : 0;
  };

  const jobs = new Map<string, UploadJob>();
  const work = new Set<Promise<void>>();

  const sweepTmp = (nowMs: number) => {
    for (const [id, job] of jobs) {
      if (!job.started && nowMs - job.updatedAt > UPLOAD_IDLE_TTL_MS) {
        rmSync(job.wavPath, { force: true });
        jobs.delete(id);
      } else if (job.done && nowMs - job.updatedAt > config.keepMs) {
        jobs.delete(id);
      }
    }
    let files: string[];
    try {
      files = readdirSync(tmpDir);
    } catch {
      return;
    }
    for (const name of files) {
      const full = join(tmpDir, name);
      const st = statSync(full, { throwIfNoEntry: false });
      if (st && nowMs - st.mtimeMs > UPLOAD_IDLE_TTL_MS && ![...jobs.values()].some((j) => j.wavPath === full && !j.done)) {
        rmSync(full, { force: true });
      }
    }
  };

  sweepTmp(now());

  const hasAi = (): boolean => aiKeys.key !== undefined || (opts.hub !== undefined && opts.hub.aiChain("fast").length > 0);

  const hasAccess = (asker: string | undefined): boolean => {
    if (asker === undefined) return false;
    if (sttKeys.key === undefined && !hasAi()) {
      return is(asker, "coordinator");
    }
    if (is(asker, config.who)) return true;
    return activeGrantMicrosFor(storage, city, opts.maySignGrant, asker, now()) > 0;
  };

  const balanceOf = (asker: string, nowMs: number) => {
    const isResident = is(asker, "resident");
    const activeGrantMicros = activeGrantMicrosFor(storage, city, opts.maySignGrant, asker, nowMs);
    return {
      isResident,
      activeGrantMicros,
      ...ledger.balance({
        asker,
        isResident,
        activeGrantMicros,
        residentDailyMicros: config.residentDailyMicros,
        nowMs,
      }),
    };
  };

  const dailyReport = (asker: string, nowMs: number) => ({
    sonioxUsed: readUsed("soniox-day", memSonioxUsed, asker, nowMs),
    sonioxLimit: config.sonioxPerDay,
    aiUsed: readUsed("ai-day", memAiUsed, asker, nowMs),
    aiLimit: config.aiPerDay,
    resetsAt: nextUtcMidnightMs(nowMs),
  });

  const runningAsyncCount = () => [...jobs.values()].filter((j) => j.started && !j.done).length;
  const runningAsyncFor = (asker: string) => [...jobs.values()].some((j) => j.asker === asker && j.started && !j.done);

  const calls = provider(
    description,
    {
      async quota(_input, ctx) {
        const asker = ctx.asker ?? "";
        const nowMs = now();
        const bal = balanceOf(asker, nowMs);
        return {
          left: bal.left,
          ...dailyReport(asker, nowMs),
          sttReady: sttKeys.key !== undefined,
          aiReady: hasAi(),
        };
      },

      async live(input, ctx) {
        const asker = ctx.asker ?? "";
        const nowMs = now();
        const sonioxKey = sttKeys.need("Soniox");
        const sessionArg = typeof input.session === "string" && input.session.trim() !== "" ? input.session.trim() : undefined;
        const lanes = typeof input.lanes === "number" || typeof input.lanes === "bigint" ? Number(input.lanes) : 1;
        const count =
          typeof input.count === "number" || typeof input.count === "bigint" ? Math.max(1, Math.min(4, Number(input.count))) : 1;
        const isResident = is(asker, "resident");
        const activeGrantMicros = activeGrantMicrosFor(storage, city, opts.maySignGrant, asker, nowMs);

        const sonioxTakers = [[`p:${asker}`, config.sonioxPerDay] as const, ["city", config.citySonioxPerDay] as const];
        if (sessionArg === undefined) {
          try {
            sonioxDay.check(1, ...sonioxTakers);
          } catch {
            throw new SvcFailure("quota", "daily live caption limit reached");
          }
        }

        const mintTicket = `${asker}:${randomBytes(6).toString("hex")}`;
        return mintGate.run(mintTicket, async () => {
          const claimed =
            sessionArg === undefined
              ? ledger.reserveLive({
                  asker,
                  isResident,
                  activeGrantMicros,
                  residentDailyMicros: config.residentDailyMicros,
                  lanes,
                  count,
                  nowMs,
                })
              : ledger.extendLive({
                  asker,
                  sessionId: sessionArg,
                  isResident,
                  activeGrantMicros,
                  residentDailyMicros: config.residentDailyMicros,
                  count,
                  nowMs,
                });

          if (!claimed.ok) {
            throw new SvcFailure(claimed.reason);
          }

          let keys: string[];
          try {
            keys = await mintSonioxKeys({
              base: config.sonioxBase,
              key: sonioxKey,
              sessionId: claimed.session,
              sessionCapS: claimed.sessionCapS,
              count,
              timeoutMs: config.timeoutMs,
              fetcher,
            });
            sttKeys.worked();
          } catch (err) {
            ledger.rollbackClaim(claimed.session, claimed.claimToken);
            throw asFailure(err, sttKeys);
          }

          if (sessionArg === undefined) {
            sonioxDay.take(...sonioxTakers);
            noteUsed(memSonioxUsed, asker, nowMs);
          }

          return {
            session: claimed.session,
            keys,
            sessionCapS: claimed.sessionCapS,
            left: claimed.left,
            ...dailyReport(asker, nowMs),
          };
        });
      },

      async settle(input, ctx) {
        const asker = ctx.asker ?? "";
        const nowMs = now();
        const sessionId = typeof input.session === "string" ? input.session.trim() : "";
        const usedSeconds = Number(input.usedSeconds ?? 0);
        if (!sessionId || !Number.isFinite(usedSeconds) || usedSeconds < 0) {
          throw new SvcFailure("bad", "invalid settle parameters");
        }
        const res = ledger.settleSession(asker, sessionId, usedSeconds, nowMs);
        if (!res.ok) throw new SvcFailure("gone");
        const bal = balanceOf(asker, nowMs);
        return {
          left: bal.left,
          alreadyClosed: res.alreadyClosed,
        };
      },

      async upload(input, ctx) {
        const asker = ctx.asker ?? "";
        const nowMs = now();
        sweepTmp(nowMs);
        const sonioxKey = sttKeys.need("Soniox");
        const chunk = input.chunk instanceof Uint8Array ? input.chunk : undefined;
        const isDone = input.done === true;
        if (!chunk) throw new SvcFailure("bad", "missing audio chunk");
        if (chunk.byteLength > MAX_UPLOAD_CHUNK_BYTES) throw new SvcFailure("big", "upload chunk exceeds limit");

        const jobIdArg = typeof input.job === "string" && input.job.trim() !== "" ? input.job.trim() : undefined;
        let job: UploadJob;

        if (jobIdArg === undefined) {
          if (runningAsyncFor(asker)) throw new SvcFailure("busy", "another transcription of yours is still running");
          if (runningAsyncCount() >= config.maxAsyncRunning) throw new SvcFailure("busy", "transcription service is busy");
          const sonioxTakers = [[`p:${asker}`, config.sonioxPerDay] as const, ["city", config.citySonioxPerDay] as const];
          try {
            sonioxDay.check(1, ...sonioxTakers);
          } catch {
            throw new SvcFailure("quota", "daily transcription limit reached");
          }
          const isResident = is(asker, "resident");
          const activeGrantMicros = activeGrantMicrosFor(storage, city, opts.maySignGrant, asker, nowMs);
          if (
            !ledger.chargeFixed(
              { asker, isResident, activeGrantMicros, residentDailyMicros: config.residentDailyMicros, nowMs },
              config.asyncSliceMicros,
            )
          ) {
            throw new SvcFailure("quota", "no quota remains for transcription");
          }
          sonioxDay.take(...sonioxTakers);
          noteUsed(memSonioxUsed, asker, nowMs);

          const id = randomBytes(12).toString("hex");
          mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
          const wavPath = join(tmpDir, `${id}.wav`);
          writeFileSync(wavPath, new Uint8Array(0), { mode: 0o600 });
          job = { id, asker, wavPath, size: 0, updatedAt: nowMs, started: false, done: false };
          jobs.set(id, job);
        } else {
          const existing = jobs.get(jobIdArg);
          if (!existing || existing.asker !== asker || existing.started) {
            throw new SvcFailure("gone");
          }
          job = existing;
        }

        if (job.size + chunk.byteLength > config.maxAudioBytes) {
          rmSync(job.wavPath, { force: true });
          jobs.delete(job.id);
          ledger.refundFixed(asker, config.asyncSliceMicros, nowMs);
          throw new SvcFailure("big", `recording exceeds ${config.maxAudioBytes} bytes`);
        }

        if (chunk.byteLength > 0) {
          appendFileSync(job.wavPath, chunk);
          job.size += chunk.byteLength;
        }
        job.updatedAt = nowMs;

        if (isDone) {
          if (job.size <= 44) {
            rmSync(job.wavPath, { force: true });
            jobs.delete(job.id);
            ledger.refundFixed(asker, config.asyncSliceMicros, nowMs);
            throw new SvcFailure("bad", "recording audio is empty");
          }
          job.started = true;
          const model =
            typeof input.model === "string" && input.model.startsWith("stt-async-") ? input.model.slice(0, 32) : config.asyncModel;
          const context: TranscribeContext = {
            model,
            spoken: asStrings(input.spoken, 12, 16),
            topic: typeof input.topic === "string" ? input.topic.slice(0, 200) : "",
            terms: asStrings(input.terms, 200, 128),
            general: asKvList(input.general, 16),
            text: typeof input.text === "string" ? input.text.slice(0, 4_000) : "",
            pairs: asPairList(input.pairs, 100),
          };
          const target = job;
          const task = transcribeSonioxFile({
            base: config.sonioxBase,
            key: sonioxKey,
            wavPath: target.wavPath,
            jobName: `zutalk-${target.id}`,
            context,
            waitMs: config.waitMs,
            pollMs: config.pollMs,
            fetcher,
            sleep,
          })
            .then(
              (tokens) => {
                sttKeys.worked();
                target.model = model;
                target.tokens = tokens;
              },
              (err: unknown) => {
                ledger.refundFixed(asker, config.asyncSliceMicros, now());
                target.failed = asFailure(err, sttKeys).message;
              },
            )
            .finally(() => {
              rmSync(target.wavPath, { force: true });
              target.done = true;
              target.updatedAt = now();
              work.delete(task);
            });
          work.add(task);
        }

        return { job: job.id };
      },

      async job(input, ctx) {
        const asker = ctx.asker ?? "";
        sweepTmp(now());
        const id = typeof input.job === "string" ? input.job : "";
        const found = jobs.get(id);
        if (!found || found.asker !== asker || !found.started) throw new SvcFailure("gone");
        if (!found.done) return { done: false };
        if (found.failed !== undefined) return { done: true, failed: found.failed };
        return {
          done: true,
          ...(found.model ? { model: found.model } : {}),
          tokens: found.tokens ?? [],
        };
      },

      async titles(input, ctx) {
        const asker = ctx.asker ?? "";
        if (!hasAi()) aiKeys.need("AI");
        const excerpt = typeof input.excerpt === "string" ? input.excerpt.trim() : "";
        if (!excerpt) throw new SvcFailure("bad", "excerpt is empty");
        const maxMs = Number(input.maxMs ?? 0);
        if (!Number.isFinite(maxMs) || maxMs < 0) throw new SvcFailure("bad", "invalid maxMs");

        const takers = [[`p:${asker}`, config.aiPerDay] as const, ["city", config.cityAiPerDay] as const];
        try {
          aiDay.check(1, ...takers);
        } catch {
          throw new SvcFailure("quota", "daily AI title limit reached");
        }

        return aiGate.run(`titles:${asker}`, async () => {
          try {
            const out = await generateTitlesWithAi(
              {
                spoken: asStrings(input.spoken, 12, 16),
                topicHint: typeof input.topicHint === "string" ? input.topicHint.slice(0, 256) : "",
                excerpt,
                maxMs,
              },
              {
                aiBase: config.aiBase,
                aiModel: config.aiModel,
                aiKeys,
                ...(opts.hub ? { hub: opts.hub } : {}),
                timeoutMs: Math.max(config.timeoutMs, 30_000),
                fetcher,
              },
            );
            aiDay.take(...takers);
            noteUsed(memAiUsed, asker, now());
            return out;
          } catch (err) {
            throw asFailure(err, aiKeys);
          }
        });
      },

      async translate(input, ctx) {
        const asker = ctx.asker ?? "";
        if (!hasAi()) aiKeys.need("AI");
        const into = asStrings(input.into, 4, 16);
        if (into.length === 0) throw new SvcFailure("bad", "into languages required");

        const rawLines = asArray(input.lines) ?? [];
        if (rawLines.length === 0 || rawLines.length > MAX_BATCH_LINES) {
          throw new SvcFailure("bad", `lines must contain 1..${MAX_BATCH_LINES} entries`);
        }
        const lines: Array<{ id: number; speaker: string; lang: string; text: string }> = [];
        for (const item of rawLines) {
          const o = asObject(item);
          if (!o || typeof o.speaker !== "string" || typeof o.lang !== "string" || typeof o.text !== "string") {
            throw new SvcFailure("bad", "malformed translation line");
          }
          const id = Number(o.id);
          if (!Number.isSafeInteger(id) || id < 0) throw new SvcFailure("bad", "invalid line id");
          lines.push({
            id,
            speaker: o.speaker.slice(0, 32),
            lang: o.lang.slice(0, 16),
            text: o.text.slice(0, 2_000),
          });
        }

        const rawBefore = asArray(input.before) ?? [];
        const before: Array<{ speaker: string; lang: string; text: string }> = [];
        for (const item of rawBefore.slice(0, MAX_CONTEXT_LINES)) {
          const o = asObject(item);
          if (o && typeof o.speaker === "string" && typeof o.lang === "string" && typeof o.text === "string") {
            before.push({
              speaker: o.speaker.slice(0, 32),
              lang: o.lang.slice(0, 16),
              text: o.text.slice(0, 2_000),
            });
          }
        }

        const rawTerms = asArray(input.terms) ?? [];
        const terms: Array<readonly [string, Record<string, string>]> = [];
        for (const item of rawTerms.slice(0, 200)) {
          const o = asObject(item);
          const writtenObj = asObject(o?.written);
          if (o && typeof o.said === "string" && writtenObj) {
            const written: Record<string, string> = {};
            for (const [k, v] of Object.entries(writtenObj)) {
              if (typeof v === "string") written[k.slice(0, 16)] = v.slice(0, 128);
            }
            terms.push([o.said.slice(0, 128), written]);
          }
        }

        const takers = [[`p:${asker}`, config.aiPerDay] as const, ["city", config.cityAiPerDay] as const];
        try {
          aiDay.check(1, ...takers);
        } catch {
          throw new SvcFailure("quota", "daily translation limit reached");
        }

        return aiGate.run(`translate:${asker}`, async () => {
          try {
            const out = await translateBatchWithAi(
              {
                into,
                topic: typeof input.topic === "string" ? input.topic.slice(0, 200) : "",
                terms,
                general: asKvList(input.general, 16),
                background: typeof input.background === "string" ? input.background.slice(0, 2_000) : "",
                pairs: asPairList(input.pairs, 100),
                before,
                lines,
              },
              {
                aiBase: config.aiBase,
                aiModel: config.aiModel,
                aiKeys,
                ...(opts.hub ? { hub: opts.hub } : {}),
                timeoutMs: Math.max(config.timeoutMs, 60_000),
                fetcher,
              },
            );
            aiDay.take(...takers);
            noteUsed(memAiUsed, asker, now());
            return out;
          } catch (err) {
            throw asFailure(err, aiKeys);
          }
        });
      },
    },
    hasAccess,
  );

  return {
    ...calls,
    async idle() {
      await Promise.all([...work]);
    },
  };
}
