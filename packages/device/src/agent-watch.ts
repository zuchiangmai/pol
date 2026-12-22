import { apply, decoder, type JsonValue } from "@earendil-works/chord/delta";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import type { AppServices } from "@pol/contract/app";
import { description } from "@pol/contract/svc/agent";
import {
  type Args,
  argsOf,
  COMMON_ERRORS,
  concatAll,
  decode,
  encode,
  fromJson,
  isValueMap,
  type Ret,
  retOf,
  SvcError,
  valueProblem,
} from "@pol/zu";
import { ServiceError, wordOfStatus } from "./link-error.ts";

type Snapshot = Ret<typeof description, "get">;
type Watch = NonNullable<AppServices["svc.agent"]["watch"]>;
const FRAME_LIMIT = 48 * 1024 * 1024;

function snapshot(value: unknown, job: string): value is Snapshot {
  return isValueMap(value) && value.job === job && !valueProblem(retOf(description, "get"), value, "output");
}

function failure(word: string, status = 0): SvcError {
  return new SvcError(word, status, `agent/get: ${word}`);
}

async function consume(res: Response, signal: AbortSignal, job: string, next: Parameters<Watch>[2], stopAtApproval?: boolean) {
  const media = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const single: Uint8Array[] | undefined = media === "application/cbor" ? [] : undefined;
  if (!res.ok || !res.body || (!single && media !== "text/event-stream")) {
    await res.body?.cancel();
    throw failure(res.ok ? "none" : wordOfStatus(res.status), res.status);
  }
  const reader = res.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const sse = new SseDecoder();
  let revision: JsonValue | undefined;
  let last: Snapshot | undefined;
  let pending = 0;
  let timedOut = false;
  try {
    for (;;) {
      signal.throwIfAborted();
      const timer = setTimeout(() => {
        timedOut = true;
        cancel();
      }, 45_000);
      const { done, value } = await reader.read().finally(() => clearTimeout(timer));
      signal.throwIfAborted();
      if (timedOut) throw failure("timeout");
      if (done) {
        if (!single) throw failure("offline");
        const current = decode(concatAll(single));
        if (!snapshot(current, job)) throw failure("bad");
        await next(current);
        return current;
      }
      pending += value.length;
      if (pending > FRAME_LIMIT) throw failure("big");
      if (single) {
        single.push(value);
        continue;
      }
      for (const event of sse.push(value)) {
        signal.throwIfAborted();
        pending = 0;
        if (event.event === "end") {
          const open =
            !last || last.state === "queued" || last.state === "running" || (!stopAtApproval && last.state === "waiting_approval");
          if (open) throw failure("offline");
          return last;
        }
        const data: unknown = JSON.parse(event.data);
        if (event.event === "error" && typeof data === "string") {
          const status = Object.entries(COMMON_ERRORS).find(([word]) => word === data)?.[1];
          throw failure(data, status);
        }
        if (!Array.isArray(data) || data.length > 4096) throw failure("bad");
        revision = apply<JsonValue>(revision, decoder().decode(data));
        const current = fromJson(revision);
        if (!snapshot(current, job)) throw failure("bad");
        await next(current);
        if (stopAtApproval && current.state === "waiting_approval") return current;
        last = current;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

interface WatchOptions {
  readonly origin: string;
  readonly city?: string;
  readonly fetch: typeof fetch;
  readonly statement: () => Promise<string | undefined>;
  readonly lifetime: AbortSignal;
  readonly stopAtApproval?: boolean;
}

export async function streamAgentGet(opts: WatchOptions, args: Args<typeof description, "get">, next: Parameters<Watch>[2]) {
  const signal = opts.lifetime;
  if (valueProblem(argsOf(description, "get"), args)) throw failure("bad");
  const job = args.job;
  const body = encode(args).slice();
  const authorization = await opts.statement();
  if (!authorization) throw failure("auth", 401);
  signal.throwIfAborted();
  const url = new URL("/.well-known/zu-svc/agent/get", opts.origin);
  if (opts.city) url.searchParams.set("to", opts.city);
  const { fetch: fetcher } = opts;
  const res = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/cbor", accept: "text/event-stream", authorization },
    body,
    signal,
  });
  return consume(res, signal, job, next, opts.stopAtApproval);
}

export function agentWatch(options: () => WatchOptions): Watch {
  return (call, input, next, end) => {
    const opts = options();
    const stop = new AbortController();
    const signal = AbortSignal.any([opts.lifetime, stop.signal]);
    const request = call === "get" ? streamAgentGet({ ...opts, lifetime: signal }, input, next) : Promise.reject(failure("bad"));
    void request.then(
      () => {
        if (!stop.signal.aborted) end();
      },
      (err: unknown) => {
        if (stop.signal.aborted) return;
        const reason = opts.lifetime.aborted ? (opts.lifetime.reason === "stale" ? failure("stale") : failure("auth", 401)) : err;
        const error = reason instanceof Error ? reason : failure("offline");
        end(error instanceof SvcError ? new ServiceError("agent", "get", error.err, error.status, error.message) : error);
      },
    );
    return () => stop.abort();
  };
}
