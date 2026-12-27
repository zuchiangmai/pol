import { cell, type QuestionStep, readQuestionSteps, type Source } from "@pol/app-kit";
import type { DemosLiveStateWire, DemosQueuedDispatch } from "@pol/contract/svc/demos";
import type * as M from "./model.ts";
import { botPreviewText, isPlainRecord, parseBodyJson, stripStandingInstructionsPrefix } from "./model.ts";
import { verifiedArticle } from "./recap-delivery.ts";
import * as T from "./turns.ts";

type R<T> = Readonly<T>;
type RO<T> = { readonly [K in keyof T]: RO<T[K]> };
type Rec = Record<string, unknown>;
export const LIVE_THROTTLE_MS = 50;
export type WireTurnEntryLike = Omit<M.DemosTurnEntry, "entryId" | "at"> & {
  readonly entryId: number | bigint;
  readonly at: number | bigint;
};
export interface WireWindowLike {
  readonly conversationId?: number | bigint | undefined;
  readonly revision?: number | bigint | undefined;
  readonly entries: readonly WireTurnEntryLike[];
  readonly beforeEntryId?: number | bigint | undefined;
  readonly hasMoreBefore?: boolean | undefined;
  readonly live?: RO<DemosLiveStateWire> | DemosLiveStateWire | M.DemosLiveState | undefined;
  readonly queued?: readonly (RO<DemosQueuedDispatch> | DemosQueuedDispatch | M.DemosQueuedInputItem)[] | undefined;
  readonly pending?: M.DemosPending | undefined;
  readonly question?: M.DemosQuestion | undefined;
}
type WireEntriesPageLike = Pick<WireWindowLike, "entries" | "hasMoreBefore" | "beforeEntryId">;
export type LiveTurnSnapshot = R<{
  job: string;
  revision: number;
  state: string;
  phase: string | undefined;
  rawText: string;
  settledText: string;
  liveTurn: T.DemosAssistantTurn | undefined;
  tools: readonly M.DemosLiveToolSlot[];
  retryAt?: number;
  compacting: boolean;
  pending?: M.DemosPending;
  question?: M.DemosQuestion;
  queued: readonly M.DemosQueuedInputItem[];
}>;
type Tail = R<{ entryId: number; callId: string; tool: string; data: Rec; narration?: string }>;
type MailRound = { brief: string; state: unknown; reply: unknown; structured: readonly T.PeerExchangeRound[] };
type MailThread = { index: number; botId: string; turnId: string; seq: number; at: number; rounds: MailRound[] };
type SubSlot = {
  index: number;
  id: string;
  seq: number;
  at: number;
  bots: readonly string[];
  rounds: Map<string, readonly T.PeerExchangeRound[]>;
};
type LiveSlot = {
  snap: LiveTurnSnapshot;
  sig: string;
  held?: { snap: LiveTurnSnapshot; sig: string } | undefined;
  resting: boolean;
  gen: number;
};
type PermStatus = Extract<T.DemosHomeTurn, { kind: "permission_card" }>["status"];
type PartStatus = T.CollaborationTurn["participants"][number]["status"];
type TaskCtx = Pick<M.DemosTaskDetail, "scope" | "owner" | "bot">;
type ApplyParams = R<{
  job: string;
  view: WireWindowLike;
  candidate: M.DemosTaskDetail;
  existing?: M.DemosTaskDetail | undefined;
  immediateLive?: boolean;
  replaceEntries?: boolean;
}>;
type Standalone = {
  list: Committed;
  key: string;
  len: number;
  liveText: string;
  liveTurn: T.DemosAssistantTurn | undefined;
  turns: readonly T.DemosHomeTurn[];
};

const EMPTY: readonly never[] = Object.freeze([]);
const DELEGATION_UPDATE_PROMPT = "A delegated task has an update. Follow the owner's latest instructions in this conversation.";
const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");
const strs = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
const num = (v: number | bigint | undefined) => (v !== undefined ? Number(v) : undefined);
function opt<T extends object>(base: T, extra: { [K in keyof T]?: T[K] | undefined }): T;
function opt<T extends object, E extends Rec>(base: T, extra: E): T & { [K in keyof E]?: Exclude<E[K], undefined> };
function opt(base: Rec, extra: Rec): Rec {
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) base[k] = v;
  return base;
}
const pubType = (t: unknown) => {
  const s = String(t ?? "");
  return /^(?:pol_)?publish_city_notice$/.test(s) ? "notice/post" : /^(?:pol_)?publish_city_archive$/.test(s) ? "arc/item" : undefined;
};
const dSig = (l: readonly M.DemosDeliverable[]) =>
  l
    .map(
      (d) =>
        `${d.id}:${d.kind}:${d.title.length}:${d.body.length}:${d.createdAt}:${d.blobs.map((b) => `${b.path}=${b.cid}:${b.size}`).join(",")}`,
    )
    .join("|");
const cSig = (l: readonly M.DemosCheckpoint[]) => l.map((c) => `${c.seq}:${c.label}:${c.bytes}:${c.createdAt}`).join("|");
const COARSE = (
  "state scope owner bot ask error errorKind stopReason text unread conversationId hasMoreBefore beforeEntryId " +
  "pending question plan delegatedChildren inChat hasBackgroundOrigin recapProvenance"
).split(" ") as (keyof M.DemosTaskDetail)[];
const coarseKey = (t: M.DemosTaskDetail) => JSON.stringify([...COARSE.map((k) => t[k]), dSig(t.deliverables), cSig(t.checkpoints)]);
const isRecapDeliv = (d: M.DemosDeliverable) =>
  d.kind === "post_article" && /^(?:story|manuscript)$/.test(String(parseBodyJson(d.body)?.edition ?? ""));
const asst = (
  id: string,
  seq: number,
  at: number,
  text: string,
  citations: readonly T.DemosWebCitation[],
  streaming = false,
): T.DemosAssistantTurn => ({ id, kind: "assistant", seq, at, text, streaming, citations });
const EMPTY_LIVE = {
  state: "done",
  phase: undefined,
  rawText: "",
  settledText: "",
  liveTurn: undefined,
  tools: EMPTY,
  compacting: false,
  queued: EMPTY,
};
const emptySnap = (job: string, revision = 0): LiveTurnSnapshot => ({ job, revision, ...EMPTY_LIVE });

export const normalizeTurnEntry = (r: WireTurnEntryLike): M.DemosTurnEntry => ({ ...r, entryId: Number(r.entryId), at: Number(r.at) });
export const normalizeQueuedItems = (
  r: readonly (RO<DemosQueuedDispatch> | DemosQueuedDispatch | M.DemosQueuedInputItem)[] | undefined,
): readonly M.DemosQueuedInputItem[] =>
  r?.length
    ? r.map((q, index): M.DemosQueuedInputItem => {
        if ("submissionId" in q) {
          return {
            submissionId: Number(q.submissionId),
            mode: q.mode,
            ...(q.requestId !== undefined ? { requestId: q.requestId } : {}),
            ...(q.text !== undefined ? { text: q.text } : {}),
          };
        }
        return {
          submissionId: Number(q.createdAt ?? index + 1),
          mode: q.mode ?? q.triggerKind,
          ...(q.requestId !== undefined ? { requestId: q.requestId } : {}),
          ...(q.text !== undefined ? { text: q.text } : {}),
        };
      })
    : EMPTY;
export const normalizeLiveState = (
  r: RO<DemosLiveStateWire> | DemosLiveStateWire | M.DemosLiveState | undefined,
): M.DemosLiveState | undefined => {
  if (!r) return undefined;
  const tools = r.tools?.map((t) => ({ ...t, ...(t.participants ? { participants: [...t.participants] } : {}) }));
  const startedAt = "startedAt" in r ? num(r.startedAt) : undefined;
  return opt<M.DemosLiveState>({ phase: r.phase }, { text: r.text, retryAt: num(r.retryAt), compacting: r.compacting, startedAt, tools });
};

function parseResponses(steps: readonly QuestionStep[] | undefined, text: string) {
  const lines = steps ? text.split("\n") : [];
  if (!steps || lines.length !== steps.length) return undefined;
  const out = steps.map(({ prompt }, i) => {
    const a = lines[i]?.startsWith(`${prompt} `) ? lines[i]!.slice(prompt.length + 1).trim() : "";
    return a && a.length <= 300 ? { prompt, answer: a } : undefined;
  });
  return out.every(Boolean) ? (out as { prompt: string; answer: string }[]) : undefined;
}

function readyInputs(ready: unknown, answer: string, req?: Rec, callId?: string) {
  if (isPlainRecord(ready) && Array.isArray(ready.apps) && Array.isArray(ready.files)) {
    const [apps, files] = [strs(ready.apps), strs(ready.files)];
    if (apps.length === ready.apps.length && files.length === ready.files.length && (apps.length || files.length)) return { apps, files };
  }
  const apps = strs(req?.waitForApps);
  const ok = Array.isArray(req?.waitForApps) && apps.length > 0 && apps.length === req.waitForApps.length;
  if (ok && answer === `Connected apps: ${apps.join(", ")}. No action was approved.`) return { apps, files: [] };
  if (callId?.startsWith("inputs-")) {
    const matched = /^Connected apps: ([a-z0-9-]+(?:,\s*[a-z0-9-]+)*)\. No action was approved\.$/.exec(answer.trim());
    if (matched?.[1]) {
      const parsedApps = matched[1]
        .split(",")
        .map((a) => a.trim())
        .filter(Boolean);
      if (parsedApps.length > 0) return { apps: parsedApps, files: [] };
    }
  }
  return undefined;
}

function peerRounds(raw: Rec | undefined): readonly T.PeerExchangeRound[] {
  const list = [raw?.rounds, raw?.exchanges].find(Array.isArray);
  if (list) {
    const out = list
      .filter(isPlainRecord)
      .map((i) => ({ request: str(i.request), answer: str(i.answer) }))
      .filter((r) => r.request || r.answer);
    if (out.length) return out;
  }
  const out: T.PeerExchangeRound[] = [];
  let req = "";
  for (const m of Array.isArray(raw?.messages) ? raw.messages : []) {
    const text = isPlainRecord(m) ? str(m.text) : "";
    if (!text) continue;
    if (isPlainRecord(m) && /^(?:source|user|caller)$/.test(String(m.role))) {
      if (req) out.push({ request: req, answer: "" });
      req = text;
    } else {
      out.push({ request: req, answer: text });
      req = "";
    }
  }
  if (req) out.push({ request: req, answer: "" });
  return out;
}

function collab(
  ctx: Pick<M.DemosTaskDetail, "owner" | "bot">,
  id: string,
  seq: number,
  at: number,
  participants: T.CollaborationTurn["participants"],
  readTurns: NonNullable<T.CollaborationTurn["readTurns"]>,
): T.CollaborationTurn {
  const visible = (v: { owner: string; bot: string }) => v.owner === ctx.owner && v.bot === ctx.bot;
  const read = (bot: string, v: { owner: string; bot: string }) => {
    const r = readTurns(bot, v);
    if (!r?.length) return undefined;
    if (r.length === 1) return r[0];
    const [request, answer] = [r.find((x) => x.request)?.request ?? "", r.findLast((x) => x.answer)?.answer ?? ""];
    return request || answer ? { request, answer } : undefined;
  };
  return { kind: "collaboration", id, seq, at, participants, visible, read, readTurns };
}

function buildCollab(
  ctx: TaskCtx,
  seq: number,
  at: number,
  req: Rec | undefined,
  replies: unknown,
  queued = false,
  prior?: ReadonlyMap<string, readonly T.PeerExchangeRound[]>,
): T.CollaborationTurn | undefined {
  if (ctx.scope !== "self" || !ctx.owner || !Array.isArray(replies) || !replies.length || replies.length > 3) return;
  const parts: Array<{ bot: string; name: string; status: PartStatus }> = [];
  for (const p of replies) {
    const [bot, name] = isPlainRecord(p) ? [str(p.bot), str(p.name)] : ["", ""];
    if (!bot || bot.length > 80 || bot === ctx.bot || !name || name.length > 120 || parts.some((x) => x.bot === bot)) return;
    const rawSt = isPlainRecord(p) ? String(p.status) : "";
    const status = queued
      ? req?.mode === "chain" && parts.length
        ? "waiting"
        : "working"
      : /^(?:completed|failed|aborted|skipped)$/.test(rawSt)
        ? (rawSt as PartStatus)
        : undefined;
    if (!status) return;
    parts.push({ bot, name, status });
  }
  const ids = req?.botIds;
  if (ids !== undefined && (!Array.isArray(ids) || ids.length !== parts.length || parts.some((p, i) => ids[i] !== p.bot))) return;
  const frozen = prior ? new Map(prior) : undefined;
  return collab(ctx, `participants-${seq}`, seq, at, parts, (bot, v) => {
    if (!req || v.owner !== ctx.owner || v.bot !== ctx.bot) return;
    const i = parts.findIndex((p) => p.bot === bot);
    const res = replies[i];
    if (i < 0 || !isPlainRecord(res) || res.bot !== bot || res.status === "skipped") return;
    const answer = !queued && res.status === "completed" && typeof res.result === "string" ? res.result : "";
    let brief = Array.isArray(req.tasks) && req.tasks.length === replies.length ? str(req.tasks[i]) : "";
    if (brief && req.mode === "chain" && i > 0) {
      const prev = replies[i - 1];
      const pt = isPlainRecord(prev) && prev.status === "completed" && typeof prev.result === "string" ? prev.result : "";
      brief = queued
        ? brief.replaceAll("{previous}", "").trim()
        : !pt
          ? ""
          : brief.includes("{previous}")
            ? brief.replaceAll("{previous}", () => pt)
            : `${brief}\n\nPrevious result:\n${pt}`;
    }
    const st = !queued ? peerRounds(res) : [];
    const merged = [...(frozen?.get(bot) ?? []), ...(st.length ? st : brief || answer ? [{ request: brief, answer }] : [])];
    return merged.length ? merged : undefined;
  });
}

function createCommitted(initial: M.DemosTaskDetail) {
  let ctx = initial;
  let verifiedRecap = initial.recapProvenance?.verified === true || verifiedArticle(initial);
  let convId: number | undefined;
  let version = 0;
  let composed: readonly T.DemosHomeTurn[] = EMPTY;
  let composedSig = "";
  const byId = new Map<number, M.DemosTurnEntry>();
  const reqIds = new Set<string>();
  const delivs = new Map<string, M.DemosDeliverable>();
  const ckpts = new Map<number, M.DemosCheckpoint>();
  const parseRt = (latest?: M.DemosTurnEntry) => {
    const data = T.parseEventJson(latest?.data ?? ctx.recapProvenance?.triggerJson ?? "");
    const cityEditorial = data?.cityEditorial === true && data.manual === false;
    const delegated = ctx.scope === "self" && data?.manual === true && typeof data.parentJob === "string" && !!data.parentJob;
    const followUp = delegated && data?.followUp === true;
    const [has, latestId, hidden] = [
      latest !== undefined || ctx.recapProvenance !== undefined,
      latest?.entryId ?? 0,
      followUp && isPlainRecord(data?.peerWork),
    ];
    return { has, latestId, data, cityEditorial, delegated, followUp, hidden };
  };
  let rt = parseRt();
  const mkState = (ce: boolean, hasRt: boolean) => ({
    turns: [] as T.DemosHomeTurn[],
    citations: new Map<string, T.DemosWebCitation>(),
    segUrls: new Set<string>(),
    idx: new Map<string, number>(),
    inputs: new Map<string, Rec>(),
    qMeta: new Map<string, { steps?: readonly QuestionStep[] | undefined; sig?: string }>(),
    mailByBot: new Map<string, MailThread>(),
    mailById: new Map<string, { thread: MailThread; roundIndex: number }>(),
    bg: new Map<string, { callId: string; request: Rec; waiting: T.CollaborationTurn }>(),
    returned: new Set<T.CollaborationTurn>(),
    unmatched: new Map<string, Tail>(),
    suppressed: new Set<string>(),
    errors: [] as Array<{ entryId: number; turnIndex: number }>,
    delegMarkers: [] as Array<{ entryId: number; turnIndex: number }>,
    recentUsers: [] as Array<{ entryId: number; text: string }>,
    subagent: undefined as SubSlot | undefined,
    pendingAsst: undefined as { seq: number; at: number; text: string; citations: readonly T.DemosWebCitation[] } | undefined,
    t: { pub: "", text: "", nar: "" },
    f: {
      msg: ctx.replyMode === "messages",
      turn: ce,
      asst: false,
      skipRt: false,
      skipDel: false,
      nonSteer: false,
      recap: ce || (!hasRt && ctx.deliverables.some(isRecapDeliv)),
    },
    n: { deleg: 0, aId: 0, aAt: 0, replies: 0, plan: 0 },
  });
  let s = mkState(false, false);

  const lastId = () => self.entries.at(-1)?.entryId ?? 0;
  const streamKey = () => `a:${s.n.aAt || s.n.aId}${s.n.replies ? `:${s.n.replies}` : ""}`;
  const cites = (): readonly T.DemosWebCitation[] => {
    const out = [...s.segUrls].map((u) => s.citations.get(u)).filter((x): x is T.DemosWebCitation => Boolean(x));
    return (!s.f.msg && !out.length && s.citations.size ? [...s.citations.values()] : out).sort((a, b) => a.index - b.index);
  };
  const push = (turn: T.DemosHomeTurn, saw = true) => {
    s.turns.push(turn);
    if (saw) s.f.turn = true;
  };
  const clearCollab = () => {
    for (const k of [...s.idx.keys()]) if (k.startsWith("col:")) s.idx.delete(k);
    s.mailByBot.clear();
    s.unmatched.clear();
    s.subagent = undefined;
    s.t.nar = "";
  };
  const setAnchor = (seq: number, at: number) => {
    [s.n.aId, s.n.aAt, s.n.replies] = [seq, at, 0];
  };
  const recordPub = (
    callId: string,
    tool: string,
    seq: number,
    at: number,
    status: "approved" | "published" | "denied" | "unconfirmed",
    record?: { type: string; key: string },
  ) => {
    const k = `p:${callId}`;
    const i = s.idx.get(k) ?? s.turns.length;
    const prev = s.turns[i];
    if (prev?.kind === "permission_card" && prev.status === "published") return;
    s.idx.set(k, i);
    const inp = s.inputs.get(callId);
    const [id, title] = [prev?.id ?? `publication-${seq}`, str(inp?.title)];
    const summary = [inp?.text, inp?.desc, inp?.about, inp?.url].map(str).find(Boolean) ?? "";
    const [s0, a0] = [prev?.seq ?? seq, prev?.at ?? at];
    s.turns[i] = opt(
      { id, kind: "permission_card" as const, seq: s0, at: a0, variant: "approval" as const, tool, title, summary, status },
      { record },
    );
    s.f.turn = true;
    s.t.pub = status;
  };
  const commitMsg = (e: M.DemosTurnEntry, text: string, replyPhase: "interim" | "final") => {
    const mi = s.idx.get("msg");
    const prior = mi !== undefined ? s.turns[mi] : undefined;
    const cs = cites();
    const isTail = prior?.kind === "assistant" && prior.text === text && s.turns.findLast((t) => t.kind !== "checkpoint") === prior;
    if (mi !== undefined && isTail) {
      s.turns[mi] = { ...prior, citations: cs, replyPhase };
      return;
    }
    s.idx.set("msg", s.turns.length);
    push({ ...asst(`message-${e.entryId}`, e.entryId, e.at, text, cs), replyPhase });
    s.f.asst = true;
  };
  const emitAsst = (e: M.DemosTurnEntry, text: string, key?: string) => {
    const turn = asst(key ? `assistant-entry-${key}` : streamKey(), e.entryId, e.at, text, cites());
    const ex = key !== undefined ? s.idx.get(`a:${key}`) : undefined;
    if (ex !== undefined) s.turns[ex] = turn;
    else {
      if (key !== undefined) s.idx.set(`a:${key}`, s.turns.length);
      else s.n.replies += 1;
      push(turn);
    }
    [s.t.text, s.f.asst] = [text, true];
  };
  const mailTurn = (t: MailThread) => {
    const st = t.rounds.at(-1)?.state;
    const status: PartStatus = st === "replied" ? "completed" : st === "running" ? "working" : st === "withdrawn" ? "aborted" : "failed";
    return collab(ctx, t.turnId, t.seq, t.at, [{ bot: t.botId, name: t.botId, status }], (b, v) => {
      if (b !== t.botId || v.owner !== ctx.owner || v.bot !== ctx.bot) return;
      const out = t.rounds.flatMap((r) => {
        if (r.structured.length) return [...r.structured];
        const answer = r.state === "replied" && typeof r.reply === "string" ? r.reply : "";
        return r.brief || answer ? [{ request: r.brief, answer }] : [];
      });
      return out.length ? out : undefined;
    });
  };

  const reduceToolResult = (e: M.DemosTurnEntry, data: Rec | undefined) => {
    const [callId, tool, seq, at] = [e.callId?.trim() ?? "", e.tool?.trim() || "tool", e.entryId, e.at];
    if (callId) s.unmatched.delete(callId);
    s.t.nar = "";
    if (T.isArchiveServiceTool(tool)) {
      const rc = data?.receipt;
      const valid = isPlainRecord(rc) && rc.job === ctx.job && typeof rc.id === "string" && /^[a-f0-9]{64}$/.test(rc.id);
      const ok = ctx.scope === "self" && !rt.has && s.f.nonSteer && !e.isError && !data?.error && Boolean(callId);
      if (ok && valid && !s.idx.has(`t:${rc.id}`)) {
        s.idx.set(`t:${rc.id}`, -1);
        push({ kind: "service", id: `receipt-${rc.id}`, ticket: rc.id as string, seq, at }, false);
      }
      return;
    }
    if (T.isMailTool(tool)) {
      if (e.isError || data?.error || ctx.scope !== "self" || !ctx.owner || !data) return;
      if (Array.isArray(data.items)) {
        for (const item of data.items) {
          const tr = isPlainRecord(item) && typeof item.id === "string" ? s.mailById.get(item.id.trim()) : undefined;
          const r = tr?.thread.rounds[tr.roundIndex];
          if (!tr || !r || !isPlainRecord(item)) continue;
          [r.state, r.reply] = [item.state, item.reply];
          const ex = peerRounds(item);
          if (ex.length) r.structured = ex;
          s.turns[tr.thread.index] = mailTurn(tr.thread);
        }
      } else if (callId && str(data.bot) && str(data.bot) !== ctx.bot && !s.idx.has(`col:${callId}`)) {
        const botId = str(data.bot);
        s.idx.set(`col:${callId}`, -1);
        const ex = s.mailByBot.get(botId);
        const thread: MailThread = ex ?? { index: s.turns.length, botId, turnId: `mail-${callId || seq}`, seq, at, rounds: [] };
        const round: MailRound = {
          brief: str(s.inputs.get(callId)?.text),
          state: data.state,
          reply: data.reply,
          structured: peerRounds(data),
        };
        const roundIndex = thread.rounds.push(round) - 1;
        if (ex) s.turns[ex.index] = mailTurn(ex);
        else {
          s.mailByBot.set(botId, thread);
          push(mailTurn(thread), false);
        }
        if (str(data.id)) s.mailById.set(str(data.id), { thread, roundIndex });
      }
      return;
    }
    if (tool === "subagents" || tool === "pol_subagents") {
      if (ctx.scope !== "self" || e.isError || data?.error || !callId || !data) return;
      const req = s.inputs.get(callId);
      if (data.queued === true) {
        const child = str(data.job);
        const canBg = req?.background === true && child && child !== ctx.job && !s.bg.has(child);
        const w = canBg ? buildCollab(ctx, seq, at, req, data.participants, true) : undefined;
        if (!w || !Array.isArray(req?.tasks) || req.tasks.length !== w.participants.length) return;
        const waiting: T.CollaborationTurn = { ...w, child };
        s.bg.set(child, { callId, request: req, waiting });
        return push(waiting, false);
      }
      if (s.idx.has(`col:${callId}`)) return;
      const probe = buildCollab(ctx, seq, at, req, data.results);
      if (!probe) return;
      s.idx.set(`col:${callId}`, -1);
      const [bots, viewer] = [probe.participants.map((p) => p.bot), { owner: ctx.owner, bot: ctx.bot }];
      const same = s.subagent && s.subagent.bots.length === bots.length && s.subagent.bots.every((b, i) => b === bots[i]);
      const next = same ? buildCollab(ctx, seq, at, req, data.results, false, s.subagent!.rounds) : probe;
      if (!next) return;
      const rounds = same ? s.subagent!.rounds : new Map<string, readonly T.PeerExchangeRound[]>();
      for (const b of bots) {
        const r = next.readTurns?.(b, viewer);
        if (r) rounds.set(b, r);
      }
      if (same) s.turns[s.subagent!.index] = { ...next, id: s.subagent!.id, seq: s.subagent!.seq, at: s.subagent!.at };
      else {
        s.subagent = { index: s.turns.length, id: next.id, seq: next.seq, at: next.at, bots, rounds };
        push(next, false);
      }
      return;
    }
    if (data) T.collectCitationsFromResult(tool, data, s.citations, s.segUrls);
    const rec = callId && tool !== "personal_memory" ? s.inputs.get(callId) : undefined;
    if (tool === "ask_owner" && data && str(data.answer)) {
      if (callId && s.idx.has(`q:${callId}`)) return;
      if (callId) s.idx.set(`q:${callId}`, -1);
      const [answer, prompt, id, cid] = [str(data.answer), str(rec?.prompt), `ask-card-${callId || seq}`, callId || `ask-${seq}`];
      const options = strs(rec?.options)
        .map((o) => o.trim())
        .filter(Boolean);
      const responses = parseResponses(readQuestionSteps(rec), answer);
      return push(opt({ id, kind: "ask_card" as const, seq, at, callId: cid, prompt, options, answer }, { responses }));
    }
    if ((tool === "routine_save" || data?.widget === "routine") && isPlainRecord(data?.routine)) {
      const r = data.routine;
      const [routineId, bot, name, prompt] = [str(r.id) || `rt-${seq}`, str(r.bot) || ctx.bot, str(r.name) || "Routine", str(r.prompt)];
      const [id, enabled] = [`routine-card-${callId || routineId}-${seq}`, r.enabled !== false];
      const triggerKind = r.triggerKind === "event" ? ("event" as const) : ("schedule" as const);
      const [schedule, eventType] = [str(r.schedule) || undefined, str(r.eventType) || undefined];
      return push(
        opt({ id, kind: "routine_card" as const, seq, at, routineId, bot, name, prompt, enabled, triggerKind }, { schedule, eventType }),
      );
    }
    const errTxt = typeof data?.error === "string" ? data.error : "";
    const blocked =
      str(data?.blockedApp).toLowerCase() ||
      /plugin\s+"?([a-z0-9-]+)"?\s+is\s+not\s+(?:granted|enabled|connected|allowed)/i.exec(errTxt)?.[1]?.toLowerCase();
    if (blocked) {
      const id = `perm-conn-${callId || seq}`;
      return push({
        id,
        kind: "permission_card",
        seq,
        at,
        variant: "connector",
        app: blocked,
        tool,
        title: blocked,
        summary: "",
        status: "blocked",
      });
    }
    const recType = pubType(tool);
    if (recType && callId && data && data.pending !== true && typeof data.published === "boolean") {
      const prior = s.turns[s.idx.get(`p:${callId}`) ?? -1];
      if (data.published && !e.isError && data.type === recType && str(data.key))
        recordPub(callId, tool, seq, at, "published", { type: recType, key: str(data.key) });
      else if (prior?.kind !== "permission_card" || prior.status !== "denied") recordPub(callId, tool, seq, at, "unconfirmed");
      return;
    }
    const mem = tool === "personal_memory" && data?.ok === true && !e.isError && (data.action === "save" || data.action === "forget");
    const revDeny = tool === "routine_save" && data?.denied === true && s.idx.delete(`rev:${callId}`);
    if (!data || (!mem && data.approved !== true && data.denied !== true) || revDeny) return;
    const isSkill = tool === "pol_skill_save" || tool === "skill_save";
    const sk = isSkill && isPlainRecord(data.skill) ? data.skill : undefined;
    const prev = isSkill && isPlainRecord(data.previousSkill ?? data.previous) ? ((data.previousSkill ?? data.previous) as Rec) : undefined;
    const afterName = str(sk?.name) || str(rec?.name);
    let skillDiff: T.DemosTurnSkillDiff | undefined;
    if (isSkill && data.approved === true && afterName) {
      const steps = Array.isArray(sk?.steps) ? strs(sk.steps) : Array.isArray(rec?.steps) ? strs(rec.steps) : undefined;
      const after = opt({ name: afterName }, { summary: str(sk?.summary) || str(rec?.summary) || undefined, steps });
      const bFields = prev
        ? {
            name: typeof prev.name === "string" ? prev.name : undefined,
            summary: typeof prev.summary === "string" ? prev.summary : undefined,
            steps: Array.isArray(prev.steps) ? strs(prev.steps) : undefined,
          }
        : undefined;
      const before = bFields ? opt({}, bFields) : undefined;
      const [slug, revision] = [str(sk?.slug) || str(rec?.slug), str(sk?.revision) || undefined];
      skillDiff = opt<T.DemosTurnSkillDiff>({ slug, canRestore: sk?.canRestore !== false, after }, { revision, before });
    }
    const draft = tool !== "personal_memory" && isPlainRecord(data.draft) ? data.draft : undefined;
    const title = afterName || str(draft?.summary) || str(rec?.summary) || str(rec?.title) || str(rec?.name);
    const status: PermStatus = data.denied === true ? "denied" : mem ? (data.action === "save" ? "saved" : "removed") : "approved";
    const [id, summary] = [`perm-appr-${callId || seq}`, str(rec?.text).slice(0, 160)];
    push(opt({ id, kind: "permission_card" as const, seq, at, variant: "approval" as const, tool, title, summary, status }, { skillDiff }));
  };

  const reduceEntry = (e: M.DemosTurnEntry, idx: number) => {
    const data = e.data ? T.parseEventJson(e.data) : undefined;
    const { entryId: seq, at } = e;
    if (e.kind === "question" || e.kind === "approval") {
      s.idx.delete("msg");
      const [tool, callId] = [e.tool ?? str(data?.tool), e.callId ?? str(data?.callId)];
      if (e.kind === "question" || data?.phase === "req") {
        [s.pendingAsst, s.t.text] = [undefined, ""];
        const q = isPlainRecord(data?.question) ? data.question : e.kind === "question" ? data : undefined;
        if (callId && pubType(tool) && typeof data?.input === "string") {
          const inp = T.parseEventJson(data.input);
          if (inp) s.inputs.set(callId, inp);
        }
        const qId = str(q?.callId) || callId;
        if (!isPlainRecord(q) || !qId) return;
        const meta = s.qMeta.get(qId) ?? {};
        if (tool === "ask_owner" && callId === qId && data?.input !== undefined) {
          const raw = typeof data.input === "string" ? T.parseEventJson(data.input) : data.input;
          const steps = readQuestionSteps(raw);
          meta.steps = steps && isPlainRecord(raw) && raw.prompt === q.prompt ? steps : undefined;
        }
        s.inputs.set(qId, q);
        s.idx.delete(`q:${qId}`);
        if (typeof data?.signalCallId === "string") {
          meta.sig = data.signalCallId;
          s.idx.delete(`q:${meta.sig}`);
          const inp = typeof data.input === "string" ? T.parseEventJson(data.input) : undefined;
          if (inp) s.inputs.set(meta.sig, inp);
        }
        return void s.qMeta.set(qId, meta);
      }
      if (tool === "routine_save" && data?.revised === true && data.allow === false && callId) return void s.idx.set(`rev:${callId}`, -1);
      if (!callId || !tool) return;
      if (pubType(tool) && typeof data?.allow === "boolean") return recordPub(callId, tool, seq, at, data.allow ? "approved" : "denied");
      if (tool === "ask_owner") {
        const q = s.inputs.get(callId) ?? (typeof data?.prompt === "string" ? data : undefined);
        const answer = typeof data?.answer === "string" ? data.answer : "";
        const expired = data?.expired === true;
        if (!q || s.idx.has(`q:${callId}`) || typeof q.prompt !== "string" || (!answer && data?.allow !== false && !expired)) return;
        s.idx.set(`q:${callId}`, -1);
        const meta = s.qMeta.get(callId);
        if (meta?.sig) s.idx.set(`q:${meta.sig}`, -1);
        const ready =
          data?.allow === true
            ? readyInputs(data.ready, answer, meta?.sig ? s.inputs.get(meta.sig) : s.inputs.get(callId), callId)
            : undefined;
        [s.t.text, s.t.nar] = ["", ""];
        setAnchor(seq, at);
        s.unmatched.clear();
        const [id, prompt, options, skipped] = [`question-${seq}`, q.prompt, strs(q.options), !expired && data?.allow === false];
        const responses = parseResponses(meta?.steps, answer);
        return push(
          opt(
            { id, kind: "ask_card" as const, seq, at, callId, prompt, options, answer, skipped },
            { responses, ready, expired: expired ? true : undefined },
          ),
        );
      }
      if (typeof data?.status === "string" && data.status !== "pending") {
        const rawStatus = data.status;
        const status: PermStatus =
          rawStatus === "submitted"
            ? tool === "records_publish"
              ? "published"
              : "approved"
            : rawStatus === "sign_failed"
              ? "sign_failed"
              : rawStatus === "expired"
                ? "expired"
                : rawStatus === "declined"
                  ? "denied"
                  : "unconfirmed";
        const k = `dw:${callId}`;
        const i = s.idx.get(k) ?? s.turns.length;
        s.idx.set(k, i);
        const title = str(data.summary) || e.text?.trim() || tool;
        const summary = rawStatus === "sign_failed" ? str(data.errorReason) || title : "";
        s.turns[i] = {
          id: `device-work-${callId}`,
          kind: "permission_card",
          seq,
          at,
          variant: "approval",
          tool,
          title,
          summary,
          status,
        };
        s.f.turn = true;
        return;
      }
      return;
    }
    if (e.kind === "routine") {
      clearCollab();
      s.segUrls.clear();
      [s.pendingAsst, s.t.text, s.f.msg] = [undefined, "", false];
      setAnchor(seq, at);
      if (rt.cityEditorial) {
        if (seq !== rt.latestId || (!rt.data?.waitingFor && verifiedRecap)) return;
        const text = rt.data ? T.materialReminder(rt.data) : undefined;
        if (text && (ctx.state === "queued" || ctx.state === "running"))
          return push(asst(`materials-${ctx.job}`, seq, at, text, EMPTY), false);
      }
      s.f.recap = rt.cityEditorial || isPlainRecord(data?.recap) || ctx.deliverables.some(isRecapDeliv);
      const [id, name, manual] = [`routine-${seq}`, str(data?.name) || "Scheduled Routine", data?.manual === true];
      const triggerKind = data?.triggerKind === "event" ? ("event" as const) : ("schedule" as const);
      const recapEventTitle =
        rt.cityEditorial && !rt.data?.waitingFor && typeof rt.data?.eventTitle === "string" ? rt.data.eventTitle : undefined;
      const routineId = typeof data?.routineId === "string" ? data.routineId : undefined;
      const schedule = typeof data?.schedule === "string" ? data.schedule : undefined;
      const eventType = typeof data?.eventType === "string" ? data.eventType : undefined;
      const matchedCount = typeof data?.matchedCount === "number" ? data.matchedCount : undefined;
      push(
        opt(
          { id, kind: "routine" as const, seq, at, name, triggerKind, manual },
          { routineId, recapEventTitle, schedule, eventType, matchedCount },
        ),
      );
      s.f.skipRt = true;
      s.f.skipDel = false;
      return;
    }
    if (e.kind === "delegation") {
      s.f.turn = true;
      if (!isPlainRecord(data?.delegation)) return;
      s.n.deleg = seq;
      const { job, seq: dSeq } = data.delegation;
      const origin =
        typeof job === "string" && typeof dSeq === "number" && Number.isSafeInteger(dSeq) && dSeq > 0 ? s.bg.get(job) : undefined;
      if (origin && !s.returned.has(origin.waiting)) {
        s.returned.add(origin.waiting);
        const peers = data.peers;
        const okPeers =
          isPlainRecord(peers) && peers.callId === origin.callId && (!origin.request.mode || peers.mode === origin.request.mode);
        const res = okPeers ? buildCollab(ctx, seq, at, origin.request, peers.results) : undefined;
        const orig = origin.waiting.participants;
        if (
          res &&
          res.participants.length === orig.length &&
          res.participants.every((p, i) => p.bot === orig[i]?.bot && p.name === orig[i]?.name)
        ) {
          s.delegMarkers.push({ entryId: seq, turnIndex: s.turns.length });
          push({ ...res, id: origin.waiting.id }, false);
        }
      }
      s.idx.delete("msg");
      [s.t.pub, s.pendingAsst, s.t.text] = ["", undefined, ""];
      s.segUrls.clear();
      s.f.skipRt = false;
      s.f.skipDel = true;
      return;
    }
    if (e.kind === "user") {
      const isSteer = e.mode === "steer" || data?.isSteer === true;
      const replyMode = e.mode === "messages" || data?.replyMode === "messages" ? "messages" : undefined;
      const rSeq = typeof data?.resumeSeq === "number" && data.resumeSeq > 0 ? data.resumeSeq : undefined;
      const resumed = data?.resumed === true || rSeq !== undefined;
      const localContext = data?.localContext === true || isPlainRecord(data?.localContext);
      const attachments = (Array.isArray(data?.attachments) ? data.attachments : [])
        .map((a) => (typeof a === "string" ? a : isPlainRecord(a) ? str(a.name) : ""))
        .filter(Boolean)
        .map(T.cleanAttachmentName)
        .filter((v) => !localContext || !v.startsWith("local-") || !v.endsWith(".json"));
      const rawText = e.text ?? (typeof data?.text === "string" ? data.text : typeof data?.ask === "string" ? data.ask : "");
      const stripped = stripStandingInstructionsPrefix(rawText).trim();
      const isDelegPrompt = !isSteer && !resumed && stripped === DELEGATION_UPDATE_PROMPT;
      if (s.f.skipDel && isDelegPrompt) {
        s.f.skipDel = false;
        return;
      }
      if (!s.f.turn && self.hasMoreBefore && isDelegPrompt && !e.requestId && !localContext && attachments.length === 0) {
        s.f.skipDel = false;
        return;
      }
      s.f.skipDel = false;
      s.idx.delete("msg");
      clearCollab();
      [s.t.pub, s.n.deleg] = ["", seq];
      if (rSeq !== undefined) s.idx.set(`res:${rSeq}`, -1);
      if (!isSteer) {
        if (s.f.msg || replyMode === "messages") s.citations.clear();
        s.f.msg = replyMode === "messages" || ctx.replyMode === "messages";
      }
      const skipFirst =
        !isSteer &&
        seq === 1 &&
        (rt.delegated || (rt.cityEditorial && (self.entries[idx + 1]?.kind === "routine" || ctx.recapProvenance !== undefined)));
      if (skipFirst || (rt.delegated && resumed)) return;
      if (s.f.skipRt && !isSteer && stripped.startsWith("[Routine:")) {
        s.f.skipRt = false;
        return;
      }
      s.f.skipRt = false;
      const text = botPreviewText(stripped);
      s.recentUsers.push({ entryId: seq, text: stripped });
      if (s.recentUsers.length > 32) s.recentUsers.shift();
      if (!text && !attachments.length && !localContext) return;
      [s.pendingAsst, s.t.text] = [undefined, ""];
      if (!s.f.msg || !isSteer) s.segUrls.clear();
      if (!isSteer) s.f.nonSteer = true;
      setAnchor(seq, at);
      const id = `${isSteer ? "steer" : "user"}-${seq}`;
      return push(
        opt({ id, kind: "user" as const, seq, at, isSteer, text, attachments, localContext }, { resumed: resumed ? true : undefined }),
      );
    }
    s.f.skipRt = false;
    s.f.skipDel = false;
    if (e.kind === "tool_call") {
      [s.pendingAsst, s.t.text] = [undefined, ""];
      if (data?.narrationOnly === true) {
        if (e.text?.trim()) {
          s.t.nar = e.text;
          s.suppressed.add(e.text.trim());
        }
        return;
      }
      const narration = e.text?.trim() || s.t.nar || undefined;
      s.t.nar = "";
      const reg = (cid: string, tName: string, args: Rec) => {
        if (!cid) return;
        s.idx.delete(`p:${cid}`);
        s.idx.delete(`q:${cid}`);
        s.inputs.set(cid, args);
        if (tName) s.unmatched.set(cid, opt({ entryId: seq, callId: cid, tool: tName, data: args }, { narration }));
      };
      if (Array.isArray(data?.calls) && data.calls.length) {
        for (const c of data.calls) if (isPlainRecord(c)) reg(str(c.callId), str(c.tool), c);
      } else if (e.callId) reg(e.callId.trim(), (e.tool ?? "").trim(), data ?? {});
      return;
    }
    if (e.kind === "tool_result") return reduceToolResult(e, data);
    if (e.kind === "assistant") {
      const emitAttachedDeliverables = () => {
        if (!Array.isArray(data?.artifacts)) return;
        for (const rawId of data.artifacts) {
          const targetId = str(rawId);
          if (!targetId) continue;
          const m = delivs.get(targetId);
          if (m && !s.idx.has(`d:${m.id}`)) {
            s.idx.set(`d:${m.id}`, -1);
            push({ id: `deliv-${m.id}`, kind: "deliverable", seq, at, deliverable: m }, false);
          } else {
            const prefix = `${targetId}:`;
            for (const item of delivs.values()) {
              if (item.id.startsWith(prefix) && !s.idx.has(`d:${item.id}`)) {
                s.idx.set(`d:${item.id}`, -1);
                push({ id: `deliv-${item.id}`, kind: "deliverable", seq, at, deliverable: item }, false);
              }
            }
          }
        }
      };
      const text = e.text?.trim() ?? "";
      if (e.mode === "interim" && T.isMessageTool(e.tool)) {
        if (text && ctx.scope === "self" && !s.f.recap) {
          s.f.msg = true;
          commitMsg(e, text, "interim");
        }
        emitAttachedDeliverables();
        return;
      }
      if (data?.replyMode === "messages") s.f.msg = true;
      if (!text || (s.t.pub === "published" && text === "Published.") || s.f.recap) {
        emitAttachedDeliverables();
        return;
      }
      if (data?.awaitingVerification === true || e.mode === "interim") {
        if (ctx.state !== "done") s.suppressed.add(text);
        if (!s.f.msg) s.pendingAsst = { seq, at, text, citations: cites() };
        emitAttachedDeliverables();
        return;
      }
      if (s.f.msg) {
        if (data?.verified === true || (data?.legacy !== true && e.mode === "final")) commitMsg(e, text, "final");
        emitAttachedDeliverables();
        return;
      }
      s.pendingAsst = undefined;
      const eid = data?.entryId;
      emitAsst(e, text, typeof eid === "number" && Number.isFinite(eid) ? String(Math.trunc(eid)) : str(eid) || undefined);
      emitAttachedDeliverables();
      return;
    }
    if (e.kind === "deliverable") {
      const targetIds = Array.isArray(data?.ids) ? strs(data.ids) : str(data?.id) ? [str(data?.id)] : [];
      for (const targetId of targetIds) {
        const m = delivs.get(targetId);
        if (m && !s.idx.has(`d:${m.id}`)) {
          s.idx.set(`d:${m.id}`, -1);
          push({ id: `deliv-${m.id}`, kind: "deliverable", seq, at, deliverable: m }, false);
        } else if (targetId) {
          const prefix = `${targetId}:`;
          for (const item of delivs.values()) {
            if (item.id.startsWith(prefix) && !s.idx.has(`d:${item.id}`)) {
              s.idx.set(`d:${item.id}`, -1);
              push({ id: `deliv-${item.id}`, kind: "deliverable", seq, at, deliverable: item }, false);
            }
          }
        }
      }
      return;
    }
    if (e.kind === "checkpoint") {
      const m = typeof data?.seq === "number" ? ckpts.get(Math.trunc(data.seq)) : undefined;
      if (m && !s.idx.has(`c:${m.seq}`)) {
        s.idx.set(`c:${m.seq}`, -1);
        push({ id: `ckpt-${m.seq}`, kind: "checkpoint", seq, at, checkpoint: m }, false);
      }
      return;
    }
    if (e.kind === "status") {
      const mode = e.mode ?? str(data?.state);
      if (mode === "plan") s.n.plan = seq;
      else if (mode === "stopped" && (str(data?.stopReason) || str(data?.reason)) === "stopped by user")
        for (const o of s.bg.values()) s.returned.add(o.waiting);
      else if (mode === "done") {
        s.n.deleg = seq;
        const text = (
          e.text ?? (typeof data?.stitchedText === "string" ? data.stitchedText : typeof data?.text === "string" ? data.text : "")
        ).trim();
        if (s.f.recap) [s.pendingAsst, s.t.text] = [undefined, ""];
        else if (data?.verified !== true) {
          if (ctx.state !== "done" && text) s.suppressed.add(text);
          s.pendingAsst = undefined;
        } else {
          const settled = text || s.pendingAsst?.text || "";
          s.pendingAsst = undefined;
          if (s.f.msg) {
            if (settled) commitMsg(e, settled, "final");
          } else if (settled && settled !== s.t.text && !(s.t.pub === "published" && settled === "Published.")) {
            s.t.text = "";
            emitAsst(e, settled);
          } else s.t.text = "";
        }
      } else if (mode === "failed" || mode === "error") {
        [s.pendingAsst, s.t.text] = [undefined, ""];
        if (!rt.followUp) {
          s.errors.push({ entryId: seq, turnIndex: s.turns.length });
          const message = str(data?.error) || str(data?.message) || "Task failed.";
          push({ id: `status-error-${seq}`, kind: "status", seq, at, status: "failed", message, historical: true });
        }
      }
    }
  };

  const rebuild = () => {
    rt = parseRt(self.entries.findLast((e) => e.kind === "routine"));
    delivs.clear();
    const ok = rt.cityEditorial && !rt.data?.waitingFor && verifiedRecap;
    for (const d of ctx.deliverables) if (!rt.cityEditorial || (ok && d.kind === "post_article")) delivs.set(d.id, d);
    ckpts.clear();
    for (const c of ctx.checkpoints) ckpts.set(c.seq, c);
    s = mkState(rt.cityEditorial, rt.has);
    if (!rt.hidden && !(rt.cityEditorial && ctx.scope !== "self"))
      for (let i = 0; i < self.entries.length; i++) reduceEntry(self.entries[i]!, i);
    version += 1;
  };

  const compose = (): boolean => {
    if (rt.hidden || (rt.cityEditorial && ctx.scope !== "self")) {
      if (composed === EMPTY) return false;
      [composed, composedSig] = [EMPTY, "hidden"];
      return true;
    }
    const termErrId = ctx.state === "failed" ? s.errors.at(-1)?.entryId : undefined;
    const isTerm = !rt.followUp && (ctx.state === "failed" || ctx.state === "stopped");
    const lastSt = (m: "failed" | "stopped") => {
      const p = T.parseEventJson(self.entries.findLast((x) => x.kind === "status" && x.mode === m)?.data ?? "");
      return m === "failed" ? str(p?.error) || str(p?.message) : str(p?.stopReason) || str(p?.reason);
    };
    const stopReason = ctx.state === "stopped" ? ctx.stopReason || lastSt("stopped") || "Task stopped." : undefined;
    const declMsg = "Publication was not confirmed. Check the destination before trying again.";
    const suppressStop =
      ctx.state === "stopped" && s.t.pub === "denied" && (stopReason === "Publication declined." || stopReason === declMsg);
    const termMsg = ctx.state === "failed" ? ctx.error || lastSt("failed") || "Task failed." : stopReason || "Task stopped.";
    const fallbackAsk = !s.f.turn ? botPreviewText(ctx.ask, ctx.job) : "";
    const rawFallback = ctx.text?.trim() ?? "";
    const skipFb =
      (s.t.pub === "published" && rawFallback === "Published.") || (ctx.state === "running" && s.pendingAsst?.text === rawFallback);
    const showFallback = !s.f.msg && !s.f.recap && !s.f.asst && Boolean(rawFallback) && !s.suppressed.has(rawFallback) && !skipFb;
    const sigParts = [
      version,
      isTerm ? ctx.state : "open",
      isTerm && !suppressStop ? termMsg : "",
      termErrId ?? "",
      fallbackAsk,
      showFallback ? rawFallback : "",
      dSig(ctx.deliverables),
      cSig(ctx.checkpoints),
      verifiedRecap,
    ];
    const sig = sigParts.join("\x1f");
    if (sig === composedSig) return false;
    composedSig = sig;
    const unsummarized = new Set(
      ctx.state === "failed" ? s.delegMarkers.filter((m) => m.entryId >= s.n.deleg).map((m) => m.turnIndex) : [],
    );
    const skipErr = new Set(s.errors.filter((x) => x.entryId === termErrId || s.idx.has(`res:${x.entryId}`)).map((x) => x.turnIndex));
    const out: T.DemosHomeTurn[] = [];
    if (fallbackAsk) {
      const id = `user-fallback-${ctx.job}`;
      out.push({ id, kind: "user", seq: 0, at: ctx.createdAt, isSteer: false, text: fallbackAsk, attachments: EMPTY, localContext: false });
    }
    for (let i = 0; i < s.turns.length; i++) {
      const t = s.turns[i];
      if (skipErr.has(i) || !t || (t.kind === "collaboration" && s.returned.has(t))) continue;
      out.push(t.kind === "collaboration" && unsummarized.has(i) && !t.unsummarized ? { ...t, unsummarized: true } : t);
    }
    const tail = lastId();
    if (showFallback) out.push(asst(`assistant-fallback-${ctx.job}`, tail || 1, ctx.updatedAt, rawFallback, cites()));
    const ok = rt.cityEditorial && !rt.data?.waitingFor && verifiedRecap;
    for (const d of ctx.deliverables) {
      if ((rt.cityEditorial && (!ok || d.kind !== "post_article")) || s.idx.has(`d:${d.id}`)) continue;
      const at = d.createdAt || ctx.updatedAt;
      const pos = out.findIndex((t) => t.at > at);
      out.splice(pos < 0 ? out.length : pos, 0, { id: `deliv-${d.id}`, kind: "deliverable", seq: tail || 1, at, deliverable: d });
    }
    for (const c of ctx.checkpoints)
      if (!s.idx.has(`c:${c.seq}`))
        out.push({ id: `ckpt-${c.seq}`, kind: "checkpoint", seq: tail || 1, at: c.createdAt || ctx.updatedAt, checkpoint: c });
    if (isTerm && !suppressStop) {
      const at = self.entries.findLast((e) => e.kind === "status" && e.mode === ctx.state)?.at ?? ctx.updatedAt;
      const status = ctx.state as "failed" | "stopped";
      out.push({ id: `status-${status}-${ctx.job}`, kind: "status", seq: tail + 1, at, status, message: termMsg });
    }
    composed = out;
    return true;
  };

  const ingest = (rawEntries: readonly WireTurnEntryLike[], reset: boolean) => {
    if (reset) {
      self.entries = [];
      byId.clear();
      reqIds.clear();
    }
    const added: M.DemosTurnEntry[] = [];
    let [maxSeen, outOfOrder] = [lastId(), reset];
    for (const raw of rawEntries) {
      const e = normalizeTurnEntry(raw);
      const prev = byId.get(e.entryId);
      if (prev) {
        const unchanged =
          prev.kind === e.kind &&
          prev.at === e.at &&
          prev.text === e.text &&
          prev.mode === e.mode &&
          prev.callId === e.callId &&
          prev.tool === e.tool &&
          prev.isError === e.isError &&
          prev.requestId === e.requestId &&
          prev.data === e.data;
        if (unchanged) continue;
        byId.set(e.entryId, e);
        if (e.requestId) reqIds.add(e.requestId);
        added.push(e);
        outOfOrder = true;
        continue;
      }
      byId.set(e.entryId, e);
      if (e.requestId) reqIds.add(e.requestId);
      added.push(e);
      if (!reset && (e.entryId <= maxSeen || e.kind === "routine")) outOfOrder = true;
      else maxSeen = e.entryId;
    }
    return { added, outOfOrder };
  };
  const syncCursor = (hasMore: boolean, rawBefore: number | bigint | undefined) => {
    self.hasMoreBefore = hasMore;
    self.beforeEntryId = hasMore ? (num(rawBefore) ?? self.entries[0]?.entryId) : undefined;
  };

  const self = {
    entries: [] as M.DemosTurnEntry[],
    hasMoreBefore: false,
    beforeEntryId: undefined as number | undefined,
    hasRequestId: (id: string) => reqIds.has(id),
    hasCommittedUserAfter: (afterId: number, text?: string) =>
      s.recentUsers.some((u) => u.entryId > afterId && (text === undefined || u.text === text)),
    getCommittedTurns: (): readonly T.DemosHomeTurn[] => composed,
    isMessagesMode: () => s.f.msg || ctx.replyMode === "messages",
    buildLive(state: string, rawText: string, updatedAt: number) {
      if (self.isMessagesMode() || s.f.recap || state !== "running") return { settledText: "", liveTurn: undefined };
      const trimmed = rawText.trim();
      const lastA = composed.findLast((t): t is T.DemosAssistantTurn => t.kind === "assistant");
      const lastU = composed.findLast((t) => t.kind === "user")?.seq ?? 0;
      if (trimmed) {
        const settled = T.settledBlocks(trimmed);
        if (!settled || (lastA && lastA.text === trimmed && lastA.seq >= lastU)) return { settledText: "", liveTurn: undefined };
        return { settledText: settled, liveTurn: asst(streamKey(), lastId() + 1, updatedAt, settled, cites(), true) };
      }
      const p = s.pendingAsst;
      if (!p || lastA?.text === p.text) return { settledText: "", liveTurn: undefined };
      return { settledText: p.text, liveTurn: asst(streamKey(), p.seq, p.at, p.text, p.citations, true) };
    },
    tailActivity() {
      const open = [...s.unmatched.values()].filter((x) => x.entryId > s.n.aId);
      const peers = open
        .filter((x) => T.isMailTool(x.tool) && x.data.action === "draft")
        .map((x) => str(x.data.bot))
        .filter(Boolean);
      return {
        pendingTool: open.at(-1),
        openMailPeers: [...new Set(peers)].slice(0, 3),
        hasPlanInTurn: s.n.plan > s.n.aId,
        isMessagesMode: self.isMessagesMode(),
      };
    },
    applyWindow(
      view: Pick<WireWindowLike, "conversationId" | "entries" | "beforeEntryId" | "hasMoreBefore">,
      context: M.DemosTaskDetail,
      replace?: boolean,
    ) {
      const [prev, prevV, nextConv] = [ctx, verifiedRecap, num(view.conversationId)];
      const convChanged = nextConv !== undefined && convId !== undefined && nextConv !== convId;
      if (nextConv !== undefined) convId = nextConv;
      ctx = context;
      verifiedRecap = context.recapProvenance?.verified === true || verifiedArticle(context);
      const metaDiff =
        prevV !== verifiedRecap ||
        prev.recapProvenance?.triggerJson !== context.recapProvenance?.triggerJson ||
        prev.scope !== context.scope ||
        prev.owner !== context.owner ||
        prev.bot !== context.bot;
      const resChanged =
        metaDiff || dSig(prev.deliverables) !== dSig(context.deliverables) || cSig(prev.checkpoints) !== cSig(context.checkpoints);
      const reset = convChanged || Boolean(replace);
      const hadEntries = self.entries.length > 0;
      const { added, outOfOrder } = ingest(view.entries, reset);
      if (reset || !hadEntries) syncCursor(Boolean(view.hasMoreBefore), view.beforeEntryId);
      if (resChanged || outOfOrder) {
        self.entries = [...byId.values()].sort((a, b) => a.entryId - b.entryId);
        if (self.hasMoreBefore && self.beforeEntryId === undefined) self.beforeEntryId = self.entries[0]?.entryId;
        rebuild();
      } else if (added.length) {
        const start = self.entries.length;
        self.entries.push(...added);
        if (!rt.hidden && !(rt.cityEditorial && ctx.scope !== "self")) {
          for (let i = 0; i < added.length; i++) reduceEntry(added[i]!, start + i);
          version += 1;
        }
      }
      return { changed: compose() || convChanged || added.length > 0, added };
    },
    prependEntries(page: WireEntriesPageLike): readonly M.DemosTurnEntry[] {
      const { added } = ingest(page.entries, false);
      if (added.length) {
        self.entries = [...byId.values()].sort((a, b) => a.entryId - b.entryId);
        rebuild();
        compose();
      }
      syncCursor(Boolean(page.hasMoreBefore), page.beforeEntryId);
      return added;
    },
  };
  return self;
}

type Committed = ReturnType<typeof createCommitted>;

export function createTurnStore(options?: { readonly pause?: (ms?: number) => Promise<void> }) {
  const committedMap = new Map<string, Committed>();
  const slots = new Map<string, LiveSlot>();
  const liveCell = cell<ReadonlyMap<string, LiveTurnSnapshot>>(new Map());
  const publish = (job: string, snap: LiveTurnSnapshot | undefined) => {
    const n = new Map(liveCell.getSnapshot());
    if (snap) n.set(job, snap);
    else n.delete(job);
    liveCell.set(n);
  };
  const restSlot = (job: string, slot: LiveSlot) => {
    if (!options?.pause) return;
    const tok = ++slot.gen;
    slot.resting = true;
    void options.pause(LIVE_THROTTLE_MS).finally(() => {
      if (slot.gen !== tok) return;
      const next = slot.held;
      [slot.resting, slot.held] = [false, undefined];
      if (next && next.sig !== slot.sig) {
        [slot.snap, slot.sig] = [next.snap, next.sig];
        publish(job, next.snap);
        restSlot(job, slot);
      }
    });
  };
  const updateLive = (job: string, view: WireWindowLike, candidate: M.DemosTaskDetail, c: Committed, immediate: boolean) => {
    const slot = slots.get(job) ?? { snap: emptySnap(job), sig: "", resting: false, gen: 0 };
    if (!slots.has(job)) slots.set(job, slot);
    const [prev, state] = [slot.snap, candidate.state];
    const open = state === "queued" || state === "running" || state === "waiting_approval";
    const norm = open ? normalizeLiveState(view.live) : undefined;
    const rawText = state === "running" && !c.isMessagesMode() ? (norm?.text ?? "") : "";
    const tools = norm?.tools?.length ? norm.tools : EMPTY;
    const queued = normalizeQueuedItems(view.queued);
    const [phase, compacting, retryAt] = [norm?.phase, norm?.compacting === true, norm?.retryAt];
    const [pending, question] = state === "waiting_approval" ? [view.pending, view.question] : [undefined, undefined];
    const { settledText, liveTurn: built } = c.buildLive(state, rawText, candidate.updatedAt);
    const sameLive =
      built &&
      prev.liveTurn?.id === built.id &&
      prev.liveTurn.text === built.text &&
      prev.liveTurn.citations.length === built.citations.length;
    const liveTurn = sameLive ? prev.liveTurn : built;
    const structSig = JSON.stringify([state, phase, retryAt, compacting, tools, queued, pending, question]);
    const fullSig = `${structSig}\x1f${rawText}\x1f${settledText}\x1f${liveTurn?.id ?? ""}:${liveTurn?.citations.length ?? 0}`;
    if (fullSig === slot.sig && !slot.held) return false;
    const revision = Number(view.revision ?? 0);
    const base = { job, revision, state, phase, rawText, settledText, liveTurn, tools, compacting, queued };
    const next = opt<LiveTurnSnapshot>(base, { retryAt, pending, question });
    const sameStruct = !immediate && prev.state === "running" && state === "running" && structSig === (slot.sig.split("\x1f")[0] ?? "");
    const textOnly =
      sameStruct && prev.rawText.length > 0 && rawText.length > 0 && (prev.settledText.length > 0 || settledText.length === 0);
    if (textOnly && slot.resting) {
      slot.held = { snap: next, sig: fullSig };
      return false;
    }
    [slot.held, slot.snap, slot.sig] = [undefined, next, fullSig];
    publish(job, next);
    if (!immediate && (textOnly || (!prev.rawText && rawText && state === "running"))) {
      if (!slot.resting) restSlot(job, slot);
    } else if (!open) [slot.gen, slot.resting] = [slot.gen + 1, false];
    return true;
  };
  return {
    liveSource: liveCell as Source<ReadonlyMap<string, LiveTurnSnapshot>>,
    getCommitted: (job: string) => committedMap.get(job),
    hasCommittedRequestId: (job: string, id: string) => committedMap.get(job)?.hasRequestId(id) === true,
    hasQueuedRequestId: (job: string, id: string) => slots.get(job)?.snap.queued.some((q) => q.requestId === id) === true,
    applyView(p: ApplyParams) {
      const c = committedMap.get(p.job) ?? createCommitted(p.candidate);
      if (!committedMap.has(p.job)) committedMap.set(p.job, c);
      const { changed: committedChanged, added: addedEntries } = c.applyWindow(p.view, p.candidate, p.replaceEntries);
      const liveChanged = updateLive(p.job, p.view, p.candidate, c, Boolean(p.immediateLive || committedChanged || addedEntries.length));
      const { hasMoreBefore: _candHasMore, beforeEntryId: _candBefore, ...candidateBase } = p.candidate;
      const synced: M.DemosTaskDetail = opt(candidateBase, {
        hasMoreBefore: c.hasMoreBefore ? true : undefined,
        beforeEntryId: c.hasMoreBefore ? c.beforeEntryId : undefined,
      });
      const coarseChanged = !p.existing || committedChanged || addedEntries.length > 0 || coarseKey(p.existing) !== coarseKey(synced);
      const [committedTurns, live] = [c.getCommittedTurns(), slots.get(p.job)!.snap];
      return { committedChanged, coarseChanged, liveChanged, addedEntries, committedTurns, live };
    },
    prependEntries: (job: string, page: WireEntriesPageLike) => committedMap.get(job)?.prependEntries(page) ?? [],
    clearLive(job: string) {
      const s = slots.get(job);
      if (!s) return;
      [s.gen, s.resting, s.held] = [s.gen + 1, false, undefined];
      if (!s.sig) return;
      [s.sig, s.snap] = ["", emptySnap(job, s.snap.revision)];
      publish(job, s.snap);
    },
    deleteJob(job: string) {
      committedMap.delete(job);
      const s = slots.get(job);
      if (s) {
        s.gen += 1;
        slots.delete(job);
      }
      if (liveCell.getSnapshot().has(job)) publish(job, undefined);
    },
    clear() {
      committedMap.clear();
      for (const s of slots.values()) s.gen += 1;
      slots.clear();
      if (liveCell.getSnapshot().size) liveCell.set(new Map());
    },
  };
}

const standaloneCache = new WeakMap<readonly M.DemosTurnEntry[], Standalone>();
function resolveStandalone(d: M.DemosTaskDetail) {
  const entries = d.entries ?? EMPTY;
  const key = `${d.job}\x1f${coarseKey(d)}`;
  const liveText = d.draftText !== undefined ? d.draftText : (d.live?.text ?? "");
  const cached = d.entries ? standaloneCache.get(entries) : undefined;
  const list = cached && cached.key === key && cached.len === entries.length ? cached.list : createCommitted(d);
  if (list !== cached?.list)
    list.applyWindow(
      {
        ...(d.conversationId !== undefined ? { conversationId: d.conversationId } : {}),
        entries,
        ...(d.beforeEntryId !== undefined ? { beforeEntryId: d.beforeEntryId } : {}),
        hasMoreBefore: Boolean(d.hasMoreBefore),
      },
      d,
      true,
    );
  else if (cached.liveText === liveText) return cached;
  const committed = list.getCommittedTurns();
  const { liveTurn } = list.buildLive(d.state, liveText, d.updatedAt);
  const next = { list, key, len: entries.length, liveText, liveTurn, turns: liveTurn ? [...committed, liveTurn] : committed };
  if (d.entries) standaloneCache.set(entries, next);
  return next;
}

export const committedTurnsForTask = (d: M.DemosTaskDetail | undefined): readonly T.DemosHomeTurn[] =>
  !d || d.accessError ? EMPTY : resolveStandalone(d).list.getCommittedTurns();
export const liveTurnForTask = (d: M.DemosTaskDetail | undefined): T.DemosAssistantTurn | undefined =>
  !d || d.accessError ? undefined : resolveStandalone(d).liveTurn;
export const projectDetailTurns = (d: M.DemosTaskDetail | undefined): readonly T.DemosHomeTurn[] =>
  !d || d.accessError ? EMPTY : resolveStandalone(d).turns;
export const tailActivityForTask = (d: M.DemosTaskDetail) => resolveStandalone(d).list.tailActivity();
