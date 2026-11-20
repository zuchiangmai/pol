// shot: a picture of the page at a link, for the link's card when the page
// offers no picture of its own (V0.2's link screenshots, shot.py). The host
// opens the page in a headless browser (shot-chrome.ts) whose only way to the
// network is a gate that passes on requests to the public internet alone
// (shot-gate.ts), and keeps the picture as a blob named by its CID (svc.md:
// "A call carries no file"). A page takes seconds to load, longer than a
// device waits for one request, so `start` begins the work and `get` asks how
// far it has come, as stt does.
//
// The picture is a blob no record refers to yet: the host serves it by its
// CID (rasl) at once, and a record that refers to it keeps it as any blob is
// kept (blob.md); one that no record refers to `keepMs` after it was taken is
// discarded. A marker per picture in <data>/shot/ says when it was taken, so
// this holds across restarts. The same URL with the same size is answered
// from the last picture for `cacheMs`, which takes no allowance.
//
//   shot/start  { url, width?, height?, full? } → { job }
//   shot/get    { job } → { done, err?, failed?, ref?, mime?, size?, width?, height?, url?, at? }

import { randomBytes } from "node:crypto";
import { accessSync, constants, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ConfigIssue, field, fields } from "@pol/boot/config";
import { Cid, RAW, service } from "@pol/zu";
import type { Context } from "cordis";
import { blobPath, blobSize, referrers } from "../blobs.ts";
import { type Browser, chrome, type Format, ShotFailed } from "../shot-chrome.ts";
import { checkedAddress, type GateOptions, GateRefusal, openGate } from "../shot-gate.ts";
import type { Storage } from "../storage.ts";
import { type Provider, provider, SvcFailure } from "../svc.ts";
import { checkUrl } from "./link.ts";
import { Allowance, isWho, operatedCity, Running, type Who, whoField } from "./svc-kit.ts";

export const name = "shot";
export const inject = ["svc", "cities", "records"];

export interface Config {
  /** The browser: the path of chrome-headless-shell, or of Chrome or Chromium. Required once the row is on. */
  readonly browser: string;
  /** The browser's own sandbox. Off only where the machine cannot give it (no user namespaces). */
  readonly sandbox: boolean;
  readonly who: Who;
  readonly perMinute: number;
  readonly perDay: number;
  readonly cityPerDay: number;
  /** Browsers running at once for the whole city; each person has one at a time. */
  readonly running: number;
  /** The viewport when a call names none, in CSS pixels. */
  readonly width: number;
  readonly height: number;
  /** The widest and the tallest viewport a call may ask for. */
  readonly maxWidth: number;
  readonly maxHeight: number;
  /** The tallest picture of a whole page. */
  readonly fullMax: number;
  readonly format: Format;
  /** 1 to 100, for jpeg and webp. */
  readonly quality: number;
  /** The largest picture kept, in bytes. */
  readonly maxBytes: number;
  /** The most a page and everything it loads may pass through the gate, in bytes. */
  readonly netBytes: number;
  /** The whole shot, browser start to picture; the browser is killed after. */
  readonly timeoutMs: number;
  /** How long to wait after the page's load event. */
  readonly settleMs: number;
  /** How long the same URL is answered from the last picture. At most keepMs. */
  readonly cacheMs: number;
  /** How long a picture no record refers to is kept, and a finished job is answered. */
  readonly keepMs: number;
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
  who: whoField("resident"),
  perMinute: field.integer(0, 10_000, 5),
  perDay: field.integer(0, 100_000, 60),
  cityPerDay: field.integer(0, 1_000_000, 600),
  running: field.integer(1, 16, 2),
  width: field.integer(320, 3840, 1280),
  height: field.integer(240, 3840, 800),
  maxWidth: field.integer(320, 3840, 1920),
  maxHeight: field.integer(240, 3840, 1920),
  fullMax: field.integer(240, 16_384, 8_000),
  format: formatField("jpeg"),
  quality: field.integer(1, 100, 80),
  maxBytes: field.integer(16 * 1024, 32 * 1024 * 1024, 4 * 1024 * 1024),
  netBytes: field.integer(1024 * 1024, 1024 * 1024 * 1024, 64 * 1024 * 1024),
  timeoutMs: field.integer(2_000, 120_000, 30_000),
  settleMs: field.integer(0, 10_000, 1_000),
  cacheMs: field.integer(0, 7 * 86_400_000, 6 * 3_600_000),
  keepMs: field.integer(60_000, 30 * 86_400_000, 86_400_000),
});

export const description = service({
  $type: "svc",
  v: 1,
  name: "shot",
  doc: "Takes a picture of the page at a link, for its card; the picture is a blob the host holds.",
  calls: {
    start: {
      doc: "Starts taking a picture of the page at a URL on the public internet.",
      args: {
        type: "map",
        req: ["url"],
        fields: {
          url: { type: "string", doc: "An http or https URL, at most 2000 characters." },
          width: { type: "integer", doc: "The viewport's width in CSS pixels; default: the host's." },
          height: { type: "integer", doc: "The viewport's height in CSS pixels; default: the host's." },
          full: { type: "boolean", doc: "The whole page, down to the host's limit, instead of the viewport." },
        },
      },
      ret: { type: "map", req: ["job"], fields: { job: { type: "string", doc: "Stands for this piece of work in get." } } },
      errs: {
        blocked: "The URL's host is not on the public internet, or its port is not 80 or 443.",
        unreachable: "The URL's host name does not resolve.",
      },
    },
    get: {
      doc: "Asks how far a picture has come; its CID once it is done. Only the one who started it may ask.",
      args: { type: "map", req: ["job"], fields: { job: { type: "string" } } },
      ret: {
        type: "map",
        req: ["done"],
        fields: {
          done: { type: "boolean" },
          err: { type: "string", doc: "Why it failed, in a word: blocked, unreachable, slow, big or broken; then done is true." },
          failed: { type: "string", doc: "Why it failed, in a sentence." },
          ref: { type: "link", doc: "The CID of the picture, a blob the host holds." },
          mime: { type: "string", doc: "image/jpeg, image/png or image/webp." },
          size: { type: "integer", doc: "The picture's size in bytes, for a blob reference." },
          width: { type: "integer" },
          height: { type: "integer" },
          url: { type: "string", doc: "Where the page was, after redirects." },
          at: { type: "integer", doc: "When the picture was taken, in milliseconds." },
        },
      },
      errs: { gone: "The host knows no such piece of work." },
    },
  },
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

/** Where pictures are kept: as blobs, each with a note of when it was taken. */
export interface ShotStore {
  put(bytes: Uint8Array, at: number): Cid;
  has(cid: Cid): boolean;
  /** Discards the pictures taken before `before` that no record refers to. */
  sweep(before: number): void;
}

/** The host's blobs, with a marker per picture in <root>/shot/. */
export function blobShots(storage: Storage): ShotStore {
  const marks = join(storage.root, "shot");
  return {
    put(bytes, at) {
      const cid = Cid.of(RAW, bytes);
      const path = blobPath(storage.root, cid);
      if (blobSize(storage.root, cid) === undefined) {
        const tmpDir = join(storage.root, "blobs", "tmp");
        mkdirSync(tmpDir, { recursive: true });
        const tmp = join(tmpDir, randomBytes(16).toString("hex"));
        writeFileSync(tmp, bytes, { flag: "wx" });
        mkdirSync(dirname(path), { recursive: true });
        renameSync(tmp, path);
      }
      mkdirSync(marks, { recursive: true });
      writeFileSync(join(marks, cid.toString()), String(at));
      return cid;
    },
    has: (cid) => blobSize(storage.root, cid) !== undefined,
    sweep(before) {
      let names: string[];
      try {
        names = readdirSync(marks);
      } catch {
        return;
      }
      for (const n of names) {
        const mark = join(marks, n);
        const at = statSync(mark, { throwIfNoEntry: false })?.mtimeMs ?? 0;
        if (at >= before) continue;
        let cid: Cid;
        try {
          cid = Cid.parse(n);
        } catch {
          rmSync(mark, { force: true });
          continue;
        }
        if (referrers(storage, cid).length === 0) rmSync(blobPath(storage.root, cid), { force: true });
        rmSync(mark, { force: true });
      }
    },
  };
}

interface Job {
  asker: string;
  done: boolean;
  err?: string;
  failed?: string;
  shot?: Shot;
  at: number;
}

export interface ShotOptions {
  config: Config;
  browser: Browser;
  store: ShotStore;
  is(asker: string | undefined, who: Who): boolean;
  /** How the gate resolves names and connects (tests), and who hears of its refusals. */
  net?: Pick<GateOptions, "resolve" | "connect" | "onRefused">;
  now?: () => number;
  /** Told when the browser itself fails, for the host's log. */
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

/** The shot service as a provider for zu-svc. `idle()` resolves when no work is running, for tests. */
export function shotProvider(opts: ShotOptions): Provider & { idle(): Promise<void> } {
  const { config, browser, store, is } = opts;
  const now = opts.now ?? Date.now;
  const minute = new Allowance(60_000, now);
  const day = new Allowance(86_400_000, now);
  const running = new Running(config.running);
  const jobs = new Map<string, Job>();
  const cache = new Map<string, Shot>();
  const work = new Set<Promise<void>>();
  let swept = 0;

  const prune = () => {
    const t = now();
    for (const [id, job] of jobs) if (job.done && t - job.at > config.keepMs) jobs.delete(id);
    for (const [id, job] of jobs) {
      if (jobs.size <= JOBS_MAX) break;
      if (job.done) jobs.delete(id);
    }
    if (t - swept >= SWEEP_EVERY_MS) {
      swept = t;
      store.sweep(t - config.keepMs);
    }
  };

  const newJob = (job: Job): string => {
    const id = randomBytes(12).toString("hex");
    jobs.set(id, job);
    return id;
  };

  /** One shot, start to picture, with the gate open around it; the failure in a word and a sentence. */
  const shoot = async (url: string, width: number, height: number, full: boolean): Promise<Shot> => {
    const gate = await openGate({ maxBytes: config.netBytes, ...opts.net });
    const signal = AbortSignal.timeout(config.timeoutMs);
    try {
      let picture: Awaited<ReturnType<Browser["shoot"]>>;
      try {
        picture = await browser.shoot({
          url,
          width,
          height,
          full,
          fullMax: config.fullMax,
          format: config.format,
          quality: config.quality,
          proxy: gate.proxy,
          loadMs: Math.floor(config.timeoutMs / 2),
          settleMs: config.settleMs,
          signal,
        });
      } catch (err) {
        if (signal.aborted) throw new Failure("slow", `the page took longer than ${config.timeoutMs} ms`);
        if (gate.over) throw new Failure("big", `the page loads more than ${config.netBytes} bytes`);
        if (gate.refused.length > 0)
          throw new Failure("blocked", `the page leads to an address not on the public internet (${gate.refused[0]})`);
        if (err instanceof ShotFailed && !err.broken) throw new Failure("unreachable", err.message);
        const text = err instanceof Error ? err.message : String(err);
        opts.log?.(`the browser failed: ${text}`);
        throw new Failure("broken", text);
      }
      if (signal.aborted) throw new Failure("slow", `the page took longer than ${config.timeoutMs} ms`);
      const { bytes, mime } = picture;
      if (bytes.length > config.maxBytes) throw new Failure("big", `the picture is larger than ${config.maxBytes} bytes`);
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
        const width = dimension(input.width, config.width, 320, config.maxWidth, "width");
        const height = dimension(input.height, config.height, 240, config.maxHeight, "height");
        const full = input.full === true;
        const url = target.toString();
        const key = `${width}x${height}${full ? "f" : ""} ${url}`;

        const hit = cache.get(key);
        if (hit && now() - hit.at < config.cacheMs && store.has(hit.ref)) {
          cache.delete(key);
          cache.set(key, hit);
          return { job: newJob({ asker, done: true, shot: hit, at: now() }) };
        }

        // Asked here for a clear answer; the gate asks again for every request the page makes.
        try {
          await checkedAddress(target.hostname, Number(target.port || (target.protocol === "https:" ? 443 : 80)), opts.net?.resolve);
        } catch (err) {
          if (err instanceof GateRefusal) throw new SvcFailure(err.word, err.message);
          throw err;
        }
        if (running.has(asker)) throw new SvcFailure("busy", "your last picture is still being taken; wait for it");
        if (running.size >= config.running) throw new SvcFailure("busy", "this service is busy; try again shortly");
        minute.take([`p:${asker}`, config.perMinute]);
        day.take([`p:${asker}`, config.perDay], ["city", config.cityPerDay]);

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
    (asker) => is(asker, config.who),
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

/** The browser named by the row: an executable file, or an error that says what to set. */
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

export function apply(ctx: Context, config: Config): void {
  const path = checkBrowser(config.browser);
  if (config.cacheMs > config.keepMs) throw new Error("shot: cacheMs is at most keepMs, or a cached picture may be discarded");
  if (config.width > config.maxWidth || config.height > config.maxHeight)
    throw new Error("shot: width and height are at most maxWidth and maxHeight");
  const city = operatedCity(ctx, name);
  const store = blobShots(ctx.records.storage);
  store.sweep(Date.now() - config.keepMs);
  if (!config.sandbox) ctx.logger(name).warn("the browser runs without its sandbox");
  ctx.svc.provide(
    city,
    shotProvider({
      config,
      browser: chrome({ path, sandbox: config.sandbox }),
      store,
      is: (asker, who) => isWho(ctx, city, asker, who),
      log: (text) => ctx.logger(name).warn(text),
    }),
  );
}
