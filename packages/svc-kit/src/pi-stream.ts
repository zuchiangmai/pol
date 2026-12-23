import * as http from "node:http";
import type { AssistantMessage, AssistantMessageEvent } from "@earendil-works/pi-ai";
import { combineAbortSignals } from "@earendil-works/pi-ai/utils/abort-signals";
import { AssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { type ServerSentEvent, SseDecoder } from "@earendil-works/pi-ai/utils/sse";
import { REASONING_MODEL_MAX_TOKENS, resolveCompletionMaxTokens } from "rakazo-context";
import { SvcFailure } from "./provider.ts";
import { asObject, ProviderError } from "./svc-kit.ts";

export { REASONING_MODEL_MAX_TOKENS, resolveCompletionMaxTokens };

export const MODEL_STREAM_TIMEOUT_MS = 120_000;
export const MODEL_CONNECT_TIMEOUT_MS = 30_000;
export const MODEL_STREAM_IDLE_TIMEOUT_MS = 180_000;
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

type NodeUndiciDispatcherCtor = new (opts: Record<string, unknown>) => NodeUndiciDispatcher;

interface HttpWithGlobalProxy {
  setGlobalProxyFromEnv?: (proxyEnv?: Record<string, string>) => () => void;
}

export function nodeFetchUsesEnvProxy(): boolean {
  const flags = [...process.execArgv, ...(process.env.NODE_OPTIONS?.split(/\s+/) ?? [])];
  return process.env.NODE_USE_ENV_PROXY === "1" || flags.includes("--use-env-proxy");
}

function activeProxyCacheKey(): string {
  if (!nodeFetchUsesEnvProxy()) return "direct";
  return [
    process.env.http_proxy ?? "",
    process.env.HTTP_PROXY ?? "",
    process.env.https_proxy ?? "",
    process.env.HTTPS_PROXY ?? "",
    process.env.no_proxy ?? "",
    process.env.NO_PROXY ?? "",
  ].join("\u0000");
}

function resolveBuiltinUndiciConstructors(): {
  readonly AgentCtor?: NodeUndiciDispatcherCtor;
  readonly EnvProxyCtor?: NodeUndiciDispatcherCtor;
} {
  new Request("http://127.0.0.1/");
  const sym =
    Object.getOwnPropertySymbols(globalThis)
      .filter((s) => /^undici\.globalDispatcher\.\d+$/.test(s.description ?? ""))
      .sort((a, b) => Number(b.description!.split(".").at(-1)) - Number(a.description!.split(".").at(-1)))[0] ??
    Symbol.for("undici.globalDispatcher.1");
  const readCurrentCtor = (): NodeUndiciDispatcherCtor | undefined => {
    const current = (globalThis as Record<symbol, unknown>)[sym] as { constructor?: NodeUndiciDispatcherCtor } | undefined;
    const ctor = current?.constructor;
    return typeof ctor === "function" && ctor !== Object ? ctor : undefined;
  };
  const setProxy = (http as HttpWithGlobalProxy).setGlobalProxyFromEnv;
  const initialCtor = readCurrentCtor();
  let AgentCtor: NodeUndiciDispatcherCtor | undefined;
  let EnvProxyCtor: NodeUndiciDispatcherCtor | undefined;
  if (initialCtor?.name === "EnvHttpProxyAgent") {
    EnvProxyCtor = initialCtor;
    if (typeof setProxy === "function") {
      const restore = setProxy({});
      try {
        AgentCtor = readCurrentCtor();
      } finally {
        restore();
      }
    }
  } else {
    AgentCtor = initialCtor;
    if (typeof setProxy === "function") {
      const restore = setProxy({ HTTP_PROXY: "http://127.0.0.1:1" });
      try {
        const candidate = readCurrentCtor();
        if (candidate && candidate !== AgentCtor) EnvProxyCtor = candidate;
      } finally {
        restore();
      }
    }
  }
  return {
    ...(AgentCtor ? { AgentCtor } : {}),
    ...(EnvProxyCtor ? { EnvProxyCtor } : {}),
  };
}

let sharedModelStreamDispatcher: NodeUndiciDispatcher | undefined;
let sharedModelStreamDispatcherKey: string | undefined;

export function createNodeModelStreamDispatcher(
  connectTimeoutMs = modelConnectTimeoutMs(),
  useEnvProxy = nodeFetchUsesEnvProxy(),
): NodeUndiciDispatcher | undefined {
  try {
    const { AgentCtor, EnvProxyCtor } = resolveBuiltinUndiciConstructors();
    const Ctor = useEnvProxy ? (EnvProxyCtor ?? AgentCtor) : AgentCtor;
    if (!Ctor) return undefined;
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
  const connectMs = modelConnectTimeoutMs();
  const useEnvProxy = nodeFetchUsesEnvProxy();
  const nextKey = `${connectMs}:${activeProxyCacheKey()}`;
  if (sharedModelStreamDispatcher && sharedModelStreamDispatcherKey === nextKey) {
    return sharedModelStreamDispatcher;
  }
  const previous = sharedModelStreamDispatcher;
  sharedModelStreamDispatcher = createNodeModelStreamDispatcher(connectMs, useEnvProxy);
  sharedModelStreamDispatcherKey = sharedModelStreamDispatcher ? nextKey : undefined;
  if (previous && previous !== sharedModelStreamDispatcher) {
    void previous.close?.().catch(() => undefined);
  }
  return sharedModelStreamDispatcher;
}

function resetBrokenModelStreamDispatcher(used: NodeUndiciDispatcher | undefined): void {
  if (!used || sharedModelStreamDispatcher !== used) return;
  sharedModelStreamDispatcher = undefined;
  sharedModelStreamDispatcherKey = undefined;
  void used.close?.().catch(() => undefined);
}

/** Semantic event-level idle watchdog for active model streams. */
export interface StreamIdleWatchdog {
  readonly signal: AbortSignal;
  ping(): void;
  wrap(stream: AssistantMessageEventStream): AssistantMessageEventStream;
  dispose(): void;
}

/**
 * Bounds idle silence between yielded `AssistantMessageEvent` frames once streaming begins,
 * so comment-only SSE keep-alives cannot stall a model step indefinitely.
 */
export function modelStreamIdleWatchdog(
  upstream: AbortSignal | undefined,
  idleTimeoutMs: number = modelStreamIdleTimeoutMs(),
): StreamIdleWatchdog {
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

  const clearTimer = () => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };

  const dispose = () => {
    disposed = true;
    clearTimer();
    upstream?.removeEventListener("abort", onUpstreamAbort);
  };

  const ping = () => {
    clearTimer();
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
            clearTimer();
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

export function adaptJsonProxyResponseToSse(
  response: Response,
  parsed: Record<string, unknown>,
  expectedApi: "openai-completions" | "anthropic-messages",
): Response | undefined {
  let sseText: string;
  if (expectedApi === "openai-completions") {
    const first = Array.isArray(parsed.choices) ? asObject(parsed.choices[0]) : undefined;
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
  } else {
    const usage = asObject(parsed.usage) ?? {};
    const events: string[] = [];
    const push = (type: string, payload: Record<string, unknown> = {}) =>
      events.push(`event: ${type}\ndata: ${JSON.stringify({ type, ...payload })}\n\n`);
    const emitBlock = (index: number, startBlock: Record<string, unknown>, deltas: readonly Record<string, unknown>[]) => {
      push("content_block_start", { index, content_block: startBlock });
      for (const delta of deltas) push("content_block_delta", { index, delta });
      push("content_block_stop", { index });
    };
    push("message_start", {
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
    push("message_delta", { delta: { stop_reason: stopReason }, usage });
    push("message_stop");
    sseText = events.join("");
  }

  return replaceBody(response, sseText);
}

function replaceBody(response: Response, body: string | ReadableStream<Uint8Array>): Response {
  const headers = new Headers(response.headers);
  if (typeof body === "string") headers.set("content-type", "text/event-stream; charset=utf-8");
  headers.delete("content-length");
  headers.delete("content-encoding");
  return new Response(body, { status: response.status, statusText: response.statusText, headers });
}

export interface PiStreamTrace {
  readonly api: "openai-completions" | "anthropic-messages";
  visible?: boolean;
  transportError?: unknown;
  done?: boolean;
  fault?: Record<string, unknown>;
}

export function piStreamFault(data: string | undefined, explicit = true) {
  if (!data || Buffer.byteLength(data) > 64 * 1024) return;
  try {
    const parsed = asObject(JSON.parse(data));
    if (explicit || parsed?.type === "error" || asObject(parsed?.error)) return parsed;
  } catch {}
}

export interface SplitTimeoutFetchOptions {
  readonly trace?: PiStreamTrace;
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
  const caller = opts.signal ?? init.signal ?? (url instanceof Request ? url.signal : undefined);
  caller?.throwIfAborted();
  const fetcher = opts.fetcher ?? globalThis.fetch;
  const dispatcher = !("dispatcher" in init) && isNodeFetch(fetcher) ? getNodeModelStreamDispatcher() : undefined;
  const timeout = new AbortController();
  const headerRequest = combineAbortSignals([caller, timeout.signal]);
  const headerMs = opts.headerTimeoutMs ?? modelStreamTimeoutMs();
  const idleMs = opts.idleTimeoutMs ?? modelStreamIdleTimeoutMs();
  let timer: ReturnType<typeof setTimeout> | undefined;
  if (headerMs > 0)
    timer = setTimeout(() => timeout.abort(new DOMException(MODEL_STREAM_HEADER_TIMEOUT_MESSAGE, "TimeoutError")), headerMs).unref();
  let response: Response;
  try {
    response = await fetcher(url, { ...init, signal: headerRequest.signal ?? timeout.signal, ...(dispatcher ? { dispatcher } : {}) });
  } catch (error) {
    if (isBrokenHttp2SessionError(error)) resetBrokenModelStreamDispatcher(dispatcher);
    caller?.throwIfAborted();
    if (error instanceof SvcFailure || error instanceof ProviderError) throw error;
    throw new ProviderError(opts.providerLabel, 0, timeout.signal.aborted ? MODEL_STREAM_HEADER_TIMEOUT_MESSAGE : "");
  } finally {
    headerRequest.cleanup();
    clearTimeout(timer);
  }

  if (!response.body) return response;
  const idle = new AbortController();
  const watch = () => {
    if (idleMs <= 0) return;
    clearTimeout(timer);
    timer = setTimeout(() => idle.abort(new Error(MODEL_STREAM_IDLE_TIMEOUT_MESSAGE)), idleMs).unref();
  };
  watch();
  const streaming = response.ok && response.headers.get("content-type")?.toLowerCase().includes("text/event-stream");
  const trace = streaming ? opts.trace : undefined;
  const decoder = trace?.api === "openai-completions" ? new SseDecoder() : undefined;
  const encoder = decoder && new TextEncoder();
  const forward = (frames: ServerSentEvent[], out: TransformStreamDefaultController<Uint8Array>) => {
    if (!trace || !encoder) return;
    for (const { event, data, raw } of frames) {
      const value = data.trim();
      if (!event && !value) continue;
      if (value === "[DONE]") trace.done = true;
      if (!trace.fault && (event === "error" || data.includes('"error"'))) {
        const fault = piStreamFault(data, event === "error");
        if (fault) trace.fault = fault;
      }
      out.enqueue(encoder.encode(`${raw.join("\n")}\n\n`));
    }
  };
  const tap = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.byteLength) watch();
      if (decoder) forward(decoder.push(chunk), controller);
      else controller.enqueue(chunk);
    },
    flush(controller) {
      if (decoder) forward(decoder.end(), controller);
    },
  });
  const clear = () => clearTimeout(timer);
  const signal = streaming && caller ? AbortSignal.any([caller, idle.signal]) : idle.signal;
  void response.body.pipeTo(tap.writable, { signal }).then(clear, (error) => {
    clear();
    if (trace) trace.transportError = error;
  });
  return replaceBody(response, tap.readable);
}
