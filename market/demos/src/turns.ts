import type * as M from "./model.ts";
import { isPlainRecord, SYSTEM_PLUGIN_APPS } from "./model.ts";
import { committedTurnsForTask, type LiveTurnSnapshot, liveTurnForTask, projectDetailTurns, tailActivityForTask } from "./turn-store.ts";

export { committedTurnsForTask, liveTurnForTask };

type R<T> = Readonly<T>;
type Base = R<{ id: string; seq: number; at: number }>;
type Viewer = { owner: string; bot: string };
type Trigger = R<{ triggerKind: "schedule" | "event"; schedule?: string; eventType?: string }>;
type SkillSnap = R<{ name?: string; summary?: string; steps?: readonly string[] }>;
type PartStatus = "working" | "waiting" | "completed" | "failed" | "aborted" | "skipped";
type PermStatus = "blocked" | "approved" | "published" | "denied" | "unconfirmed" | "saved" | "removed" | "expired" | "sign_failed";

export type DemosWebCitation = R<{ index: number; url: string; site: string; title: string; snippet?: string }>;
export type PeerExchangeRound = R<{ request: string; answer: string }>;
export type CollaborationTurn = Base &
  R<{
    kind: "collaboration";
    child?: string;
    unsummarized?: boolean;
    participants: readonly R<{ bot: string; name: string; status: PartStatus }>[];
    visible: (v: Viewer) => boolean;
    read: (bot: string, v: Viewer) => PeerExchangeRound | undefined;
    readTurns?: (bot: string, v: Viewer) => readonly PeerExchangeRound[] | undefined;
  }>;
export type DemosAssistantTurn = Base &
  R<{ kind: "assistant"; text: string; streaming: boolean; citations: readonly DemosWebCitation[]; replyPhase?: "interim" | "final" }>;
export type DemosTurnSkillDiff = R<{
  slug: string;
  revision?: string;
  canRestore: boolean;
  before?: SkillSnap;
  after: SkillSnap & R<{ name: string }>;
}>;
export type DemosHomeTurn =
  | (Base & R<{ kind: "user"; isSteer: boolean; resumed?: boolean; text: string; attachments: readonly string[]; localContext: boolean }>)
  | CollaborationTurn
  | (Base & R<{ kind: "service"; ticket: string }>)
  | (Base &
      Trigger &
      R<{ kind: "routine"; routineId?: string; name: string; recapEventTitle?: string; matchedCount?: number; manual: boolean }>)
  | (Base &
      R<{
        kind: "ask_card";
        callId: string;
        prompt: string;
        options: readonly string[];
        answer: string;
        responses?: readonly R<{ prompt: string; answer: string }>[];
        skipped?: boolean;
        expired?: boolean;
        ready?: R<{ apps: readonly string[]; files: readonly string[] }>;
      }>)
  | (Base & Trigger & R<{ kind: "routine_card"; routineId: string; bot: string; name: string; prompt: string; enabled: boolean }>)
  | (Base &
      R<{
        kind: "permission_card";
        variant: "connector" | "approval";
        app?: string;
        tool: string;
        title: string;
        summary: string;
        status: PermStatus;
        record?: R<{ type: string; key: string }>;
        skillDiff?: DemosTurnSkillDiff;
      }>)
  | DemosAssistantTurn
  | (Base & R<{ kind: "deliverable"; deliverable: M.DemosDeliverable }>)
  | (Base & R<{ kind: "checkpoint"; checkpoint: M.DemosCheckpoint }>)
  | (Base & R<{ kind: "status"; status: "failed" | "stopped"; message: string; historical?: boolean }>);
export type LiveActivityStatus = R<{
  participants?: readonly string[];
  app?: string;
  visual: "dots" | "bot";
  labelKey?: string;
  labelText?: string;
}>;

export function parseEventJson(raw: string): Record<string, unknown> | undefined {
  try {
    const p: unknown = JSON.parse(raw);
    return isPlainRecord(p) ? p : undefined;
  } catch {
    return undefined;
  }
}
export const isMessageTool = (t: unknown) => t === "pol_message_user" || t === "message_user";
export const isMailTool = (t: unknown) => t === "pol_assistant_mail" || t === "assistant_mail";
export const isArchiveServiceTool = (t: unknown) => /^(?:pol_)?archive_(?:translate|transcribe)$/.test(String(t ?? ""));
export const cleanAttachmentName = (raw: string) => raw.trim().replace(/^.*[/\\]/, "");
export const projectHomeTurns = (d: M.DemosTaskDetail | undefined): readonly DemosHomeTurn[] => projectDetailTurns(d);

export function settledBlocks(draft: string): string {
  let [end, off, fence] = [0, 0, ""];
  for (const line of draft.split("\n")) {
    const mark = /^\s*(```|~~~)/.exec(line)?.[1];
    if (mark && (!fence || fence === mark)) fence = fence ? "" : mark;
    else if (!fence && !line.trim()) end = off;
    off += line.length + 1;
  }
  return draft.slice(0, end).trimEnd();
}

const WEB_TOOLS = new Set(
  "web_search web_fetch pol_web_search pol_web_fetch search_web fetch_web read_web_page public_web_search".split(" "),
);

export function collectCitationsFromResult(tool: string, raw: unknown, byUrl: Map<string, DemosWebCitation>, seg: Set<string>): void {
  const rec = typeof raw === "string" ? parseEventJson(raw) : isPlainRecord(raw) ? raw : undefined;
  if (!rec) return;
  const isWeb = WEB_TOOLS.has(tool.trim().toLowerCase());
  const add = (r: Record<string, unknown>) => {
    const s = typeof r.url === "string" ? r.url.trim() : "";
    if (!/^https?:\/\/[^\s<>"]+$/i.test(s)) return;
    let u: URL;
    try {
      u = new URL(s);
    } catch {
      return;
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") return;
    const url = u.toString();
    const host = u.hostname
      .replace(/^\[|\]$/g, "")
      .toLowerCase()
      .replace(/^www\./, "");
    const site = (typeof r.site === "string" && r.site.trim()) || host || "web";
    const title = ((typeof r.title === "string" && r.title.trim()) || site).slice(0, 180);
    const sn = (typeof r.snippet === "string" ? r.snippet : typeof r.desc === "string" ? r.desc : "").trim();
    if (!byUrl.has(url)) byUrl.set(url, { index: byUrl.size + 1, url, site, title, ...(sn ? { snippet: sn.slice(0, 280) } : {}) });
    seg.add(url);
  };
  const list = [rec.results, rec.hits, rec.citations, rec.sources].find(Array.isArray);
  if (list && (isWeb || typeof rec.provider === "string" || Array.isArray(rec.citations)))
    for (const item of list) if (isPlainRecord(item)) add(item);
  if (isWeb || rec.kind === "page") add(rec);
}

const REMINDERS: Readonly<Record<string, string>> = {
  missing_recording: "Please add the recording for %s in Archive. I’ll prepare a private draft when it’s ready.",
  missing_slides: "Please add the slides for %s in Archive so I can finish the draft.",
  incomplete_audio: "The audio for %s is incomplete. Please add the full recording in Archive so I can finish the draft.",
  missing_files: "I can’t access all the files for %s. Please check them in Archive. I’ll resume when they’re available.",
};

export function materialReminder(p: Record<string, unknown>): string | undefined {
  const tpl = isPlainRecord(p.waitingFor) && typeof p.waitingFor.status === "string" ? REMINDERS[p.waitingFor.status] : undefined;
  if (!tpl) return;
  const raw = typeof p.eventTitle === "string" ? p.eventTitle : "";
  const title =
    raw
      .replace(/[[\]`]/g, "")
      .replace(/\s+/g, " ")
      .trim() || "your event";
  const path = typeof p.eventPath === "string" && /^\/archive\/e\/[a-z0-9-]+$/.test(p.eventPath) ? p.eventPath : "/archive";
  return tpl.replace("%s", `[${title}](${path})`);
}

export function messageTurnStart(entries?: readonly M.DemosTurnEntry[]): number | undefined {
  if (!entries?.length) return undefined;
  const st = entries.findLast((e) => e.kind === "user" || e.kind === "routine");
  const isMsgData = (d?: string) => parseEventJson(d ?? "")?.replyMode === "messages";
  const hit = (e: M.DemosTurnEntry) =>
    e.kind === "assistant" && (e.mode === "interim" && isMessageTool(e.tool) ? Boolean(e.text?.trim()) : isMsgData(e.data));
  if (st) {
    if (st.kind === "user" && (st.mode === "messages" || isMsgData(st.data))) return st.entryId;
    return entries.some((e) => e.entryId > st.entryId && hit(e)) ? st.entryId : undefined;
  }
  return entries.some(hit) ? 0 : undefined;
}

const TOOL_GROUPS = [
  ["Checking connections", "query_plugin apps pol_apps describe pol_describe call pol_call list_services search_records get_record"],
  ["Searching the web", "web_search web_fetch fetch_url"],
  ["Reading workspace files", "read ls find read_file list_files grep search"],
  ["Checking event materials", "event_materials"],
  ["Reading slide deck", "inspect_deck"],
  ["Transcribing audio", "transcribe_audio archive_transcribe pol_archive_transcribe"],
  ["Organizing article draft", "synthesize_deck_article"],
  ["Preparing draft", "deliver_draft write edit propose_draft garden_design"],
  ["Creating illustration", "draw_illustration"],
  ["Ask other Bots", "assistant_mail pol_assistant_mail"],
] as const;
const TOOL_LABELS: Readonly<Record<string, string>> = Object.fromEntries(
  TOOL_GROUPS.flatMap(([label, names]) => names.split(" ").map((tool) => [tool, label] as const)),
);
const KNOWN_APPS = new Set(
  "archive board bulletin card clock curate demos echo embassy events garden health health-desk live local notes passport plaza poap podcast podcast-r2 post role sola spaces who zutalk".split(
    " ",
  ),
);
export const QUIET_TOOLS: ReadonlySet<string> = new Set(
  "ask_owner routine_save skill_save personal_memory memory_save memory_remove".split(" "),
);

function formatNarration(raw: string): string {
  const s = raw
    .replace(/^\s*(?:#{1,6}\s+|>\s?)/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`+/g, "")
    .replace(/(\*{1,3}|_{2,3}|~~)([^*_\n~]+)\1/g, "$2")
    .replace(/(^|[^\p{L}\p{N}])_([^_\n]+)_(?=[^\p{L}\p{N}]|$)/gu, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
  if (!s || s.length <= 60) return s;
  const cut = s.slice(0, 59);
  const c = cut.charCodeAt(cut.length - 1);
  return `${(c >= 0xd800 && c <= 0xdbff ? cut.slice(0, -1) : cut).trimEnd()}…`;
}

const validApp = (raw: unknown, anyShort: boolean, known?: ReadonlySet<string>) => {
  const id = typeof raw === "string" ? raw.trim() : "";
  const ok = /^[a-z][a-z0-9-]{0,63}$/.test(id) && (!SYSTEM_PLUGIN_APPS.has(id) || id === "passport");
  return ok && (anyShort || KNOWN_APPS.has(id) || known?.has(id)) ? id : undefined;
};

export function toolActivity(tool: string, payload: Record<string, unknown> | undefined, known?: ReadonlySet<string>) {
  const inp = [payload?.input, payload?.args, payload?.arguments, payload].find(isPlainRecord);
  if (isMailTool(tool)) {
    const draft = inp?.action === "draft" && typeof inp.to === "string" && inp.to.trim() && !inp.bot;
    return { labelKey: draft ? "Preparing draft" : "Ask other Bots" };
  }
  let app: string | undefined;
  if (/^(?:query_plugin|(?:pol_)?(?:describe|call))$/.test(tool)) {
    const t = typeof inp?.tool === "string" ? /^([a-z][a-z0-9-]{0,63})[._][a-zA-Z0-9_-]+$/.exec(inp.tool.trim())?.[1] : undefined;
    app = validApp(inp?.app, true, known) ?? validApp(inp?.plugin, true, known) ?? validApp(t, true, known);
  } else if (/^(?:pol_)?propose_actions$/.test(tool)) {
    app = Array.isArray(inp?.actions) && isPlainRecord(inp.actions[0]) ? validApp(inp.actions[0].app, true, known) : undefined;
  } else if (!Object.hasOwn(TOOL_LABELS, tool)) {
    const rest = tool.startsWith("pol_") ? tool.slice(4) : "";
    if (rest && !Object.hasOwn(TOOL_LABELS, rest)) {
      const sorted = [...KNOWN_APPS, ...(known ?? [])].sort((a, b) => b.length - a.length);
      app = validApp(
        sorted.find((a) => rest.startsWith(`${a}_`) && rest.length > a.length + 1),
        false,
        known,
      );
    } else if (!rest) app = validApp(/^([a-z][a-z0-9-]{0,63})\.[a-zA-Z0-9_-]+$/.exec(tool)?.[1], false, known);
  }
  if (app) return { labelKey: "Checking {app}", app };
  const labelKey = TOOL_LABELS[tool] ?? (tool.startsWith("pol_") ? TOOL_LABELS[tool.slice(4)] : undefined);
  return labelKey ? { labelKey } : undefined;
}

export function resolveLiveActivityStatus(
  detail: M.DemosTaskDetail,
  _turns: readonly DemosHomeTurn[],
  known?: ReadonlySet<string>,
  live?: LiveTurnSnapshot | M.DemosLiveState | undefined,
): LiveActivityStatus {
  if (detail.state === "queued") return { visual: "dots", labelKey: detail.error || "Task queued" };
  if (detail.state !== "running") return { visual: "dots", labelKey: "Thinking carefully" };
  const tail = tailActivityForTask(detail);
  if (detail.replyMode === "messages" || tail.isMessagesMode || messageTurnStart(detail.entries) !== undefined)
    return { visual: "dots", labelKey: "Working on it" };
  const tools = live && "tools" in live ? live.tools : detail.live?.tools;
  const slot = tools?.findLast((s) => s.status !== "done" && !QUIET_TOOLS.has(s.name));
  const p = tail.pendingTool;
  const tool = slot ? slot.name : p && !QUIET_TOOLS.has(p.tool) ? p.tool : "";
  if (tool) {
    const data = slot ? undefined : p?.data;
    const mailBot = data && isMailTool(tool) && data.action === "draft" && typeof data.bot === "string" ? data.bot.trim() : "";
    const ids = data && /^(?:pol_)?subagents$/.test(tool) && Array.isArray(data.botIds) ? data.botIds : undefined;
    const okSub = ids && ids.length > 0 && ids.length <= 3 && ids.every((x): x is string => typeof x === "string");
    const sub = okSub && new Set(ids).size === ids.length ? ids : undefined;
    const fromData = mailBot ? (tail.openMailPeers.length ? tail.openMailPeers : [mailBot]) : sub;
    const peers = (slot?.participants?.length ? slot.participants : undefined) ?? fromData;
    if (peers) return { visual: "bot", labelKey: "Working…", ...(detail.scope === "self" ? { participants: peers } : {}) };
    const app = slot ? validApp(slot.app, true, known) : undefined;
    if (app) return { visual: "bot", labelKey: "Checking {app}", app };
    const act = toolActivity(tool, data, known);
    if (act) return { visual: "bot", ...act };
    const nar = formatNarration((slot ? (p?.callId === slot.callId ? p.narration : undefined) : p?.narration) ?? "");
    return nar ? { visual: "bot", labelText: nar } : { visual: "bot", labelKey: "Working on it" };
  }
  const labelText = detail.plan.find((step) => step.status === "in_progress")?.title.trim();
  return labelText && tail.hasPlanInTurn ? { visual: "bot", labelText } : { visual: "dots", labelKey: "Thinking carefully" };
}
