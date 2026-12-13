import { type DemosHandoffTurn, handoffTurns, isHandoffPrompt, waitingForDraft } from "./handoffs.ts";
import {
  botPreviewText,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosTaskDetail,
  extractErrorEventText,
  extractStoppedReason,
  isPlainRecord,
  stripStandingInstructionsPrefix,
} from "./model.ts";

export interface DemosWebCitation {
  readonly index: number;
  readonly url: string;
  readonly site: string;
  readonly title: string;
  readonly snippet?: string;
}

interface DemosToolTrace {
  readonly kind: "call";
  readonly id: string;
  readonly callId: string;
  readonly tool: string;
  readonly at: number;
  readonly ok: boolean;
  readonly pending: boolean;
}

interface DemosUserTurn {
  readonly id: string;
  readonly kind: "user";
  readonly seq: number;
  readonly at: number;
  readonly isSteer: boolean;
  readonly resumed?: boolean;
  readonly text: string;
  readonly attachments: readonly string[];
  readonly localContext: boolean;
}

interface DemosRoutineTurn {
  readonly id: string;
  readonly kind: "routine";
  readonly seq: number;
  readonly at: number;
  readonly routineId?: string;
  readonly name: string;
  readonly triggerKind: "schedule" | "event";
  readonly schedule?: string;
  readonly eventType?: string;
  readonly matchedCount?: number;
  readonly manual: boolean;
}

export interface DemosToolGroupTurn {
  readonly id: string;
  readonly kind: "tools";
  readonly seq: number;
  readonly at: number;
  readonly traces: readonly DemosToolTrace[];
}

interface DemosAssistantTurn {
  readonly id: string;
  readonly kind: "assistant";
  readonly seq: number;
  readonly at: number;
  readonly text: string;
  readonly streaming: boolean;
  readonly citations: readonly DemosWebCitation[];
}

interface DemosDeliverableTurn {
  readonly id: string;
  readonly kind: "deliverable";
  readonly seq: number;
  readonly at: number;
  readonly deliverable: DemosDeliverable;
}

interface DemosCheckpointTurn {
  readonly id: string;
  readonly kind: "checkpoint";
  readonly seq: number;
  readonly at: number;
  readonly checkpoint: DemosCheckpoint;
}

interface DemosStatusTurn {
  readonly id: string;
  readonly kind: "status";
  readonly seq: number;
  readonly at: number;
  readonly status: "failed" | "stopped";
  readonly message: string;
}

interface DemosAskCardTurn {
  readonly id: string;
  readonly kind: "ask_card";
  readonly seq: number;
  readonly at: number;
  readonly callId: string;
  readonly prompt: string;
  readonly options: readonly string[];
  readonly answer: string;
  readonly skipped?: boolean;
}

interface DemosRoutineCardTurn {
  readonly id: string;
  readonly kind: "routine_card";
  readonly seq: number;
  readonly at: number;
  readonly routineId: string;
  readonly bot: string;
  readonly name: string;
  readonly prompt: string;
  readonly enabled: boolean;
  readonly triggerKind: "schedule" | "event";
  readonly schedule?: string;
  readonly eventType?: string;
}

interface DemosSkillCardTurn {
  readonly id: string;
  readonly kind: "skill_card";
  readonly seq: number;
  readonly at: number;
  readonly skillId: string;
  readonly exportable: boolean;
  readonly bot: string;
  readonly name: string;
  readonly summary: string;
  readonly steps: readonly string[];
}

interface DemosPermissionCardTurn {
  readonly id: string;
  readonly kind: "permission_card";
  readonly seq: number;
  readonly at: number;
  readonly variant: "connector" | "approval";
  readonly app?: string;
  readonly tool?: string;
  readonly title: string;
  readonly summary: string;
  readonly status: "blocked" | "approved" | "denied";
}

export type DemosHomeTurn =
  | DemosUserTurn
  | DemosRoutineTurn
  | DemosHandoffTurn
  | DemosToolGroupTurn
  | DemosAskCardTurn
  | DemosRoutineCardTurn
  | DemosSkillCardTurn
  | DemosPermissionCardTurn
  | DemosAssistantTurn
  | DemosDeliverableTurn
  | DemosCheckpointTurn
  | DemosStatusTurn;

export function parseEventJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function cleanAttachmentName(raw: string): string {
  const trimmed = raw.trim();
  const slash = trimmed.lastIndexOf("/");
  return slash >= 0 ? trimmed.slice(slash + 1) : trimmed;
}

function deriveHostSite(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    return parsed.hostname
      .replace(/^\[|\]$/g, "")
      .toLowerCase()
      .replace(/^www\./, "");
  } catch {
    return "";
  }
}

function normalizeSafeHttpUrl(rawUrl: unknown): string | undefined {
  if (typeof rawUrl !== "string") return undefined;
  const trimmed = rawUrl.trim();
  if (!/^https?:\/\/[^\s<>"]+$/i.test(trimmed)) return undefined;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== "http:" && u.protocol !== "https:") return undefined;
    return u.toString();
  } catch {
    return undefined;
  }
}

function isWebToolName(toolName: string): boolean {
  const lower = toolName.trim().toLowerCase();
  return (
    lower === "web_search" ||
    lower === "web_fetch" ||
    lower === "search_web" ||
    lower === "fetch_web" ||
    lower === "read_web_page" ||
    lower === "public_web_search"
  );
}

function collectCitationsFromResult(
  toolName: string,
  rawResult: unknown,
  citationByUrl: Map<string, DemosWebCitation>,
  segmentUrls: Set<string>,
): void {
  const unwrapped = (() => {
    if (typeof rawResult === "string") {
      try {
        const parsed: unknown = JSON.parse(rawResult);
        return isPlainRecord(parsed) ? parsed : undefined;
      } catch {
        return undefined;
      }
    }
    return isPlainRecord(rawResult) ? rawResult : undefined;
  })();
  if (!unwrapped) return;

  const registerHit = (rec: Record<string, unknown>): void => {
    const url = normalizeSafeHttpUrl(rec.url);
    if (!url) return;
    const site = (typeof rec.site === "string" && rec.site.trim() ? rec.site.trim() : deriveHostSite(url)) || "web";
    const title = (typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : site).slice(0, 180);
    const snippetRaw = typeof rec.snippet === "string" ? rec.snippet : typeof rec.desc === "string" ? rec.desc : undefined;
    const snippet = snippetRaw?.trim() ? snippetRaw.trim().slice(0, 280) : undefined;
    let entry = citationByUrl.get(url);
    if (!entry) {
      entry = {
        index: citationByUrl.size + 1,
        url,
        site,
        title,
        ...(snippet ? { snippet } : {}),
      };
      citationByUrl.set(url, entry);
    }
    segmentUrls.add(url);
  };

  const candidates = Array.isArray(unwrapped.results)
    ? unwrapped.results
    : Array.isArray(unwrapped.hits)
      ? unwrapped.hits
      : Array.isArray(unwrapped.citations)
        ? unwrapped.citations
        : Array.isArray(unwrapped.sources)
          ? unwrapped.sources
          : undefined;

  if (candidates && (isWebToolName(toolName) || typeof unwrapped.provider === "string" || Array.isArray(unwrapped.citations))) {
    for (const item of candidates) {
      if (isPlainRecord(item)) registerHit(item);
    }
  }

  if (isWebToolName(toolName) || unwrapped.kind === "page") {
    registerHit(unwrapped);
  }
}

export function parseUserEventPayload(raw: string): {
  readonly resumed?: boolean;
  readonly text: string;
  readonly attachments: readonly string[];
  readonly localContext: boolean;
} {
  const parsed = parseEventJson(raw);
  if (!parsed) return { text: "", attachments: [], localContext: false };
  const rawText = typeof parsed.text === "string" ? parsed.text : typeof parsed.ask === "string" ? parsed.ask : "";
  const text = stripStandingInstructionsPrefix(rawText).trim();
  const attachments = Array.isArray(parsed.attachments)
    ? parsed.attachments
        .filter((a): a is string => typeof a === "string" && a.trim() !== "")
        .map(cleanAttachmentName)
        .filter((a) => !a.startsWith("local-") || !a.endsWith(".json") || parsed.localContext !== true)
    : [];
  return {
    text,
    attachments,
    localContext: parsed.localContext === true,
    ...(typeof parsed.resumeSeq === "number" && parsed.resumeSeq > 0 ? { resumed: true } : {}),
  };
}

export function projectHomeTurns(detail: DemosTaskDetail | undefined): readonly DemosHomeTurn[] {
  if (!detail) return [];

  const turns: DemosHomeTurn[] = [];
  const deliverablesById = new Map(detail.deliverables.map((d) => [d.id, d]));
  const emittedDeliverableIds = new Set<string>();
  const checkpointsBySeq = new Map(detail.checkpoints.map((cp) => [cp.seq, cp]));
  const emittedCheckpointSeqs = new Set<number>();

  const citationByUrl = new Map<string, DemosWebCitation>();
  let segmentCitationUrls = new Set<string>();

  let activity: DemosToolTrace[] | undefined;
  const traceSlots = new Map<string, { entries: DemosToolTrace[]; index: number }>();
  const completedQuestions = new Set<string>();
  const toolInputByCallId = new Map<string, Record<string, unknown>>();

  const addActivity = (seq: number, entry: DemosToolTrace): void => {
    if (!activity) {
      activity = [];
      turns.push({ id: `tools-${seq}`, kind: "tools", seq, at: entry.at, traces: activity });
    }
    if (entry.pending) traceSlots.set(entry.callId, { entries: activity, index: activity.length });
    activity.push(entry);
  };

  const removeOpenTrace = (callId: string): void => {
    const slot = traceSlots.get(callId);
    if (!slot) return;
    traceSlots.delete(callId);
    const { entries, index } = slot;
    entries.splice(index, 1);
    for (let i = index; i < entries.length; i++) {
      const entry = entries[i];
      if (entry?.pending) traceSlots.set(entry.callId, { entries, index: i });
    }
  };

  const currentCitations = (): readonly DemosWebCitation[] => {
    const out: DemosWebCitation[] = [];
    for (const url of segmentCitationUrls) {
      const hit = citationByUrl.get(url);
      if (hit) out.push(hit);
    }
    if (out.length === 0 && citationByUrl.size > 0) {
      return [...citationByUrl.values()];
    }
    return out.sort((a, b) => a.index - b.index);
  };

  let sawAnyPromptOrTurn = false;
  let sawAssistantBubble = false;
  let fallbackText = detail.text?.trim();
  const handoffs = handoffTurns(detail);
  let skipRoutinePrompt = false;
  const revisedSchedules = new Set<string>();

  for (let i = 0; i < detail.events.length; i++) {
    const ev = detail.events[i];
    if (!ev) continue;

    if (ev.kind === "question" || ev.kind === "approval_req") {
      const payload = parseEventJson(ev.data);
      const question = ev.kind === "question" ? payload : payload?.question;
      if (isPlainRecord(question) && typeof question.callId === "string") {
        toolInputByCallId.set(question.callId, question);
        completedQuestions.delete(question.callId);
      }
      continue;
    }

    if (ev.kind === "approval_res") {
      const payload = parseEventJson(ev.data);
      if (payload?.tool === "routine_save" && payload.revised === true && payload.allow === false && typeof payload.callId === "string") {
        revisedSchedules.add(payload.callId);
        continue;
      }
      if (payload?.tool !== "ask_owner" || typeof payload.callId !== "string") continue;
      const callId = payload.callId;
      const question = toolInputByCallId.get(callId);
      if (completedQuestions.has(callId) || !question || typeof question.prompt !== "string") continue;
      const answer = typeof payload.answer === "string" ? payload.answer : "";
      if (!answer && payload.allow !== false) continue;
      completedQuestions.add(callId);
      activity = undefined;
      turns.push({
        id: `question-${ev.seq}`,
        kind: "ask_card",
        seq: ev.seq,
        at: ev.at,
        callId,
        prompt: question.prompt,
        options: Array.isArray(question.options) ? question.options.filter((opt): opt is string => typeof opt === "string") : [],
        answer,
        skipped: payload.allow === false,
      });
      sawAnyPromptOrTurn = true;
      continue;
    }

    if (ev.kind === "routine") {
      activity = undefined;
      segmentCitationUrls = new Set<string>();
      const payload = parseEventJson(ev.data);
      const name = typeof payload?.name === "string" && payload.name.trim() ? payload.name.trim() : "Scheduled Routine";
      const triggerKind = payload?.triggerKind === "event" ? "event" : "schedule";
      const routineId = typeof payload?.routineId === "string" ? payload.routineId : undefined;
      const schedule = typeof payload?.schedule === "string" ? payload.schedule : undefined;
      const eventType = typeof payload?.eventType === "string" ? payload.eventType : undefined;
      const matchedCount = typeof payload?.matchedCount === "number" ? payload.matchedCount : undefined;
      turns.push({
        id: `routine-${ev.seq}-${i}`,
        kind: "routine",
        seq: ev.seq,
        at: ev.at,
        ...(routineId ? { routineId } : {}),
        name,
        triggerKind,
        ...(schedule ? { schedule } : {}),
        ...(eventType ? { eventType } : {}),
        ...(matchedCount !== undefined ? { matchedCount } : {}),
        manual: payload?.manual === true,
      });
      sawAnyPromptOrTurn = true;
      skipRoutinePrompt = true;
      continue;
    }

    if (ev.kind === "handoff") {
      const handoff = handoffs.get(ev.seq);
      if (!handoff) continue;
      if (handoff.direction === "incoming") {
        activity = undefined;
        segmentCitationUrls = new Set<string>();
      }
      turns.push(handoff);
      sawAnyPromptOrTurn = true;
      continue;
    }

    if (ev.kind === "user" || ev.kind === "steer") {
      const meta = parseUserEventPayload(ev.data);
      if (skipRoutinePrompt && ev.kind === "user" && meta.text.startsWith("[Routine:")) {
        skipRoutinePrompt = false;
        continue;
      }
      skipRoutinePrompt = false;
      if (isHandoffPrompt(handoffs.get(ev.seq - 1), meta.text) || isHandoffPrompt(handoffs.get(ev.seq + 1), meta.text)) continue;

      const visibleText = botPreviewText(meta.text);
      if (!visibleText && meta.attachments.length === 0 && !meta.localContext) continue;
      activity = undefined;
      segmentCitationUrls = new Set<string>();
      turns.push({
        id: `${ev.kind}-${ev.seq}-${i}`,
        kind: "user",
        seq: ev.seq,
        at: ev.at,
        isSteer: ev.kind === "steer",
        ...(meta.resumed ? { resumed: true } : {}),
        text: visibleText,
        attachments: meta.attachments,
        localContext: meta.localContext,
      });
      sawAnyPromptOrTurn = true;
      continue;
    }

    skipRoutinePrompt = false;

    if (ev.kind === "tool_call") {
      const payload = parseEventJson(ev.data);
      const tool =
        typeof payload?.tool === "string" && payload.tool.trim()
          ? payload.tool.trim()
          : typeof payload?.name === "string" && payload.name.trim()
            ? payload.name.trim()
            : "tool";
      const callId = typeof payload?.callId === "string" && payload.callId.trim() ? payload.callId.trim() : `call-${ev.seq}-${i}`;
      const inputVal = payload?.input ?? payload?.args ?? {};
      if (isPlainRecord(inputVal)) {
        toolInputByCallId.set(callId, inputVal);
      }
      if (tool === "ask_owner" || tool === "routine_save" || tool === "skill_save" || tool === "handoff_to_bot") {
        continue;
      }
      addActivity(ev.seq, {
        kind: "call",
        id: `trace-${ev.seq}`,
        callId,
        tool,
        at: ev.at,
        ok: true,
        pending: true,
      });
      continue;
    }

    if (ev.kind === "tool_result") {
      const payload = parseEventJson(ev.data);
      const callId = typeof payload?.callId === "string" && payload.callId.trim() ? payload.callId.trim() : "";
      const tool = typeof payload?.tool === "string" && payload.tool.trim() ? payload.tool.trim() : "tool";
      const resVal = payload?.result ?? payload?.output ?? {};
      const parsedRes =
        typeof resVal === "string"
          ? (() => {
              try {
                const p: unknown = JSON.parse(resVal);
                return isPlainRecord(p) ? p : undefined;
              } catch {
                return undefined;
              }
            })()
          : isPlainRecord(resVal)
            ? resVal
            : undefined;
      const resRec = parsedRes;
      const failed = Boolean(
        payload?.ok === false ||
          payload?.isError === true ||
          (resRec &&
            (resRec.blocked === true ||
              resRec.denied === true ||
              resRec.published === false ||
              resRec.ok === false ||
              resRec.pending === true ||
              resRec.error)),
      );

      if (tool === "handoff_to_bot" && !failed) continue;
      collectCitationsFromResult(tool, resVal, citationByUrl, segmentCitationUrls);

      const recordedInput = callId ? toolInputByCallId.get(callId) : undefined;

      if (tool === "ask_owner" && resRec && typeof resRec.answer === "string" && resRec.answer.trim() !== "") {
        if (callId && completedQuestions.has(callId)) continue;
        if (callId) completedQuestions.add(callId);
        activity = undefined;
        const prompt = typeof recordedInput?.prompt === "string" ? recordedInput.prompt.trim() : "";
        const options = Array.isArray(recordedInput?.options)
          ? recordedInput.options.filter((o): o is string => typeof o === "string" && o.trim() !== "").map((o) => o.trim())
          : [];
        turns.push({
          id: `ask-card-${callId || ev.seq}`,
          kind: "ask_card",
          seq: ev.seq,
          at: ev.at,
          callId: callId || `ask-${ev.seq}`,
          prompt,
          options,
          answer: resRec.answer.trim(),
        });
        sawAnyPromptOrTurn = true;
        continue;
      }

      if ((tool === "routine_save" || resRec?.widget === "routine") && isPlainRecord(resRec?.routine)) {
        if (callId) removeOpenTrace(callId);
        const rt = resRec.routine;
        const rtId = typeof rt.id === "string" && rt.id.trim() ? rt.id.trim() : `rt-${ev.seq}`;
        const rtBot = typeof rt.bot === "string" && rt.bot.trim() ? rt.bot.trim() : detail.bot;
        const rtName = typeof rt.name === "string" && rt.name.trim() ? rt.name.trim() : "Routine";
        const rtPrompt = typeof rt.prompt === "string" ? rt.prompt.trim() : "";
        const triggerKind = rt.triggerKind === "event" ? "event" : "schedule";
        const schedule = typeof rt.schedule === "string" && rt.schedule.trim() ? rt.schedule.trim() : undefined;
        const eventType = typeof rt.eventType === "string" && rt.eventType.trim() ? rt.eventType.trim() : undefined;
        turns.push({
          id: `routine-card-${callId || rtId}-${ev.seq}`,
          kind: "routine_card",
          seq: ev.seq,
          at: ev.at,
          routineId: rtId,
          bot: rtBot,
          name: rtName,
          prompt: rtPrompt,
          enabled: rt.enabled !== false,
          triggerKind,
          ...(schedule ? { schedule } : {}),
          ...(eventType ? { eventType } : {}),
        });
        sawAnyPromptOrTurn = true;
        continue;
      }

      if ((tool === "skill_save" || resRec?.widget === "skill") && isPlainRecord(resRec?.skill)) {
        if (callId) removeOpenTrace(callId);
        const sk = resRec.skill;
        const skId = typeof sk.id === "string" && sk.id.trim() ? sk.id.trim() : `sk-${ev.seq}`;
        const skBot = typeof sk.bot === "string" && sk.bot.trim() ? sk.bot.trim() : detail.bot;
        const skName = typeof sk.name === "string" && sk.name.trim() ? sk.name.trim() : "Skill";
        const skSummary = typeof sk.summary === "string" ? sk.summary.trim() : "";
        const steps = Array.isArray(sk.steps)
          ? sk.steps.filter((s): s is string => typeof s === "string" && s.trim() !== "").map((s) => s.trim())
          : [];
        turns.push({
          id: `skill-card-${callId || skId}-${ev.seq}`,
          kind: "skill_card",
          seq: ev.seq,
          at: ev.at,
          skillId: skId,
          exportable: tool === "skill_save" && resRec.ok === true && sk.tainted === false && sk.bot === detail.bot && !detail.tainted,
          bot: skBot,
          name: skName,
          summary: skSummary,
          steps,
        });
        sawAnyPromptOrTurn = true;
        continue;
      }

      const rawError = typeof resRec?.error === "string" ? resRec.error : "";
      const pluginDeniedMatch = /plugin\s+"?([a-z0-9-]+)"?\s+is\s+not\s+(?:granted|enabled|connected|allowed)/i.exec(rawError);
      if (pluginDeniedMatch?.[1]) {
        if (callId) removeOpenTrace(callId);
        const appName = pluginDeniedMatch[1].toLowerCase();
        turns.push({
          id: `perm-conn-${callId || ev.seq}`,
          kind: "permission_card",
          seq: ev.seq,
          at: ev.at,
          variant: "connector",
          app: appName,
          tool,
          title: appName,
          summary: "",
          status: "blocked",
        });
        sawAnyPromptOrTurn = true;
        continue;
      }

      if (resRec && (resRec.approved === true || resRec.denied === true)) {
        if (callId) removeOpenTrace(callId);
        if (tool === "routine_save" && resRec.denied === true && revisedSchedules.delete(callId)) continue;
        const draftRec = isPlainRecord(resRec.draft) ? resRec.draft : undefined;
        const title =
          (typeof draftRec?.summary === "string" && draftRec.summary.trim()) ||
          (typeof recordedInput?.summary === "string" && recordedInput.summary.trim()) ||
          (typeof recordedInput?.title === "string" && recordedInput.title.trim()) ||
          (typeof recordedInput?.name === "string" && recordedInput.name.trim()) ||
          "";
        const summary = typeof recordedInput?.text === "string" ? recordedInput.text.trim().slice(0, 160) : "";
        turns.push({
          id: `perm-appr-${callId || ev.seq}`,
          kind: "permission_card",
          seq: ev.seq,
          at: ev.at,
          variant: "approval",
          tool,
          title,
          summary,
          status: resRec.denied === true ? "denied" : "approved",
        });
        sawAnyPromptOrTurn = true;
        continue;
      }

      const slot = traceSlots.get(callId);
      const prev = slot?.entries[slot.index];
      const result = { ok: !failed, pending: false };
      if (slot && prev) {
        slot.entries[slot.index] = { ...prev, ...result };
        traceSlots.delete(callId);
      } else {
        addActivity(ev.seq, {
          kind: "call",
          id: `trace-res-${ev.seq}-${i}`,
          callId: callId || `res-${ev.seq}`,
          tool,
          at: ev.at,
          ...result,
        });
      }
      continue;
    }

    if (ev.kind === "assistant" || ev.kind === "done") {
      const payload = parseEventJson(ev.data);
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      if (!text) continue;
      if (payload?.awaitingVerification === true || (ev.kind === "done" && payload?.verified !== true)) {
        if (detail.state !== "done" && fallbackText === text) fallbackText = undefined;
        continue;
      }
      if (ev.kind === "assistant" && typeof payload?.calls === "number" && payload.calls > 0) {
        if (fallbackText === text) fallbackText = undefined;
        continue;
      }
      turns.push({
        id: `assistant-${ev.seq}-${i}`,
        kind: "assistant",
        seq: ev.seq,
        at: ev.at,
        text,
        streaming: false,
        citations: currentCitations(),
      });
      sawAssistantBubble = true;
      sawAnyPromptOrTurn = true;
      continue;
    }

    if (ev.kind === "deliverable") {
      const payload = parseEventJson(ev.data);
      const delivId = typeof payload?.id === "string" ? payload.id.trim() : "";
      const matched = delivId ? deliverablesById.get(delivId) : undefined;
      if (matched && !emittedDeliverableIds.has(matched.id)) {
        emittedDeliverableIds.add(matched.id);
        turns.push({
          id: `deliv-${matched.id}`,
          kind: "deliverable",
          seq: ev.seq,
          at: ev.at,
          deliverable: matched,
        });
      }
      continue;
    }

    if (ev.kind === "checkpoint") {
      const payload = parseEventJson(ev.data);
      const seqNum = typeof payload?.seq === "number" ? Math.trunc(payload.seq) : undefined;
      const matched = seqNum !== undefined ? checkpointsBySeq.get(seqNum) : undefined;
      if (matched && !emittedCheckpointSeqs.has(matched.seq)) {
        emittedCheckpointSeqs.add(matched.seq);
        turns.push({
          id: `ckpt-${matched.seq}`,
          kind: "checkpoint",
          seq: ev.seq,
          at: ev.at,
          checkpoint: matched,
        });
      }
    }
  }

  const fallbackAsk = botPreviewText(detail.ask, detail.job);
  if (!sawAnyPromptOrTurn && fallbackAsk) {
    turns.unshift({
      id: `user-fallback-${detail.job}`,
      kind: "user",
      seq: 0,
      at: detail.createdAt,
      isSteer: false,
      text: fallbackAsk,
      attachments: [],
      localContext: false,
    });
  }

  if (!sawAssistantBubble && fallbackText) {
    turns.push({
      id: `assistant-fallback-${detail.job}`,
      kind: "assistant",
      seq: detail.events.at(-1)?.seq ?? 1,
      at: detail.updatedAt,
      text: fallbackText,
      streaming: false,
      citations: currentCitations(),
    });
  }

  const liveDraft = detail.draftText?.trim();
  if (liveDraft && (detail.state === "running" || detail.state === "queued")) {
    const lastAssistant = [...turns].reverse().find((t): t is DemosAssistantTurn => t.kind === "assistant");
    if (!lastAssistant || lastAssistant.text !== liveDraft) {
      turns.push({
        id: `assistant-stream-${detail.job}`,
        kind: "assistant",
        seq: (detail.events.at(-1)?.seq ?? 0) + 1,
        at: detail.updatedAt,
        text: liveDraft,
        streaming: true,
        citations: currentCitations(),
      });
    }
  }

  for (const deliv of detail.deliverables) {
    if (emittedDeliverableIds.has(deliv.id)) continue;
    emittedDeliverableIds.add(deliv.id);
    turns.push({
      id: `deliv-${deliv.id}`,
      kind: "deliverable",
      seq: detail.events.at(-1)?.seq ?? 1,
      at: deliv.createdAt || detail.updatedAt,
      deliverable: deliv,
    });
  }

  for (const cp of detail.checkpoints) {
    if (emittedCheckpointSeqs.has(cp.seq)) continue;
    emittedCheckpointSeqs.add(cp.seq);
    turns.push({
      id: `ckpt-${cp.seq}`,
      kind: "checkpoint",
      seq: detail.events.at(-1)?.seq ?? 1,
      at: cp.createdAt || detail.updatedAt,
      checkpoint: cp,
    });
  }

  if (detail.state === "failed") {
    const errText = detail.error || extractErrorEventText(detail.events) || "Task failed.";
    turns.push({
      id: `status-failed-${detail.job}`,
      kind: "status",
      seq: (detail.events.at(-1)?.seq ?? 0) + 1,
      at: detail.updatedAt,
      status: "failed",
      message: errText,
    });
  } else if (detail.state === "stopped" && !waitingForDraft(detail)) {
    const stopText = detail.stopReason || extractStoppedReason(detail.events) || "Task stopped.";
    turns.push({
      id: `status-stopped-${detail.job}`,
      kind: "status",
      seq: (detail.events.at(-1)?.seq ?? 0) + 1,
      at: detail.updatedAt,
      status: "stopped",
      message: stopText,
    });
  }

  return turns.filter((turn) => turn.kind !== "tools" || turn.traces.length > 0);
}

const TOOL_ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  query_plugin: "Checking connections",
  web_search: "Searching the web",
  web_fetch: "Searching the web",
  fetch_url: "Searching the web",
  read: "Reading workspace files",
  ls: "Reading workspace files",
  find: "Reading workspace files",
  read_file: "Reading workspace files",
  list_files: "Reading workspace files",
  grep: "Reading workspace files",
  search: "Reading workspace files",
  event_materials: "Checking event materials",
  inspect_deck: "Reading slide deck",
  transcribe_audio: "Transcribing audio",
  synthesize_deck_article: "Organizing article draft",
  deliver_draft: "Preparing draft",
  draw_illustration: "Creating illustration",
  skill_save: "Saving skill",
  routine_save: "Setting up routine",
  memory_save: "Updating memory",
  handoff_to_bot: "Handing off task",
};

export function activityLabelKey(tool: string): string {
  const label = TOOL_ACTIVITY_LABELS[tool];
  return typeof label === "string" ? label : "Working on it";
}

interface LiveActivityStatus {
  readonly visual: "dots" | "bot";
  readonly group?: DemosToolGroupTurn;
  readonly labelKey?: string;
  readonly labelText?: string;
  readonly elapsedMinutes: number;
}

export function resolveLiveActivityStatus(detail: DemosTaskDetail, turns: readonly DemosHomeTurn[], nowMs: number): LiveActivityStatus {
  const start = turns.findLastIndex(
    (turn) =>
      turn.kind === "user" ||
      turn.kind === "ask_card" ||
      turn.kind === "routine" ||
      (turn.kind === "handoff" && turn.direction === "incoming"),
  );
  const turnStartAt = turns[start]?.at || detail.updatedAt || detail.createdAt;
  const elapsedMinutes = turnStartAt > 0 && nowMs > turnStartAt ? Math.floor((nowMs - turnStartAt) / 60_000) : 0;

  if (detail.state === "queued") {
    return { visual: "dots", labelKey: detail.error || "Task queued", elapsedMinutes };
  }

  const group = turns.slice(start + 1).find((turn) => turn.kind === "tools");
  const progress = group ? { group, elapsedMinutes } : { elapsedMinutes };
  const calls = group?.traces;
  const activeTrace = calls?.findLast((tr) => tr.pending) ?? calls?.at(-1);
  if (activeTrace) {
    return {
      visual: "bot",
      labelKey: activityLabelKey(activeTrace.tool),
      ...progress,
    };
  }

  const activeStep = detail.plan.find((st) => st.status === "in_progress") ?? detail.plan.at(-1);
  if (activeStep && activeStep.title.trim() !== "") {
    return {
      visual: "bot",
      labelText: activeStep.title.trim(),
      ...progress,
    };
  }

  return {
    visual: "dots",
    labelKey: "Thinking carefully",
    ...progress,
  };
}
