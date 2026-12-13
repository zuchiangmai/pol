import { randomBytes } from "node:crypto";
import { appendFileSync, closeSync, mkdirSync, openSync, readdirSync, readSync, rmSync, statSync, writeFileSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import type { Storage } from "@pol/host";
import {
  type AiBilling,
  type AiBudget,
  asArray,
  asFailure,
  asObject,
  billingAttempt,
  ChargedFailure,
  type CityServiceHub,
  type KeyState,
  type Meter,
  memoryQuota,
  type Provider,
  ProviderError,
  provider,
  Running,
  runTranscription,
  SvcFailure,
  startMedia,
  type Who,
} from "@pol/svc-kit";
import { Cid, decode, resolvePath, type Value, type ValueMap } from "@pol/zu";
import { description } from "./contract.ts";
import { type ActiveGrantPurse, type AsyncChargeReceipt, LedgerBook, nextUtcMidnightMs, nextUtcMonthMs } from "./ledger.ts";
import { registerZutalkMeters } from "./meters.ts";
import { Transcriptions, uploadIntent } from "./transcriptions.ts";
import {
  finishSonioxFile,
  generateTitlesWithAi,
  mintSonioxKeys,
  removeSonioxFile,
  SONIOX_UPLOAD_TIMEOUT_MS,
  type SonioxWebhookTarget,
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
const PREPARATION_TTL_MS = SONIOX_UPLOAD_TIMEOUT_MS + 60_000;
const DEFAULT_WAV_BYTE_RATE = 32_000;
const WAV_HEADER_BYTES = 44;
const OGG_OPUS_SAMPLE_RATE = 48_000;
const OGG_MAX_PAGE_SCAN_BYTES = 65_536;

interface UploadJob {
  readonly id: string;
  readonly asker: string;
  readonly scope?: string;
  dispatch?: Promise<unknown>;
  paused?: boolean;
  readonly wavPath: string;
  size: number;
  updatedAt: number;
  started: boolean;
  done: boolean;
  failed?: string;
  model?: string;
  tokens?: ZutalkToken[];
}

export interface ZutalkServiceConfig {
  readonly server: string;
  readonly retryMs: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly who: Volatile<Who>;
  readonly pauseBilling: Volatile<boolean>;
  readonly sonioxBase: string;
  readonly sonioxKeyEnv: string;
  readonly asyncModel: Volatile<string>;
  readonly aiBase: string;
  readonly aiModel: Volatile<string>;
  readonly aiKeyEnv: string;
  readonly microsPerSecond: Volatile<number>;
  readonly residentMonthlyMicros: Volatile<number>;
  readonly asyncMicrosPerSecond: Volatile<number>;
  readonly aiMicrosPerKChars: Volatile<number>;
  readonly titleMicros: Volatile<number>;
  readonly sonioxPerDay: Volatile<number>;
  readonly citySonioxPerDay: Volatile<number>;
  readonly aiPerDay: Volatile<number>;
  readonly cityAiPerDay: Volatile<number>;
  readonly maxOpenLanes: Volatile<number>;
  readonly maxMintConcurrency: Volatile<number>;
  readonly maxAsyncRunning: Volatile<number>;
  readonly maxAsyncPerUser: Volatile<number>;
  readonly maxAiRunning: Volatile<number>;
  readonly maxAiPerUser: Volatile<number>;
  readonly maxAudioBytes: Volatile<number>;
  readonly waitMs: Volatile<number>;
  readonly pollMs: Volatile<number>;
  readonly keepMs: Volatile<number>;
}

export interface ZutalkWebhookSource {
  register(callbackId: string): SonioxWebhookTarget;
}

export interface ZutalkProviderOptions {
  readonly config: LiveFields<ZutalkServiceConfig>;
  readonly storage: Storage;
  readonly city: string;
  readonly sttKeys: KeyState;
  readonly aiKeys: KeyState;
  readonly hub?: CityServiceHub;
  readonly ledger?: LedgerBook;
  readonly budget?: AiBudget | undefined;
  readonly meters?: ZutalkMeters;
  readonly webhook?: ZutalkWebhookSource;
  is(asker: string | undefined, who: Who): boolean;
  maySignGrant(by: string, at: number): boolean;
  readonly resolveDid?: (did: string) => string;
  readonly now?: () => number;
  readonly fetcher?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly warn?: (message: string) => void;
}

function isValueMap(value: Value | undefined): value is ValueMap {
  return typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Uint8Array) && !Cid.isCid(value);
}

export function collectActiveGrants(
  storage: Storage,
  city: string,
  maySign: (by: string, at: number) => boolean,
  nowMs: number,
  recipient?: string,
  resolveDid: (did: string) => string = (d) => d,
): ActiveGrantPurse[] {
  const out: ActiveGrantPurse[] = [];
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
      if (typeof to !== "string" || !to.startsWith("did:")) continue;
      const target = resolveDid(to);
      if (
        (recipient === undefined || target === recipient) &&
        typeof cents === "number" &&
        Number.isSafeInteger(cents) &&
        cents > 0 &&
        typeof until === "number" &&
        until > nowMs
      ) {
        out.push({
          id: top.cid.toString(),
          by: store.did,
          to: target,
          key,
          at,
          micros: cents * MICROS_PER_CENT,
          until,
        });
      }
    }
  }
  return out.sort((a, b) => a.until - b.until || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function activeGrantMicrosFor(
  storage: Storage,
  city: string,
  maySign: (by: string, at: number) => boolean,
  recipient: string,
  nowMs: number,
  resolveDid?: (did: string) => string,
): number {
  return collectActiveGrants(storage, city, maySign, nowMs, recipient, resolveDid).reduce((sum, g) => sum + g.micros, 0);
}

function wavDurationSeconds(wavPath: string, totalSize: number): number {
  let byteRate = DEFAULT_WAV_BYTE_RATE;
  if (totalSize >= WAV_HEADER_BYTES) {
    let fd: number | undefined;
    try {
      fd = openSync(wavPath, "r");
      const hdr = new Uint8Array(WAV_HEADER_BYTES);
      const n = readSync(fd, hdr, 0, WAV_HEADER_BYTES, 0);
      if (
        n >= 32 &&
        hdr[0] === 0x52 &&
        hdr[1] === 0x49 &&
        hdr[2] === 0x46 &&
        hdr[3] === 0x46 &&
        hdr[8] === 0x57 &&
        hdr[9] === 0x41 &&
        hdr[10] === 0x56 &&
        hdr[11] === 0x45
      ) {
        const parsedRate = new DataView(hdr.buffer).getUint32(28, true);
        if (parsedRate >= 8_000 && parsedRate <= 384_000) byteRate = parsedRate;
      }
    } catch {
    } finally {
      if (fd !== undefined) {
        try {
          closeSync(fd);
        } catch {}
      }
    }
  }
  const pcmBytes = Math.max(0, totalSize - WAV_HEADER_BYTES);
  return Math.max(1, Math.ceil(pcmBytes / byteRate));
}

export function oggOpusDurationSeconds(filePath: string, totalSize: number): number | undefined {
  if (totalSize < 28) return undefined;
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const headLen = Math.min(totalSize, 512);
    const head = new Uint8Array(headLen);
    const nHead = readSync(fd, head, 0, headLen, 0);
    if (nHead < 28 || head[0] !== 0x4f || head[1] !== 0x67 || head[2] !== 0x67 || head[3] !== 0x53 || head[4] !== 0x00) {
      return undefined;
    }
    const firstSegs = head[26] ?? 0;
    const payloadStart = 27 + firstSegs;
    let preSkip = 0;
    if (
      payloadStart + 12 <= nHead &&
      head[payloadStart] === 0x4f &&
      head[payloadStart + 1] === 0x70 &&
      head[payloadStart + 2] === 0x75 &&
      head[payloadStart + 3] === 0x73 &&
      head[payloadStart + 4] === 0x48 &&
      head[payloadStart + 5] === 0x65 &&
      head[payloadStart + 6] === 0x61 &&
      head[payloadStart + 7] === 0x64
    ) {
      preSkip = new DataView(head.buffer, head.byteOffset + payloadStart + 10, 2).getUint16(0, true);
    }

    const tailLen = Math.min(totalSize, OGG_MAX_PAGE_SCAN_BYTES);
    const tailOffset = totalSize - tailLen;
    const tail = new Uint8Array(tailLen);
    const nTail = readSync(fd, tail, 0, tailLen, tailOffset);
    const tailView = new DataView(tail.buffer, tail.byteOffset, nTail);
    for (let pos = nTail - 27; pos >= 0; pos--) {
      if (tail[pos] !== 0x4f || tail[pos + 1] !== 0x67 || tail[pos + 2] !== 0x67 || tail[pos + 3] !== 0x53 || tail[pos + 4] !== 0x00) {
        continue;
      }
      const segCount = tail[pos + 26] ?? 0;
      if (pos + 27 + segCount > nTail) continue;
      let bodyBytes = 0;
      for (let s = 0; s < segCount; s++) bodyBytes += tail[pos + 27 + s] ?? 0;
      if (pos + 27 + segCount + bodyBytes > nTail) continue;
      const granule = tailView.getBigInt64(pos + 6, true);
      if (granule <= 0n) continue;
      const samples = granule > BigInt(preSkip) ? granule - BigInt(preSkip) : 0n;
      return Math.max(1, Math.ceil(Number(samples) / OGG_OPUS_SAMPLE_RATE));
    }
    return Math.max(1, Math.ceil(totalSize / 4_000));
  } catch {
    return undefined;
  } finally {
    if (fd !== undefined) {
      try {
        closeSync(fd);
      } catch {}
    }
  }
}

export function audioDurationSeconds(filePath: string, totalSize: number): number {
  return oggOpusDurationSeconds(filePath, totalSize) ?? wavDurationSeconds(filePath, totalSize);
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

function aiTranslateCostMicros(chars: number, microsPerKChars: number): number {
  if (microsPerKChars <= 0) return 0;
  return Math.max(50, Math.ceil((chars / 1_000) * microsPerKChars));
}

function safeKey(city: string): string {
  return encodeURIComponent(city);
}

export interface ZutalkMeters {
  readonly money: Meter;
  readonly soniox: Meter;
  readonly ai: Meter;
}

export function zutalkLedger(
  storage: Storage,
  city: string,
  config: Pick<LiveFields<ZutalkServiceConfig>, "microsPerSecond" | "maxOpenLanes">,
  now: () => number = Date.now,
  warn?: (message: string) => void,
): LedgerBook {
  return new LedgerBook(join(storage.root, "zutalk", `${safeKey(city)}-ledger.json`), {
    microsPerSecond: config.microsPerSecond,
    maxOpenLanes: config.maxOpenLanes,
    now,
    ...(warn ? { warn } : {}),
  });
}

export function zutalkProvider(opts: ZutalkProviderOptions): Provider & { idle(): Promise<void>; sweep(): void } {
  const { config, storage, city, sttKeys, aiKeys, is } = opts;
  const now = opts.now ?? Date.now;
  const fetcher = opts.fetcher ?? fetch;
  const sleep = opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const resolveDid = opts.resolveDid ?? ((d: string) => d);

  const tmpDir = join(storage.root, "zutalk-tmp");
  const ledger = opts.ledger ?? zutalkLedger(storage, city, config, now, opts.warn);
  ledger.connect(city, opts.budget, now());
  const meters =
    opts.meters ??
    registerZutalkMeters({ meter: (spec) => memoryQuota(now).register(spec).meter }, config, ledger, (t) =>
      collectActiveGrants(storage, city, opts.maySignGrant, t, undefined, resolveDid),
    );

  const minting = new Set<string>();
  const mintGate = new Running(config.maxMintConcurrency);
  const aiGate = new Running(config.maxAiRunning);

  const jobs = new Map<string, UploadJob>();
  const submissions = new Transcriptions(join(storage.root, "zutalk", `${safeKey(city)}-jobs.sqlite`));
  const work = new Set<Promise<void>>();
  const resolveSonioxKey = (): string | undefined => opts.hub?.keyOf("soniox") ?? sttKeys.key;
  const warnHistory = () => opts.warn?.("ZuTalk could not update transcription history.");
  const updateHistory = (apply: () => void) => {
    try {
      apply();
    } catch {
      warnHistory();
    }
  };
  const removed = (id: string) => updateHistory(() => submissions.removed(id));
  const cancelUpload = (id: string, stale = false) =>
    updateHistory(() => {
      if (!stale && !submissions.cancel(id)) return;
      ledger.cancelUpload(id);
      submissions.release(id);
    });
  let cleaning = false;
  let nextSweep = 0;

  const sweepHistory = (at: number, keepMs: number) => {
    if (cleaning || at < nextSweep) return;
    nextSweep = at + Math.min(keepMs, 60_000);
    try {
      for (const id of submissions.cancelStale(at - PREPARATION_TTL_MS)) cancelUpload(id, true);
      const expired = submissions.expire(at - keepMs, at - Math.max(keepMs, readLive(config.waitMs) + UPLOAD_IDLE_TTL_MS));
      const key = resolveSonioxKey();
      if (!key || expired.length === 0) return;
      cleaning = true;
      const clean = async () => {
        for (const { job, file, remote } of expired) {
          if (jobs.get(job)?.done === false) continue;
          await removeSonioxFile({ base: config.sonioxBase, key, fetcher, onRemoved: () => removed(job) }, file, remote);
        }
      };
      const task = clean()
        .catch(warnHistory)
        .finally(() => {
          cleaning = false;
          work.delete(task);
        });
      work.add(task);
    } catch {
      warnHistory();
    }
  };

  const sweepTmp = (nowMs: number) => {
    const keepMs = readLive(config.keepMs);
    sweepHistory(nowMs, keepMs);
    for (const [id, job] of jobs) {
      if (!job.started && nowMs - job.updatedAt > UPLOAD_IDLE_TTL_MS) {
        rmSync(job.wavPath, { force: true });
        jobs.delete(id);
      } else if (job.done && nowMs - job.updatedAt > keepMs) {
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

  const needSonioxKey = (): string => opts.hub?.keyOf("soniox") ?? sttKeys.need("Soniox");
  const hasStt = (): boolean => resolveSonioxKey() !== undefined;
  const hasAi = (): boolean => aiKeys.key !== undefined || (opts.hub !== undefined && opts.hub.aiChain("fast").length > 0);

  const hasAccess = (asker: string | undefined): boolean => {
    if (asker === undefined) return false;
    if (is(asker, readLive(config.who)) || is(asker, "coordinator")) return true;
    return collectActiveGrants(storage, city, opts.maySignGrant, now(), asker, resolveDid).length > 0;
  };

  const ready = () => !readLive(config.pauseBilling) && ledger.ready();
  const ensureReady = (asker: string): void => {
    if (!asker || !hasAccess(asker)) throw new SvcFailure("deny");
    if (!ready()) throw new SvcFailure("busy", "Paid ZuTalk requests are paused.");
  };

  const balanceOf = (asker: string, nowMs: number) => {
    const isResident = is(asker, "resident");
    const grants = collectActiveGrants(storage, city, opts.maySignGrant, nowMs, asker, resolveDid);
    const balance = ledger.balance({
      asker,
      isResident,
      grants,
      residentMonthlyMicros: meters.money.perPerson(),
      nowMs,
    });
    const left = Math.min(balance.left, ledger.available(asker, nowMs));
    return { ...balance, isResident, left };
  };

  const dailyReport = (asker: string, nowMs: number) => {
    const sonioxUsed = meters.soniox.used(asker);
    const aiUsed = meters.ai.used(asker);
    return {
      sonioxUsed,
      sonioxLimit: Math.max(1_000_000, sonioxUsed + 1_000_000),
      aiUsed,
      aiLimit: Math.max(1_000_000, aiUsed + 1_000_000),
      resetsAt: nextUtcMidnightMs(nowMs),
    };
  };

  const runningAsyncCount = () => [...jobs.values()].filter((j) => j.started && !j.done).length;
  const runningAsyncCountFor = (asker: string) => [...jobs.values()].filter((j) => j.asker === asker && j.started && !j.done).length;
  const openUnstartedCountFor = (asker: string) => [...jobs.values()].filter((j) => j.asker === asker && !j.started && !j.done).length;

  const runAiSlot = async <T>(asker: string, workFn: () => Promise<T>): Promise<T> => {
    const perUser = readLive(config.maxAiPerUser);
    let slotKey: string | undefined;
    for (let slot = 0; slot < perUser; slot++) {
      const candidate = `ai:${asker}:${slot}`;
      if (!aiGate.has(candidate)) {
        slotKey = candidate;
        break;
      }
    }
    if (slotKey === undefined) {
      throw new SvcFailure("busy", "too many concurrent AI requests for your account");
    }
    return aiGate.run(slotKey, workFn);
  };

  const runAi = <T>(
    asker: string,
    purpose: "title" | "translation",
    micros: number,
    execute: (billing: AiBilling | undefined) => Promise<T>,
  ): Promise<T> =>
    runAiSlot(asker, async () => {
      ensureReady(asker);
      const charge = () => {
        const nowMs = now();
        const isResident = is(asker, "resident");
        const grants = collectActiveGrants(storage, city, opts.maySignGrant, nowMs, asker, resolveDid);
        return ledger.chargeAi({ asker, isResident, grants, residentMonthlyMicros: meters.money.perPerson(), nowMs }, micros);
      };
      const billing = opts.budget ? billingAttempt({ ledger: opts.budget, payer: asker, service: "zutalk", purpose }) : undefined;
      const reservation = billing ? charge() : undefined;
      if (reservation && reservation.totalMicros < micros) {
        ledger.refundAi(asker, reservation);
        throw new SvcFailure("quota", "Not enough ZuTalk allowance remains.");
      }
      if (!billing && micros > 0) ensureBalanceFor(asker, 1, now(), "no quota remains");
      let result: T;
      try {
        result = await execute(billing);
      } catch (err) {
        if (reservation) ledger.refundAi(asker, reservation);
        throw asFailure(err, aiKeys);
      }
      if (!reservation) charge();
      meters.ai.add(asker, 1);
      return result;
    });

  const releaseWarmFor = (asker: string, nowMs: number): void => {
    const refundCount = ledger.releaseIdleWarm(asker, nowMs);
    if (refundCount > 0) meters.soniox.giveBack(asker, refundCount);
  };

  const makeShortfall = (asker: string, leftMicros: number, neededMicros: number, nowMs: number, quotaText: string): SvcFailure => {
    if (ledger.hasOpenLive(asker, nowMs) && leftMicros + ledger.refundableLiveMicros(asker, nowMs) >= neededMicros) {
      return new SvcFailure("busy", "balance temporarily reserved by an active live session");
    }
    return new SvcFailure("quota", quotaText);
  };

  const ensureBalanceFor = (asker: string, neededMicros: number, nowMs: number, quotaText: string): void => {
    if (neededMicros <= 0) return;
    let bal = balanceOf(asker, nowMs);
    if (bal.left >= neededMicros) return;
    releaseWarmFor(asker, nowMs);
    bal = balanceOf(asker, nowMs);
    if (bal.left >= neededMicros) return;
    throw makeShortfall(asker, bal.left, neededMicros, nowMs, quotaText);
  };

  const calls = provider(
    description,
    {
      async quota(_input, ctx) {
        const asker = ctx.asker ?? "";
        const nowMs = now();
        const bal = balanceOf(asker, nowMs);
        return {
          left: bal.left,
          isResident: bal.isResident,
          microsPerSecond: readLive(config.microsPerSecond),
          asyncMicrosPerSecond: readLive(config.asyncMicrosPerSecond),
          maxAsyncPerUser: readLive(config.maxAsyncPerUser),
          monthlyLimit: bal.residentLimit,
          monthlyUsed: bal.residentUsed,
          monthlyLeft: bal.residentFree,
          monthResetsAt: nextUtcMonthMs(nowMs),
          grantTotal: bal.grantTotal,
          grantUsed: bal.grantUsed,
          grantLeft: bal.grantFree,
          grants: bal.grants.map((g) => ({ ...g })),
          ...dailyReport(asker, nowMs),
          sttReady: ready() && hasStt(),
          aiReady: ready() && hasAi(),
        };
      },

      async overview(_input, ctx) {
        if (!is(ctx.asker, "coordinator")) {
          throw new SvcFailure("deny", "only coordinators view city ZuTalk usage");
        }
        const nowMs = now();
        const allActiveGrants = collectActiveGrants(storage, city, opts.maySignGrant, nowMs, undefined, resolveDid);
        const snap = ledger.overview({
          allActiveGrants,
          residentMonthlyMicros: meters.money.perPerson(),
          nowMs,
        });
        return {
          sttReady: ready() && hasStt(),
          aiReady: ready() && hasAi(),
          residentMonthlyMicros: meters.money.perPerson(),
          microsPerSecond: readLive(config.microsPerSecond),
          asyncMicrosPerSecond: readLive(config.asyncMicrosPerSecond),
          monthResetsAt: snap.monthResetsAt,
          monthLiveSeconds: snap.monthLiveSeconds,
          monthLiveMicros: snap.monthLiveMicros,
          monthAsyncSeconds: snap.monthAsyncSeconds,
          monthAsyncMicros: snap.monthAsyncMicros,
          monthAiCalls: snap.monthAiCalls,
          monthAiMicros: snap.monthAiMicros,
          monthActiveUsers: snap.monthActiveUsers,
          openLanes: snap.openLanes,
          maxOpenLanes: readLive(config.maxOpenLanes),
          recipientUsage: snap.recipientUsage.map((r) => ({ ...r })),
        };
      },

      async live(input, ctx) {
        const asker = ctx.asker ?? "";
        ensureReady(asker);
        const nowMs = now();
        const sonioxKey = needSonioxKey();
        const sessionArg = typeof input.session === "string" && input.session.trim() !== "" ? input.session.trim() : undefined;
        const lanes = typeof input.lanes === "number" || typeof input.lanes === "bigint" ? Number(input.lanes) : 1;
        const count =
          typeof input.count === "number" || typeof input.count === "bigint" ? Math.max(1, Math.min(4, Number(input.count))) : 1;
        const warm = input.warm === true;
        const isResident = is(asker, "resident");
        const grants = collectActiveGrants(storage, city, opts.maySignGrant, nowMs, asker, resolveDid);

        const mintTicket = `${asker}:${randomBytes(6).toString("hex")}`;
        return mintGate.run(mintTicket, async () => {
          if (sessionArg && minting.has(sessionArg)) throw new SvcFailure("busy", "Live key issuance is already in progress.");
          const claimed =
            sessionArg === undefined
              ? ledger.reserveLive({
                  asker,
                  isResident,
                  grants,
                  residentMonthlyMicros: meters.money.perPerson(),
                  lanes,
                  count,
                  warm,
                  nowMs,
                })
              : ledger.extendLive({
                  asker,
                  sessionId: sessionArg,
                  isResident,
                  grants,
                  residentMonthlyMicros: meters.money.perPerson(),
                  count,
                  nowMs,
                });

          if (!claimed.ok) {
            throw new SvcFailure(claimed.reason);
          }

          minting.add(claimed.session);
          let keys: string[];
          try {
            keys = await mintSonioxKeys({
              base: config.sonioxBase,
              key: sonioxKey,
              sessionId: claimed.session,
              claimToken: claimed.claimToken,
              sessionCapS: claimed.sessionCapS,
              count,
              timeoutMs: readLive(config.timeoutMs),
              fetcher,
            });
            sttKeys.worked();
          } catch (err) {
            ledger.rollbackClaim(claimed.session, claimed.claimToken);
            throw asFailure(err, sttKeys);
          } finally {
            minting.delete(claimed.session);
          }

          if (sessionArg === undefined) {
            meters.soniox.add(asker, 1);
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
        if (minting.has(sessionId)) throw new SvcFailure("busy", "Live key issuance is in progress.");
        const res = ledger.settleSession(asker, sessionId, usedSeconds, nowMs);
        if (!res.ok) throw new SvcFailure("gone");
        if (res.refundDailyCount && Math.floor(nowMs / 86_400_000) === res.sessionDay) {
          meters.soniox.giveBack(asker, 1);
        }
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
        const chunk = input.chunk instanceof Uint8Array ? input.chunk : undefined;
        const isDone = input.done === true;
        if (!chunk) throw new SvcFailure("bad", "missing audio chunk");
        if (chunk.byteLength > MAX_UPLOAD_CHUNK_BYTES) throw new SvcFailure("big", "upload chunk exceeds limit");

        const jobIdArg = typeof input.job === "string" && input.job.trim() !== "" ? input.job.trim() : undefined;
        const intent = uploadIntent(city, asker, input.key);
        if (intent && asker) {
          const prior = submissions.find(intent.scope);
          if (prior) {
            if (jobIdArg && jobIdArg !== prior) throw new SvcFailure("gone");
            await jobs.get(prior)?.dispatch;
            return { job: prior, reused: true };
          }
        }
        ensureReady(asker);
        const sonioxKey = needSonioxKey();
        let job: UploadJob;

        if (jobIdArg === undefined) {
          if (intent) {
            for (const open of jobs.values()) {
              if (!open.started && open.scope === intent.scope) {
                rmSync(open.wavPath, { force: true });
                jobs.delete(open.id);
              }
            }
          }
          const maxPerUser = readLive(config.maxAsyncPerUser);
          if (runningAsyncCountFor(asker) >= maxPerUser) {
            throw new SvcFailure("busy", "too many concurrent transcriptions for your account");
          }
          if (openUnstartedCountFor(asker) >= maxPerUser * 2) {
            throw new SvcFailure("busy", "too many open uploads for your account");
          }
          if (runningAsyncCount() >= readLive(config.maxAsyncRunning)) {
            throw new SvcFailure("busy", "transcription service is busy");
          }
          if (!isDone) {
            ensureBalanceFor(asker, readLive(config.asyncMicrosPerSecond), nowMs, "no quota remains for transcription");
          }
          const id = randomBytes(12).toString("hex");
          mkdirSync(tmpDir, { recursive: true, mode: 0o700 });
          const wavPath = join(tmpDir, `${id}.wav`);
          writeFileSync(wavPath, new Uint8Array(0), { mode: 0o600 });
          job = { id, asker, ...(intent ? { scope: intent.scope } : {}), wavPath, size: 0, updatedAt: nowMs, started: false, done: false };
          jobs.set(id, job);
        } else {
          const existing = jobs.get(jobIdArg);
          if (!existing || existing.asker !== asker || existing.started || existing.scope !== intent?.scope) {
            throw new SvcFailure("gone");
          }
          if (isDone) {
            if (runningAsyncCountFor(asker) >= readLive(config.maxAsyncPerUser)) {
              throw new SvcFailure("busy", "too many concurrent transcriptions for your account");
            }
            if (runningAsyncCount() >= readLive(config.maxAsyncRunning)) {
              throw new SvcFailure("busy", "transcription service is busy");
            }
          }
          job = existing;
        }

        const maxAudioBytes = readLive(config.maxAudioBytes);
        if (job.size + chunk.byteLength > maxAudioBytes) {
          rmSync(job.wavPath, { force: true });
          jobs.delete(job.id);
          throw new SvcFailure("big", `recording exceeds ${maxAudioBytes} bytes`);
        }

        if (chunk.byteLength > 0) {
          appendFileSync(job.wavPath, chunk);
          job.size += chunk.byteLength;
        }
        job.updatedAt = nowMs;

        if (isDone) {
          if (job.size <= WAV_HEADER_BYTES) {
            rmSync(job.wavPath, { force: true });
            jobs.delete(job.id);
            throw new SvcFailure("bad", "recording audio is empty");
          }
          const asyncRate = readLive(config.asyncMicrosPerSecond);
          let receipt: AsyncChargeReceipt | undefined;
          const reserve = (seconds: number) => {
            ensureReady(asker);
            const at = now();
            const isResident = is(asker, "resident");
            const grants = collectActiveGrants(storage, city, opts.maySignGrant, at, asker, resolveDid);
            const charge = () =>
              ledger.chargeAsync(
                {
                  asker,
                  isResident,
                  grants,
                  residentMonthlyMicros: meters.money.perPerson(),
                  nowMs: at,
                },
                seconds,
                asyncRate,
                intent ? job.id : undefined,
              );
            receipt = charge();
            if (!receipt) {
              releaseWarmFor(asker, at);
              receipt = charge();
            }
            if (!receipt) {
              const bal = balanceOf(asker, at);
              throw makeShortfall(asker, bal.left, seconds * asyncRate, at, "no quota remains for transcription");
            }
          };

          const model =
            typeof input.model === "string" && input.model.startsWith("stt-async-")
              ? input.model.slice(0, 32)
              : readLive(config.asyncModel);
          const context: TranscribeContext = {
            model,
            spoken: asStrings(input.spoken, 12, 16),
            strictHints: input.strictHints === true,
            topic: typeof input.topic === "string" ? input.topic.slice(0, 200) : "",
            terms: asStrings(input.terms, 200, 128),
            general: asKvList(input.general, 16),
            text: typeof input.text === "string" ? input.text.slice(0, 4_000) : "",
            pairs: asPairList(input.pairs, 100),
          };
          const target = job;
          const billing =
            opts.budget &&
            billingAttempt({
              ledger: opts.budget,
              payer: asker,
              service: "zutalk",
              purpose: "transcription",
              task: target.id,
            });
          let startedDay: number | undefined;
          let used: number | undefined;
          let submitted = false;
          if (intent) {
            let claimed = false;
            try {
              claimed = submissions.claim(intent.scope, target.id, nowMs);
              if (!claimed) {
                const prior = submissions.find(intent.scope);
                if (!prior) throw new SvcFailure("busy");
                return { job: prior, reused: true };
              }
            } finally {
              if (!claimed) {
                rmSync(target.wavPath, { force: true });
                jobs.delete(target.id);
              }
            }
          }
          target.started = true;
          const { started, result } = startMedia(async (dispatch) => {
            const file = billing ? await open(target.wavPath, "r") : undefined;
            try {
              if (!billing) reserve(audioDurationSeconds(target.wavPath, target.size));
              return await runTranscription<ZutalkToken[]>({
                target: { provider: "soniox", model },
                billing,
                microsPerSecond: asyncRate,
                audio: file ? { file, size: target.size } : undefined,
                check: reserve,
                durationMs: (tokens) => tokens.reduce((last, token) => Math.max(last, token.endMs), 0),
                onSeconds: (seconds) => {
                  used = seconds;
                },
                async execute(report) {
                  if (!receipt)
                    throw new ChargedFailure(new ProviderError("Soniox", 400, "Unknown recording duration"), {
                      cost: 0,
                      source: "waived",
                    });
                  const webhook = opts.webhook?.register(target.id);
                  try {
                    await file?.close();
                    meters.soniox.add(asker, 1);
                    startedDay = Math.floor(now() / 86_400_000);
                    dispatch();
                    return await transcribeSonioxFile({
                      base: config.sonioxBase,
                      key: sonioxKey,
                      wavPath: target.wavPath,
                      jobName: `zutalk-${target.id}`,
                      context,
                      waitMs: readLive(config.waitMs),
                      pollMs: readLive(config.pollMs),
                      fetcher,
                      sleep,
                      ...(webhook ? { webhook } : {}),
                      ...(billing ? { report } : {}),
                      ...(intent
                        ? {
                            onAccepted(file, remote) {
                              updateHistory(() => submissions.submitted(target.id, file, remote, model, now()));
                            },
                            onResult: (tokens) => submissions.complete(intent, target.id, model, tokens, now()).catch(warnHistory),
                            onRemoved: () => removed(target.id),
                            onPause: () => {
                              target.paused = true;
                            },
                          }
                        : {}),
                      onSubmit(file) {
                        if (intent) {
                          submissions.submitted(target.id, file, null, model, now());
                          updateHistory(() => ledger.submitted(target.id));
                        }
                        submitted = true;
                      },
                    });
                  } catch (err) {
                    if (submitted || !billing) throw err;
                    webhook?.dispose();
                    throw new ChargedFailure(err instanceof ProviderError ? err : new ProviderError("Soniox", 502), {
                      cost: 0,
                      source: "waived",
                    });
                  }
                },
              });
            } finally {
              if (file && file.fd !== -1) await file.close();
            }
          });
          target.dispatch = started;
          const task = result
            .then(
              (tokens) => {
                sttKeys.worked();
                target.model = model;
                target.tokens = tokens;
              },
              (err: unknown) => {
                const waived =
                  !billing ||
                  !submitted ||
                  (err instanceof ChargedFailure
                    ? err.usage.source === "waived"
                    : err instanceof ProviderError && [400, 401, 402, 403, 404, 405, 413, 415, 422, 429].includes(err.status));
                if (waived && !target.paused) {
                  used = 0;
                  if (Math.floor(now() / 86_400_000) === startedDay) meters.soniox.giveBack(asker, 1);
                }
                if (!target.paused) target.failed = asFailure(err, sttKeys).message;
                if (intent && !submitted) cancelUpload(target.id);
              },
            )
            .finally(() => {
              if (receipt && used !== undefined && (!intent || submitted)) ledger.refundAsync(asker, receipt, used);
              rmSync(target.wavPath, { force: true });
              target.done = true;
              delete target.dispatch;
              if (target.paused) jobs.delete(target.id);
              target.updatedAt = now();
              work.delete(task);
            });
          work.add(task);
          try {
            await started;
          } catch (err) {
            await task;
            jobs.delete(job.id);
            throw asFailure(err);
          }
        }

        return { job: job.id };
      },

      async job(input, ctx) {
        const asker = ctx.asker ?? "";
        sweepTmp(now());
        const id = typeof input.job === "string" ? input.job : "";
        const intent = uploadIntent(city, asker, input.key);
        if (intent && asker && !jobs.has(id)) {
          const saved = await submissions.recover(intent, id, now(), readLive(config.keepMs));
          if (saved.remote === undefined) return saved;
          if (jobs.has(id)) return { done: false };
          if (runningAsyncCountFor(asker) >= readLive(config.maxAsyncPerUser) || runningAsyncCount() >= readLive(config.maxAsyncRunning)) {
            throw new SvcFailure("busy");
          }
          const key = needSonioxKey();
          const model = saved.model;
          const target: UploadJob = {
            id,
            asker,
            scope: intent.scope,
            wavPath: join(tmpDir, `${id}.wav`),
            size: 0,
            updatedAt: now(),
            started: true,
            done: false,
            model,
          };
          jobs.set(id, target);
          const task = finishSonioxFile(
            {
              base: config.sonioxBase,
              key,
              waitMs: readLive(config.waitMs),
              pollMs: readLive(config.pollMs),
              fetcher,
              sleep,
              onResult: (tokens) => submissions.complete(intent, id, model, tokens, now()).catch(warnHistory),
              onRemoved: () => removed(id),
              onPause: () => {
                target.paused = true;
              },
            },
            saved.file,
            saved.remote,
          )
            .then(
              (tokens) => {
                target.tokens = tokens;
              },
              (err: unknown) => {
                if (!target.paused) target.failed = asFailure(err, sttKeys).message;
              },
            )
            .finally(() => {
              target.done = true;
              if (target.paused) jobs.delete(target.id);
              target.updatedAt = now();
              work.delete(task);
            });
          work.add(task);
          return { done: false };
        }
        const found = jobs.get(id);
        if (!found || found.asker !== asker || !found.started || found.scope !== intent?.scope) throw new SvcFailure("gone");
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

        return runAi(asker, "title", readLive(config.titleMicros), (billing) =>
          generateTitlesWithAi(
            {
              spoken: asStrings(input.spoken, 12, 16),
              topicHint: typeof input.topicHint === "string" ? input.topicHint.slice(0, 256) : "",
              excerpt,
              maxMs,
            },
            {
              aiBase: config.aiBase,
              aiModel: readLive(config.aiModel),
              aiKeys,
              ...(opts.hub ? { hub: opts.hub } : {}),
              ...(billing ? { billing } : {}),
              timeoutMs: Math.max(readLive(config.timeoutMs), 30_000),
              fetcher,
            },
          ),
        );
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

        const chars = lines.reduce((sum, line) => sum + line.text.length, 0);
        const preCost = aiTranslateCostMicros(chars, readLive(config.aiMicrosPerKChars));
        return runAi(asker, "translation", preCost, (billing) =>
          translateBatchWithAi(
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
              aiModel: readLive(config.aiModel),
              aiKeys,
              ...(opts.hub ? { hub: opts.hub } : {}),
              ...(billing ? { billing } : {}),
              timeoutMs: Math.max(readLive(config.timeoutMs), 90_000),
              fetcher,
            },
          ),
        );
      },
    },
    hasAccess,
  );

  return {
    ...calls,
    async call(method, input, context) {
      try {
        return await calls.call(method, input, context);
      } catch (err) {
        if (err instanceof SvcFailure && err.word === "full") throw new SvcFailure("quota", err.message);
        throw err;
      }
    },
    async idle() {
      await Promise.all([...work]);
    },
    sweep() {
      try {
        sweepTmp(now());
      } catch {
        opts.warn?.("ZuTalk could not remove expired recordings.");
      }
    },
  };
}
