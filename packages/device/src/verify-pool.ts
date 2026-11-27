// Checking the signatures of records that arrive (records.ts `take`) off the thread that draws the page. An Ed25519
// check in plain JavaScript takes about a millisecond, so a page of a hundred records held the page for a tenth of a
// second, and a first reading of ten thousand for many seconds.
//
// The work is split where `verifyRecord` (packages/zu record.ts) splits it: the checks before the signer's keys are
// read (the header's shape, its DIDs, its path, the order of `prev`, and the signature) need nothing but the header,
// and run in workers here; the rest (whether `pub` is a key of `by` at `at`, and whether `at` is after the records in
// `prev`) asks the directory and the store, and runs on the page (records.ts). A record passes both or is refused,
// as one checked by `verifyRecord` alone is. Where no worker can be had (Node, a test, a browser that refuses one, a
// worker that failed), the same checks run on the page's thread, in stretches.

import { type Cid, encode, type Header, type Value, verifyRecord } from "@pol/zu";
import { stretch } from "./turns.ts";

/** What the checks before the keys found: nothing (`undefined`), or why the record fails. */
export type PreVerdict = string | undefined;

/** The checks of `verifyRecord` that come before the signer's keys are read. */
export async function preCheck(header: Value, dev: boolean): Promise<PreVerdict> {
  // With every key taken for the signer's and no `prev` known, what `verifyRecord` can still refuse is the above.
  const verdict = await verifyRecord(header, { isKeyOf: () => true, dev });
  return verdict.ok ? undefined : `${verdict.invalid}: ${verdict.detail}`;
}

/**
 * The checks of `verifyRecord` after the signature, in its order: `pub` is a Zu signing key of `by` at `at`, and `at`
 * is after the `at` of every record `prev` lists that is known. Undefined when they pass, else why not. Throws what
 * `isKeyOf` throws (a ResolveError when the keys cannot be read now).
 */
export async function afterSignature(
  h: Header,
  isKeyOf: (by: string, pub: string, at: number | bigint) => boolean | Promise<boolean>,
  atOf: (cid: Cid) => number | bigint | undefined,
): Promise<PreVerdict> {
  if (!(await isKeyOf(h.by, h.pub, h.at))) return `pub: ${h.pub} is not a Zu signing key of ${h.by}`;
  for (const cid of h.prev) {
    const earlier = atOf(cid);
    if (earlier !== undefined && BigInt(h.at) <= BigInt(earlier)) return `at: at ${h.at} is not after ${earlier} of ${cid}`;
  }
  return undefined;
}

export interface VerifyRequest {
  readonly id: number;
  readonly dev: boolean;
  /** Each header as its DRISL bytes. */
  readonly headers: readonly Uint8Array[];
}

export interface VerifyResponse {
  readonly id: number;
  /** For each header, in order: null when it passed, else why it failed. */
  readonly verdicts: readonly (string | null)[];
}

export interface VerifyWorkerLike {
  postMessage(message: VerifyRequest): void;
  onmessage: ((event: MessageEvent<VerifyResponse>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  terminate(): void;
}

export interface VerifyPoolOptions {
  /** How many workers at most; 0 checks on this thread. Never more than the device's cores less one. */
  readonly size: number;
  readonly dev: boolean;
  /** Makes one worker; the browser's by default. Throwing means none can be had. */
  readonly createWorker?: (() => VerifyWorkerLike) | undefined;
  /** How many cores the device has, for a test; `navigator.hardwareConcurrency` by default. */
  readonly cores?: number | undefined;
}

/** A batch smaller than this is checked on the page's thread: posting it costs about what checking it does. */
const SMALL = 8;

interface Waiting {
  readonly resolve: (verdicts: readonly (string | null)[]) => void;
  readonly reject: (err: Error) => void;
}

interface Running {
  readonly worker: VerifyWorkerLike;
  readonly waiting: Map<number, Waiting>;
}

export class VerifyPool {
  private readonly size: number;
  private readonly dev: boolean;
  private readonly createWorker: () => VerifyWorkerLike;
  private workers: Running[] | undefined;
  /** No worker can be had here: every batch is checked on this thread. */
  private inline: boolean;
  private nextId = 1;
  /** How many records were checked in a worker, for a test and for a measurement. */
  offThread = 0;

  constructor(options: VerifyPoolOptions) {
    const cores = options.cores ?? (typeof navigator !== "undefined" ? navigator.hardwareConcurrency : undefined) ?? 1;
    this.size = Math.max(0, Math.min(options.size, cores - 1));
    this.dev = options.dev;
    this.createWorker = options.createWorker ?? (() => new Worker(new URL("./verify.worker.ts", import.meta.url), { type: "module" }));
    this.inline = this.size === 0 || (options.createWorker === undefined && typeof Worker !== "function");
  }

  /** The checks before the keys, for each header in order. Never rejects for want of a worker. */
  async check(headers: readonly Header[]): Promise<PreVerdict[]> {
    if (this.inline || headers.length < SMALL) return this.here(headers);
    const bytes: (Uint8Array | undefined)[] = headers.map((h) => {
      try {
        return encode(h);
      } catch {
        // Not a value DRISL writes: checked here, where `verifyRecord` says what is wrong with it.
        return undefined;
      }
    });
    const workers = this.start();
    if (workers.length === 0) return this.here(headers);
    const out: PreVerdict[] = new Array(headers.length);
    const sendable: number[] = [];
    for (let i = 0; i < headers.length; i++) if (bytes[i] !== undefined) sendable.push(i);
    const per = Math.ceil(sendable.length / workers.length);
    const parts = workers.map((running, w) => ({ running, at: sendable.slice(w * per, (w + 1) * per) })).filter((p) => p.at.length > 0);
    await Promise.all(
      parts.map(async ({ running, at }) => {
        try {
          const verdicts = await this.post(
            running,
            at.map((i) => bytes[i] as Uint8Array),
          );
          for (const [j, i] of at.entries()) out[i] = verdicts[j] ?? undefined;
          this.offThread += at.length;
        } catch {
          const here = await this.here(at.map((i) => headers[i] as Header));
          for (const [j, i] of at.entries()) out[i] = here[j];
        }
      }),
    );
    for (let i = 0; i < headers.length; i++) {
      if (bytes[i] === undefined) out[i] = await preCheck(headers[i] as Header, this.dev);
    }
    return out;
  }

  close(): void {
    for (const running of this.workers ?? []) this.stop(running, new Error("the verification pool is closed"));
    this.workers = [];
    this.inline = true;
  }

  private start(): Running[] {
    if (this.workers) return this.workers;
    const workers: Running[] = [];
    for (let i = 0; i < this.size; i++) {
      let worker: VerifyWorkerLike;
      try {
        worker = this.createWorker();
      } catch {
        break;
      }
      const running: Running = { worker, waiting: new Map() };
      worker.onmessage = (event) => {
        const msg = event.data;
        const waiter = running.waiting.get(msg.id);
        if (!waiter) return;
        running.waiting.delete(msg.id);
        waiter.resolve(msg.verdicts);
      };
      worker.onerror = (event) => {
        // A worker that fails is not used again; what it was given is checked on this thread.
        this.stop(running, new Error(event.message || "a verification worker failed"));
        this.workers = (this.workers ?? []).filter((w) => w !== running);
        if (this.workers.length === 0) this.inline = true;
      };
      workers.push(running);
    }
    if (workers.length === 0) this.inline = true;
    this.workers = workers;
    return workers;
  }

  private stop(running: Running, err: Error): void {
    running.worker.terminate();
    for (const waiter of running.waiting.values()) waiter.reject(err);
    running.waiting.clear();
  }

  private post(running: Running, headers: readonly Uint8Array[]): Promise<readonly (string | null)[]> {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      running.waiting.set(id, { resolve, reject });
      try {
        running.worker.postMessage({ id, dev: this.dev, headers });
      } catch (err) {
        running.waiting.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private async here(headers: readonly Header[]): Promise<PreVerdict[]> {
    const out: PreVerdict[] = [];
    const work = stretch();
    for (const header of headers) {
      out.push(await preCheck(header, this.dev));
      const turn = work.rest();
      if (turn) await turn;
    }
    return out;
  }
}
