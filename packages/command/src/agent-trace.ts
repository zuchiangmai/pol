import type { ValueMap } from "@pol/zu";

type Fields = Record<string, unknown>;

function fieldsOf(raw: unknown): Fields {
  if (typeof raw !== "string") return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Fields) : {};
  } catch {
    return {};
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : value === undefined ? "" : JSON.stringify(value));

const count = (value: unknown) => (typeof value === "number" || typeof value === "bigint" ? Number(value) : 0);

function ephemeralNote(raw: unknown): string {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return "";
  const fields = raw as Fields;
  return ` ephemeral profile=${count(fields.profileChars)}chars notes=${count(fields.notes)} (RAM only)`;
}

export function formatTraceEvent(ev: ValueMap): string {
  const seq = `#${count(ev.seq)}`;
  const kind = String(ev.kind ?? "");
  const data = fieldsOf(ev.data);
  switch (kind) {
    case "user":
      return `${seq} › user: ${text(data.text)}`;
    case "steer":
      return `${seq} › steer: ${text(data.text)}`;
    case "memory":
      return `${seq} ◆ memory injected role=${text(data.role)} ids=${Array.isArray(data.ids) ? data.ids.join(",") : ""}${ephemeralNote(data.ephemeral)}`;
    case "assistant":
      return `${seq} ◇ assistant: ${text(data.text) || "(tool calls only)"}`;
    case "tool_call":
      return `${seq} → tool ${text(data.tool)} call=${text(data.callId)} args=${text(data.input)}`;
    case "tool_result":
      return [
        `${seq} ← tool ${text(data.tool)} call=${text(data.callId)} status=${text(data.status)}${data.vmAcquired === true ? " vmAcquired=true" : ""}`,
        `     raw: ${data.raw === undefined ? "(none)" : JSON.stringify(data.raw)}`,
        `     toModelOutput: ${text(data.output)}`,
      ].join("\n");
    case "step":
      return `${seq} · step ${count(data.step)} model=${text(data.model)} ttft=${count(data.ttftMs)}ms tokens=${count(data.tokens)} (in ${count(data.inputTokens)} / out ${count(data.outputTokens)}) cost=${count(data.costMicros)}µ$ vmAcquired=${data.vmAcquired === true}`;
    case "approval_req":
      return `${seq} ‼ approval needed: ${text(data.title)} — ${text(data.summary)} call=${text(data.callId)} tool=${text(data.tool)} args=${text(data.input)}`;
    case "approval_res":
      return `${seq} ${data.allow === true ? "✓ approved" : "✗ denied"} call=${text(data.callId)} by=${text(data.by)}${data.reconcile === true ? " (after a host restart check)" : ""}`;
    case "done":
      return `${seq} ■ done`;
    case "stopped":
      return `${seq} ■ stopped: ${text(data.reason)}`;
    case "error":
      return `${seq} ! ${text(data.message)}`;
    default:
      return `${seq} ${kind} ${text(ev.data)}`;
  }
}

export function formatTraceSummary(res: ValueMap): string[] {
  const lines = [`job=${String(res.job)} state=${String(res.state)} steps=${count(res.steps)} tokens=${count(res.tokens)}`];
  const trace = res.trace;
  if (trace !== null && typeof trace === "object" && !Array.isArray(trace)) {
    const t = trace as ValueMap;
    const ids = Array.isArray(t.usedMemoryIds) ? t.usedMemoryIds.map(String) : [];
    lines.push(
      `trace: toolCalls=${count(t.toolCalls)} vmAcquired=${t.vmAcquired === true} vmUsedMs=${count(t.vmUsedMs)} costMicros=${count(t.costMicros)} memories=${ids.length > 0 ? ids.join(",") : "none"}`,
    );
  }
  const reconcile = res.reconcile;
  if (reconcile !== null && typeof reconcile === "object" && !Array.isArray(reconcile)) {
    const r = reconcile as ValueMap;
    lines.push(
      `needs a check: call=${String(r.callId)} tool=${String(r.tool)} idempotencyKey=${String(r.idempotencyKey)} (approve --allow if it took effect, --deny if not)`,
    );
  }
  return lines;
}
