import { randomBytes } from "node:crypto";
import { accessSync, constants, statSync } from "node:fs";
import { ConfigIssue, field, fields, type LiveFields, readLive, type Volatile } from "@pol/boot/config";
import { description } from "@pol/contract/svc/shot";
import type { MadeBlobs } from "@pol/host";
import type {} from "@pol/host/quota";
import {
  Allowance,
  checkUrl,
  isWho,
  type Meter,
  type MeterSpec,
  operatedCity,
  type Provider,
  provider,
  Running,
  SvcFailure,
  type Who,
  whoField,
} from "@pol/svc-kit";
import type { Cid } from "@pol/zu";
import type { Context } from "cordis";
import { type Browser, chrome, type Format, ShotFailed, tried } from "./shot-chrome.ts";
import { checkedAddress, type GateOptions, GateRefusal, openGate } from "./shot-gate.ts";

export const name = "shot";
export const inject = ["svc", "cities", "records", "quota"];

export interface Config {
  readonly browser: string;
  readonly sandbox: boolean;
  readonly who: Volatile<Who>;
  readonly perMinute: Volatile<number>;
  readonly perDay: Volatile<number>;
  readonly cityPerDay: Volatile<number>;
  readonly running: Volatile<number>;
  readonly width: Volatile<number>;
  readonly height: Volatile<number>;
  readonly maxWidth: Volatile<number>;
  readonly maxHeight: Volatile<number>;
  readonly fullMax: Volatile<number>;
  readonly format: Volatile<Format>;
  readonly quality: Volatile<number>;
  readonly maxBytes: Volatile<number>;
  readonly netBytes: Volatile<number>;
  readonly timeoutMs: Volatile<number>;
  readonly settleMs: Volatile<number>;
  readonly cacheMs: Volatile<number>;
  readonly keepMs: Volatile<number>;
}

const FORMATS: readonly Format[] = ["jpeg", "png", "webp"];

function formatField(fallback: Format): (value: unknown) => Format {
  const read = field.string(fallback);
  return (value) => {
    const v = read(value);
    if (!(FORMATS as readonly string[]).includes(v)) throw new ConfigIssue(`must be one of ${FORMATS.join(", ")}`);
    return v as Format;
  };
}

export const Config = fields<Config>({
  browser: field.string(""),
  sandbox: field.boolean(true),
  who: field.volatile(whoField("resident")),
  perMinute: field.volatile(field.integer(0, 10_000, 5)),
  perDay: field.volatile(field.integer(0, 100_000, 60)),
  cityPerDay: field.volatile(field.integer(0, 1_000_000, 600)),
  running: field.volatile(field.integer(1, 16, 2)),
  width: field.volatile(field.integer(320, 3840, 1280)),
  height: field.volatile(field.integer(240, 3840, 800)),
  maxWidth: field.volatile(field.integer(320, 3840, 1920)),
  maxHeight: field.volatile(field.integer(240, 3840, 1920)),
  fullMax: field.volatile(field.integer(240, 16_384, 8_000)),
  format: field.volatile(formatField("jpeg")),
  quality: field.volatile(field.integer(1, 100, 80)),
  maxBytes: field.volatile(field.integer(16 * 1024, 32 * 1024 * 1024, 4 * 1024 * 1024)),
  netBytes: field.volatile(field.integer(1024 * 1024, 1024 * 1024 * 1024, 64 * 1024 * 1024)),
  timeoutMs: field.volatile(field.integer(2_000, 120_000, 30_000)),
  settleMs: field.volatile(field.integer(0, 10_000, 1_000)),
  cacheMs: field.volatile(field.integer(0, 7 * 86_400_000, 6 * 3_600_000)),
  keepMs: field.volatile(field.integer(60_000, 30 * 86_400_000, 86_400_000)),
});

export interface Shot {
  ref: Cid;
  mime: string;
  size: number;
  width: number;
  height: number;
  url: string;
  at: number;
}

export type ShotStore = MadeBlobs;

interface Job {
  asker: string;
  done: boolean;
  err?: string;
  failed?: string;
  shot?: Shot;
  at: number;
}

export interface ShotOptions {
  config: LiveFields<Config>;
  browser: Browser;
  store: ShotStore;
  meter: Meter;
  is(asker: string | undefined, who: Who): boolean;
  net?: Pick<GateOptions, "resolve" | "connect" | "onRefused">;
  now?: () => number;
  log?: (text: string) => void;
}

const JOBS_MAX = 2_000;
const CACHE_MAX = 512;
const SWEEP_EVERY_MS = 60_000;

const MAGIC: Record<string, (b: Uint8Array) => boolean> = {
  "image/jpeg": (b) => b[0] === 0xff && b[1] === 0xd8,
  "image/png": (b) => b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47,
  "image/webp": (b) => String.fromCharCode(...b.subarray(0, 4)) === "RIFF" && String.fromCharCode(...b.subarray(8, 12)) === "WEBP",
};

function dimension(v: unknown, fallback: number, min: number, max: number, what: string): number {
  if (v === undefined) return fallback;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new SvcFailure("bad", `${what} is from ${min} to ${max}`);
  return n;
}

export function shotMeter(config: LiveFields<Config>): MeterSpec {
  return {
    service: name,
    id: "shots",
    label: "Page screenshots",
    unit: "shots",
    window: "day",
    perPerson: config.perDay,
    perCity: config.cityPerDay,
    carry: { book: name, name: "day" },
  };
}

export function shotProvider(opts: ShotOptions): Provider & { idle(): Promise<void> } {
  const { config, browser, store, is } = opts;
  const now = opts.now ?? Date.now;
  const minute = new Allowance(60_000, now);
  const running = new Running(config.running);
  const jobs = new Map<string, Job>();
  const cache = new Map<string, Shot>();
  const work = new Set<Promise<void>>();
  let swept = 0;

  const prune = () => {
    const t = now();
    const keepMs = readLive(config.keepMs);
    for (const [id, job] of jobs) if (job.done && t - job.at > keepMs) jobs.delete(id);
    for (const [id, job] of jobs) {
      if (jobs.size <= JOBS_MAX) break;
      if (job.done) jobs.delete(id);
    }
    if (t - swept >= SWEEP_EVERY_MS) {
      swept = t;
      store.sweep(t - keepMs);
    }
  };

  const newJob = (job: Job): string => {
    const id = randomBytes(12).toString("hex");
    jobs.set(id, job);
    return id;
  };

  const shoot = async (url: string, width: number, height: number, full: boolean): Promise<Shot> => {
    const netBytes = readLive(config.netBytes);
    const timeoutMs = readLive(config.timeoutMs);
    const maxBytes = readLive(config.maxBytes);
    const gate = await openGate({ maxBytes: netBytes, ...opts.net });
    const signal = AbortSignal.timeout(timeoutMs);
    try {
      let picture: Awaited<ReturnType<Browser["shoot"]>>;
      try {
        picture = await browser.shoot({
          url,
          width,
          height,
          full,
          fullMax: readLive(config.fullMax),
          format: readLive(config.format),
          quality: readLive(config.quality),
          proxy: gate.proxy,
          loadMs: Math.floor(timeoutMs / 2),
          settleMs: readLive(config.settleMs),
          signal,
        });
      } catch (err) {
        if (signal.aborted) throw new Failure("slow", `the page took longer than ${timeoutMs} ms`);
        if (gate.over) throw new Failure("big", `the page loads more than ${netBytes} bytes`);
        if (gate.refused.length > 0)
          throw new Failure("blocked", `the page leads to an address not on the public internet (${gate.refused[0]})`);
        if (err instanceof ShotFailed && !err.broken) throw new Failure("unreachable", err.message);
        const text = err instanceof Error ? err.message : String(err);
        opts.log?.(`the browser failed: ${text}`);
        throw new Failure("broken", text);
      }
      if (signal.aborted) throw new Failure("slow", `the page took longer than ${timeoutMs} ms`);
      const { bytes, mime } = picture;
      if (bytes.length > maxBytes) throw new Failure("big", `the picture is larger than ${maxBytes} bytes`);
      if (!MAGIC[mime]?.(bytes)) throw new Failure("broken", "the browser gave something that is not a picture");
      const at = now();
      const ref = store.put(bytes, at);
      return { ref, mime, size: bytes.length, width: picture.width, height: picture.height, url: picture.url, at };
    } finally {
      await gate.close();
    }
  };

  const calls = provider(
    description,
    {
      async get(input, ctx) {
        prune();
        const job = jobs.get(input.job);
        if (!job || job.asker !== (ctx.asker ?? "")) throw new SvcFailure("gone");
        if (!job.done) return { done: false };
        if (!job.shot) return { done: true, err: job.err ?? "broken", failed: job.failed ?? "" };
        const { ref, mime, size, width, height, url, at } = job.shot;
        return { done: true, ref, mime, size, width, height, url, at };
      },
      async start(input, ctx) {
        const asker = ctx.asker ?? "";
        prune();
        const target = checkUrl(input.url);
        if (!target) throw new SvcFailure("bad", "not an http or https URL of at most 2000 characters");
        const maxWidth = readLive(config.maxWidth);
        const maxHeight = readLive(config.maxHeight);
        const width = dimension(input.width, Math.min(readLive(config.width), maxWidth), 320, maxWidth, "width");
        const height = dimension(input.height, Math.min(readLive(config.height), maxHeight), 240, maxHeight, "height");
        const full = input.full === true;
        const url = target.toString();
        const key = `${width}x${height}${full ? "f" : ""} ${url}`;

        const hit = cache.get(key);
        const cacheMs = Math.min(readLive(config.cacheMs), readLive(config.keepMs));
        if (hit && now() - hit.at < cacheMs && store.has(hit.ref)) {
          cache.delete(key);
          cache.set(key, hit);
          return { job: newJob({ asker, done: true, shot: hit, at: now() }) };
        }

        try {
          await checkedAddress(target.hostname, Number(target.port || (target.protocol === "https:" ? 443 : 80)), opts.net?.resolve);
        } catch (err) {
          if (err instanceof GateRefusal) throw new SvcFailure(err.word, err.message);
          throw err;
        }
        if (running.has(asker)) throw new SvcFailure("busy", "your last picture is still being taken; wait for it");
        if (running.size >= readLive(config.running)) throw new SvcFailure("busy", "this service is busy; try again shortly");
        opts.meter.check(asker);
        minute.take([`p:${asker}`, config.perMinute]);
        opts.meter.take(asker);

        const job: Job = { asker, done: false, at: now() };
        const id = newJob(job);
        const task = running
          .run(asker, () => shoot(url, width, height, full))
          .then(
            (shot) => {
              job.shot = shot;
              cache.set(key, shot);
              if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string);
            },
            (err: unknown) => {
              job.err = err instanceof Failure ? err.word : "broken";
              job.failed = err instanceof Error ? err.message : "the shot failed";
            },
          )
          .finally(() => {
            job.done = true;
            job.at = now();
            work.delete(task);
          });
        work.add(task);
        return { job: id };
      },
    },
    (asker) => is(asker, readLive(config.who)),
  );
  return {
    ...calls,
    async idle() {
      while (work.size > 0) await Promise.all([...work]);
    },
  };
}

class Failure extends Error {
  override name = "ShotFailure";
  readonly word: string;
  constructor(word: string, text: string) {
    super(text);
    this.word = word;
  }
}

export function checkBrowser(path: string): string {
  if (path === "") throw new Error("shot: set browser to the path of chrome-headless-shell (or Chrome, Chromium) on this machine");
  try {
    accessSync(path, constants.X_OK);
  } catch {
    throw new Error(`shot: the browser ${path} is missing or not executable`);
  }
  if (!statSync(path).isFile()) throw new Error(`shot: the browser ${path} is not a file`);
  return path;
}

const TRY_MS = 20_000;

export async function checkStarts(config: Pick<Config, "browser" | "sandbox">, timeoutMs = TRY_MS): Promise<string> {
  const path = checkBrowser(config.browser);
  try {
    await tried({ path, sandbox: config.sandbox, timeoutMs });
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    const sandbox = config.sandbox && /sandbox|namespace/i.test(text);
    throw new Error(
      `shot: ${text}${sandbox ? " (the sandbox needs unprivileged user namespaces: the operator allows them, or sets sandbox to false)" : ""}`,
    );
  }
  return path;
}

export async function apply(ctx: Context, config: LiveFields<Config>): Promise<void> {
  const keepMs = readLive(config.keepMs);
  if (readLive(config.cacheMs) > keepMs) throw new Error("shot: cacheMs is at most keepMs, or a cached picture may be discarded");
  if (readLive(config.width) > readLive(config.maxWidth) || readLive(config.height) > readLive(config.maxHeight))
    throw new Error("shot: width and height are at most maxWidth and maxHeight");
  const path = await checkStarts(config);
  const city = operatedCity(ctx, name);
  const store = ctx.records.madeBlobs("shot");
  const meter = ctx.quota.meter(shotMeter(config));
  store.sweep(Date.now() - keepMs);
  if (!config.sandbox) ctx.logger(name).warn("the browser runs without its sandbox");
  ctx.svc.provide(
    city,
    shotProvider({
      config,
      browser: chrome({ path, sandbox: config.sandbox }),
      store,
      meter,
      is: (asker, who) => isWho(ctx, city, asker, who),
      log: (text) => ctx.logger(name).warn(text),
    }),
  );
}

export { description };
