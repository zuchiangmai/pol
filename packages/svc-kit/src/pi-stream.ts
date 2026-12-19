import type {
  Api,
  AssistantMessage,
  AssistantMessageEvent,
  Context,
  Model,
  Models,
  ModelsSimpleStreamOptions,
  ProviderHeaders,
  SimpleStreamOptions,
  StreamOptions,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import {
  DEFAULT_MODEL_MAX_TOKENS,
  effectiveContextWindow,
  effectiveOutputReserve,
  operatorMaxTokens,
  REASONING_MODEL_MAX_TOKENS,
  resolveCompletionMaxTokens,
} from "rakazo-context";
import { SvcFailure } from "./provider.ts";
import { ProviderError } from "./svc-kit.ts";

export {
  DEFAULT_MODEL_MAX_TOKENS,
  effectiveContextWindow,
  effectiveOutputReserve,
  operatorMaxTokens,
  REASONING_MODEL_MAX_TOKENS,
  resolveCompletionMaxTokens,
};

export const MODEL_STREAM_TIMEOUT_MS = 120_000;
export const MODEL_CONNECT_TIMEOUT_MS = 30_000;
export const MODEL_STREAM_IDLE_TIMEOUT_MS = 180_000;
export const DEFAULT_MODEL_STREAM_MAX_RETRIES = 1;
export const ADDRESS_ATTEMPT_TIMEOUT_MS = 2_000;
export const MODEL_STREAM_IDLE_TIMEOUT_MESSAGE = "Model stream idle timeout";
export const MODEL_STREAM_HEADER_TIMEOUT_MESSAGE = "Model response headers timed out";

export const MODEL_STREAM_AGENT_TIMEOUTS = {
  headersTimeout: 0,
  bodyTimeout: 0,
  allowH2: false,
} as const;

function timeoutMsFromEnv(value: string | undefined, fallback: number, min = 1_000, max = 300_000): number {
  const trimmed = value?.trim();
  if (!trimmed) return fallback;
  const raw = Number(trimmed);
  return Number.isInteger(raw) && raw >= min && raw <= max ? raw : fallback;
}

export function modelStreamMaxRetries(): number {
  const value = process.env.MODEL_STREAM_MAX_RETRIES?.trim();
  const raw = Number(value || DEFAULT_MODEL_STREAM_MAX_RETRIES);
  return Number.isInteger(raw) && raw >= 0 && raw <= 5 ? raw : DEFAULT_MODEL_STREAM_MAX_RETRIES;
}

export function modelStreamTimeoutMs(): number {
  return timeoutMsFromEnv(process.env.MODEL_STREAM_TIMEOUT_MS, MODEL_STREAM_TIMEOUT_MS, 1_000, 2_147_483_647);
}

export function modelConnectTimeoutMs(): number {
  return timeoutMsFromEnv(process.env.MODEL_CONNECT_TIMEOUT_MS, MODEL_CONNECT_TIMEOUT_MS);
}

export function modelStreamIdleTimeoutMs(): number {
  return timeoutMsFromEnv(process.env.MODEL_STREAM_IDLE_TIMEOUT_MS, MODEL_STREAM_IDLE_TIMEOUT_MS, 0, 2_147_483_647);
}

const NODE_BUILTIN_FETCH = globalThis.fetch;

export function isNodeFetch(fetcher?: typeof globalThis.fetch): boolean {
  return (fetcher ?? globalThis.fetch) === NODE_BUILTIN_FETCH;
}

interface NodeUndiciDispatcher {
  close?: () => Promise<void>;
}

let sharedModelStreamDispatcher: NodeUndiciDispatcher | undefined;

export function createNodeModelStreamDispatcher(connectTimeoutMs = modelConnectTimeoutMs()): NodeUndiciDispatcher | undefined {
  try {
    new Request("http://127.0.0.1/");
    const sym = Symbol.for("undici.globalDispatcher.1");
    const globalDispatcher = (globalThis as Record<symbol, unknown>)[sym] as
      | { constructor?: new (opts: Record<string, unknown>) => NodeUndiciDispatcher }
      | undefined;
    const Ctor = globalDispatcher?.constructor;
    if (typeof Ctor !== "function" || Ctor === Object) return undefined;
    return new Ctor({
      ...MODEL_STREAM_AGENT_TIMEOUTS,
      connect: {
        timeout: connectTimeoutMs,
        autoSelectFamilyAttemptTimeout: ADDRESS_ATTEMPT_TIMEOUT_MS,
      },
    });
  } catch {
    return undefined;
  }
}

export function getNodeModelStreamDispatcher(): NodeUndiciDispatcher | undefined {
  sharedModelStreamDispatcher ??= createNodeModelStreamDispatcher();
  return sharedModelStreamDispatcher;
}

function resetBrokenModelStreamDispatcher(used: NodeUndiciDispatcher | undefined): void {
  if (!used || sharedModelStreamDispatcher !== used) return;
  sharedModelStreamDispatcher = undefined;
  void used.close?.().catch(() => undefined);
}

function isBrokenHttp2SessionError(error: unknown, depth = 0): boolean {
  if (depth > 4 || error == null || typeof error !== "object") return false;
  const record = error as { code?: unknown; message?: unknown; cause?: unknown };
  const text = `${typeof record.code === "string" ? record.code : ""} ${
    typeof record.message === "string" ? record.message : ""
  }`.toLowerCase();
  if (/err_http2_(?:invalid_session|goaway_session|stream_cancel)|session has been destroyed|pending stream has been canceled/.test(text)) {
    return true;
  }
  return isBrokenHttp2SessionError(record.cause, depth + 1);
}

export interface StreamIdleWatchdog {
  readonly signal: AbortSignal;
  isTimedOut(): boolean;
  ping(): void;
  wrap(stream: AssistantMessageEventStream): AssistantMessageEventStream;
  dispose(): void;
}

export function modelStreamIdleWatchdog(upstream?: AbortSignal, idleTimeoutMs = modelStreamIdleTimeoutMs()): StreamIdleWatchdog {
  const controller = new AbortController();
  let timedOut = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const onUpstreamAbort = () => controller.abort(upstream?.reason);
  if (upstream?.aborted) controller.abort(upstream.reason);
  else upstream?.addEventListener("abort", onUpstreamAbort, { once: true });

  const arm = () => {
    if (disposed || controller.signal.aborted || idleTimeoutMs <= 0) return;
    timer = setTimeout(() => {
      timer = undefined;
      if (controller.signal.aborted) return;
      timedOut = true;
      controller.abort(new Error(MODEL_STREAM_IDLE_TIMEOUT_MESSAGE));
    }, idleTimeoutMs);
    timer.unref?.();
  };

  const dispose = () => {
    disposed = true;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    upstream?.removeEventListener("abort", onUpstreamAbort);
  };

  const ping = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    arm();
  };

  const describeTimeout = (message: AssistantMessage): AssistantMessage =>
    timedOut && message.stopReason === "aborted"
      ? {
          ...message,
          stopReason: "error",
          errorMessage: MODEL_STREAM_IDLE_TIMEOUT_MESSAGE,
        }
      : message;

  const rewrite = (event: AssistantMessageEvent): AssistantMessageEvent => {
    if (event.type !== "error") return event;
    const error = describeTimeout(event.error);
    return error === event.error ? event : { type: "error", reason: "error", error };
  };

  return {
    signal: controller.signal,
    isTimedOut: () => timedOut,
    ping,
    dispose,
    wrap(inner) {
      class Watched extends AssistantMessageEventStream {
        override async *[Symbol.asyncIterator](): AsyncGenerator<AssistantMessageEvent> {
          try {
            for await (const event of inner) {
              ping();
              yield rewrite(event);
            }
          } finally {
            dispose();
          }
        }
        override result(): Promise<AssistantMessage> {
          return inner.result().then(describeTimeout).finally(dispose);
        }
      }
      return new Watched();
    },
  };
}

const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function boundBodyIdleRead(response: Response, idleTimeoutMs: number): Response {
  if (idleTimeoutMs <= 0 || response.body == null || NULL_BODY_STATUSES.has(response.status)) {
    return response;
  }
  const reader = response.body.getReader();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const read = reader.read().then(
        (chunk) => ({ kind: "chunk" as const, chunk }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );
      const timeout = new Promise<{ kind: "timeout" }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: "timeout" }), idleTimeoutMs);
        timer.unref?.();
      });
      const outcome = await Promise.race([read, timeout]);
      clear();
      if (outcome.kind === "timeout") {
        const error = new Error(MODEL_STREAM_IDLE_TIMEOUT_MESSAGE);
        void reader.cancel(error).catch(() => undefined);
        controller.error(error);
        return;
      }
      if (outcome.kind === "error") {
        controller.error(outcome.error);
        return;
      }
      if (outcome.chunk.done) controller.close();
      else controller.enqueue(outcome.chunk.value);
    },
    cancel(reason) {
      clear();
      return reader.cancel(reason);
    },
  });
  const headers = new Headers(response.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function watchOkResponseBody(response: Response, watchdog: StreamIdleWatchdog, disposeOnEnd: boolean): Response {
  if (response.body == null || NULL_BODY_STATUSES.has(response.status)) {
    if (disposeOnEnd) watchdog.dispose();
    return response;
  }
  watchdog.ping();
  const reader = response.body.getReader();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (watchdog.signal.aborted) {
        const reason = watchdog.signal.reason ?? new Error("Request aborted");
        if (disposeOnEnd) watchdog.dispose();
        void reader.cancel(reason).catch(() => undefined);
        controller.error(reason);
        return;
      }
      let onAbort: (() => void) | undefined;
      const aborted = new Promise<{ kind: "aborted"; reason: unknown }>((resolve) => {
        onAbort = () => resolve({ kind: "aborted", reason: watchdog.signal.reason ?? new Error("Request aborted") });
        watchdog.signal.addEventListener("abort", onAbort, { once: true });
      });
      const read = reader.read().then(
        (chunk) => ({ kind: "chunk" as const, chunk }),
        (error: unknown) => ({ kind: "error" as const, error }),
      );
      const outcome = await Promise.race([read, aborted]);
      if (onAbort) watchdog.signal.removeEventListener("abort", onAbort);
      if (outcome.kind === "aborted") {
        if (disposeOnEnd) watchdog.dispose();
        void reader.cancel(outcome.reason).catch(() => undefined);
        controller.error(outcome.reason);
        return;
      }
      if (outcome.kind === "error") {
        if (disposeOnEnd) watchdog.dispose();
        controller.error(outcome.error);
        return;
      }
      if (outcome.chunk.done) {
        if (disposeOnEnd) watchdog.dispose();
        controller.close();
        return;
      }
      if (outcome.chunk.value.byteLength > 0) {
        watchdog.ping();
      }
      controller.enqueue(outcome.chunk.value);
    },
    cancel(reason) {
      if (disposeOnEnd) watchdog.dispose();
      return reader.cancel(reason);
    },
  });
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: new Headers(response.headers),
  });
}

export interface SplitTimeoutFetchOptions {
  readonly providerLabel: string;
  readonly fetcher?: typeof fetch;
  readonly headerTimeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly signal?: AbortSignal;
}

export async function fetchWithSplitTimeouts(
  url: string | URL | Request,
  init: RequestInit,
  opts: SplitTimeoutFetchOptions,
): Promise<Response> {
  const fetcher = opts.fetcher ?? globalThis.fetch;
  const callerSignal = opts.signal ?? init.signal ?? undefined;
  callerSignal?.throwIfAborted();

  const headerMs = opts.headerTimeoutMs ?? modelStreamTimeoutMs();
  const idleMs = opts.idleTimeoutMs ?? modelStreamIdleTimeoutMs();
  const watchdog = modelStreamIdleWatchdog(callerSignal, idleMs);
  const requestController = new AbortController();

  let headerTimedOut = false;
  let headerTimer: ReturnType<typeof setTimeout> | undefined;

  const onWatchdogAbort = () => {
    if (!requestController.signal.aborted) {
      requestController.abort(watchdog.signal.reason);
    }
  };
  if (watchdog.signal.aborted) requestController.abort(watchdog.signal.reason);
  else watchdog.signal.addEventListener("abort", onWatchdogAbort, { once: true });

  if (headerMs > 0) {
    headerTimer = setTimeout(() => {
      headerTimer = undefined;
      if (!requestController.signal.aborted) {
        headerTimedOut = true;
        requestController.abort(new DOMException(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE, "TimeoutError"));
      }
    }, headerMs);
    headerTimer.unref?.();
  }

  const attachNodeDispatcher = !(init && "dispatcher" in init) && isNodeFetch(fetcher);
  const usedDispatcher = attachNodeDispatcher ? getNodeModelStreamDispatcher() : undefined;
  const requestInit: RequestInit = usedDispatcher
    ? ({ ...init, signal: requestController.signal, dispatcher: usedDispatcher } as RequestInit)
    : { ...init, signal: requestController.signal };

  let response: Response;
  try {
    response = await fetcher(url, requestInit);
  } catch (error) {
    watchdog.signal.removeEventListener("abort", onWatchdogAbort);
    watchdog.dispose();
    if (isBrokenHttp2SessionError(error)) {
      resetBrokenModelStreamDispatcher(usedDispatcher);
    }
    if (callerSignal?.aborted && !headerTimedOut) {
      callerSignal.throwIfAborted();
    }
    if (error instanceof SvcFailure || error instanceof ProviderError) throw error;
    throw new ProviderError(opts.providerLabel, 0, headerTimedOut ? MODEL_STREAM_HEADER_TIMEOUT_MESSAGE : "");
  } finally {
    if (headerTimer !== undefined) clearTimeout(headerTimer);
    headerTimer = undefined;
  }

  const isEventStream = (response.headers.get("content-type") ?? "").toLowerCase().includes("text/event-stream");
  if (!response.ok || !isEventStream) {
    watchdog.signal.removeEventListener("abort", onWatchdogAbort);
    watchdog.dispose();
    return boundBodyIdleRead(response, idleMs);
  }

  return watchOkResponseBody(response, watchdog, true);
}

function adaptJsonProxyResponseToSse(response: Response, text: string): Response | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return undefined;
  const obj = parsed as Record<string, unknown>;
  if (!Array.isArray(obj.choices)) return undefined;
  const first = obj.choices[0] as Record<string, unknown> | undefined;
  if (!first || typeof first !== "object" || !("message" in first) || "delta" in first) return undefined;
  const message = (first.message ?? {}) as Record<string, unknown>;
  const chunk = {
    id: typeof obj.id === "string" ? obj.id : "cmpl_json",
    object: "chat.completion.chunk",
    ...(typeof obj.created === "number" ? { created: obj.created } : {}),
    ...(typeof obj.model === "string" ? { model: obj.model } : {}),
    ...(obj.usage && typeof obj.usage === "object" ? { usage: obj.usage } : {}),
    choices: [
      {
        index: 0,
        delta: message,
        finish_reason: typeof first.finish_reason === "string" ? first.finish_reason : "stop",
      },
    ],
  };
  const sseText = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
  const headers = new Headers(response.headers);
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(sseText, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function modelRequestFetch(
  fetchImpl: ModelsSimpleStreamOptions["fetch"],
  idleTimeoutMs: number,
  watchdog: StreamIdleWatchdog,
  headerTimeoutMs = modelStreamTimeoutMs(),
): NonNullable<ModelsSimpleStreamOptions["fetch"]> {
  return async (input, init) => {
    const fetcher = fetchImpl ?? globalThis.fetch;
    const attachNodeDispatcher = !(init && "dispatcher" in init) && isNodeFetch(fetcher);
    const usedDispatcher = attachNodeDispatcher ? getNodeModelStreamDispatcher() : undefined;

    const requestSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    const requestController = new AbortController();
    let headerTimedOut = false;
    let headerTimer: ReturnType<typeof setTimeout> | undefined;

    const onRequestAbort = () => {
      if (!requestController.signal.aborted) requestController.abort(requestSignal?.reason);
    };
    const onWatchdogAbort = () => {
      if (!requestController.signal.aborted) requestController.abort(watchdog.signal.reason);
    };
    if (requestSignal?.aborted) requestController.abort(requestSignal.reason);
    else requestSignal?.addEventListener("abort", onRequestAbort, { once: true });
    if (watchdog.signal.aborted) requestController.abort(watchdog.signal.reason);
    else watchdog.signal.addEventListener("abort", onWatchdogAbort, { once: true });

    if (headerTimeoutMs > 0) {
      headerTimer = setTimeout(() => {
        headerTimer = undefined;
        if (!requestController.signal.aborted) {
          headerTimedOut = true;
          requestController.abort(new DOMException(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE, "TimeoutError"));
        }
      }, headerTimeoutMs);
      headerTimer.unref?.();
    }

    const requestInit: RequestInit = usedDispatcher
      ? ({ ...init, signal: requestController.signal, dispatcher: usedDispatcher } as RequestInit)
      : { ...init, signal: requestController.signal };

    let response: Response;
    try {
      response = await fetcher(input, requestInit);
    } catch (error) {
      requestSignal?.removeEventListener("abort", onRequestAbort);
      watchdog.signal.removeEventListener("abort", onWatchdogAbort);
      if (isBrokenHttp2SessionError(error)) {
        resetBrokenModelStreamDispatcher(usedDispatcher);
      }
      if (headerTimedOut && !watchdog.signal.aborted) {
        throw new DOMException(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE, "TimeoutError");
      }
      throw error;
    } finally {
      if (headerTimer !== undefined) clearTimeout(headerTimer);
      headerTimer = undefined;
    }

    if (!response.ok) {
      requestSignal?.removeEventListener("abort", onRequestAbort);
      watchdog.signal.removeEventListener("abort", onWatchdogAbort);
      return boundBodyIdleRead(response, idleTimeoutMs);
    }

    const watched = watchOkResponseBody(response, watchdog, false);
    const ct = (watched.headers.get("content-type") ?? "").toLowerCase();
    if (ct.includes("application/json")) {
      const text = await watched.text();
      return (
        adaptJsonProxyResponseToSse(watched, text) ??
        new Response(text, {
          status: watched.status,
          statusText: watched.statusText,
          headers: watched.headers,
        })
      );
    }
    return watched;
  };
}

function hasHeader(headers: ProviderHeaders | undefined, name: string): boolean {
  const target = name.toLowerCase();
  return Object.keys(headers ?? {}).some((key) => key.toLowerCase() === target);
}

const APIS_WITHOUT_CUSTOM_FETCH = new Set<Api>(["google-generative-ai", "google-vertex"]);

export function reliableStreamOptions(
  model: Pick<Model<Api>, "api" | "provider" | "maxTokens" | "reasoning"> & Partial<Pick<Model<Api>, "contextWindow">>,
  options?: ModelsSimpleStreamOptions,
  configuredMaxTokens?: number,
  cacheRetention?: ModelsSimpleStreamOptions["cacheRetention"],
): ModelsSimpleStreamOptions {
  const reasoningActive = model.reasoning && (options?.reasoning !== undefined ? options.reasoning !== "minimal" : true);
  let next: ModelsSimpleStreamOptions = {
    ...options,
    ...(cacheRetention ? { cacheRetention } : {}),
    timeoutMs: options?.timeoutMs ?? modelStreamTimeoutMs(),
    maxRetries: options?.maxRetries ?? modelStreamMaxRetries(),
    maxTokens: resolveCompletionMaxTokens(
      model.maxTokens,
      configuredMaxTokens,
      options?.maxTokens,
      reasoningActive,
      model.contextWindow,
      operatorMaxTokens(model),
    ),
  };

  if (model.provider === "openai-codex" || model.api === "openai-codex-responses") {
    next = { ...next, transport: "sse" };
  }

  if (model.provider === "opencode" || model.provider === "opencode-go") {
    const sessionId = next.sessionId?.trim() || "pol-session";
    next = {
      ...next,
      sessionId,
      headers: {
        ...(hasHeader(next.headers, "x-opencode-session") ? {} : { "x-opencode-session": sessionId }),
        ...(hasHeader(next.headers, "x-opencode-client") ? {} : { "x-opencode-client": "pol" }),
        ...next.headers,
      },
    };
  }

  return next;
}

export function reliableModelStream(
  models: Models,
  model: Model<Api>,
  context: Context,
  options?: ModelsSimpleStreamOptions,
  configuredMaxTokens?: number,
  runStream?: (prepared: ModelsSimpleStreamOptions) => AssistantMessageEventStream,
  cacheRetention?: ModelsSimpleStreamOptions["cacheRetention"],
  idleTimeoutMs = modelStreamIdleTimeoutMs(),
): AssistantMessageEventStream {
  const headerTimeoutMs = options?.timeoutMs ?? modelStreamTimeoutMs();
  const watchdog = modelStreamIdleWatchdog(options?.signal, idleTimeoutMs);
  try {
    const customFetch = APIS_WITHOUT_CUSTOM_FETCH.has(model.api)
      ? options?.fetch
      : modelRequestFetch(options?.fetch, idleTimeoutMs, watchdog, headerTimeoutMs);
    const prepared = reliableStreamOptions(
      model,
      {
        ...options,
        timeoutMs: Math.max(headerTimeoutMs, idleTimeoutMs, 600_000),
        signal: watchdog.signal,
        ...(customFetch ? { fetch: customFetch } : {}),
        onResponse: (response, requestModel) => {
          if (response.status >= 200 && response.status < 300) watchdog.ping();
          return options?.onResponse?.(response, requestModel);
        },
      },
      configuredMaxTokens,
      cacheRetention,
    );
    const stream = runStream ? runStream(prepared) : models.streamSimple(model, context, prepared);
    return watchdog.wrap(stream);
  } catch (error) {
    watchdog.dispose();
    throw error;
  }
}

export interface ReliableProviderStreamsDefaults {
  readonly fetcher?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
  readonly idleTimeoutMs?: number;
  readonly maxRetries?: number;
}

export interface TypedProviderStreams<TApi extends Api> {
  stream(model: Model<TApi>, context: TranscriptContext, options?: StreamOptions): AssistantMessageEventStream;
  streamSimple(model: Model<TApi>, context: TranscriptContext, options?: SimpleStreamOptions): AssistantMessageEventStream;
}

export function reliableProviderStreams<TApi extends Api>(
  streams: TypedProviderStreams<TApi>,
  defaults?: ReliableProviderStreamsDefaults,
): TypedProviderStreams<TApi> {
  const buildWatchdogAndFetch = (model: Model<TApi>, options?: StreamOptions) => {
    const headerTimeoutMs = options?.timeoutMs ?? defaults?.timeoutMs ?? modelStreamTimeoutMs();
    const idleMs = defaults?.idleTimeoutMs ?? modelStreamIdleTimeoutMs();
    const maxRetries = options?.maxRetries ?? defaults?.maxRetries ?? modelStreamMaxRetries();
    const baseFetch = options?.fetch ?? defaults?.fetcher;
    const watchdog = modelStreamIdleWatchdog(options?.signal, idleMs);
    const customFetch = APIS_WITHOUT_CUSTOM_FETCH.has(model.api)
      ? baseFetch
      : modelRequestFetch(baseFetch, idleMs, watchdog, headerTimeoutMs);
    return { headerTimeoutMs, idleMs, maxRetries, watchdog, customFetch };
  };
  return {
    stream(model: Model<TApi>, context: TranscriptContext, options?: StreamOptions) {
      const { headerTimeoutMs, idleMs, maxRetries, watchdog, customFetch } = buildWatchdogAndFetch(model, options);
      try {
        const prepared: StreamOptions = {
          ...options,
          maxRetries,
          timeoutMs: Math.max(headerTimeoutMs, idleMs, 600_000),
          signal: watchdog.signal,
          maxTokens: resolveCompletionMaxTokens(
            model.maxTokens,
            undefined,
            options?.maxTokens,
            model.reasoning,
            model.contextWindow,
            operatorMaxTokens(model),
          ),
          ...(customFetch ? { fetch: customFetch } : {}),
          onResponse: (response, requestModel) => {
            if (response.status >= 200 && response.status < 300) watchdog.ping();
            return options?.onResponse?.(response, requestModel);
          },
        };
        return watchdog.wrap(streams.stream(model, context, prepared));
      } catch (error) {
        watchdog.dispose();
        throw error;
      }
    },
    streamSimple(model: Model<TApi>, context: TranscriptContext, options?: SimpleStreamOptions) {
      const { headerTimeoutMs, idleMs, maxRetries, watchdog, customFetch } = buildWatchdogAndFetch(model, options);
      try {
        const prepared = reliableStreamOptions(model, {
          ...options,
          maxRetries,
          timeoutMs: Math.max(headerTimeoutMs, idleMs, 600_000),
          signal: watchdog.signal,
          ...(customFetch ? { fetch: customFetch } : {}),
          onResponse: (response, requestModel) => {
            if (response.status >= 200 && response.status < 300) watchdog.ping();
            return options?.onResponse?.(response, requestModel);
          },
        });
        return watchdog.wrap(streams.streamSimple(model, context, prepared));
      } catch (error) {
        watchdog.dispose();
        throw error;
      }
    },
  };
}
