import { type QuestionStep, readQuestionSteps } from "@pol/app-kit";
import {
  botPreviewText,
  type DemosCheckpoint,
  type DemosDeliverable,
  type DemosTaskDetail,
  extractErrorEventText,
  extractStoppedReason,
  isPlainRecord,
  SYSTEM_PLUGIN_APPS,
  stripStandingInstructionsPrefix,
} from "./model.ts";
import { verifiedArticle } from "./recap-delivery.ts";

export interface DemosWebCitation {
  readonly index: number;
  readonly url: string;
  readonly site: string;
  readonly title: string;
  readonly snippet?: string;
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
  readonly recapEventTitle?: string;
  readonly triggerKind: "schedule" | "event";
  readonly schedule?: string;
  readonly eventType?: string;
  readonly matchedCount?: number;
  readonly manual: boolean;
}

export interface PeerExchangeRound {
  readonly request: string;
  readonly answer: string;
}

export interface CollaborationTurn {
  readonly id: string;
  readonly kind: "collaboration";
  readonly child?: string;
  readonly unsummarized?: boolean;
  readonly visible: (viewer: { owner: string; bot: string }) => boolean;
  readonly read: (bot: string, viewer: { owner: string; bot: string }) => { request: string; answer: string } | undefined;
  readonly readTurns?: (bot: string, viewer: { owner: string; bot: string }) => readonly PeerExchangeRound[] | undefined;
  readonly seq: number;
  readonly at: number;
  readonly participants: readonly {
    readonly bot: string;
    readonly name: string;
    readonly status: "working" | "waiting" | "completed" | "aborted" | "failed" | "skipped";
  }[];
}

interface DemosAssistantTurn {
  readonly id: string;
  readonly kind: "assistant";
  readonly seq: number;
  readonly at: number;
  readonly text: string;
  readonly streaming: boolean;
  readonly replyPhase?: "interim" | "final";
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
  readonly historical?: boolean;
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
  readonly responses?: readonly { prompt: string; answer: string }[];
  readonly skipped?: boolean;
  readonly ready?: { readonly apps: readonly string[]; readonly files: readonly string[] };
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

export interface DemosTurnSkillDiff {
  readonly slug: string;
  readonly revision?: string;
  readonly canRestore?: boolean;
  readonly before?: {
    readonly name?: string;
    readonly summary?: string;
    readonly steps?: readonly string[];
  };
  readonly after: {
    readonly name: string;
    readonly summary?: string;
    readonly steps?: readonly string[];
  };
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
  readonly status: "blocked" | "approved" | "denied" | "published" | "unconfirmed" | "saved" | "removed";
  readonly record?: { readonly type: string; readonly key: string };
  readonly skillDiff?: DemosTurnSkillDiff;
}

export type DemosHomeTurn =
  | DemosUserTurn
  | CollaborationTurn
  | { readonly kind: "service"; readonly id: string; readonly ticket: string; readonly seq: number; readonly at: number }
  | DemosRoutineTurn
  | DemosAskCardTurn
  | DemosRoutineCardTurn
  | DemosPermissionCardTurn
  | DemosAssistantTurn
  | DemosDeliverableTurn
  | DemosCheckpointTurn
  | DemosStatusTurn;

function responses(steps: readonly QuestionStep[] | undefined, text: string) {
  if (!steps) return {};
  const lines = text.split("\n");
  if (lines.length !== steps.length) return {};
  const replies: { prompt: string; answer: string }[] = [];
  for (const [i, { prompt }] of steps.entries()) {
    const line = lines[i];
    if (!line?.startsWith(prompt + " ")) return {};
    const answer = line.slice(prompt.length + 1).trim();
    if (!answer || answer.length > 300) return {};
    replies.push({ prompt, answer });
  }
  return { responses: replies };
}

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
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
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

function settledBlocks(draft: string): string {
  let end = 0;
  let offset = 0;
  let fence: string | undefined;
  for (const line of draft.split("\n")) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) fence = fence ? undefined : mark;
    else if (!fence && !line.trim()) end = offset;
    offset += line.length + 1;
  }
  return draft.slice(0, end).trimEnd();
}

export function isMessageTool(tool: unknown) {
  return tool === "pol_message_user" || tool === "message_user";
}

export function isMailTool(tool: unknown): boolean {
  return tool === "pol_assistant_mail" || tool === "assistant_mail";
}

export function visibleMessage(payload: Record<string, unknown> | undefined) {
  if (!payload || !isMessageTool(payload.tool) || payload.isError || typeof payload.visibleMessage !== "string") return;
  if (!isPlainRecord(payload.result) || payload.result.ok !== true || payload.result.error) return;
  return payload.visibleMessage.trim() || undefined;
}

export function messageTurnStart(events: DemosTaskDetail["events"]) {
  const start = events.findLast((event) => event.kind === "user" || event.kind === "routine");
  if (start) return start.kind === "user" && parseEventJson(start.data)?.replyMode === "messages" ? start.seq : undefined;
  if (
    events.some((event) =>
      event.kind === "assistant"
        ? parseEventJson(event.data)?.replyMode === "messages"
        : event.kind === "tool_result" && visibleMessage(parseEventJson(event.data)),
    )
  )
    return 0;
}

export function parseUserEventPayload(raw: string): {
  readonly resumed?: boolean;
  readonly replyMode?: "messages";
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
    ...(parsed.replyMode === "messages" ? { replyMode: "messages" as const } : {}),
    ...(typeof parsed.resumeSeq === "number" && parsed.resumeSeq > 0 ? { resumed: true } : {}),
  };
}

function readyInputs(ready: unknown, answer: string, request?: Record<string, unknown>): DemosAskCardTurn["ready"] {
  if (isPlainRecord(ready)) {
    const { apps, files } = ready;
    if (
      Array.isArray(apps) &&
      apps.every((item) => typeof item === "string") &&
      Array.isArray(files) &&
      files.every((item) => typeof item === "string") &&
      (apps.length || files.length)
    ) {
      return { apps, files };
    }
  }
  const apps = request?.waitForApps;
  if (
    Array.isArray(apps) &&
    apps.length &&
    apps.every((app) => typeof app === "string") &&
    answer === `Connected apps: ${apps.join(", ")}. No action was approved.`
  )
    return { apps, files: [] };
}

function publicationType(tool: unknown) {
  if (tool === "publish_city_notice") return "notice/post";
  if (tool === "publish_city_archive") return "arc/item";
}

function cachedRecapPair(detail: DemosTaskDetail) {
  if (detail.deliverables.length !== 2 || detail.events.some((event) => event.kind === "routine")) return false;
  const editions = detail.deliverables.map((item) => item.kind === "post_article" && parseEventJson(item.body)?.edition);
  return editions.includes("story") && editions.includes("manuscript");
}

function materialReminder(payload: Record<string, unknown>) {
  if (!isPlainRecord(payload.waitingFor)) return;
  const title =
    typeof payload.eventTitle === "string"
      ? payload.eventTitle
          .replace(/[[\]`]/g, "")
          .replace(/\s+/g, " ")
          .trim()
      : "";
  const path =
    typeof payload.eventPath === "string" && /^\/archive\/e\/[a-z0-9-]+$/.test(payload.eventPath) ? payload.eventPath : "/archive";
  const event = `[${title || "your event"}](${path})`;
  switch (payload.waitingFor.status) {
    case "missing_recording":
      return `Please add the recording for ${event} in Archive. I’ll prepare a private draft when it’s ready.`;
    case "missing_slides":
      return `Please add the slides for ${event} in Archive so I can finish the draft.`;
    case "incomplete_audio":
      return `The audio for ${event} is incomplete. Please add the full recording in Archive so I can finish the draft.`;
    case "missing_files":
      return `I can’t access all the files for ${event}. Please check them in Archive. I’ll resume when they’re available.`;
  }
}

function extractPeerRounds(raw: Record<string, unknown> | undefined): readonly PeerExchangeRound[] {
  if (!raw) return [];
  if (Array.isArray(raw.exchanges)) {
    const out: PeerExchangeRound[] = [];
    for (const item of raw.exchanges) {
      if (!isPlainRecord(item)) continue;
      const req = typeof item.request === "string" ? item.request.trim() : "";
      const ans = typeof item.answer === "string" ? item.answer.trim() : "";
      if (req || ans) out.push({ request: req, answer: ans });
    }
    if (out.length > 0) return out;
  }
  if (Array.isArray(raw.messages)) {
    const out: PeerExchangeRound[] = [];
    let pendingReq = "";
    for (const item of raw.messages) {
      if (!isPlainRecord(item) || typeof item.text !== "string") continue;
      const text = item.text.trim();
      if (!text) continue;
      const role = typeof item.role === "string" ? item.role : "";
      if (role === "source" || role === "user" || role === "caller") {
        if (pendingReq) out.push({ request: pendingReq, answer: "" });
        pendingReq = text;
      } else {
        out.push({ request: pendingReq, answer: text });
        pendingReq = "";
      }
    }
    if (pendingReq) out.push({ request: pendingReq, answer: "" });
    if (out.length > 0) return out;
  }
  return [];
}

function summarizePeerRounds(rounds: readonly PeerExchangeRound[]): { request: string; answer: string } | undefined {
  if (!rounds.length) return undefined;
  if (rounds.length === 1) {
    const only = rounds[0];
    return only ? { request: only.request, answer: only.answer } : undefined;
  }
  const firstReq = rounds.find((r) => r.request)?.request ?? "";
  const lastAns = rounds.findLast((r) => r.answer)?.answer ?? "";
  return firstReq || lastAns ? { request: firstReq, answer: lastAns } : undefined;
}

function collaboration(
  detail: DemosTaskDetail,
  event: { seq: number; at: number },
  request: Record<string, unknown> | undefined,
  replies: unknown,
  queued = false,
  priorRounds?: ReadonlyMap<string, readonly PeerExchangeRound[]>,
): CollaborationTurn | undefined {
  if (detail.scope !== "self" || !detail.owner || !Array.isArray(replies) || !replies.length || replies.length > 3) return;
  const participants: Array<CollaborationTurn["participants"][number]> = [];
  for (const part of replies) {
    if (!isPlainRecord(part)) return;
    const { bot, name } = part;
    if (
      typeof bot !== "string" ||
      !bot.trim() ||
      bot.length > 80 ||
      bot === detail.bot ||
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 120 ||
      participants.some((p) => p.bot === bot)
    )
      return;
    if (queued) participants.push({ bot, name, status: request?.mode === "chain" && participants.length ? "waiting" : "working" });
    else {
      const { status } = part;
      if (status !== "completed" && status !== "failed" && status !== "aborted" && status !== "skipped") return;
      participants.push({ bot, name, status });
    }
  }
  const ids = request?.botIds;
  if (
    ids !== undefined &&
    (!Array.isArray(ids) || ids.length !== participants.length || participants.some((person, i) => ids[i] !== person.bot))
  )
    return;
  const frozenPrior = priorRounds ? new Map(priorRounds) : undefined;
  const visible: CollaborationTurn["visible"] = (viewer) => viewer.owner === detail.owner && viewer.bot === detail.bot;
  const roundsFor = (bot: string, viewer: { owner: string; bot: string }): readonly PeerExchangeRound[] | undefined => {
    if (!request || !visible(viewer)) return;
    const index = participants.findIndex((p) => p.bot === bot);
    const result = replies[index];
    if (index < 0 || !isPlainRecord(result) || result.bot !== bot || result.status === "skipped") return;
    const answer = !queued && result.status === "completed" && typeof result.result === "string" ? result.result : "";
    const raw = Array.isArray(request.tasks) && request.tasks.length === replies.length ? request.tasks[index] : undefined;
    let brief = typeof raw === "string" ? raw.trim() : "";
    if (brief && request.mode === "chain" && index > 0) {
      const before = replies[index - 1];
      const previous = isPlainRecord(before) && before.status === "completed" && typeof before.result === "string" ? before.result : "";
      brief = queued
        ? brief.replaceAll("{previous}", "").trim()
        : !previous
          ? ""
          : brief.includes("{previous}")
            ? brief.replaceAll("{previous}", () => previous)
            : brief + "\n\nPrevious result:\n" + previous;
    }
    const structured = !queued ? extractPeerRounds(result) : [];
    const current = structured.length > 0 ? structured : brief || answer ? [{ request: brief, answer }] : [];
    const prior = frozenPrior?.get(bot) ?? [];
    const merged = [...prior, ...current];
    return merged.length > 0 ? merged : undefined;
  };
  const read: CollaborationTurn["read"] = (bot, viewer) => {
    const rounds = roundsFor(bot, viewer);
    return rounds ? summarizePeerRounds(rounds) : undefined;
  };
  const readTurns: NonNullable<CollaborationTurn["readTurns"]> = (bot, viewer) => roundsFor(bot, viewer);
  return { kind: "collaboration", id: "participants-" + event.seq, seq: event.seq, at: event.at, participants, visible, read, readTurns };
}

const EMPTY_HOME_TURNS: readonly DemosHomeTurn[] = [];

interface CachedProjectedTurns {
  readonly eventsRef: DemosTaskDetail["events"];
  readonly eventsLen: number;
  readonly state: string;
  readonly draftText: string | undefined;
  readonly text: string | undefined;
  readonly error: string | undefined;
  readonly stopReason: string | undefined;
  readonly deliverablesLen: number;
  readonly checkpointsLen: number;
  readonly turns: readonly DemosHomeTurn[];
}

const projectedTurnsCache = new WeakMap<DemosTaskDetail, CachedProjectedTurns>();

function computeHomeTurns(detail: DemosTaskDetail): readonly DemosHomeTurn[] {
  const latest = detail.events.findLast((event) => event.kind === "routine");
  const trigger = latest && parseEventJson(latest.data);
  const cityEditorial = trigger?.cityEditorial === true && trigger.manual === false;
  const delegated = detail.scope === "self" && trigger?.manual === true && typeof trigger.parentJob === "string" && !!trigger.parentJob;
  const delegatedFollowUp = delegated && trigger?.followUp === true;
  if (delegatedFollowUp && isPlainRecord(trigger.peerWork)) return [];
  if (cityEditorial && detail.scope !== "self") return [];
  const verified = cityEditorial && !trigger.waitingFor && verifiedArticle(detail);
  const deliverables = cityEditorial ? detail.deliverables.filter((item) => verified && item.kind === "post_article") : detail.deliverables;
  const turns: DemosHomeTurn[] = [];
  const deliverablesById = new Map(deliverables.map((d) => [d.id, d]));
  const emittedDeliverableIds = new Set<string>();
  const checkpointsBySeq = new Map(detail.checkpoints.map((cp) => [cp.seq, cp]));
  const emittedCheckpointSeqs = new Set<number>();

  const citationByUrl = new Map<string, DemosWebCitation>();
  let segmentCitationUrls = new Set<string>();
  let messages = false;

  let sawAnyPromptOrTurn = cityEditorial;
  interface MailRoundState {
    brief: string;
    state: unknown;
    reply: unknown;
    structured: readonly PeerExchangeRound[];
  }
  interface MailThreadEntry {
    readonly index: number;
    readonly botId: string;
    readonly turnId: string;
    readonly seq: number;
    readonly at: number;
    readonly rounds: MailRoundState[];
  }
  const completedQuestions = new Set<string>();
  const collaborations = new Set<string>();
  const mailThreadsByBot = new Map<string, MailThreadEntry>();
  const mailCollabs = new Map<string, { readonly thread: MailThreadEntry; readonly roundIndex: number }>();
  let activeSubagentTurn:
    | {
        readonly index: number;
        readonly id: string;
        readonly seq: number;
        readonly at: number;
        readonly bots: readonly string[];
        readonly roundsByBot: Map<string, readonly PeerExchangeRound[]>;
      }
    | undefined;
  const peerCalls = new Map<string, Record<string, unknown>>();
  const background = new Map<string, { callId: string; request: Record<string, unknown>; waiting: CollaborationTurn }>();
  const tickets = new Set<string>();
  const returned = new Set<CollaborationTurn>();
  const transcript = () => (returned.size ? turns.filter((turn) => turn.kind !== "collaboration" || !returned.has(turn)) : turns);
  const groups = new Map<string, readonly QuestionStep[]>();
  const questionSignals = new Map<string, string>();
  const publications = new Map<string, number>();
  let lastPublication: DemosPermissionCardTurn["status"] | undefined;
  const toolInputByCallId = new Map<string, Record<string, unknown>>();

  const repeatsPublication = (text: string) => lastPublication === "published" && text === "Published.";
  const publication = (
    callId: string,
    tool: string,
    seq: number,
    at: number,
    status: "approved" | "published" | "denied" | "unconfirmed",
    record?: DemosPermissionCardTurn["record"],
  ) => {
    const input = toolInputByCallId.get(callId);
    const title = typeof input?.title === "string" ? input.title.trim() : "";
    const summary =
      [input?.text, input?.desc, input?.about, input?.url].find((v): v is string => typeof v === "string" && !!v.trim())?.trim() ?? "";
    const index = publications.get(callId) ?? turns.length;
    const previous = turns[index];
    if (previous?.kind === "permission_card" && previous.status === "published") return;
    publications.set(callId, index);
    turns[index] = {
      id: previous?.id ?? `publication-${seq}`,
      kind: "permission_card",
      seq: previous?.seq ?? seq,
      at: previous?.at ?? at,
      variant: "approval",
      tool,
      title,
      summary,
      status,
      ...(record ? { record } : {}),
    };
    sawAnyPromptOrTurn = true;
    lastPublication = status;
  };

  const currentCitations = (): readonly DemosWebCitation[] => {
    const out: DemosWebCitation[] = [];
    for (const url of segmentCitationUrls) {
      const hit = citationByUrl.get(url);
      if (hit) out.push(hit);
    }
    if (!messages && out.length === 0 && citationByUrl.size > 0) {
      return [...citationByUrl.values()];
    }
    return out.sort((a, b) => a.index - b.index);
  };

  let sawAssistantBubble = false;
  let previousMessage: number | undefined;
  const commitMessage = (event: { seq: number; at: number }, text: string, replyPhase: "interim" | "final") => {
    const prior = previousMessage !== undefined ? turns[previousMessage] : undefined;
    const citations = currentCitations();
    if (
      previousMessage !== undefined &&
      prior?.kind === "assistant" &&
      prior.text === text &&
      turns.findLast((item) => item.kind !== "checkpoint") === prior
    ) {
      turns[previousMessage] = { ...prior, citations, replyPhase };
      return;
    }
    previousMessage = turns.length;
    turns.push({
      id: `message-${event.seq}`,
      kind: "assistant",
      seq: event.seq,
      at: event.at,
      text,
      streaming: false,
      citations,
      replyPhase,
    });
    sawAssistantBubble = true;
    sawAnyPromptOrTurn = true;
  };
  let fallbackText = detail.text?.trim();
  const assistantTurnIndexByEntryId = new Map<string, number>();
  let lastTurnAssistantText: string | undefined;
  let pendingAssistant:
    | { readonly seq: number; readonly at: number; readonly text: string; readonly citations: readonly DemosWebCitation[] }
    | undefined;
  let skipRoutinePrompt = false;
  let draftingRecap = cityEditorial || cachedRecapPair(detail);
  const revisedSchedules = new Set<string>();

  const terminalFailedSeq = detail.state === "failed" ? detail.events.findLast((event) => event.kind === "error")?.seq : undefined;
  const resumedSeqs = new Set<number>();
  for (const event of detail.events) {
    if (event.kind !== "user") continue;
    const resumeSeq = parseEventJson(event.data)?.resumeSeq;
    if (typeof resumeSeq === "number" && resumeSeq > 0) {
      resumedSeqs.add(resumeSeq);
    }
  }

  for (let i = 0; i < detail.events.length; i++) {
    const ev = detail.events[i];
    if (!ev) continue;
    if (ev.kind === "stopped" && parseEventJson(ev.data)?.reason === "stopped by user") {
      for (const origin of background.values()) returned.add(origin.waiting);
    }
    if (ev.kind === "question" || ev.kind === "approval_req" || ev.kind === "approval_res" || ev.kind === "user" || ev.kind === "steer")
      previousMessage = undefined;

    if (ev.kind === "question" || ev.kind === "approval_req") {
      pendingAssistant = undefined;
      lastTurnAssistantText = undefined;
      const payload = parseEventJson(ev.data);
      const question = ev.kind === "question" ? payload : payload?.question;
      if (typeof payload?.callId === "string" && publicationType(payload.tool) && typeof payload.input === "string") {
        const input = parseEventJson(payload.input);
        if (input) toolInputByCallId.set(payload.callId, input);
      }
      if (isPlainRecord(question) && typeof question.callId === "string") {
        if (ev.kind === "approval_req" && payload?.tool === "ask_owner" && payload.callId === question.callId) {
          const input = typeof payload.input === "string" ? parseEventJson(payload.input) : payload.input;
          const steps = readQuestionSteps(input);
          if (steps && isPlainRecord(input) && input.prompt === question.prompt) groups.set(question.callId, steps);
          else groups.delete(question.callId);
        }
        toolInputByCallId.set(question.callId, question);
        completedQuestions.delete(question.callId);
        if (typeof payload?.signalCallId === "string") {
          questionSignals.set(question.callId, payload.signalCallId);
          completedQuestions.delete(payload.signalCallId);
          const input = typeof payload.input === "string" ? parseEventJson(payload.input) : undefined;
          if (input) toolInputByCallId.set(payload.signalCallId, input);
        }
      }
      continue;
    }

    if (ev.kind === "approval_res") {
      const payload = parseEventJson(ev.data);
      if (payload?.tool === "routine_save" && payload.revised === true && payload.allow === false && typeof payload.callId === "string") {
        revisedSchedules.add(payload.callId);
        continue;
      }
      if (typeof payload?.callId !== "string" || typeof payload.tool !== "string") continue;
      if (publicationType(payload.tool) && typeof payload.allow === "boolean") {
        publication(payload.callId, payload.tool, ev.seq, ev.at, payload.allow ? "approved" : "denied");
        continue;
      }
      if (payload.tool !== "ask_owner") continue;
      const callId = payload.callId;
      const question = toolInputByCallId.get(callId);
      if (completedQuestions.has(callId) || !question || typeof question.prompt !== "string") continue;
      const answer = typeof payload.answer === "string" ? payload.answer : "";
      if (!answer && payload.allow !== false) continue;
      completedQuestions.add(callId);
      const signal = questionSignals.get(callId);
      if (signal) completedQuestions.add(signal);
      const ready =
        payload.allow === true ? readyInputs(payload.ready, answer, signal ? toolInputByCallId.get(signal) : undefined) : undefined;
      lastTurnAssistantText = undefined;
      turns.push({
        id: `question-${ev.seq}`,
        kind: "ask_card",
        seq: ev.seq,
        at: ev.at,
        callId,
        prompt: question.prompt,
        options: Array.isArray(question.options) ? question.options.filter((opt): opt is string => typeof opt === "string") : [],
        answer,
        ...responses(groups.get(callId), answer),
        skipped: payload.allow === false,
        ...(ready ? { ready } : {}),
      });
      sawAnyPromptOrTurn = true;
      continue;
    }

    if (ev.kind === "routine") {
      collaborations.clear();
      mailThreadsByBot.clear();
      activeSubagentTurn = undefined;
      messages = false;
      pendingAssistant = undefined;
      lastTurnAssistantText = undefined;
      segmentCitationUrls = new Set<string>();
      const payload = parseEventJson(ev.data);
      if (cityEditorial) {
        if (ev !== latest || verified) continue;
        const text = materialReminder(trigger);
        if (text && (detail.state === "queued" || detail.state === "running")) {
          turns.push({ id: `materials-${detail.job}`, kind: "assistant", seq: ev.seq, at: ev.at, text, streaming: false, citations: [] });
          continue;
        }
      }
      draftingRecap = cityEditorial || isPlainRecord(payload?.recap);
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
        ...(cityEditorial && !trigger.waitingFor && typeof trigger.eventTitle === "string" ? { recapEventTitle: trigger.eventTitle } : {}),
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

    if (ev.kind === "delegation") {
      sawAnyPromptOrTurn = true;
      const report = parseEventJson(ev.data);
      if (isPlainRecord(report?.delegation)) {
        const { job, seq } = report.delegation;
        const origin =
          typeof job === "string" && typeof seq === "number" && Number.isSafeInteger(seq) && seq > 0 ? background.get(job) : undefined;
        if (origin && !returned.has(origin.waiting)) {
          returned.add(origin.waiting);
          const peers = report.peers;
          if (isPlainRecord(peers) && peers.callId === origin.callId && (!origin.request.mode || peers.mode === origin.request.mode)) {
            const result = collaboration(detail, ev, origin.request, peers.results);
            const original = origin.waiting.participants;
            if (
              result &&
              result.participants.length === original.length &&
              result.participants.every((p, i) => p.bot === original[i]?.bot && p.name === original[i]?.name)
            )
              turns.push({
                ...result,
                id: origin.waiting.id,
                ...(detail.state === "failed" &&
                !detail.events.some(
                  (e) =>
                    e.seq > ev.seq &&
                    (e.kind === "user" ||
                      e.kind === "steer" ||
                      e.kind === "done" ||
                      (e.kind === "delegation" && isPlainRecord(parseEventJson(e.data)?.delegation))),
                )
                  ? { unsummarized: true }
                  : {}),
              });
          }
        }
        previousMessage = undefined;
        lastPublication = undefined;
        pendingAssistant = undefined;
        lastTurnAssistantText = undefined;
        segmentCitationUrls = new Set<string>();
      }
      continue;
    }

    if (ev.kind === "user" || ev.kind === "steer") {
      collaborations.clear();
      mailThreadsByBot.clear();
      activeSubagentTurn = undefined;
      lastPublication = undefined;
      const meta = parseUserEventPayload(ev.data);
      if (ev.kind === "user") {
        if (messages || meta.replyMode === "messages") citationByUrl.clear();
        messages = meta.replyMode === "messages";
      }
      if (ev.kind === "user" && ev.seq === 1 && (delegated || (cityEditorial && detail.events[i + 1]?.kind === "routine"))) continue;
      if (delegated && meta.resumed) continue;
      if (skipRoutinePrompt && ev.kind === "user" && meta.text.startsWith("[Routine:")) {
        skipRoutinePrompt = false;
        continue;
      }
      skipRoutinePrompt = false;

      const visibleText = botPreviewText(meta.text);
      if (!visibleText && meta.attachments.length === 0 && !meta.localContext) continue;
      pendingAssistant = undefined;
      lastTurnAssistantText = undefined;
      if (!messages || ev.kind === "user") segmentCitationUrls = new Set<string>();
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
      pendingAssistant = undefined;
      lastTurnAssistantText = undefined;
      const payload = parseEventJson(ev.data);
      const input = payload?.input ?? payload?.args;
      if (typeof payload?.callId === "string") {
        publications.delete(payload.callId);
        completedQuestions.delete(payload.callId);
        const id = payload.callId.trim();
        if (payload.tool === "subagents" && isPlainRecord(input)) peerCalls.set(id, input);
        else peerCalls.delete(id);
      }
      if (typeof payload?.callId === "string" && isPlainRecord(input)) {
        toolInputByCallId.set(payload.callId.trim(), input);
      }
      continue;
    }

    if (ev.kind === "tool_result") {
      const payload = parseEventJson(ev.data);
      if (isMessageTool(payload?.tool)) {
        const text = visibleMessage(payload);
        if (text && detail.scope === "self" && !draftingRecap) {
          messages = true;
          commitMessage(ev, text, "interim");
        }
        continue;
      }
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
      if (
        tool === "archive_translate" ||
        tool === "pol_archive_translate" ||
        tool === "archive_transcribe" ||
        tool === "pol_archive_transcribe"
      ) {
        const receipt = parsedRes?.receipt;
        if (
          detail.scope === "self" &&
          !latest &&
          turns.some((turn) => turn.kind === "user" && !turn.isSteer) &&
          !payload?.isError &&
          !payload?.error &&
          callId &&
          isPlainRecord(receipt) &&
          receipt.job === detail.job &&
          typeof receipt.id === "string" &&
          /^[a-f0-9]{64}$/.test(receipt.id) &&
          !tickets.has(receipt.id)
        ) {
          tickets.add(receipt.id);
          turns.push({ kind: "service", id: `receipt-${receipt.id}`, ticket: receipt.id, seq: ev.seq, at: ev.at });
        }
        continue;
      }
      const resRec = parsedRes;
      if (isMailTool(tool)) {
        const recordedMailInput = callId ? toolInputByCallId.get(callId) : undefined;
        const makeMailCollaboration = (thread: MailThreadEntry): CollaborationTurn => {
          const latestRound = thread.rounds.at(-1);
          const latestState = latestRound?.state;
          const status: CollaborationTurn["participants"][number]["status"] =
            latestState === "replied"
              ? "completed"
              : latestState === "running"
                ? "working"
                : latestState === "withdrawn"
                  ? "aborted"
                  : "failed";
          const visible: CollaborationTurn["visible"] = (viewer) => viewer.owner === detail.owner && viewer.bot === detail.bot;
          const projectRounds = (): readonly PeerExchangeRound[] => {
            const out: PeerExchangeRound[] = [];
            for (const r of thread.rounds) {
              if (r.structured.length > 0) {
                out.push(...r.structured);
                continue;
              }
              const ans = r.state === "replied" && typeof r.reply === "string" ? r.reply : "";
              if (r.brief || ans) out.push({ request: r.brief, answer: ans });
            }
            return out;
          };
          const readTurns: NonNullable<CollaborationTurn["readTurns"]> = (bot, viewer) => {
            if (bot !== thread.botId || !visible(viewer)) return undefined;
            const rounds = projectRounds();
            return rounds.length > 0 ? rounds : undefined;
          };
          const read: CollaborationTurn["read"] = (bot, viewer) => {
            const rounds = readTurns(bot, viewer);
            return rounds ? summarizePeerRounds(rounds) : undefined;
          };
          return {
            kind: "collaboration",
            id: thread.turnId,
            seq: thread.seq,
            at: thread.at,
            participants: [{ bot: thread.botId, name: thread.botId, status }],
            visible,
            read,
            readTurns,
          };
        };
        if (!payload?.isError && !payload?.error && detail.scope === "self" && detail.owner) {
          const rawArray = Array.isArray(resVal)
            ? resVal
            : typeof resVal === "string"
              ? (() => {
                  try {
                    const p: unknown = JSON.parse(resVal);
                    return Array.isArray(p) ? p : undefined;
                  } catch {
                    return undefined;
                  }
                })()
              : undefined;
          if (rawArray) {
            for (const entry of rawArray) {
              if (!isPlainRecord(entry) || typeof entry.id !== "string") continue;
              const tracked = mailCollabs.get(entry.id.trim());
              if (!tracked) continue;
              const round = tracked.thread.rounds[tracked.roundIndex];
              if (!round) continue;
              round.state = entry.state;
              round.reply = entry.reply;
              const extra = extractPeerRounds(entry);
              if (extra.length > 0) round.structured = extra;
              turns[tracked.thread.index] = makeMailCollaboration(tracked.thread);
            }
          } else if (
            callId &&
            resRec &&
            typeof resRec.bot === "string" &&
            resRec.bot.trim() &&
            resRec.bot.trim() !== detail.bot &&
            !collaborations.has(callId)
          ) {
            const botId = resRec.bot.trim();
            const brief = typeof recordedMailInput?.text === "string" ? recordedMailInput.text.trim() : "";
            const mailId = typeof resRec.id === "string" ? resRec.id.trim() : "";
            collaborations.add(callId);
            const round: MailRoundState = {
              brief,
              state: resRec.state,
              reply: resRec.reply,
              structured: extractPeerRounds(resRec),
            };
            const existing = mailThreadsByBot.get(botId);
            if (existing) {
              const roundIndex = existing.rounds.push(round) - 1;
              turns[existing.index] = makeMailCollaboration(existing);
              if (mailId) mailCollabs.set(mailId, { thread: existing, roundIndex });
            } else {
              const turnId = `mail-${callId || ev.seq}`;
              const index = turns.length;
              const thread: MailThreadEntry = { index, botId, turnId, seq: ev.seq, at: ev.at, rounds: [round] };
              mailThreadsByBot.set(botId, thread);
              turns.push(makeMailCollaboration(thread));
              if (mailId) mailCollabs.set(mailId, { thread, roundIndex: 0 });
            }
          }
        }
        continue;
      }
      if (tool === "subagents") {
        if (payload?.isError === true || payload?.error || !callId || !resRec) continue;
        const request = peerCalls.get(callId);
        if (resRec.queued === true) {
          const { job } = resRec;
          if (request?.background !== true || typeof job !== "string" || !job.trim() || job === detail.job || background.has(job)) continue;
          const waiting = collaboration(detail, ev, request, resRec.participants, true);
          if (!waiting || !Array.isArray(request.tasks) || request.tasks.length !== waiting.participants.length) continue;
          const pending = { ...waiting, child: job };
          background.set(job, { callId, request, waiting: pending });
          turns.push(pending);
        } else if (!collaborations.has(callId)) {
          const probe = collaboration(detail, ev, request, resRec.results);
          if (probe) {
            collaborations.add(callId);
            const bots = probe.participants.map((p) => p.bot);
            const viewer = { owner: detail.owner, bot: detail.bot };
            if (
              activeSubagentTurn &&
              activeSubagentTurn.bots.length === bots.length &&
              activeSubagentTurn.bots.every((b, idx) => b === bots[idx])
            ) {
              const merged = collaboration(detail, ev, request, resRec.results, false, activeSubagentTurn.roundsByBot);
              if (merged) {
                for (const b of bots) {
                  const nextRounds = merged.readTurns?.(b, viewer);
                  if (nextRounds) activeSubagentTurn.roundsByBot.set(b, nextRounds);
                }
                turns[activeSubagentTurn.index] = {
                  ...merged,
                  id: activeSubagentTurn.id,
                  seq: activeSubagentTurn.seq,
                  at: activeSubagentTurn.at,
                };
              }
            } else {
              const roundsByBot = new Map<string, readonly PeerExchangeRound[]>();
              for (const b of bots) {
                const initRounds = probe.readTurns?.(b, viewer);
                if (initRounds) roundsByBot.set(b, initRounds);
              }
              activeSubagentTurn = { index: turns.length, id: probe.id, seq: probe.seq, at: probe.at, bots, roundsByBot };
              turns.push(probe);
            }
          }
        }
        continue;
      }
      collectCitationsFromResult(tool, resVal, citationByUrl, segmentCitationUrls);

      const recordedInput = callId && tool !== "personal_memory" ? toolInputByCallId.get(callId) : undefined;

      if (tool === "ask_owner" && resRec && typeof resRec.answer === "string" && resRec.answer.trim() !== "") {
        if (callId && completedQuestions.has(callId)) continue;
        if (callId) completedQuestions.add(callId);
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
          ...responses(readQuestionSteps(recordedInput), resRec.answer.trim()),
        });
        sawAnyPromptOrTurn = true;
        continue;
      }

      if ((tool === "routine_save" || resRec?.widget === "routine") && isPlainRecord(resRec?.routine)) {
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

      const rawError = typeof resRec?.error === "string" ? resRec.error : "";
      const pluginDeniedMatch = /plugin\s+"?([a-z0-9-]+)"?\s+is\s+not\s+(?:granted|enabled|connected|allowed)/i.exec(rawError);
      if (pluginDeniedMatch?.[1]) {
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

      const recordType = publicationType(tool);
      if (recordType && callId && resRec && resRec.pending !== true && typeof resRec.published === "boolean") {
        const prior = turns[publications.get(callId) ?? -1];
        if (resRec.published && !payload?.isError && resRec.type === recordType && typeof resRec.key === "string" && resRec.key.trim()) {
          publication(callId, tool, ev.seq, ev.at, "published", { type: recordType, key: resRec.key });
        } else if (prior?.kind !== "permission_card" || prior.status !== "denied") {
          publication(callId, tool, ev.seq, ev.at, "unconfirmed");
        }
        continue;
      }
      const memory =
        tool === "personal_memory" && resRec?.ok === true && !payload?.isError && (resRec.action === "save" || resRec.action === "forget");
      if (resRec && (memory || resRec.approved === true || resRec.denied === true)) {
        if (tool === "routine_save" && resRec.denied === true && revisedSchedules.delete(callId)) continue;
        const draftRec = tool !== "personal_memory" && isPlainRecord(resRec.draft) ? resRec.draft : undefined;
        const skillRec = (tool === "pol_skill_save" || tool === "skill_save") && isPlainRecord(resRec.skill) ? resRec.skill : undefined;
        const prevSkillRec =
          (tool === "pol_skill_save" || tool === "skill_save") && isPlainRecord(resRec.previousSkill ?? resRec.previous)
            ? ((resRec.previousSkill ?? resRec.previous) as Record<string, unknown>)
            : undefined;
        const skillSlug =
          typeof skillRec?.slug === "string" && skillRec.slug.trim()
            ? skillRec.slug.trim()
            : typeof recordedInput?.slug === "string" && recordedInput.slug.trim()
              ? recordedInput.slug.trim()
              : "";
        const afterName =
          (typeof skillRec?.name === "string" && skillRec.name.trim()) ||
          (typeof recordedInput?.name === "string" && recordedInput.name.trim()) ||
          "";
        const afterSummary =
          (typeof skillRec?.summary === "string" && skillRec.summary.trim()) ||
          (typeof recordedInput?.summary === "string" && recordedInput.summary.trim()) ||
          "";
        const afterSteps = Array.isArray(skillRec?.steps)
          ? skillRec.steps.filter((s): s is string => typeof s === "string")
          : Array.isArray(recordedInput?.steps)
            ? recordedInput.steps.filter((s): s is string => typeof s === "string")
            : undefined;
        const skillDiff: DemosTurnSkillDiff | undefined =
          (tool === "pol_skill_save" || tool === "skill_save") && resRec.approved === true && afterName
            ? {
                slug: skillSlug,
                ...(typeof skillRec?.revision === "string" && skillRec.revision ? { revision: skillRec.revision } : {}),
                canRestore: skillRec?.canRestore !== false,
                ...(prevSkillRec
                  ? {
                      before: {
                        ...(typeof prevSkillRec.name === "string" ? { name: prevSkillRec.name } : {}),
                        ...(typeof prevSkillRec.summary === "string" ? { summary: prevSkillRec.summary } : {}),
                        ...(Array.isArray(prevSkillRec.steps)
                          ? { steps: prevSkillRec.steps.filter((s): s is string => typeof s === "string") }
                          : {}),
                      },
                    }
                  : {}),
                after: {
                  name: afterName,
                  ...(afterSummary ? { summary: afterSummary } : {}),
                  ...(afterSteps ? { steps: afterSteps } : {}),
                },
              }
            : undefined;
        const title =
          afterName ||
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
          status: resRec.denied === true ? "denied" : memory ? (resRec.action === "save" ? "saved" : "removed") : "approved",
          ...(skillDiff ? { skillDiff } : {}),
        });
        sawAnyPromptOrTurn = true;
      }
      continue;
    }

    if (ev.kind === "done") {
      const payload = parseEventJson(ev.data);
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      if (draftingRecap) {
        pendingAssistant = undefined;
        lastTurnAssistantText = undefined;
        continue;
      }
      if (payload?.verified !== true) {
        if (detail.state !== "done" && text && fallbackText === text) fallbackText = undefined;
        pendingAssistant = undefined;
        continue;
      }
      const settledText = text || pendingAssistant?.text || "";
      pendingAssistant = undefined;
      if (messages) {
        if (settledText) commitMessage(ev, settledText, "final");
        continue;
      }
      if (!settledText || settledText === lastTurnAssistantText || repeatsPublication(settledText)) {
        lastTurnAssistantText = undefined;
        continue;
      }
      lastTurnAssistantText = undefined;
      turns.push({
        id: `assistant-${ev.seq}-${i}`,
        kind: "assistant",
        seq: ev.seq,
        at: ev.at,
        text: settledText,
        streaming: false,
        citations: currentCitations(),
      });
      sawAssistantBubble = true;
      sawAnyPromptOrTurn = true;
      continue;
    }

    if (ev.kind === "assistant") {
      const payload = parseEventJson(ev.data);
      if (payload?.replyMode === "messages") messages = true;
      const text = typeof payload?.text === "string" ? payload.text.trim() : "";
      if (!text || repeatsPublication(text)) continue;
      if (draftingRecap) continue;
      if (messages) {
        if (payload?.verified === true && !payload.awaitingVerification && !payload.calls) commitMessage(ev, text, "final");
        continue;
      }
      if (payload?.awaitingVerification === true) {
        if (detail.state !== "done" && fallbackText === text) fallbackText = undefined;
        if (detail.state === "running" && !(typeof payload?.calls === "number" && payload.calls > 0)) {
          pendingAssistant = {
            seq: ev.seq,
            at: ev.at,
            text,
            citations: currentCitations(),
          };
        }
        continue;
      }
      if (typeof payload?.calls === "number" && payload.calls > 0) {
        if (fallbackText === text) fallbackText = undefined;
        pendingAssistant = undefined;
        continue;
      }
      pendingAssistant = undefined;
      const rawEntryId = payload?.entryId;
      const entryIdKey =
        typeof rawEntryId === "number" && Number.isFinite(rawEntryId)
          ? String(Math.trunc(rawEntryId))
          : typeof rawEntryId === "string" && rawEntryId.trim() !== ""
            ? rawEntryId.trim()
            : undefined;
      const nextTurn: DemosAssistantTurn = {
        id: entryIdKey ? `assistant-entry-${entryIdKey}` : `assistant-${ev.seq}-${i}`,
        kind: "assistant",
        seq: ev.seq,
        at: ev.at,
        text,
        streaming: false,
        citations: currentCitations(),
      };
      const existingIndex = entryIdKey !== undefined ? assistantTurnIndexByEntryId.get(entryIdKey) : undefined;
      if (existingIndex !== undefined) {
        turns[existingIndex] = nextTurn;
      } else {
        if (entryIdKey !== undefined) {
          assistantTurnIndexByEntryId.set(entryIdKey, turns.length);
        }
        turns.push(nextTurn);
      }
      lastTurnAssistantText = text;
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
      continue;
    }

    if (ev.kind === "error" && ev.seq !== terminalFailedSeq && !resumedSeqs.has(ev.seq)) {
      pendingAssistant = undefined;
      lastTurnAssistantText = undefined;
      if (!delegatedFollowUp) {
        const payload = parseEventJson(ev.data);
        const errMsg =
          (typeof payload?.error === "string" && payload.error.trim()) ||
          (typeof payload?.message === "string" && payload.message.trim()) ||
          "Task failed.";
        turns.push({
          id: `status-error-${ev.seq}`,
          kind: "status",
          seq: ev.seq,
          at: ev.at,
          status: "failed",
          message: errMsg,
          historical: true,
        });
        sawAnyPromptOrTurn = true;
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

  if (!messages && !draftingRecap && !sawAssistantBubble && fallbackText && !repeatsPublication(fallbackText)) {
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
  if (!messages && !draftingRecap && liveDraft && detail.state === "running") {
    const lastAssistant = [...turns].reverse().find((t): t is DemosAssistantTurn => t.kind === "assistant");
    const settled = settledBlocks(liveDraft);
    if (
      settled &&
      (!lastAssistant || lastAssistant.text !== liveDraft || lastAssistant.seq < (turns.findLast((turn) => turn.kind === "user")?.seq ?? 0))
    ) {
      turns.push({
        id: `assistant-stream-${detail.job}`,
        kind: "assistant",
        seq: (detail.events.at(-1)?.seq ?? 0) + 1,
        at: detail.updatedAt,
        text: settled,
        streaming: true,
        citations: currentCitations(),
      });
    }
  } else if (!messages && pendingAssistant && detail.state === "running") {
    const lastAssistant = [...turns].reverse().find((t): t is DemosAssistantTurn => t.kind === "assistant");
    if (!lastAssistant || lastAssistant.text !== pendingAssistant.text) {
      turns.push({
        id: `assistant-stream-${detail.job}`,
        kind: "assistant",
        seq: pendingAssistant.seq,
        at: pendingAssistant.at,
        text: pendingAssistant.text,
        streaming: true,
        citations: pendingAssistant.citations,
      });
    }
  }

  for (const deliv of deliverables) {
    if (emittedDeliverableIds.has(deliv.id)) continue;
    emittedDeliverableIds.add(deliv.id);
    const at = deliv.createdAt || detail.updatedAt;
    const next = turns.findIndex((turn) => turn.at > at);
    turns.splice(next < 0 ? turns.length : next, 0, {
      id: `deliv-${deliv.id}`,
      kind: "deliverable",
      seq: detail.events.at(-1)?.seq ?? 1,
      at,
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

  if (!delegatedFollowUp && (detail.state === "failed" || detail.state === "stopped")) {
    const failed = detail.state === "failed";
    const stopped = detail.stopReason || extractStoppedReason(detail.events);
    if (
      !failed &&
      lastPublication === "denied" &&
      (stopped === "Publication declined." || stopped === "Publication was not confirmed. Check the destination before trying again.")
    )
      return transcript();
    const terminal = detail.events.findLast((event) => event.kind === (failed ? "error" : "stopped"));
    turns.push({
      id: `status-${detail.state}-${detail.job}`,
      kind: "status",
      seq: (detail.events.at(-1)?.seq ?? 0) + 1,
      at: terminal?.at ?? detail.updatedAt,
      status: detail.state,
      message: failed ? detail.error || extractErrorEventText(detail.events) || "Task failed." : stopped || "Task stopped.",
    });
  }

  return transcript();
}

export function projectHomeTurns(detail: DemosTaskDetail | undefined): readonly DemosHomeTurn[] {
  if (!detail || detail.accessError) return EMPTY_HOME_TURNS;
  const cached = projectedTurnsCache.get(detail);
  if (
    cached &&
    cached.eventsRef === detail.events &&
    cached.eventsLen === detail.events.length &&
    cached.state === detail.state &&
    cached.draftText === detail.draftText &&
    cached.text === detail.text &&
    cached.error === detail.error &&
    cached.stopReason === detail.stopReason &&
    cached.deliverablesLen === detail.deliverables.length &&
    cached.checkpointsLen === detail.checkpoints.length
  ) {
    return cached.turns;
  }
  const turns = computeHomeTurns(detail);
  projectedTurnsCache.set(detail, {
    eventsRef: detail.events,
    eventsLen: detail.events.length,
    state: detail.state,
    draftText: detail.draftText,
    text: detail.text,
    error: detail.error,
    stopReason: detail.stopReason,
    deliverablesLen: detail.deliverables.length,
    checkpointsLen: detail.checkpoints.length,
    turns,
  });
  return turns;
}

const TOOL_ACTIVITY_LABELS: Readonly<Record<string, string>> = {
  query_plugin: "Checking connections",
  apps: "Checking connections",
  pol_apps: "Checking connections",
  describe: "Checking connections",
  pol_describe: "Checking connections",
  call: "Checking connections",
  pol_call: "Checking connections",
  list_services: "Checking connections",
  search_records: "Checking connections",
  get_record: "Checking connections",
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
  archive_transcribe: "Transcribing audio",
  pol_archive_transcribe: "Transcribing audio",
  synthesize_deck_article: "Organizing article draft",
  deliver_draft: "Preparing draft",
  write: "Preparing draft",
  edit: "Preparing draft",
  propose_draft: "Preparing draft",
  garden_design: "Preparing draft",
  draw_illustration: "Creating illustration",
  assistant_mail: "Ask other Bots",
  pol_assistant_mail: "Ask other Bots",
};

const MAX_NARRATION_LABEL_CHARS = 60;

function formatNarrationLabel(raw: string): string {
  const stripped = raw
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/^\s*>\s?/gm, "")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/\*\*\*([^*]+)\*\*\*/g, "$1")
    .replace(/___([^_]+)___/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/~~([^~]+)~~/g, "$1")
    .replace(/\*([^*\n]+)\*/g, "$1")
    .replace(/(^|[^\p{L}\p{N}])_([^_\n]+)_(?=[^\p{L}\p{N}]|$)/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!stripped || stripped.length <= MAX_NARRATION_LABEL_CHARS) return stripped;
  let cut = stripped.slice(0, MAX_NARRATION_LABEL_CHARS - 1);
  const lastCode = cut.charCodeAt(cut.length - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) cut = cut.slice(0, -1);
  return `${cut.trimEnd()}…`;
}

type PendingActivity =
  | { readonly labelKey: string; readonly labelText?: undefined; readonly app?: string; readonly participants?: readonly string[] }
  | { readonly labelKey?: undefined; readonly labelText: string; readonly app?: undefined };

const KNOWN_POL_APP_IDS: ReadonlySet<string> = new Set([
  "archive",
  "board",
  "bulletin",
  "card",
  "clock",
  "curate",
  "demos",
  "echo",
  "embassy",
  "events",
  "garden",
  "health",
  "health-desk",
  "live",
  "local",
  "notes",
  "passport",
  "plaza",
  "poap",
  "podcast",
  "podcast-r2",
  "post",
  "role",
  "sola",
  "spaces",
  "who",
  "zutalk",
]);

function validToolTargetApp(raw: unknown, allowAnyShort: boolean, knownApps?: ReadonlySet<string>): string | undefined {
  if (typeof raw !== "string") return undefined;
  const id = raw.trim();
  if (!/^[a-z][a-z0-9-]{0,63}$/.test(id) || (SYSTEM_PLUGIN_APPS.has(id) && id !== "passport")) return undefined;
  if (allowAnyShort || KNOWN_POL_APP_IDS.has(id) || knownApps?.has(id)) return id;
  return undefined;
}

function extractToolTargetApp(
  tool: string,
  payload: Record<string, unknown> | undefined,
  knownApps?: ReadonlySet<string>,
): string | undefined {
  const input = isPlainRecord(payload?.input)
    ? payload.input
    : isPlainRecord(payload?.args)
      ? payload.args
      : isPlainRecord(payload?.arguments)
        ? payload.arguments
        : undefined;
  if (tool === "query_plugin" || tool === "describe" || tool === "pol_describe" || tool === "call" || tool === "pol_call") {
    const direct = validToolTargetApp(input?.app, true, knownApps) ?? validToolTargetApp(input?.plugin, true, knownApps);
    if (direct) return direct;
    if (typeof input?.tool === "string") {
      const prefix = /^([a-z][a-z0-9-]{0,63})[._][a-zA-Z0-9_-]+$/.exec(input.tool.trim())?.[1];
      const byTool = validToolTargetApp(prefix, true, knownApps);
      if (byTool) return byTool;
    }
    return undefined;
  }
  if (tool === "propose_actions" || tool === "pol_propose_actions") {
    const first = Array.isArray(input?.actions) ? input.actions[0] : undefined;
    if (isPlainRecord(first)) {
      return validToolTargetApp(first.app, true, knownApps);
    }
    return undefined;
  }
  if (Object.hasOwn(TOOL_ACTIVITY_LABELS, tool)) return undefined;
  if (tool.startsWith("pol_")) {
    const rest = tool.slice(4);
    if (Object.hasOwn(TOOL_ACTIVITY_LABELS, rest)) return undefined;
    const candidates = [...KNOWN_POL_APP_IDS, ...(knownApps ?? [])].sort((a, b) => b.length - a.length);
    for (const app of candidates) {
      if (rest.startsWith(`${app}_`) && rest.length > app.length + 1) {
        return validToolTargetApp(app, false, knownApps);
      }
    }
    return undefined;
  }
  const dotPrefix = /^([a-z][a-z0-9-]{0,63})\.[a-zA-Z0-9_-]+$/.exec(tool)?.[1];
  return validToolTargetApp(dotPrefix, false, knownApps);
}

function stepNarrationBefore(events: DemosTaskDetail["events"], toolIndex: number, after: number): string | undefined {
  for (let j = toolIndex - 1; j >= 0; j--) {
    const event = events[j];
    if (!event || event.seq <= after) break;
    if (event.kind === "tool_result") break;
    if (event.kind !== "assistant") continue;
    const payload = parseEventJson(event.data);
    if (typeof payload?.calls !== "number" || payload.calls <= 0) continue;
    if (typeof payload.text !== "string") continue;
    const narration = formatNarrationLabel(payload.text);
    if (narration) return narration;
  }
  return undefined;
}

export const QUIET_TOOLS: ReadonlySet<string> = new Set([
  "ask_owner",
  "routine_save",
  "skill_save",
  "personal_memory",
  "memory_save",
  "memory_remove",
]);

export function toolActivity(
  tool: string,
  payload: Record<string, unknown> | undefined,
  knownApps?: ReadonlySet<string>,
): { readonly labelKey: string; readonly app?: string } | undefined {
  if (isMailTool(tool)) {
    const input = isPlainRecord(payload?.input) ? payload.input : isPlainRecord(payload?.args) ? payload.args : undefined;
    if (input?.action === "draft" && typeof input.to === "string" && input.to.trim() && !input.bot) {
      return { labelKey: "Preparing draft" };
    }
    return { labelKey: "Ask other Bots" };
  }
  const app = extractToolTargetApp(tool, payload, knownApps);
  if (app) return { labelKey: "Checking {app}", app };
  const name = [tool, tool.startsWith("pol_") ? tool.slice(4) : ""].find((id) => Object.hasOwn(TOOL_ACTIVITY_LABELS, id));
  const labelKey = name && TOOL_ACTIVITY_LABELS[name];
  return labelKey ? { labelKey } : undefined;
}

function pendingActivity(events: DemosTaskDetail["events"], after: number, knownApps?: ReadonlySet<string>): PendingActivity | undefined {
  const finished = new Set<string>();
  for (let i = events.length - 1; i >= 0; i--) {
    const event = events[i];
    if (!event || event.seq <= after) break;
    if (event.kind !== "tool_call" && event.kind !== "tool_result") continue;
    const payload = parseEventJson(event.data);
    const callId = typeof payload?.callId === "string" ? payload.callId.trim() : "";
    if (!callId) continue;
    if (event.kind === "tool_result") {
      finished.add(callId);
      continue;
    }
    if (finished.has(callId)) continue;
    const tool = typeof payload?.tool === "string" ? payload.tool.trim() : typeof payload?.name === "string" ? payload.name.trim() : "";
    if (QUIET_TOOLS.has(tool)) continue;
    if (isMailTool(tool)) {
      const input = isPlainRecord(payload?.input) ? payload.input : isPlainRecord(payload?.args) ? payload.args : undefined;
      if (input?.action === "draft" && typeof input.bot === "string" && input.bot.trim()) {
        const peerIds: string[] = [];
        for (let k = 0; k <= i; k++) {
          const earlier = events[k];
          if (!earlier || earlier.seq <= after || earlier.kind !== "tool_call") continue;
          const ep = parseEventJson(earlier.data);
          const cid = typeof ep?.callId === "string" ? ep.callId.trim() : "";
          if (!cid || finished.has(cid)) continue;
          const et = typeof ep?.tool === "string" ? ep.tool.trim() : typeof ep?.name === "string" ? ep.name.trim() : "";
          if (!isMailTool(et)) continue;
          const ei = isPlainRecord(ep?.input) ? ep.input : isPlainRecord(ep?.args) ? ep.args : undefined;
          const bid = ei?.action === "draft" && typeof ei.bot === "string" ? ei.bot.trim() : "";
          if (bid && !peerIds.includes(bid) && peerIds.length < 3) peerIds.push(bid);
        }
        return { labelKey: "Working…", participants: peerIds.length > 0 ? peerIds : [input.bot.trim()] };
      }
      if (input?.action === "draft" && typeof input.to === "string" && input.to.trim()) {
        return { labelKey: "Preparing draft" };
      }
      return { labelKey: "Ask other Bots" };
    }
    if (tool === "subagents" && isPlainRecord(payload?.input)) {
      const ids = payload.input.botIds;
      if (
        Array.isArray(ids) &&
        ids.length > 0 &&
        ids.length <= 3 &&
        ids.every((id) => typeof id === "string") &&
        new Set(ids).size === ids.length
      )
        return { labelKey: "Working…", participants: ids };
    }
    const activity = toolActivity(tool, payload, knownApps);
    if (activity) return activity;
    const narration = stepNarrationBefore(events, i, after);
    return narration ? { labelText: narration } : { labelKey: "Working on it" };
  }
  return undefined;
}

interface LiveActivityStatus {
  readonly participants?: readonly string[];
  readonly app?: string;
  readonly visual: "dots" | "bot";
  readonly labelKey?: string;
  readonly labelText?: string;
}

export function resolveLiveActivityStatus(
  detail: DemosTaskDetail,
  turns: readonly DemosHomeTurn[],
  knownApps?: ReadonlySet<string>,
): LiveActivityStatus {
  const start = turns.findLast((turn) => turn.kind === "user" || turn.kind === "ask_card" || turn.kind === "routine");

  if (detail.state === "queued") return { visual: "dots", labelKey: detail.error || "Task queued" };
  if (detail.state !== "running") return { visual: "dots", labelKey: "Thinking carefully" };
  if (messageTurnStart(detail.events) !== undefined) return { visual: "dots", labelKey: "Working on it" };

  const after = start?.seq ?? 0;
  const pending = pendingActivity(detail.events, after, knownApps);
  if (pending) {
    return pending.labelText !== undefined
      ? { visual: "bot", labelText: pending.labelText }
      : {
          visual: "bot",
          labelKey: pending.labelKey,
          ...(pending.app ? { app: pending.app } : {}),
          ...(detail.scope === "self" && pending.participants ? { participants: pending.participants } : {}),
        };
  }

  const labelText = detail.plan.find((step) => step.status === "in_progress")?.title.trim();
  if (labelText && after >= 0 && detail.events.some((event) => event.kind === "plan" && event.seq > after))
    return { visual: "bot", labelText };

  return { visual: "dots", labelKey: "Thinking carefully" };
}
