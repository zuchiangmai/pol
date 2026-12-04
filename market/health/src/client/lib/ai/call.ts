import { createE2eeFetch, E2EE_V2_1_X25519, type ReceiptEnvelope, receiptTranscript } from "aci-verifier";
import type { Channel } from "./channel.ts";
import type { Step } from "./protocol.ts";
import { type Check, PHALA } from "./trust.ts";

type Fetch = (url: string, init?: RequestInit) => Promise<Response>;

/** An OpenAI-style chat message as sent to the model. */
export type ChatMessage =
  | { role: "system" | "user"; content: string | ContentPart[] }
  | { role: "assistant"; content: string; tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[] }
  | { role: "tool"; tool_call_id: string; content: string };

/** A part of a user message: text, or an image as a data URL. */
export type ContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };

/** A tool the model may call: a neutral name and a JSON-schema of its arguments. */
export interface ToolSpec {
  type: "function";
  function: { name: string; description: string; parameters: Record<string, unknown> };
}

/** What one model call asks for. */
export interface CallRequest {
  messages: ChatMessage[];
  tools?: ToolSpec[];
  tool_choice?: "auto" | "none";
  response_format?: Record<string, unknown>;
  max_tokens?: number;
  temperature?: number;
  reasoning?: { enabled: boolean };
}

interface ToolCall {
  id: string;
  name: string;
  args: string;
}

/** What one model call returned, decrypted. */
export interface Turn {
  content: string;
  reasoning: string;
  toolCalls: ToolCall[];
  finish: string;
  usage?: { prompt: number; completion: number; cost?: number };
}

/** The gateway's signed receipt for one call, verified against the channel. */
export interface Receipt {
  id: string;
  ok: boolean;
  checks: Check[];
}

/** A piece of a streamed reply, shown before its receipt is verified. */
export type Delta = { kind: "text"; text: string } | { kind: "reasoning"; text: string };

/**
 * Why a call failed: the key was refused (Phala answers an unknown and a deactivated key alike), the key's budget or the
 * account's balance is spent, the key's rate limit is reached, the pinned node is gone, or the reply did not verify.
 */
export class CallError extends Error {
  readonly code: "auth" | "quota" | "rate" | "session" | "http" | "network" | "e2ee" | "cancelled";
  constructor(code: CallError["code"], message: string) {
    super(message);
    this.name = "CallError";
    this.code = code;
  }
}

/** The error for a reply the gateway refused, by its HTTP status: 401 for an unknown or deactivated key, 402 for a spent budget or balance, 429 for a rate limit. */
export function refusal(status: number, hint: string): CallError {
  if (status === 401 || status === 403) return new CallError("auth", hint);
  if (status === 402) return new CallError("quota", hint);
  if (status === 429) return new CallError("rate", hint);
  if (status === 412 || /session_not_accepted/.test(hint)) return new CallError("session", hint);
  return new CallError("http", `HTTP ${status}: ${hint}`);
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

interface Chunk {
  choices?: {
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number };
}

function readSse(lines: Iterable<string>, turn: Turn, onDelta?: (d: Delta) => void): void {
  for (const raw of lines) {
    const line = raw.trim();
    if (!line.startsWith("data:")) continue;
    const data = line.slice(5).trim();
    if (!data || data === "[DONE]") continue;
    const c = JSON.parse(data) as Chunk;
    if (c.usage) {
      turn.usage = {
        prompt: c.usage.prompt_tokens ?? 0,
        completion: c.usage.completion_tokens ?? 0,
        ...(typeof c.usage.cost === "number" ? { cost: c.usage.cost } : {}),
      };
    }
    for (const ch of c.choices ?? []) {
      const d = ch.delta;
      if (d?.reasoning_content) {
        turn.reasoning += d.reasoning_content;
        onDelta?.({ kind: "reasoning", text: d.reasoning_content });
      }
      if (d?.content) {
        turn.content += d.content;
        onDelta?.({ kind: "text", text: d.content });
      }
      for (const t of d?.tool_calls ?? []) {
        const i = t.index ?? turn.toolCalls.length;
        const cur = turn.toolCalls[i] ?? { id: "", name: "", args: "" };
        if (t.id) cur.id = t.id;
        if (t.function?.name) cur.name += t.function.name;
        if (t.function?.arguments) cur.args += t.function.arguments;
        turn.toolCalls[i] = cur;
      }
      if (ch.finish_reason) turn.finish = ch.finish_reason;
    }
  }
}

async function fetchReceipt(fetchImpl: Fetch, id: string, key: string): Promise<ReceiptEnvelope> {
  for (let i = 0; ; i++) {
    const r = await fetchImpl(`${PHALA.root}/v1/aci/receipts/${encodeURIComponent(id)}`, { headers: { authorization: `Bearer ${key}` } });
    if (r.ok) return (await r.json()) as ReceiptEnvelope;
    if (i >= 3 || r.status !== 404) throw new Error(`receipt HTTP ${r.status}`);
    await new Promise((res) => setTimeout(res, 400 * (i + 1)));
  }
}

async function checkReceipt(ch: Channel, envelope: ReceiptEnvelope, plain: string, wire: Uint8Array): Promise<Check[]> {
  const t = await receiptTranscript(envelope, ch.keyset, ch.digest, plain, wire);
  const want = ["receipt-1", "receipt-2", "receipt-3", "receipt-4", "upstream-1"];
  const checks: Check[] = want.map((id) => {
    const l = t.lines.find((x) => x.id === id);
    return { id, status: l?.status === "pass" ? "pass" : "fail", ...(l?.detail ? { detail: l.detail } : {}) };
  });
  const events = Array.isArray(envelope.event_log) ? (envelope.event_log as { type?: unknown; session_id?: unknown }[]) : [];
  const up = events.find((e) => e.type === "upstream.verified");
  const sid = typeof up?.session_id === "string" ? up.session_id : "";
  checks.push({ id: "pin", status: ch.pinned.some((p) => p.id === sid) ? "pass" : "fail", detail: sid.slice(0, 16) || "no session" });
  return checks;
}

/**
 * One model call through the channel: the request goes out under E2EE v2.1 pinned to the verified nodes, the reply is
 * decrypted as it streams (reported through `onDelta`, still unverified), then the gateway's receipt is fetched and
 * verified. A reply whose receipt fails is returned with `receipt.ok` false; the caller must not use it.
 */
export async function complete(
  ch: Channel,
  key: string,
  req: CallRequest,
  o: { onDelta?: (d: Delta) => void; onStep?: (s: Step) => void; signal?: AbortSignal; fetch?: Fetch } = {},
): Promise<{ turn: Turn; receipt: Receipt }> {
  const fetchImpl: Fetch = o.fetch ?? ((u, i) => fetch(u, i));
  const step = o.onStep ?? (() => {});
  const body = { model: ch.model, stream: true, ...req, provider: { aci_session_ids: ch.pinned.map((p) => p.id) } };
  const plain = JSON.stringify(body);
  const wire: Uint8Array[] = [];
  let receiptId = "";
  const tapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const res = await fetchImpl(String(input instanceof Request ? input.url : input), init);
    receiptId = res.headers.get("x-receipt-id") ?? "";
    if (!res.body) return res;
    const tap = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, ctl) {
        wire.push(chunk.slice());
        ctl.enqueue(chunk);
      },
    });
    return new Response(res.body.pipeThrough(tap), { status: res.status, statusText: res.statusText, headers: res.headers });
  };
  const e2ee = createE2eeFetch({ transcript: ch.transcript, fetch: tapped });
  step({ id: "seal", status: "pass", detail: E2EE_V2_1_X25519 });
  step({ id: "send", status: "run", detail: ch.pinned.map((p) => p.id.slice(0, 12)).join(", ") });
  let res: Response;
  try {
    res = await e2ee(`${PHALA.root}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: plain,
      ...(o.signal ? { signal: o.signal } : {}),
    });
  } catch (e) {
    if (o.signal?.aborted) throw new CallError("cancelled", "cancelled");
    throw new CallError(e instanceof TypeError ? "network" : "e2ee", msg(e));
  }
  if (!res.ok) {
    const hint = (await res.text().catch(() => "")).slice(0, 300);
    throw refusal(res.status, hint);
  }
  step({ id: "send", status: "pass", detail: receiptId ? `receipt ${receiptId.slice(0, 16)}…` : `HTTP ${res.status}` });
  step({ id: "stream", status: "run" });
  const turn: Turn = { content: "", reasoning: "", toolCalls: [], finish: "" };
  try {
    const reader = res.body?.pipeThrough(new TextDecoderStream()).getReader();
    let buf = "";
    while (reader) {
      if (o.signal?.aborted) {
        void reader.cancel().catch(() => undefined);
        throw new CallError("cancelled", "cancelled");
      }
      const { value, done } = await reader.read();
      if (done) break;
      buf += value;
      const cut = buf.lastIndexOf("\n");
      if (cut < 0) continue;
      readSse(buf.slice(0, cut).split("\n"), turn, o.onDelta);
      buf = buf.slice(cut + 1);
    }
    readSse(buf.split("\n"), turn, o.onDelta);
  } catch (e) {
    if (o.signal?.aborted) throw new CallError("cancelled", "cancelled");
    throw new CallError("e2ee", msg(e));
  }
  turn.toolCalls = turn.toolCalls.filter(Boolean);
  step({ id: "stream", status: "pass", detail: `${wire.reduce((n, c) => n + c.length, 0)} B` });
  step({ id: "receipt", status: "run" });
  let checks: Check[];
  try {
    if (!receiptId) throw new Error("no receipt id");
    checks = await checkReceipt(ch, await fetchReceipt(fetchImpl, receiptId, key), plain, concat(wire));
  } catch (e) {
    checks = [{ id: "receipt", status: "fail", detail: msg(e) }];
  }
  for (const c of checks) step(c);
  const ok = checks.every((c) => c.status === "pass");
  step({ id: "receipt", status: ok ? "pass" : "fail", detail: `${checks.filter((c) => c.status === "pass").length}/${checks.length}` });
  return { turn, receipt: { id: receiptId, ok, checks } };
}
