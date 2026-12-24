import { apply, decoder, type JsonValue } from "@earendil-works/chord/delta";
import { SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { description as agentDescription } from "@pol/contract/svc/agent";
import {
  type Args,
  argsOf,
  COMMON_ERRORS,
  concatAll,
  type Description,
  decode,
  encode,
  type FieldDescription,
  fromJson,
  isValueMap,
  type Ret,
  retOf,
  SvcError,
  type ValueMap,
  valueProblem,
} from "@pol/zu";
import { ServiceError, wordOfStatus } from "./link-error.ts";

type Snapshot = Ret<typeof agentDescription, "get">;
type ViewSnapshot = Ret<typeof agentDescription, "view">;
const FRAME_LIMIT = 48 * 1024 * 1024;

function snapshotState(snapshot: ValueMap): unknown {
  if (typeof snapshot.state === "string") return snapshot.state;
  return isValueMap(snapshot.meta) ? snapshot.meta.state : undefined;
}

export type ServiceWatch = <T extends ValueMap = ValueMap>(
  call: string,
  input: ValueMap,
  next: (snapshot: T) => void | Promise<void>,
  end: (error?: Error) => void,
) => () => void;

function hasJobField(output: FieldDescription): boolean {
  return output.type === "map" && isValueMap(output.fields) && Object.hasOwn(output.fields, "job");
}

function validFrame<T extends ValueMap>(value: unknown, output: FieldDescription, job: string | undefined): value is T {
  if (!isValueMap(value)) return false;
  if (job !== undefined && value.job !== job) return false;
  return !valueProblem(output, value, "output");
}

function failure(service: string, call: string, word: string, status = 0): SvcError {
  return new SvcError(word, status, `${service}/${call}: ${word}`);
}

async function consume<T extends ValueMap>(
  res: Response,
  signal: AbortSignal,
  service: string,
  call: string,
  output: FieldDescription,
  job: string | undefined,
  next: (snapshot: T) => void | Promise<void>,
  stopAtApproval?: boolean,
): Promise<T> {
  const media = res.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const single: Uint8Array[] | undefined = media === "application/cbor" ? [] : undefined;
  if (!res.ok || !res.body || (!single && media !== "text/event-stream")) {
    await res.body?.cancel();
    throw failure(service, call, res.ok ? "none" : wordOfStatus(res.status), res.status);
  }
  const reader = res.body.getReader();
  const cancel = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", cancel, { once: true });
  const sse = new SseDecoder();
  let revision: JsonValue | undefined;
  let last: T | undefined;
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
      if (timedOut) throw failure(service, call, "timeout");
      if (done) {
        if (!single) throw failure(service, call, "offline");
        const current = decode(concatAll(single));
        if (!validFrame<T>(current, output, job)) throw failure(service, call, "bad");
        await next(current);
        return current;
      }
      pending += value.length;
      if (pending > FRAME_LIMIT) throw failure(service, call, "big");
      if (single) {
        single.push(value);
        continue;
      }
      for (const event of sse.push(value)) {
        signal.throwIfAborted();
        pending = 0;
        if (event.event === "end") {
          if (!last) throw failure(service, call, "offline");
          const state = snapshotState(last);
          const open = state === "queued" || state === "running" || (!stopAtApproval && state === "waiting_approval");
          if (open) throw failure(service, call, "offline");
          return last;
        }
        const data: unknown = JSON.parse(event.data);
        if (event.event === "error" && typeof data === "string") {
          const status = Object.entries(COMMON_ERRORS).find(([word]) => word === data)?.[1];
          throw failure(service, call, data, status);
        }
        if (!Array.isArray(data) || data.length > 4096) throw failure(service, call, "bad");
        revision = apply<JsonValue>(revision, decoder().decode(data));
        const current = fromJson(revision);
        if (!validFrame<T>(current, output, job)) throw failure(service, call, "bad");
        await next(current);
        if (stopAtApproval && snapshotState(current) === "waiting_approval") return current;
        last = current;
      }
    }
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
  }
}

export interface WatchOptions {
  readonly origin: string;
  readonly city?: string;
  readonly fetch: typeof fetch;
  readonly statement: () => Promise<string | undefined>;
  readonly lifetime: AbortSignal;
  readonly stopAtApproval?: boolean;
}

export interface ServiceWatchOptions extends WatchOptions {
  readonly service: string;
  readonly description: Description;
}

export async function streamServiceWatch<T extends ValueMap = ValueMap>(
  opts: ServiceWatchOptions,
  call: string,
  args: ValueMap,
  next: (snapshot: T) => void | Promise<void>,
): Promise<T> {
  const signal = opts.lifetime;
  if (!Object.hasOwn(opts.description.calls, call)) throw failure(opts.service, call, "bad");
  if (valueProblem(argsOf(opts.description, call), args)) throw failure(opts.service, call, "bad");
  const output = retOf(opts.description, call);
  const expectedJob = hasJobField(output) && typeof args.job === "string" ? args.job : undefined;
  const body = encode(args).slice();
  const authorization = await opts.statement();
  if (!authorization) throw failure(opts.service, call, "auth", 401);
  signal.throwIfAborted();
  const url = new URL(`/.well-known/zu-svc/${opts.service}/${call}`, opts.origin);
  if (opts.city) url.searchParams.set("to", opts.city);
  const { fetch: fetcher } = opts;
  const res = await fetcher(url, {
    method: "POST",
    headers: { "content-type": "application/cbor", accept: "text/event-stream", authorization },
    body,
    signal,
  });
  return consume<T>(res, signal, opts.service, call, output, expectedJob, next, opts.stopAtApproval);
}

export async function streamAgentGet(
  opts: WatchOptions,
  args: Args<typeof agentDescription, "get">,
  next: (snapshot: Snapshot) => void | Promise<void>,
): Promise<Snapshot> {
  return streamServiceWatch<Snapshot>({ ...opts, service: "agent", description: agentDescription }, "get", args, next);
}

export async function streamAgentView(
  opts: WatchOptions,
  args: Args<typeof agentDescription, "view">,
  next: (snapshot: ViewSnapshot) => void | Promise<void>,
): Promise<ViewSnapshot> {
  return streamServiceWatch<ViewSnapshot>({ ...opts, service: "agent", description: agentDescription }, "view", args, next);
}

export function serviceWatchClient(service: string, description: Description, options: () => WatchOptions): ServiceWatch {
  return (call, input, next, end) => {
    const opts = options();
    const stop = new AbortController();
    const signal = AbortSignal.any([opts.lifetime, stop.signal]);
    const request = Object.hasOwn(description.calls, call)
      ? streamServiceWatch({ ...opts, service, description, lifetime: signal }, call, input, next)
      : Promise.reject(failure(service, call, "bad"));
    void request.then(
      () => {
        if (!stop.signal.aborted) end();
      },
      (err: unknown) => {
        if (stop.signal.aborted) return;
        const reason = opts.lifetime.aborted
          ? opts.lifetime.reason === "stale"
            ? failure(service, call, "stale")
            : failure(service, call, "auth", 401)
          : err;
        const error = reason instanceof Error ? reason : failure(service, call, "offline");
        end(error instanceof SvcError ? new ServiceError(service, call, error.err, error.status, error.message) : error);
      },
    );
    return () => stop.abort();
  };
}

export function agentWatch(options: () => WatchOptions, description: Description = agentDescription): ServiceWatch {
  return serviceWatchClient("agent", description, options);
}
