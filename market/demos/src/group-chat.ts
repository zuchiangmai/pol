import { hashCommandInput, type Infer, s } from "@pol/app-kit";
import type { ValueMap } from "@pol/zu";
import { hexId } from "./bots.ts";
import type { DemosCtx } from "./bus.ts";
import { namedRecipients } from "./mention-bindings.ts";
import type { DemosAttachment, DemosBot, DemosSnapshot } from "./model.ts";
import { naturalDelegation } from "./natural-delegation.ts";
import { eventCursor } from "./storage.ts";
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
function recent(room: GroupChat, bot: string) {
  const member = room.members.find((m) => m.bot === bot);
  return member ? room.messages.filter((m) => m.seq >= member.since) : [];
}
function groupBrief(room: GroupChat, bot: DemosBot, bots: readonly DemosBot[], direct: boolean, count: number) {
  const visible = recent(room, bot.id);
  const latest = visible.findLast((m) => !m.author);
  const reply = visible.find((m) => m.id === latest?.reply);
  const members = room.members
    .map((m) => bots.find((b) => b.id === m.bot))
    .filter((b) => !!b)
    .map((b) => ({ id: b.id, name: b.name, role: b.role }));
  const history = visible.slice(-20).map((m) => ({ by: m.author || "human", text: m.text.slice(-3200), file: m.file?.name }));
  const ask = JSON.stringify({
    group: room.title,
    you: bot.id,
    members,
    history,
    replyTo: reply?.text.slice(-4000),
    request: latest?.text,
  });
  const instruction =
    direct || count === 5
      ? "Give the final reply yourself. Do not delegate."
      : "Answer directly when possible. If another member should contribute, explain the task and put NEXT: followed by their exact id alone on the last line. Otherwise provide the final result and stop.";
  const file = latest?.file ?? reply?.file ?? visible.slice(-20).findLast((m) => m.file)?.file;
  return { ask, soul: [bot.prompt, instruction].join("\n"), ...(file ? { attachments: [{ ...file }] } : {}) };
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
  subscriptions: ReturnType<typeof taskSubscriptions>,
  snapshot: () => DemosSnapshot,
  notify: () => void,
  disposed: () => boolean,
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
      groups = value.groups.map((g) => (g.status === "working" ? { ...g, status: "stopped" } : g));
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
  async function drive(key: string, initial: GroupChat, direct: boolean, selected: readonly string[]) {
    const agent = ctx["svc.agent"];
    let room = initial;
    const current = () => live(key) && groups.includes(room);
    const update = (next: GroupChat) =>
      serialize(async () => {
        if (!current() || !(await replace(key, next))) return false;
        room = next;
        return true;
      });
    const round = uid();
    try {
      if (!agent) throw Error();
      for (let i = 0; i < 6 && current(); i++) {
        const members = available(room);
        const bot = members.find((b) => b.id === room.speaker);
        if (!bot || members.length !== room.members.length) throw Error();
        const res = await agent.call("start", {
          id: "dmr_" + room.id + "_" + round + "_" + i,
          bot: bot.id,
          owner: snapshot().me,
          continueBot: false,
          role: bot.role,
          plugins: [],
          uses: ["blobs", "vision"],
          maxSteps: 4,
          ...groupBrief(room, bot, members, direct, i),
        });
        const job = res.job;
        if (!(await update({ ...room, job }))) {
          await agent.call("stop", { job }).catch(() => {});
          return;
        }
        let after = 0;
        const result = await subscriptions.follow(
          job,
          () => after,
          (snap) => {
            if (!current() || snap.bot !== bot.id || available(room).length !== members.length) throw Error();
            after = Math.max(after, eventCursor(snap.events));
          },
        );
        if (!current() || !result) return;
        if (result.state !== "done" || !result.text?.trim()) throw Error();
        const answer = result.text.trim();
        const marker = /\nNEXT:\s*([^\s]+)$/u.exec(answer);
        const target = direct
          ? members.find((b) => b.id === selected[i + 1])
          : members.find((b) => b.id === marker?.[1] && b.id !== bot.id);
        const text = answer.slice(0, marker?.index).trim().slice(0, 24000);
        if (!text) throw Error();
        const { speaker: _, job: __, ...base } = room;
        const next = append(
          { ...base, ...(target && i < 5 ? { status: "working", speaker: target.id } : { status: target ? "limit" : "ready" }) },
          { id: uid(), author: bot.id, name: bot.name, text },
        );
        if (!(await update(next)) || !target) return;
      }
    } catch {
      if (current() && room.job) await agent?.call("stop", { job: room.job }).catch(() => {});
      await update({ ...room, status: "failed" }).catch(() => {});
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
      const { job: _, speaker: __, ...base } = old;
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
      void drive(key, next, direct, selected);
      return next.id;
    }).catch(() => undefined);
  };
  return { load, change, view: (city: string, owner: string) => (keyFor(city, owner) === scope ? groups : []) };
}
