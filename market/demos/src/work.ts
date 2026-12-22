import {
  type ActionOutcome,
  classifyServiceFailure,
  formatOutboxScope,
  hashCommandInput,
  type Infer,
  newRequestId,
  type ReliableOutbox,
  type SharedServiceClient,
  s,
} from "@pol/app-kit";
import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { type BoardAction, type BoardSnapshot, eventsByReplay, replaySourceQuestion, taskContributors } from "@pol/contract/svc/workflow";
import { hexId } from "./bots.ts";
import { type DemosCtx, isDefiniteHostRefusal, isPreWireOfflineError } from "./bus.ts";
import { inChat } from "./chat.ts";
import type { DemosReceipt, DemosSnapshot, DemosTaskDetail } from "./model.ts";
import { writeConflict } from "./operations.ts";
import { assertServicePreflight, type DemosOutboxMeta } from "./outbox-sync.ts";
import { createTeam } from "./team.ts";
import { projectHomeTurns } from "./turns.ts";

export const requestFields = {
  cityId: s.doc(s.text(256), "Current city DID"),
  bot: s.doc(s.text(80), "Current personal Bot ID"),
  job: s.doc(s.text(240), "Personal conversation job ID"),
  id: s.doc(s.text(64), "City service receipt ID for this job"),
};
export const requestKey = s.object(requestFields);
export const receiptState = s.object({ status: s.text(40), language: s.text(32), href: s.string(256) });
export type ReceiptState = Infer<typeof receiptState>;

const methodFields = {
  name: s.doc(s.text(140), "Name of the private skill"),
  steps: s.doc(s.text(3200), "Steps and scope of the work"),
  checks: s.doc(s.text(1700), "How to verify the result"),
  exception: s.doc(s.text(1700), "When to stop and ask for a decision"),
};
const skillBot = s.doc(s.text(80), "Current personal assistant ID");
const skillId = s.doc(s.text(64), "Private skill ID from skills");
const skillRevision = s.doc(s.int(), "Current revision of the saved skill");
export const skillRecord = s.object({ ...methodFields, id: s.text(64), revision: s.int(), example: s.string(80) });
export type PrivateSkill = Infer<typeof skillRecord>;
export const skillFields = s.object({
  ...methodFields,
  id: s.optional(skillId),
  bot: skillBot,
  revision: s.optional(skillRevision),
  example: s.optional(s.doc(s.string(80), "Completed example ID to keep with this private skill")),
});
export const skillSelection = s.object({
  id: skillId,
  revision: skillRevision,
  bot: skillBot,
  confirmed: s.doc(s.boolean(), "Confirm the selected skill and revision"),
});
const examples = s.array(
  s.object({
    id: s.text(80),
    name: s.string(),
    title: s.string(),
    count: s.int(),
    job: s.string(),
    steps: s.string(),
    checks: s.string(),
    exception: s.string(),
  }),
);
export const skillBook = s.object({ items: s.array(skillRecord, 48), examples, nextCursor: s.optional(s.string()) });
export type SkillBook = Infer<typeof skillBook>;
export const workIntent = s.object({
  action: s.doc(s.oneOf("reply", "approve", "defer", "takeover", "transfer", "return", "consent"), "Work decision. Defer stops the task."),
  id: s.doc(s.text(128), "Task ID, or main assistant ID for consent"),
  revision: s.optional(s.doc(s.int(), "Current task revision, required for task decisions")),
  text: s.optional(s.doc(s.string(2000), "Public reply or reason for returning work")),
  coordinator: s.optional(s.doc(s.text(256), "Coordinator ID to receive the task")),
  enabled: s.optional(s.doc(s.boolean(), "Allow this assistant to answer public work questions")),
  confirmed: s.doc(s.boolean(), "Confirm this decision for the selected task or assistant"),
});
export type WorkIntent = Infer<typeof workIntent>;
export const inbox = s.object({
  nextCursor: s.optional(s.string()),
  tasks: s.array(
    s.object({
      id: s.text(128),
      title: s.string(),
      agent: s.string(),
      contributors: s.array(s.string()),
      event: s.string(),
      stage: s.string(),
      status: s.string(),
      updatedAt: s.int(),
      mine: s.boolean(),
    }),
  ),
  editorial: s.array(
    s.object({
      event: s.string(),
      title: s.string(),
      href: s.string(),
      replay: s.string(),
      assignment: s.string(),
      canOpen: s.boolean(),
      updatedAt: s.int(),
    }),
  ),
  primary: s.string(),
  consent: s.boolean(),
  coordinators: s.array(s.string()),
  items: s.array(
    s.object({
      id: s.text(128),
      taskId: s.text(128),
      title: s.string(),
      summary: s.string(),
      source: s.optional(s.object({ titles: s.string(), multiple: s.boolean(), href: s.string() })),
      bot: s.string(),
      state: s.string(),
      active: s.boolean(),
      canReturn: s.boolean(),
      revision: s.int(),
      messages: s.array(s.object({ name: s.string(), text: s.string(), at: s.int(), role: s.string() })),
    }),
  ),
});
export type WorkInbox = Infer<typeof inbox>;

const limits = s.array(skillRecord, 48);
const forbidden = (): ActionOutcome<never> => ({
  ok: false,
  error: { code: "forbidden", messageKey: "Use your own assistant and review this change.", retryable: false },
});
const offline = (): ActionOutcome<never> => ({
  ok: false,
  error: { code: "offline", messageKey: "Couldn’t open city work. Try again.", retryable: true },
});
const invalid = (): ActionOutcome<never> => ({
  ok: false,
  error: { code: "invalid", messageKey: "Check the details and remove any private information.", retryable: false },
});

export function methodExamples(
  receipts: readonly DemosReceipt[],
  tasks: readonly DemosTaskDetail[],
  me: string,
  bot: string,
  jobs: readonly string[] | undefined,
) {
  const sources = new Map(
    tasks
      .filter(
        (t) =>
          t.scope === "self" &&
          t.bot === bot &&
          t.owner === me &&
          t.state === "done" &&
          !t.accessError &&
          !t.summaryOnly &&
          (!jobs || jobs.includes(t.job)) &&
          !t.events.some((e) => e.kind === "routine" || e.kind === "handoff"),
      )
      .map((t) => [t.job, t]),
  );
  const seen = new Set<string>();
  const items: Infer<typeof examples>[number][] = [];
  for (const r of receipts) {
    if (r.scope !== "self" || r.by !== me || r.bot !== bot || !sources.has(r.job) || r.pending || r.outcome || !r.targetKeys.length)
      continue;
    const kind = r.target;
    const id = hashCommandInput({ target: kind, key: r.targetKeys[0] });
    if (seen.has(id)) continue;
    seen.add(id);
    const summary =
      kind === "archive_item"
        ? [
            "Check activity materials",
            "Compare the event, speaker, recording and slides. Match statements to page numbers.",
            "Verify the source and citation for each match. Keep manual edits.",
          ]
        : kind === "post_draft" || kind === "post_note"
          ? [
              "Prepare an event draft",
              "Read approved source material, check names and quotations, then prepare a draft.",
              "Check each claim against its original source. Leave publication to the editor.",
            ]
          : kind === "bulletin_notice"
            ? [
                "Review an announcement",
                "Compare the time, venue and title with the event page.",
                "Verify the details and prepare a draft for approval.",
              ]
            : [
                "Check a plugin action",
                "Check the requested action and its destination against the current record.",
                "Read back the result. Flag missing evidence for review.",
              ];
    items.push({
      id,
      name: summary[0] ?? "",
      steps: summary[1] ?? "",
      checks: summary[2] ?? "",
      exception: "If the evidence conflicts, list the differences and ask me.",
      title: r.title,
      job: r.job,
      count: 1,
    });
  }
  return items.slice(0, 48).map((item) => ({ ...item, count: items.filter((x) => x.name === item.name).length }));
}

function localKey(snap: DemosSnapshot) {
  if (
    !snap.city ||
    !snap.me ||
    !snap.ready ||
    !snap.canManageCity ||
    snap.cityClosed ||
    snap.scope !== "self" ||
    snap.activeBot.scope !== "self" ||
    !snap.bots.some((b) => b.id === snap.activeBot.id)
  )
    return;
  return `method.${hashCommandInput({ city: snap.city, me: snap.me, bot: snap.activeBot.id, project: snap.learning?.current ?? "" })}`;
}

function publicOnly(skill: PrivateSkill) {
  const { name, steps, checks, exception } = skill;
  const fields = { name, steps, checks, exception };
  const privateText =
    /(?:https?:\/\/|file:\/|\/Users\/|\/home\/|~\/|did:(?:key|zu):|\b(?:sk-|ghp_|github_pat_)|@|\b(?:bearer|token|password|secret|api[_ -]?key|credential)\b|\bag_[a-f\d]{16}\b)/i;
  return Object.values(fields).every((x) => !!x.trim() && !privateText.test(x) && !containsTelegramToken(x)) ? fields : undefined;
}

export function createWork(
  ctx: Pick<DemosCtx, "svc.agent" | "svc.workflow" | "data" | "random" | "city">,
  agentClient: SharedServiceClient<"svc.agent">,
  workflowClient: SharedServiceClient<"svc.workflow">,
  outbox: ReliableOutbox<DemosOutboxMeta>,
  snapshot: () => DemosSnapshot,
  ready: () => Promise<void>,
  session: () => number,
) {
  const active = (scope: string) => localKey(snapshot()) === scope;
  async function skills(): Promise<ActionOutcome<SkillBook>> {
    await ready();
    const snap = snapshot();
    const key = localKey(snap);
    if (!key) return forbidden();
    const rows = await ctx.data.read("demos/bots");
    const row = rows.find((r) => r.key === key);
    if (!active(key)) return forbidden();
    let items: unknown = [];
    if (row) {
      try {
        items = JSON.parse(String(row.value.state));
      } catch {
        return writeConflict();
      }
    }
    if (!limits.is(items)) return writeConflict();
    const project = snap.learning?.current;
    const jobs = project
      ? (snap.learning?.projects.find((p) => p.id === project)?.jobs ?? [])
      : snap.libraryTasks.filter((t) => !snap.learning?.projects.some((p) => p.jobs.includes(t.job))).map((t) => t.job);
    const seen = new Set(rows.filter((r) => r.key.startsWith(`${key}.dismiss.`)).map((r) => r.key));
    const examples =
      snap.learning?.enabled === false || (snap.learning && snap.learning.bot !== snap.activeBot.id)
        ? []
        : methodExamples(snap.receipts, snap.libraryTasks, snap.me, snap.activeBot.id, jobs).filter(
            (e) => !seen.has(`${key}.dismiss.${e.id}`),
          );
    return {
      ok: true,
      data: { items, examples: examples.map((e) => ({ ...e, count: examples.filter((other) => other.name === e.name).length })) },
    };
  }
  async function dismiss(input: { id: string; bot: string; confirmed: boolean }): Promise<ActionOutcome<SkillBook>> {
    await ready();
    const key = localKey(snapshot());
    if (!key || !input.confirmed || input.bot !== snapshot().activeBot.id) return forbidden();
    const loaded = await skills();
    if (!loaded.ok) return loaded;
    if (!active(key) || !loaded.data.examples.some((e) => e.id === input.id)) return forbidden();
    await ctx.data.write("demos/bots", `${key}.dismiss.${input.id}`, { kind: "dismissed", bot: input.bot, state: "{}" });
    return active(key) ? skills() : forbidden();
  }
  let saving = false;
  async function edit(
    input: Infer<typeof skillFields> | Infer<typeof skillSelection>,
    remove = false,
  ): Promise<ActionOutcome<PrivateSkill>> {
    if (saving) return writeConflict();
    saving = true;
    try {
      await ready();
      const key = localKey(snapshot());
      if (!key || input.bot !== snapshot().activeBot.id) return forbidden();
      const prior = await skills();
      if (!prior.ok) return prior;
      const found = prior.data.items.find((i) => i.id === input.id);
      if (input.id && (!found || found.revision !== input.revision)) return writeConflict();
      let items = prior.data.items.filter((i) => i.id !== input.id);
      let record = found;
      if (remove) {
        if (!("confirmed" in input) || !input.confirmed || !found) return forbidden();
      } else {
        if (!("name" in input)) return invalid();
        const { name, steps, checks, exception } = input;
        if (![name, steps, checks, exception].every((x) => !!x.trim())) return invalid();
        if (input.example && input.example !== found?.example && !prior.data.examples.some((e) => e.id === input.example))
          return forbidden();
        record = {
          id: input.id ?? hexId(ctx.random.bytes(16)),
          revision: (found?.revision ?? 0) + 1,
          name,
          steps,
          checks,
          exception,
          example: input.example ?? "",
        };
        items = [record, ...items];
      }
      if (!record || !limits.is(items) || !active(key)) return writeConflict();
      await ctx.data.write("demos/bots", key, { kind: "methods", bot: input.bot, state: JSON.stringify(items) });
      return active(key) ? { ok: true, data: record } : forbidden();
    } finally {
      saving = false;
    }
  }
  async function request(action?: BoardAction, requestId?: string): Promise<ActionOutcome<BoardSnapshot>> {
    await ready();
    const { me, city, cityClosed, canManageCity } = snapshot();
    if (!city || !me || cityClosed || !canManageCity) return forbidden();
    const wfStatus = workflowClient.status();
    const service = ctx["svc.workflow"];
    if (!service || wfStatus.readiness === "offline") {
      return offline();
    }
    if (wfStatus.readiness === "auth_expired" || wfStatus.readiness === "forbidden") {
      return forbidden();
    }
    try {
      let board: BoardSnapshot | undefined;
      if (!action) {
        board = (await service.call("snapshot", {})).board;
      } else {
        const wfScope = formatOutboxScope(city, me, "workflow");
        await outbox.loadScope(wfScope);
        const payloadHash = hashCommandInput(action);
        const existingUnknown = !requestId
          ? outbox.entries(wfScope).find((e) => e.operation === "workflow.act" && e.delivery === "unknown" && e.payloadHash === payloadHash)
          : undefined;
        const resolvedId = requestId?.trim() || existingUnknown?.requestId || newRequestId(ctx.random);
        if (existingUnknown) {
          const retried = await outbox.retry<BoardSnapshot>(wfScope, resolvedId, {
            lookupReceipt: async (entry) => {
              try {
                const probe = await service.call("receipt", { requestId: entry.requestId });
                if (typeof probe.found === "boolean" && probe.found && probe.board) {
                  return { found: true, value: probe.board };
                }
                return { found: false };
              } catch (probeErr) {
                const classified = classifyServiceFailure(probeErr, { dispatched: true });
                if (classified.kind === "not_found_object" || classified.kind === "not_found_service" || classified.kind === "invalid") {
                  return { found: false };
                }
                throw probeErr;
              }
            },
            resend: async (reqId) => (await service.call("act", { ...action, requestId: reqId })).board,
          });
          if (retried.status !== "accepted" || !retried.value) {
            throw retried.error ?? Error();
          }
          board = retried.value;
        } else {
          try {
            const submitted = await outbox.submit<BoardSnapshot>({
              scope: wfScope,
              requestId: resolvedId,
              operation: "workflow.act",
              idempotent: true,
              payload: action,
              meta: { kind: "workflow-act", action: action.action },
              preflight: () => assertServicePreflight(ctx, workflowClient, "act"),
              send: async (reqId) => (await service.call("act", { ...action, requestId: reqId })).board,
            });
            board = submitted.value;
          } catch (submitErr) {
            if (isDefiniteHostRefusal(submitErr)) {
              await outbox.dismiss(wfScope, resolvedId);
            }
            throw submitErr;
          }
        }
      }
      const live = snapshot();
      if (
        !board ||
        !live.canManageCity ||
        live.cityClosed ||
        live.me !== me ||
        live.city !== city ||
        board.city !== city ||
        board.me !== me
      )
        return forbidden();
      return { ok: true, data: board };
    } catch (err) {
      if (isPreWireOfflineError(err)) return offline();
      const classified = classifyServiceFailure(err, { dispatched: true });
      if (classified.kind === "auth_expired" || classified.kind === "forbidden") return forbidden();
      return action ? writeConflict() : offline();
    }
  }
  async function share(input: Infer<typeof skillSelection>): Promise<ActionOutcome<{ id: string }>> {
    await ready();
    const key = localKey(snapshot());
    if (!key || !input.confirmed || input.bot !== snapshot().activeBot.id) return forbidden();
    const loaded = await skills();
    if (!loaded.ok) return loaded;
    const skill = loaded.data.items.find((i) => i.id === input.id && i.revision === input.revision);
    if (!skill || !active(key)) return writeConflict();
    const fields = publicOnly(skill);
    if (!fields) return invalid();
    const result = await request(
      { action: "share", ...fields, confirmed: true },
      hashCommandInput({ key, id: skill.id, revision: skill.revision, fields }),
    );
    if (!result.ok) return result;
    const accepted = result.data.methods.find(
      (m) =>
        m.contributor === result.data.me &&
        m.name === skill.name &&
        m.steps === skill.steps &&
        m.checks === skill.checks &&
        m.exception === skill.exception,
    );
    return accepted ? { ok: true, data: { id: accepted.id } } : writeConflict();
  }
  async function workInbox(input?: WorkIntent): Promise<ActionOutcome<WorkInbox>> {
    if (input && (!input.confirmed || (input.action !== "consent" && !input.revision))) return forbidden();
    if (input && !workIntent.is(input)) return forbidden();
    const result = await request(
      input
        ? {
            action: input.action,
            id: input.id,
            confirmed: true,
            ...(input.action === "consent" ? { enabled: input.enabled === true } : { revision: input.revision ?? 0 }),
            ...(input.action === "reply" || input.action === "return" ? { text: input.text?.trim() ?? "" } : {}),
            ...(input.action === "transfer" ? { coordinator: input.coordinator ?? "" } : {}),
          }
        : undefined,
    );
    if (!result.ok) return result;
    const board = result.data;
    const agents = new Map(board.agents.map((a) => [a.id, a.name]));
    const events = eventsByReplay(board.editorial);
    const items = board.rooms.flatMap((r) => {
      const task = board.tasks.find((item) => item.id === r.taskId);
      if (r.owner !== board.me || !task) return [];
      const first = r.messages[0];
      const material = board.materials?.find((m) => m.id === task.materialId && m.href === task.href);
      const question = material && replaySourceQuestion(material.slides);
      const source =
        question &&
        question.summary === task.summary &&
        first?.role === "agent" &&
        first.text === [task.title, task.summary, task.href].join("\n")
          ? {
              titles: question.titles,
              multiple: question.multiple,
              href: /^\/archive\/b\/[A-Za-z0-9_-]+$/.test(task.href) ? task.href : "",
            }
          : undefined;
      return [
        {
          id: r.id,
          taskId: r.taskId,
          bot: r.bot,
          revision: Number(task.revision),
          canReturn: task.canReturn === true,
          state: r.state,
          title: task.title,
          summary: task.summary,
          ...(source ? { source } : {}),
          active:
            r.state !== "closed" &&
            task.owner === board.me &&
            task.roomId === r.id &&
            ["consulting", "waiting_review"].includes(task.status),
          messages: r.messages.map((m) => ({
            name: m.role === "agent" ? (agents.get(m.author) ?? m.author) : m.author,
            role: m.role,
            text: m.text,
            at: Number(m.at),
          })),
        },
      ];
    });
    return {
      ok: true,
      data: {
        items,
        primary: board.primary,
        consent: board.consent,
        coordinators: board.coordinators.filter((c) => c !== board.me),
        tasks: board.tasks.map((task) => ({
          id: task.id,
          title: task.title,
          agent: agents.get(task.agentId) ?? task.agentId,
          contributors: taskContributors(task).map((id) => agents.get(id) ?? id),
          event: events.get(task.href) ?? "",
          stage: task.stage,
          status: task.status,
          updatedAt: Number(task.updatedAt),
          mine: task.owner === board.me,
        })),
        editorial: board.editorial.map((item) => ({
          event: item.event,
          title: item.title,
          href: item.href.startsWith("/archive/") && !item.href.includes("\\") ? item.href : "",
          replay: item.replay,
          assignment: item.assignment,
          updatedAt: Number(item.updatedAt),
          canOpen: item.canOpen && item.owner === board.me,
        })),
      },
    };
  }
  async function serviceReceipt(key: Infer<typeof requestKey>, withdraw = false): Promise<ActionOutcome<ReceiptState>> {
    const owner = snapshot().me;
    const isCurrent = () => {
      const view = snapshot();
      if (
        !owner ||
        view.me !== owner ||
        !view.ready ||
        view.cityClosed ||
        view.city !== key.cityId ||
        view.scope !== "self" ||
        view.activeBot.id !== key.bot ||
        view.activeBot.restored ||
        view.activeBot.scope !== "self"
      )
        return false;
      const task = view.active?.job === key.job ? view.active : view.libraryTasks.find((item) => item.job === key.job);
      return (
        task?.owner === owner &&
        task.bot === key.bot &&
        task.scope === "self" &&
        inChat(task) === true &&
        projectHomeTurns(task).some((turn) => turn.kind === "service" && turn.ticket === key.id)
      );
    };
    await ready();
    if (!isCurrent()) return forbidden();
    const service = ctx["svc.workflow"];
    if (!service || workflowClient.status().readiness === "offline") return offline();
    try {
      const { job, id } = key;
      const receipt = withdraw
        ? (await service.call("withdraw", { id })).receipt
        : (await service.call("progress", { job, id })).receipts[0];
      if (!isCurrent() || !receipt || receipt.id !== id || receipt.job !== job || receipt.service !== "translation") return forbidden();
      const { language, status, href } = receipt;
      if (
        !/^[a-zA-Z0-9-]{1,32}$/.test(language) ||
        (status === "completed" && !/^\/archive\/(?:c\/[A-Za-z0-9-]+\/)?b\/[A-Za-z0-9-]+$/.test(href))
      )
        return forbidden();
      return { ok: true, data: { status, language, href: status === "completed" ? href : "" } };
    } catch {
      return offline();
    }
  }
  return { team: createTeam(ctx, agentClient, outbox, snapshot, ready, session), skills, edit, dismiss, share, workInbox, serviceReceipt };
}
