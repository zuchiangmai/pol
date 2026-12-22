import {
  formatOutboxScope,
  groupPeerAnswer,
  hashCommandInput,
  type Infer,
  newRequestId,
  type ReliableOutbox,
  type SharedServiceClient,
  s,
} from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { hexId } from "./bots.ts";
import { type DemosCtx, isDefiniteHostRefusal } from "./bus.ts";
import { namedRecipients } from "./mention-bindings.ts";
import type { DemosAttachment, DemosBot, DemosSnapshot } from "./model.ts";
import { naturalDelegation } from "./natural-delegation.ts";
import { assertServicePreflight, type DemosOutboxMeta, executionForJobState, probeAgentReceipt } from "./outbox-sync.ts";
import { eventCursor } from "./storage.ts";
import { parseEventJson } from "./turns.ts";
import type { taskSubscriptions } from "./watch.ts";

const id = s.text(128);
const attachment = s.object({
  name: s.text(200),
  mime: s.string(120),
  text: s.optional(s.string(200000)),
  base64: s.optional(s.text(1400000)),
});
const message = s.object({
  id,
  author: s.string(128),
  name: s.string(160),
  text: s.text(24000),
  reply: s.optional(id),
  file: s.optional(attachment),
  seq: s.int(),
});
const group = s.object({
  id,
  title: s.text(80),
  members: s.array(s.object({ bot: id, since: s.int() }), 6),
  messages: s.array(message, 200),
  status: s.oneOf("ready", "working", "stopped", "limit", "failed"),
  speaker: s.optional(id),
  job: s.optional(id),
  round: s.optional(s.object({ first: id, after: s.int(), index: s.int(), limit: s.optional(s.boolean()) })),
});
const book = s.object({ revision: id, groups: s.array(group, 30) });
export type GroupChat = Infer<typeof group>;
type GroupAction =
  | { type: "save"; id?: string; title: string; members: readonly string[] }
  | { type: "remove" | "stop" | "continue"; id: string; text?: string }
  | { type: "send"; id: string; text: string; target?: string | readonly string[]; reply?: string; file?: DemosAttachment };
export type GroupCommand = (action: GroupAction) => Promise<string | undefined>;

export function validGroup(ids: readonly string[], bots: readonly DemosBot[]) {
  return (
    ids.length >= 2 &&
    ids.length <= 6 &&
    new Set(ids).size === ids.length &&
    ids.every((id) => bots.some((b) => b.scope === "self" && b.id === id))
  );
}
function groupBrief(room: GroupChat, bots: readonly DemosBot[], targets: readonly string[]) {
  const members = room.members.map(({ bot, since }) => {
    const assistant = bots.find((b) => b.id === bot);
    if (!assistant) throw Error();
    return { id: bot, since, name: assistant.name, profile: hashCommandInput({ instructions: assistant.prompt }) };
  });
  const since = Math.min(...members.filter((m) => !targets.length || targets.includes(m.id)).map((m) => m.since));
  const visible = room.messages.filter((m) => m.seq >= since);
  const latest = visible.at(-1);
  const reply = visible.find((m) => m.id === latest?.reply);
  const recent = visible.slice(-20);
  const source = latest?.file ? latest : reply?.file ? reply : recent.findLast((m) => m.file);
  const ask = JSON.stringify({
    kind: "group",
    title: room.title,
    members,
    targets,
    history: recent.map((m) => ({ seq: m.seq, by: m.author || "human", text: m.text.slice(-3200), file: m.file?.name })),
    reply: reply && { seq: reply.seq, text: reply.text.slice(0, 4000) },
    request: latest?.text,
    file: source?.file && { seq: source.seq, name: source.file.name, mime: source.file.mime },
  });
  return { ask, ...(source?.file ? { attachments: [{ ...source.file }] } : {}) };
}
function groupSpeaker(text: string, bots: readonly DemosBot[], target?: string) {
  if (target) return { bot: bots.find((b) => b.id === target), direct: true };
  const role = /translat|翻译|翻譯|แปล/iu.test(text)
    ? /translat|翻译|翻譯|แปล/iu
    : /article|draft|writ|稿|写|寫/iu.test(text)
      ? /writ|edit|稿|写|寫/iu
      : /check|verify|校对|核对|核實/iu.test(text)
        ? /review|check|校对|核对|核實/iu
        : undefined;
  return { bot: (role && bots.find((b) => role.test([b.name, b.role, b.prompt].join(" ")))) ?? bots[0], direct: false };
}
function append(room: GroupChat, entry: Omit<Infer<typeof message>, "seq">): GroupChat {
  return { ...room, messages: [...room.messages, { ...entry, seq: (room.messages.at(-1)?.seq ?? 0) + 1 }].slice(-200) };
}
const keyFor = (city: string, owner: string) => "groups." + hashCommandInput({ city, owner });
export function createGroups(
  ctx: Pick<DemosCtx, "data" | "random" | "svc.agent">,
  agentClient: SharedServiceClient<"svc.agent">,
  outbox: ReliableOutbox<DemosOutboxMeta>,
  subscriptions: ReturnType<typeof taskSubscriptions>,
  snapshot: () => DemosSnapshot,
  notify: () => void,
  disposed: () => boolean,
  syncRoster: (scope: { cityDid: string; me: string }) => Promise<void>,
) {
  let scope = "";
  let groups: readonly GroupChat[] = [];
  let revision = "";
  let queue = Promise.resolve();
  const uid = () => hexId(ctx.random.bytes(12));
  function serialize<T>(fn: () => Promise<T>) {
    const next = queue.then(fn);
    queue = next.then(
      () => {},
      () => {},
    );
    return next;
  }
  const load = (rows: readonly { key: string; value: ValueMap }[], city: string, owner: string) => {
    scope = keyFor(city, owner);
    groups = [];
    revision = "";
    const row = rows.find((r) => r.key === scope);
    if (typeof row?.value.state !== "string") return;
    try {
      const value: unknown = JSON.parse(row.value.state);
      if (!book.is(value)) return;
      revision = value.revision;
      groups = value.groups.map((g) => (g.status === "working" && (!g.job || !g.round) ? { ...g, status: "stopped" } : g));
    } catch {
      return;
    }
  };
  const live = (key: string) => {
    const snap = snapshot();
    return (
      !disposed() &&
      snap.ready &&
      snap.canManageCity &&
      !snap.cityClosed &&
      !!snap.city &&
      !!snap.me &&
      scope === key &&
      keyFor(snap.city, snap.me) === key
    );
  };
  async function save(key: string, next: readonly GroupChat[]) {
    if (!live(key)) return false;
    const data = { revision: uid(), groups: next };
    if (!book.is(data)) return false;
    const row = (await ctx.data.read("demos/connectors")).find((r) => r.key === key);
    if (!live(key) || (row?.value.revision ?? "") !== revision) return false;
    await ctx.data.write("demos/connectors", key, { kind: "groups", revision: data.revision, state: JSON.stringify(data) });
    if (!live(key)) return false;
    revision = data.revision;
    groups = next;
    notify();
    return true;
  }
  const replace = (key: string, next: GroupChat) => save(key, [next, ...groups.filter((g) => g.id !== next.id)]);
  const available = (room: GroupChat) => room.members.flatMap((m) => snapshot().bots.filter((b) => b.id === m.bot && b.scope === "self"));
  async function followRound(key: string, initial: GroupChat, targets?: readonly string[]) {
    const agent = ctx["svc.agent"];
    let room = initial;
    const current = () => live(key) && groups.includes(room);
    const update = (next: GroupChat) =>
      serialize(async () => {
        if (!current() || !(await replace(key, next))) return false;
        room = next;
        return true;
      });
    try {
      if (!agent) throw Error();
      if (targets) {
        assertServicePreflight(ctx, agentClient, "start");
        const { city, me } = snapshot();
        if (!city || !me) return;
        await syncRoster({ cityDid: city, me });
        if (!current()) return;
        const members = available(room);
        const bot = members.find((b) => b.id === room.speaker);
        if (!bot || members.length !== room.members.length) throw Error();
        const brief = groupBrief(room, members, targets);
        const payload = {
          bot: bot.id,
          owner: me,
          continueBot: false,
          role: bot.role,
          plugins: [] as string[],
          uses: ["blobs", "vision"],
          maxSteps: 6,
          ...brief,
        };
        const groupScope = formatOutboxScope(city, me, `group:${room.id}`);
        await outbox.loadScope(groupScope);
        const payloadHash = hashCommandInput(payload);
        const existingUnknown = outbox
          .entries(groupScope)
          .find((e) => e.operation === "agent.group-start" && e.delivery === "unknown" && e.payloadHash === payloadHash);
        const reqId = existingUnknown?.requestId ?? `dmr_${room.id}_${uid()}_0`;
        let startedJob: string | undefined;
        if (existingUnknown) {
          const retried = await outbox.retry<{ readonly job: string; readonly state: string }>(groupScope, reqId, {
            lookupReceipt: async (entry) => {
              const probe = await probeAgentReceipt(agent, entry.requestId);
              if (probe.supported && probe.found && probe.job) {
                const state = probe.state ?? "running";
                return {
                  found: true,
                  receipt: { job: probe.job, state },
                  value: { job: probe.job, state },
                  execution: executionForJobState(state),
                };
              }
              return { found: false };
            },
            resend: async (id) => agent.call("start", { id, requestId: id, ...payload }),
          });
          if (retried.status !== "accepted" || !retried.value?.job) throw retried.error ?? Error();
          startedJob = retried.value.job;
        } else {
          try {
            const submitted = await outbox.submit<{ readonly job: string; readonly state: string }>({
              scope: groupScope,
              requestId: reqId,
              operation: "agent.group-start",
              idempotent: true,
              payload,
              meta: { kind: "group-start", bot: bot.id },
              preflight: () => assertServicePreflight(ctx, agentClient, "start"),
              send: async (id) => agent.call("start", { id, requestId: id, ...payload }),
              initialExecution: "running",
            });
            startedJob = submitted.value?.job ?? (typeof submitted.receipt?.job === "string" ? submitted.receipt.job : undefined);
          } catch (err) {
            if (isDefiniteHostRefusal(err)) {
              await outbox.dismiss(groupScope, reqId);
            }
            throw err;
          }
        }
        const job = startedJob;
        if (!job) throw Error();
        if (!(await update({ ...room, job, round: { first: bot.id, index: 0, after: 0 } }))) {
          await agent.call("stop", { job, requestId: newRequestId(ctx.random) }).catch(() => {});
          return;
        }
      }
      const job = room.job;
      if (!job || !room.round) throw Error();
      await subscriptions.follow(
        job,
        () => room.round?.after ?? 0,
        async (snap) => {
          const members = available(room);
          const round = room.round;
          if (
            !current() ||
            !round ||
            snap.bot !== round.first ||
            snap.projectId ||
            snap.holder ||
            snap.cap ||
            members.length !== room.members.length
          )
            throw Error();
          let next = room;
          let index = round.index;
          let limit = round.limit ?? false;
          for (const event of snap.events) {
            if (event.kind !== "delegation" || Number(event.seq) <= round.after) continue;
            const answer = parseEventJson(event.data)?.peerAnswer;
            if (
              !groupPeerAnswer.is(answer) ||
              answer.index !== index ||
              index >= 6 ||
              (answer.limit && (answer.next || index !== 5)) ||
              next.speaker !== answer.bot ||
              !members.some((b) => b.id === answer.bot && b.name === answer.name) ||
              (answer.next && !members.some((b) => b.id === answer.next))
            )
              throw Error();
            limit = answer.limit ?? false;
            const { speaker: _, ...rest } = next;
            next = append(
              { ...rest, ...(answer.next ? { speaker: answer.next } : {}) },
              { id: uid(), author: answer.bot, name: answer.name, text: answer.result },
            );
            index++;
          }
          if (snap.state === "running" || snap.state === "queued") {
            if (snap.events.length && !(await update({ ...next, round: { ...round, after: eventCursor(snap.events), index, limit } })))
              throw Error();
            return;
          }
          const { job: _, speaker, round: __, ...base } = next;
          const status =
            snap.state === "done" && index && !speaker ? (limit ? "limit" : "ready") : snap.state === "stopped" ? "stopped" : "failed";
          if (!(await update({ ...base, status }))) throw Error();
        },
      );
    } catch {
      if (current() && room.job) await agent?.call("stop", { job: room.job }).catch(() => {});
      const { job: _, speaker: __, round: ___, ...base } = room;
      await update({ ...base, status: "failed" }).catch(() => {});
    }
  }
  const change: GroupCommand = (action) => {
    const key = scope;
    return serialize(async () => {
      if (!live(key)) return;
      const old = groups.find((g) => g.id === action.id);
      if (action.id && !old) return;
      if (action.type === "save" && (!validGroup(action.members, snapshot().bots) || !action.title.trim())) return;
      const bots = old ? available(old) : [];
      const turn = action.type === "send" || action.type === "continue";
      const text = action.type === "send" ? action.text.trim() : action.type === "continue" ? action.text || "Continue" : "";
      const reply = action.type === "send" ? old?.messages.find((m) => m.id === action.reply) : undefined;
      const target = action.type === "send" ? action.target : undefined;
      if (turn && text.length > 8000) return;
      const mentions = target === undefined ? namedRecipients(text, bots) : typeof target === "string" ? [target] : [...new Set(target)];
      const selected = turn && target === undefined && mentions?.length === 0 ? naturalDelegation(text, bots) : mentions;
      if (!selected || (target !== undefined && !selected.length) || selected.some((id) => !bots.some((b) => b.id === id))) return;
      const { bot, direct } = groupSpeaker(text, bots, selected[0] || reply?.author || undefined);
      if (turn && (!bot || !old || old.members.length !== bots.length || !text || (action.type === "send" && action.reply && !reply)))
        return;
      if (old?.job) {
        subscriptions.cancel(old.job);
        await ctx["svc.agent"]?.call("stop", { job: old.job }).catch(() => {});
      }
      if (!live(key)) return;
      if (action.type === "remove" && old)
        return (await save(
          key,
          groups.filter((g) => g !== old),
        ))
          ? old.id
          : undefined;
      if (action.type === "save") {
        const next: GroupChat = {
          id: old?.id ?? uid(),
          title: action.title.trim(),
          members: action.members.map(
            (bot) => old?.members.find((m) => m.bot === bot) ?? { bot, since: (old?.messages.at(-1)?.seq ?? 0) + 1 },
          ),
          messages: old?.messages ?? [],
          status: "ready",
        };
        return (await replace(key, next)) ? next.id : undefined;
      }
      if (!old) return;
      const { job: _, speaker: __, round: ___, ...base } = old;
      if (action.type === "stop") return (await replace(key, { ...base, status: "stopped" })) ? old.id : undefined;
      if (!bot) return;
      const next = append(
        { ...base, status: "working", speaker: bot.id },
        {
          id: uid(),
          author: "",
          name: "",
          text,
          ...(reply ? { reply: reply.id } : {}),
          ...(action.type === "send" && action.file ? { file: action.file } : {}),
        },
      );
      if (!(await replace(key, next))) return;
      void followRound(key, next, direct ? (selected.length ? selected : [bot.id]) : []);
      return next.id;
    }).catch(() => undefined);
  };
  const resume = () => {
    if (!live(scope)) return;
    for (const room of groups) {
      if (room.job && room.round && room.status === "working" && !subscriptions.has(room.job)) void followRound(scope, room);
    }
  };
  return { load, change, resume, view: (city: string, owner: string) => (keyFor(city, owner) === scope ? groups : []) };
}
