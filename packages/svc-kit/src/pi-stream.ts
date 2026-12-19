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
import { asObject, ProviderError } from "./svc-kit.ts";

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

function wrapResponseBody(
  response: Response,
  opts: {
    readonly idleTimeoutMs?: number;
    readonly signal?: AbortSignal;
    readonly onActivity?: () => void;
    readonly onEnd?: () => void;
    readonly stripEncoding?: boolean;
  },
): Response {
  const idleMs = opts.idleTimeoutMs ?? 0;
  if (response.body == null || NULL_BODY_STATUSES.has(response.status) || (!opts.signal && idleMs <= 0)) {
    opts.onEnd?.();
    return response;
  }
  opts.onActivity?.();
  const reader = response.body.getReader();
  let ended = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  const finish = () => {
    clearTimer();
    if (ended) return;
    ended = true;
    opts.onEnd?.();
  };
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (opts.signal?.aborted) {
        const reason = opts.signal.reason ?? new Error("Request aborted");
        finish();
        void reader.cancel(reason).catch(() => undefined);
        controller.error(reason);
        return;
      }
      let onAbort: (() => void) | undefined;
      const races: Promise<{ kind: "chunk"; chunk: ReadableStreamReadResult<Uint8Array> } | { kind: "error"; error: unknown }>[] = [
        reader.read().then(
          (chunk) => ({ kind: "chunk" as const, chunk }),
          (error: unknown) => ({ kind: "error" as const, error }),
        ),
      ];
      if (opts.signal) {
        const sig = opts.signal;
        races.push(
          new Promise((resolve) => {
            onAbort = () => resolve({ kind: "error", error: sig.reason ?? new Error("Request aborted") });
            sig.addEventListener("abort", onAbort, { once: true });
          }),
        );
      }
      if (idleMs > 0) {
        races.push(
          new Promise((resolve) => {
            timer = setTimeout(() => resolve({ kind: "error", error: new Error(MODEL_STREAM_IDLE_TIMEOUT_MESSAGE) }), idleMs);
            timer.unref?.();
          }),
        );
      }
      const outcome = await Promise.race(races);
      clearTimer();
      if (onAbort) opts.signal?.removeEventListener("abort", onAbort);
      if (outcome.kind === "error") {
        finish();
        void reader.cancel(outcome.error).catch(() => undefined);
        controller.error(outcome.error);
        return;
      }
      if (outcome.chunk.done) {
        finish();
        controller.close();
        return;
      }
      if (outcome.chunk.value.byteLength > 0) opts.onActivity?.();
      controller.enqueue(outcome.chunk.value);
    },
    cancel(reason) {
      finish();
      return reader.cancel(reason);
    },
  });
  const headers = new Headers(response.headers);
  if (opts.stripEncoding) {
    headers.delete("content-encoding");
    headers.delete("content-length");
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

export function adaptJsonProxyResponseToSse(
  response: Response,
  text: string,
  expectedApi?: "openai-completions" | "anthropic-messages",
): Response | undefined {
  let rawParsed: unknown;
  try {
    rawParsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = asObject(rawParsed);
  if (!parsed) return undefined;

  let sseText: string | undefined;
  if (expectedApi !== "anthropic-messages" && Array.isArray(parsed.choices)) {
    const first = asObject(parsed.choices[0]);
    const rawMessage = first && "message" in first && !("delta" in first) ? asObject(first.message) : undefined;
    if (!first || !rawMessage) return undefined;
    const rawCalls = Array.isArray(rawMessage.tool_calls)
      ? rawMessage.tool_calls.map((tc, index) => {
          const tcObj = asObject(tc);
          if (!tcObj) return tc;
          const fn = asObject(tcObj.function);
          const normFn =
            fn && fn.arguments !== undefined && typeof fn.arguments !== "string" ? { ...fn, arguments: JSON.stringify(fn.arguments) } : fn;
          return { index: typeof tcObj.index === "number" ? tcObj.index : index, ...tcObj, ...(normFn ? { function: normFn } : {}) };
        })
      : undefined;
    const chunk = {
      ...(typeof parsed.id === "string" ? { id: parsed.id } : {}),
      object: "chat.completion.chunk",
      ...(typeof parsed.created === "number" ? { created: parsed.created } : {}),
      ...(typeof parsed.model === "string" ? { model: parsed.model } : {}),
      ...(asObject(parsed.usage) ? { usage: parsed.usage } : {}),
      choices: [
        {
          index: 0,
          delta: rawCalls ? { ...rawMessage, tool_calls: rawCalls } : rawMessage,
          finish_reason: typeof first.finish_reason === "string" && first.finish_reason !== "" ? first.finish_reason : "stop",
        },
      ],
    };
    sseText = `data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`;
  } else if (
    expectedApi === "anthropic-messages" ||
    (expectedApi === undefined && (Array.isArray(parsed.content) || parsed.type === "message"))
  ) {
    const usage = asObject(parsed.usage) ?? {};
    const events: string[] = [];
    const push = (event: string, payload: Record<string, unknown>) => events.push(`event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`);
    const emitBlock = (index: number, startBlock: Record<string, unknown>, deltas: readonly Record<string, unknown>[]) => {
      push("content_block_start", { type: "content_block_start", index, content_block: startBlock });
      for (const delta of deltas) push("content_block_delta", { type: "content_block_delta", index, delta });
      push("content_block_stop", { type: "content_block_stop", index });
    };
    push("message_start", {
      type: "message_start",
      message: {
        ...(typeof parsed.id === "string" ? { id: parsed.id } : {}),
        ...(typeof parsed.model === "string" && parsed.model.trim() !== "" ? { model: parsed.model } : {}),
        usage,
      },
    });
    let idx = 0;
    for (const rawBlock of Array.isArray(parsed.content) ? parsed.content : []) {
      const b = asObject(rawBlock);
      if (!b) continue;
      if (b.type === "text" && typeof b.text === "string") {
        emitBlock(idx++, { type: "text", text: "" }, b.text ? [{ type: "text_delta", text: b.text }] : []);
      } else if (b.type === "thinking" && typeof b.thinking === "string") {
        emitBlock(idx++, { type: "thinking", thinking: "", signature: "" }, [
          ...(b.thinking ? [{ type: "thinking_delta", thinking: b.thinking }] : []),
          ...(typeof b.signature === "string" && b.signature ? [{ type: "signature_delta", signature: b.signature }] : []),
        ]);
      } else if (b.type === "redacted_thinking" && typeof b.data === "string") {
        emitBlock(idx++, { type: "redacted_thinking", data: b.data }, []);
      } else if (b.type === "tool_use" && typeof b.name === "string") {
        const id = typeof b.id === "string" && b.id.trim() !== "" ? b.id : `call_${idx + 1}`;
        emitBlock(idx++, { type: "tool_use", id, name: b.name, input: {} }, [
          { type: "input_json_delta", partial_json: JSON.stringify(asObject(b.input) ?? {}) },
        ]);
      }
    }
    const stopReason = typeof parsed.stop_reason === "string" && parsed.stop_reason !== "" ? parsed.stop_reason : "end_turn";
    push("message_delta", { type: "message_delta", delta: { stop_reason: stopReason }, usage });
    push("message_stop", { type: "message_stop" });
    sseText = events.join("");
  }

  if (sseText === undefined) return undefined;
  const headers = new Headers(response.headers);
  headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(sseText, { status: response.status, statusText: response.statusText, headers });
}

async function executeSplitTimeoutFetch(
  input: string | URL | Request,
  init: RequestInit | undefined,
  opts: {
    readonly fetcher?: typeof globalThis.fetch;
    readonly headerTimeoutMs: number;
    readonly idleTimeoutMs: number;
    readonly watchdog: StreamIdleWatchdog;
    readonly callerSignal?: AbortSignal;
    readonly disposeWatchdogOnEnd: boolean;
    readonly adaptJsonToSse: boolean;
  },
): Promise<Response> {
  const fetcher = opts.fetcher ?? globalThis.fetch;
  const requestSignal = opts.callerSignal ?? init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const requestController = new AbortController();
  let headerTimedOut = false;
  let headerTimer: ReturnType<typeof setTimeout> | undefined;

  const onRequestAbort = () => {
    if (!requestController.signal.aborted) requestController.abort(requestSignal?.reason);
  };
  const onWatchdogAbort = () => {
    if (!requestController.signal.aborted) requestController.abort(opts.watchdog.signal.reason);
  };
  if (requestSignal?.aborted) requestController.abort(requestSignal.reason);
  else requestSignal?.addEventListener("abort", onRequestAbort, { once: true });
  if (opts.watchdog.signal.aborted) requestController.abort(opts.watchdog.signal.reason);
  else opts.watchdog.signal.addEventListener("abort", onWatchdogAbort, { once: true });

  const cleanup = () => {
    requestSignal?.removeEventListener("abort", onRequestAbort);
    opts.watchdog.signal.removeEventListener("abort", onWatchdogAbort);
    if (opts.disposeWatchdogOnEnd) opts.watchdog.dispose();
  };

  if (opts.headerTimeoutMs > 0) {
    headerTimer = setTimeout(() => {
      headerTimer = undefined;
      if (!requestController.signal.aborted) {
        headerTimedOut = true;
        requestController.abort(new DOMException(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE, "TimeoutError"));
      }
    }, opts.headerTimeoutMs);
    headerTimer.unref?.();
  }

  const attachNodeDispatcher = !(init && "dispatcher" in init) && isNodeFetch(fetcher);
  const usedDispatcher = attachNodeDispatcher ? getNodeModelStreamDispatcher() : undefined;
  const requestInit: RequestInit = usedDispatcher
    ? ({ ...init, signal: requestController.signal, dispatcher: usedDispatcher } as RequestInit)
    : { ...init, signal: requestController.signal };

  let response: Response;
  try {
    response = await fetcher(input, requestInit);
  } catch (error) {
    cleanup();
    if (isBrokenHttp2SessionError(error)) {
      resetBrokenModelStreamDispatcher(usedDispatcher);
    }
    if (headerTimedOut && !opts.watchdog.signal.aborted) {
      throw new DOMException(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE, "TimeoutError");
    }
    throw error;
  } finally {
    if (headerTimer !== undefined) clearTimeout(headerTimer);
    headerTimer = undefined;
  }

  const ct = (response.headers.get("content-type") ?? "").toLowerCase();
  if (!response.ok || (!opts.adaptJsonToSse && !ct.includes("text/event-stream"))) {
    cleanup();
    return wrapResponseBody(response, { idleTimeoutMs: opts.idleTimeoutMs, stripEncoding: true });
  }

  const watched = wrapResponseBody(response, {
    signal: opts.watchdog.signal,
    onActivity: () => opts.watchdog.ping(),
    onEnd: cleanup,
  });
  if (opts.adaptJsonToSse && ct.includes("application/json")) {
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
  const callerSignal = opts.signal ?? init.signal ?? undefined;
  callerSignal?.throwIfAborted();
  const headerTimeoutMs = opts.headerTimeoutMs ?? modelStreamTimeoutMs();
  const idleTimeoutMs = opts.idleTimeoutMs ?? modelStreamIdleTimeoutMs();
  const watchdog = modelStreamIdleWatchdog(callerSignal, idleTimeoutMs);
  try {
    return await executeSplitTimeoutFetch(url, init, {
      ...(opts.fetcher ? { fetcher: opts.fetcher } : {}),
      headerTimeoutMs,
      idleTimeoutMs,
      watchdog,
      ...(callerSignal ? { callerSignal } : {}),
      disposeWatchdogOnEnd: true,
      adaptJsonToSse: false,
    });
  } catch (error) {
    const headerTimedOut = error instanceof DOMException && error.message === MODEL_STREAM_HEADER_TIMEOUT_MESSAGE;
    if (callerSignal?.aborted && !headerTimedOut) {
      callerSignal.throwIfAborted();
    }
    if (error instanceof SvcFailure || error instanceof ProviderError) throw error;
    throw new ProviderError(opts.providerLabel, 0, headerTimedOut ? MODEL_STREAM_HEADER_TIMEOUT_MESSAGE : "");
  }
}

export function modelRequestFetch(
  fetchImpl: ModelsSimpleStreamOptions["fetch"],
  idleTimeoutMs: number,
  watchdog: StreamIdleWatchdog,
  headerTimeoutMs = modelStreamTimeoutMs(),
): NonNullable<ModelsSimpleStreamOptions["fetch"]> {
  return (input, init) =>
    executeSplitTimeoutFetch(input, init, {
      ...(fetchImpl ? { fetcher: fetchImpl } : {}),
      headerTimeoutMs,
      idleTimeoutMs,
      watchdog,
      disposeWatchdogOnEnd: false,
      adaptJsonToSse: true,
    });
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
