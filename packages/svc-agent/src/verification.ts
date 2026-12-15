import { createHash } from "node:crypto";
import { RECAP_BOT, recapDelay, recapProse } from "@pol/app-kit";
import type { AgentDeliverableKind } from "@pol/contract/svc/agent";
import { asArray, asObject } from "@pol/svc-kit";
import { AgentInterruption } from "./interruption.ts";
import type { AgentEventRow, DeliverableBlobItem, DeliverableItem } from "./store.ts";
import { ARCHIVE_MCP_READ, ARCHIVE_READ, followsArchiveIndex, pageIsIntact } from "./tool-results.ts";

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return Object.fromEntries(entries.map(([k, v]) => [k, canonicalJson(v)]));
  }
  return value;
}

export function inputDigest(value: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalJson(value)))
    .digest("hex");
}

export const CITY_PUBLISH_TOOLS: ReadonlySet<string> = new Set(["publish_city_notice", "publish_city_archive"]);

export type PublicationType = "notice/post" | "arc/item";

export const DRAFT_KINDS = [
  "post_article",
  "archive_batch",
  "bulletin_notice",
  "report",
] as const satisfies readonly AgentDeliverableKind[];

export function draftKind(value: unknown) {
  return DRAFT_KINDS.find((kind) => kind === value);
}

export type Goal =
  | { readonly kind: "answer" }
  | { readonly kind: "shortlist"; readonly count: number; readonly missingOnly?: true }
  | {
      readonly kind: "draft";
      readonly count: number;
      readonly expected: (typeof DRAFT_KINDS)[number] | undefined;
      readonly illustrated: boolean;
      readonly sourced: boolean;
    }
  | { readonly kind: "publish"; readonly target?: PublicationType };

export interface Published {
  readonly published: true;
  readonly type: PublicationType;
  readonly key: string;
  readonly cid: string;
}

export type Verdict =
  | { readonly ok: true; readonly references: readonly string[] }
  | { readonly ok: false; readonly reason: string; readonly pending?: true; readonly missingDrafts?: true };

export function declaredGoal(input: Record<string, unknown>, current: Goal): Goal {
  const { kind, count, expected, illustrated, sourced, target, ...extra } = input;
  if (Object.keys(extra).length || (current.kind !== "answer" && current.kind !== kind)) {
    throw new Error("Use the current task's delivery kind and fields.");
  }
  if (kind === "publish") {
    if (
      (current.kind !== "answer" && current.kind !== "publish") ||
      (target !== "notice/post" && target !== "arc/item") ||
      (current.kind === "publish" && current.target && current.target !== target)
    ) {
      throw new Error("Only the requested publication destination can be declared.");
    }
    if ([count, expected, illustrated, sourced].some((field) => field !== undefined))
      throw new Error("Publication requires only a target.");
    return { kind, target };
  }
  if (
    target !== undefined ||
    typeof count !== "number" ||
    !Number.isSafeInteger(count) ||
    count < 1 ||
    ("count" in current && count < current.count)
  ) {
    throw new Error("Declare the full requested number of items.");
  }
  if (kind === "shortlist" && expected === undefined && illustrated === undefined && sourced === undefined)
    return { kind, count, ...(current.kind === "shortlist" && current.missingOnly ? { missingOnly: true } : {}) };
  const prior = current.kind === "draft" ? current : undefined;
  const format = draftKind(expected);
  if (
    kind !== "draft" ||
    !format ||
    (prior?.expected && prior.expected !== format) ||
    (illustrated !== undefined && typeof illustrated !== "boolean") ||
    (sourced !== undefined && typeof sourced !== "boolean") ||
    (prior?.illustrated && illustrated === false) ||
    (prior?.sourced && sourced === false)
  )
    throw new Error("Keep the requested draft format, illustrations and source requirements.");
  return {
    kind,
    count,
    expected: format,
    illustrated: illustrated ?? prior?.illustrated ?? false,
    sourced: sourced ?? prior?.sourced ?? false,
  };
}

export function requestedGoal(_input?: string, _previous: Goal = { kind: "answer" }): Goal {
  return { kind: "answer" };
}

function objectFromJson(raw: string): Record<string, unknown> | undefined {
  try {
    return asObject(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function present(text: unknown): text is string {
  return typeof text === "string" && text.trim().length > 0;
}

function hasProse(body: Record<string, unknown>): boolean {
  if (present(body.text)) return true;
  return present(body.html) && body.html.replace(/<[^>]+>/g, "").trim() !== "";
}

function inspectDraft(item: DeliverableItem, readable: (file: DeliverableBlobItem, item: DeliverableItem) => boolean) {
  const body = objectFromJson(item.body);
  if (!body) return { error: "The draft could not be opened." };
  const files = item.blobs ?? [];
  if (files.some((file) => !readable(file, item))) return { error: "A draft file is missing or unreadable." };
  let valid = false;
  const prose: string[] = [];
  switch (item.kind) {
    case "post_article": {
      const blocks = asArray(body.blocks);
      if (!blocks) valid = hasProse(body);
      for (const raw of blocks ?? []) {
        const block = asObject(raw);
        if (!block) return { error: "A draft section is unreadable." };
        if ((block.kind === "paragraph" || block.kind === "quote") && hasProse(block)) {
          if (body.edition === "story" && !recapProse(block.text)) continue;
          valid = true;
          prose.push(
            String(block.text ?? block.html)
              .trim()
              .replace(/\s+/g, " "),
          );
        }
        if (block.kind !== "image" && block.kind !== "figure") continue;
        const cid = block.cid ?? asObject(block.media)?.cid;
        const rawPath = block.mediaPath ?? block.path;
        const path = present(rawPath) ? rawPath.replace(/^\/workspace\//, "") : undefined;
        if (!files.some((file) => file.mime.startsWith("image/") && (cid ? file.cid === cid : path === file.path))) {
          return { error: "The draft refers to a missing image." };
        }
      }
      break;
    }
    case "bulletin_notice":
      valid = present(body.text);
      break;
    case "report":
      valid = present(body.markdown) || present(body.text);
      break;
    case "archive_batch": {
      const items = asArray(body.items) ?? [];
      valid =
        items.length > 0 &&
        items.every((raw) => {
          const row = asObject(raw);
          return row && present(row.title) && (present(row.url) || present(row.text));
        });
      break;
    }
    case "plugin_actions":
      valid = !!asArray(body.actions)?.length;
      break;
  }
  if (!valid) return { error: "The draft has no readable content." };
  const content = prose.length > 0 ? prose : (body.text ?? body.markdown ?? body.html ?? body);
  return { digest: inputDigest({ kind: item.kind, content }), illustrated: files.some((file) => file.mime.startsWith("image/")) };
}

function sourceEvidence(result: Record<string, unknown>, sources: Map<string, string[]>) {
  const data = asObject(result.data) ?? result;
  if (result.ok === false) return false;
  const rows = asArray(data.records) ?? asArray(data.items) ?? (data.found === true || present(data.ref) ? [data] : undefined);
  if (!rows) return false;
  for (const raw of rows) {
    const row = asObject(raw);
    if (!row || row.pending === true || row.state === "hide" || row.state === "drop") continue;
    const ref = present(row.ref)
      ? row.ref
      : present(row.by) && present(row.type) && present(row.key)
        ? [row.by, row.type, row.key].join("/")
        : "";
    if (!ref) continue;
    const body = asObject(row.body);
    const labels = [ref, row.cid, row.title, body?.title, body?.url].filter(present);
    if (labels.length > 1 || !sources.has(ref)) sources.set(ref, labels);
  }
  return data.nextCursor == null && data.hasMore !== true && pageIsIntact(result);
}

function mentions(text: string, label: string): boolean {
  for (let pos = text.indexOf(label); pos !== -1; pos = text.indexOf(label, pos + 1)) {
    const start = text.slice(Math.max(0, pos - 1), pos + 1);
    const end = text.slice(pos + label.length - 1, pos + label.length + 1);
    if (!/[\w-]{2}/.test(start) && !/[\w-]{2}/.test(end)) return true;
  }
  return false;
}

function matchingSources(sources: Map<string, string[]>, text: string) {
  const unique = new Map<string, string | undefined>();
  for (const [ref, labels] of sources) {
    for (const label of new Set(labels)) unique.set(label, unique.has(label) ? undefined : ref);
  }
  return [...sources].filter(([ref, labels]) => labels.some((label) => unique.get(label) === ref && mentions(text, label)));
}

function resolvedEventSchedule(events: readonly AgentEventRow[]): boolean {
  let request: { callId: string; schedule: string; decision: "pause" | "pending" | "approve" | "decline" } | undefined;
  let decided = false;
  for (const event of events) {
    if (event.kind === "deliverable") return false;
    if (event.kind !== "approval_req" && event.kind !== "approval_res" && event.kind !== "tool_call" && event.kind !== "tool_result")
      continue;
    const data = objectFromJson(event.data);
    if (!data || !present(data.tool)) continue;
    if (["declare_goal", "deliver_draft", "handoff_to_bot", "propose_draft"].includes(data.tool)) return false;
    if (data.tool !== "routine_save" || !present(data.callId)) continue;
    if (event.kind === "approval_req" || event.kind === "tool_call") {
      const args = present(data.input) ? objectFromJson(data.input) : asObject(data.input);
      if (!args || !present(args.schedule) || recapDelay(args.schedule.trim()) === undefined) return false;
      if (event.kind === "tool_call" && args.enabled !== false) continue;
      request = { callId: data.callId, schedule: args.schedule.trim(), decision: args.enabled === false ? "pause" : "pending" };
      decided = false;
    } else if (event.kind === "approval_res" && data.callId === request?.callId && typeof data.allow === "boolean") {
      request.decision = data.allow ? "approve" : "decline";
    } else if (event.kind === "tool_result" && data.callId === request?.callId) {
      const result = asObject(data.result);
      const saved = asObject(result?.routine);
      if (request.decision === "decline") decided = result?.denied === true;
      else if (request.decision === "pause")
        decided = result?.ok === true && (result.enabled === false || (saved?.bot === RECAP_BOT && saved.enabled === false));
      else
        decided =
          request.decision === "approve" &&
          result?.ok === true &&
          saved?.bot === RECAP_BOT &&
          saved.enabled === true &&
          saved.schedule === request.schedule;
    }
  }
  return decided;
}

export function verifyDelivery(input: {
  readonly goal: Goal;
  readonly text: string;
  readonly events: readonly AgentEventRow[];
  readonly deliverables: readonly DeliverableItem[];
  readonly returned?: readonly DeliverableItem[];
  readonly readable: (file: DeliverableBlobItem, item: DeliverableItem) => boolean;
  readonly published: readonly Published[];
  readonly pending: boolean;
}): Verdict {
  const { goal, text, events, deliverables, readable, published } = input;
  if (input.pending) return { ok: false, pending: true, reason: "Check the previous publication before continuing." };
  if (!present(text)) return { ok: false, reason: "No final answer was delivered." };
  const ids = new Set<string>();
  const sources = new Map<string, string[]>();
  const archiveCalls = new Map<string, { input: Record<string, unknown>; read: string; tool: string }>();
  const cursors = new Map<string, string>();
  let searched = false;
  let attemptedPublication = false;
  const failures = new Map<string, string>();
  const missing = (reason: string, ...tools: string[]): Extract<Verdict, { ok: false }> => {
    const hint = tools.map((tool) => failures.get(tool)).find(Boolean);
    return { ok: false, reason: hint ? `${reason} ${hint}` : reason };
  };
  for (const event of events) {
    if (event.kind !== "deliverable" && event.kind !== "tool_result" && event.kind !== "tool_call") continue;
    const data = objectFromJson(event.data);
    if (!data) continue;
    if (event.kind === "deliverable" && present(data.id)) ids.add(data.id);
    if (event.kind === "tool_call" && present(data.tool) && present(data.callId)) {
      const input = asObject(data.input);
      const read =
        data.tool === "bash" && present(input?.command) ? ARCHIVE_READ.exec(input.command)?.[1] : ARCHIVE_MCP_READ.exec(data.tool)?.[1];
      if (read && input) {
        archiveCalls.set(data.callId, { input, read, tool: data.tool });
        if (read !== "readRange") searched = false;
      }
    }
    if (event.kind !== "tool_result") continue;
    if (present(data.tool) && CITY_PUBLISH_TOOLS.has(data.tool)) attemptedPublication = true;
    const result = asObject(data.result);
    if (present(data.tool)) {
      if (result?.blocked || result?.denied) failures.set(data.tool, "Check access to the requested material before continuing.");
      else if (result?.error)
        failures.set(
          data.tool,
          present(result.interruption) && present(result.error) ? result.error : new AgentInterruption("tool").message,
        );
      else failures.delete(data.tool);
    }
    if (goal.kind !== "shortlist" && !(goal.kind === "draft" && goal.sourced)) continue;
    if (!result || result.error || result.blocked) continue;
    if (data.tool === "event_materials") {
      const items = asArray(result.items);
      if (!items) continue;
      const eligible = items.filter((item) => {
        const row = asObject(item);
        return row?.ready === true && row.article === "missing" && present(row.session);
      });
      const missing = goal.kind === "shortlist" && goal.missingOnly;
      searched = sourceEvidence({ ...result, items: missing ? eligible : items }, sources) && (!missing || result.missingOnly === true);
      continue;
    }
    if (goal.kind === "shortlist" && goal.missingOnly) continue;
    if (data.tool === "get_record") sourceEvidence(result, sources);
    if (data.tool === "search_records") searched = sourceEvidence(result, sources);
    if (present(data.callId) && present(result.output)) {
      const call = archiveCalls.get(data.callId);
      if (!call || call.tool !== data.tool) continue;
      archiveCalls.delete(data.callId);
      const output = objectFromJson(result.output);
      if (output?.ok !== true) continue;
      const complete = sourceEvidence(output, sources);
      if (call.read === "index") searched = followsArchiveIndex(call.input, output, cursors) && complete;
      else if (call.read !== "readRange") searched = complete;
    }
  }
  if (goal.kind === "publish" || (goal.kind === "answer" && attemptedPublication)) {
    const confirmed = published.filter((item) => goal.kind !== "publish" || !goal.target || item.type === goal.target);
    if (!confirmed.length) return { ok: false, reason: "Publication was not confirmed. Check the destination before trying again." };
    return { ok: true, references: confirmed.map((item) => item.cid) };
  }
  if (goal.kind === "answer" && failures.has("declare_goal")) {
    return missing("The requested delivery could not be confirmed.", "declare_goal");
  }
  const distinct = new Map<string, string>();
  const delivered = deliverables.filter((item) => ids.has(item.id));
  for (const item of [...delivered, ...(input.returned ?? [])]) {
    const draft = inspectDraft(item, readable);
    if (draft.error !== undefined) return { ok: false, reason: draft.error };
    if (goal.kind === "draft") {
      if (goal.expected && item.kind !== goal.expected) continue;
      if (item.kind === "plugin_actions") continue;
      if (goal.illustrated && !draft.illustrated) return missing("An illustrated draft is missing its image.", "draw_illustration");
      if (goal.sourced && matchingSources(sources, item.body).length === 0) {
        return missing("A draft is missing its source reference.", "get_record", "search_records");
      }
    }
    distinct.set(draft.digest, item.id);
  }
  if (goal.kind === "draft" && distinct.size < goal.count) {
    if (
      !distinct.size &&
      !attemptedPublication &&
      goal.count <= 2 &&
      (!goal.expected || goal.expected === "post_article") &&
      resolvedEventSchedule(events)
    )
      return { ok: true, references: [] };
    const result = missing("The requested drafts have not all been delivered.", "deliver_draft", "transcribe_audio", "draw_illustration");
    return { ...result, missingDrafts: true };
  }
  if (goal.kind === "shortlist") {
    const matches = matchingSources(sources, text);
    const explained =
      sources.size === 0
        ? /\b(?:no matching|no results|none found|didn['’]t find any)\b|没有|未找到|未发现|无符合/i.test(text)
        : /\b(?:only|fewer|less than)\b|不足|只有|仅有|仅找到/i.test(text);
    if (matches.length < goal.count && !(searched && matches.length === sources.size && explained)) {
      return missing("The requested list is missing verifiable sources.", "event_materials", "get_record", "search_records");
    }
    return { ok: true, references: matches.map(([ref]) => ref) };
  }
  return { ok: true, references: [...distinct.values()] };
}
