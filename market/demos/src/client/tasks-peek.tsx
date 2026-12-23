import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { type FormEvent, type ReactNode, useMemo, useState } from "react";
import { delegatedJobs } from "../chat.ts";
import { botPreviewText, type DemosBot, type DemosPlanStep, type DemosSnapshot, type DemosTaskDetail, isPlainRecord } from "../model.ts";
import { type CollaborationTurn, type DemosHomeTurn, parseEventJson, projectHomeTurns, resolveLiveActivityStatus } from "../turns.ts";
import { projectWorkLogs, type WorkLog } from "../work-log.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosFace, type DemosProps, type DemosTranslator, liveActivityLabel, outcomeErrorMessage } from "./shared.ts";
import { WorkSteps } from "./work-log.tsx";
import "./tasks-peek.css";

interface PeekTaskItem {
  readonly id: string;
  readonly job: string;
  readonly steerJob?: string | undefined;
  readonly title: string;
  readonly bot: DemosBot;
  readonly state: "queued" | "running" | "waiting_approval" | "done" | "failed" | "stopped";
  readonly active: boolean;
  readonly statusLabel: string;
  readonly plan: readonly DemosPlanStep[];
  readonly log?: WorkLog | undefined;
  readonly updatedAt: number;
}

function normalizeTaskState(raw: string): PeekTaskItem["state"] {
  if (raw === "queued" || raw === "running" || raw === "waiting_approval" || raw === "failed" || raw === "stopped") return raw;
  return "done";
}

function peerWorkTitle(trigger: Record<string, unknown> | undefined, snap: DemosSnapshot, t: DemosTranslator): string {
  const pw = trigger && isPlainRecord(trigger.peerWork) ? trigger.peerWork : undefined;
  if (!pw || !Array.isArray(pw.members)) return "";
  const parts: string[] = [];
  for (const item of pw.members) {
    if (!isPlainRecord(item)) continue;
    const botId = typeof item.bot === "string" ? item.bot.trim() : "";
    const member = botId ? snap.bots.find((b) => b.scope === "self" && b.id === botId) : undefined;
    const rawName = typeof item.name === "string" && item.name.trim() ? item.name.trim() : "";
    const name = member ? botTitleOf(member, t) : rawName;
    const brief = typeof item.brief === "string" ? item.brief.replace(/\s+/g, " ").trim() : "";
    if (name && brief) parts.push(`${name}: ${brief}`);
    else if (name) parts.push(name);
    else if (brief) parts.push(brief);
  }
  return parts.join(" · ");
}

function collaborationTitle(
  turn: CollaborationTurn,
  snap: DemosSnapshot,
  viewer: { owner: string; bot: string },
  t: DemosTranslator,
): { readonly title: string; readonly bot?: DemosBot | undefined } {
  const parts: string[] = [];
  let primaryBot: DemosBot | undefined;
  for (const part of turn.participants) {
    const member = snap.bots.find((b) => b.scope === "self" && b.id === part.bot && !b.restored);
    if (!primaryBot && member) primaryBot = member;
    const name = part.name && part.name !== part.bot ? part.name : member ? botTitleOf(member, t) : part.name;
    const exchange = turn.read(part.bot, viewer);
    const brief = exchange?.request.replace(/\s+/g, " ").trim() ?? "";
    parts.push(brief ? `${name}: ${brief}` : name);
  }
  return { title: parts.join(" · "), bot: primaryBot };
}

function projectPeekTasks(input: {
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot?: DemosTaskDetail | undefined;
  readonly turns: readonly DemosHomeTurn[];
  readonly rows: readonly { readonly task: DemosTaskDetail; readonly turn: DemosHomeTurn }[];
  readonly knownAppIds: ReadonlySet<string>;
  readonly appLabelOf: (app: string) => string;
  readonly t: DemosTranslator;
}): readonly PeekTaskItem[] {
  const { snap, activeForCurrentBot, turns, rows, knownAppIds, appLabelOf, t } = input;
  if (!snap.me || snap.scope !== "self" || snap.activeBot.scope !== "self" || snap.activeBot.restored) return [];

  const viewer = { owner: snap.me, bot: snap.activeBot.id };
  const parentJobs = new Set<string>();
  const linkedChildIds = new Set<string>();
  const collabByChild = new Map<string, CollaborationTurn>();
  const activeInlineCollabs: CollaborationTurn[] = [];

  const inspectParent = (parent: DemosTaskDetail, parentTurns: readonly DemosHomeTurn[]) => {
    parentJobs.add(parent.job);
    for (const childId of delegatedJobs(parent)) {
      if (childId !== activeForCurrentBot?.job) linkedChildIds.add(childId);
    }
    for (const turn of parentTurns) {
      if (turn.kind !== "collaboration") continue;
      if (turn.child && turn.child !== activeForCurrentBot?.job) {
        linkedChildIds.add(turn.child);
        collabByChild.set(turn.child, turn);
      } else if (
        parent.job === activeForCurrentBot?.job &&
        turn.participants.some((p) => p.status === "working" || p.status === "waiting")
      ) {
        activeInlineCollabs.push(turn);
      }
    }
  };

  if (activeForCurrentBot) inspectParent(activeForCurrentBot, turns);
  const seenParents = new Set<string>(activeForCurrentBot ? [activeForCurrentBot.job] : []);
  for (const row of rows) {
    if (seenParents.has(row.task.job)) continue;
    if (row.task.owner !== snap.me || row.task.bot !== snap.activeBot.id || row.task.scope !== "self") continue;
    seenParents.add(row.task.job);
    inspectParent(row.task, projectHomeTurns(row.task));
  }

  const out: PeekTaskItem[] = [];
  const seenJobs = new Set<string>();

  for (const task of snap.libraryTasks) {
    if (
      task.owner !== snap.me ||
      task.bot !== snap.activeBot.id ||
      task.scope !== "self" ||
      task.accessError ||
      task.job === activeForCurrentBot?.job ||
      seenJobs.has(task.job)
    )
      continue;

    const latestRoutine = task.events.findLast((ev) => ev.kind === "routine");
    const trigger = latestRoutine ? parseEventJson(latestRoutine.data) : undefined;
    const waitingForMaterials = task.state === "queued" && isPlainRecord(trigger?.waitingFor);
    const state = normalizeTaskState(task.state);
    const active = (state === "queued" || state === "running" || state === "waiting_approval") && !waitingForMaterials;
    const linked = linkedChildIds.has(task.job) || (typeof trigger?.parentJob === "string" && parentJobs.has(trigger.parentJob));
    if (!active && !linked) continue;

    seenJobs.add(task.job);
    const collab = collabByChild.get(task.job);
    const collabMeta = collab ? collaborationTitle(collab, snap, viewer, t) : undefined;
    const rawTitle =
      collabMeta?.title ||
      peerWorkTitle(trigger, snap, t) ||
      (typeof trigger?.eventTitle === "string" && trigger.eventTitle.trim()) ||
      (typeof trigger?.name === "string" && trigger.name.trim()) ||
      botPreviewText(task.ask, task.job) ||
      t("Task in progress");
    const title = rawTitle.length > 120 ? `${rawTitle.slice(0, 119).trimEnd()}…` : rawTitle;

    const childTurns = projectHomeTurns(task);
    const logTurns: readonly DemosHomeTurn[] = childTurns.some((ct) => ct.kind === "user" || ct.kind === "routine")
      ? childTurns
      : [
          {
            id: `peek-${task.job}`,
            kind: "routine",
            seq: 0,
            at: task.createdAt || task.updatedAt,
            name: title,
            triggerKind: "schedule",
            manual: true,
          },
        ];
    const logs = projectWorkLogs(task, logTurns, snap.me, knownAppIds);
    const log = [...logs.values()].at(-1);

    const statusLabel = active
      ? state === "waiting_approval"
        ? t("Waiting for approval")
        : (() => {
            const live = resolveLiveActivityStatus(task, childTurns, knownAppIds);
            return live.labelText ?? liveActivityLabel(live.labelKey, t, live.app ? appLabelOf(live.app) : undefined);
          })()
      : state === "failed"
        ? t("Failed")
        : state === "stopped"
          ? t("Stopped")
          : t("Completed");

    out.push({
      id: task.job,
      job: task.job,
      steerJob: active ? task.job : undefined,
      title,
      bot: collabMeta?.bot ?? snap.activeBot,
      state,
      active,
      statusLabel,
      plan: task.plan,
      log,
      updatedAt: task.updatedAt || task.createdAt,
    });
  }

  for (const [childJob, collab] of collabByChild) {
    if (seenJobs.has(childJob)) continue;
    const isWorking = collab.participants.some((p) => p.status === "working" || p.status === "waiting");
    if (!isWorking) continue;
    seenJobs.add(childJob);
    const meta = collaborationTitle(collab, snap, viewer, t);
    out.push({
      id: childJob,
      job: childJob,
      steerJob: childJob,
      title: meta.title || t("Task in progress"),
      bot: meta.bot ?? snap.activeBot,
      state: "running",
      active: true,
      statusLabel: t("Working…"),
      plan: [],
      updatedAt: collab.at,
    });
  }

  const parentActive = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  for (const collab of activeInlineCollabs) {
    for (const part of collab.participants) {
      if (part.status !== "working" && part.status !== "waiting") continue;
      const itemId = `${collab.id}:${part.bot}`;
      if (seenJobs.has(itemId)) continue;
      seenJobs.add(itemId);
      const member = snap.bots.find((b) => b.scope === "self" && b.id === part.bot && !b.restored);
      const name = part.name && part.name !== part.bot ? part.name : member ? botTitleOf(member, t) : part.name;
      const brief = collab.read(part.bot, viewer)?.request.replace(/\s+/g, " ").trim() ?? "";
      const rawTitle = brief ? `${name}: ${brief}` : name;
      out.push({
        id: itemId,
        job: activeForCurrentBot?.job ?? itemId,
        steerJob: parentActive ? activeForCurrentBot?.job : undefined,
        title: rawTitle.length > 120 ? `${rawTitle.slice(0, 119).trimEnd()}…` : rawTitle,
        bot: member ?? snap.activeBot,
        state: part.status === "waiting" ? "queued" : "running",
        active: true,
        statusLabel: part.status === "waiting" ? t("Waiting") : t("Working…"),
        plan: [],
        updatedAt: collab.at,
      });
    }
  }

  out.sort((a, b) => (a.active !== b.active ? (a.active ? -1 : 1) : b.updatedAt - a.updatedAt));
  return out.slice(0, 8);
}

export function TasksPeek({
  snap,
  activeForCurrentBot,
  turns,
  rows,
  knownAppIds,
  appLabelOf,
  steer,
  toast,
  t,
}: {
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot?: DemosTaskDetail | undefined;
  readonly turns: readonly DemosHomeTurn[];
  readonly rows: readonly { readonly task: DemosTaskDetail; readonly turn: DemosHomeTurn }[];
  readonly knownAppIds: ReadonlySet<string>;
  readonly appLabelOf: (app: string) => string;
  readonly steer: DemosFace["steer"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}): ReactNode {
  const [open, setOpen] = useState(false);
  const [drafts, setDrafts] = useState<Readonly<Record<string, string>>>({});
  const [sendingId, setSendingId] = useState<string>();
  const [steeredIds, setSteeredIds] = useState<Readonly<Record<string, boolean>>>({});

  const items = useMemo(
    () => projectPeekTasks({ snap, activeForCurrentBot, turns, rows, knownAppIds, appLabelOf, t }),
    [snap, activeForCurrentBot, turns, rows, knownAppIds, appLabelOf, t],
  );
  const activeCount = items.filter((item) => item.active).length;
  if (activeCount === 0 && !(open && items.length > 0)) return null;

  const botName = botTitleOf(snap.activeBot, t);
  const triggerLabel =
    activeCount === 1
      ? t("{name} · {count} active task", { name: botName, count: 1 })
      : t("{name} · {count} active tasks", { name: botName, count: Math.max(1, activeCount) });

  const submitSteer = async (e: FormEvent, item: PeekTaskItem): Promise<void> => {
    e.preventDefault();
    const targetJob = item.steerJob;
    const text = (drafts[item.id] ?? "").trim();
    if (!targetJob || !text || sendingId || snap.busy || snap.cityClosed || snap.mode !== "agent") return;
    if (containsTelegramToken(text)) {
      toast(t("Use Connect Apps to enter your Telegram token."), true);
      return;
    }
    setSendingId(item.id);
    try {
      const res = await steer({ job: targetJob, text });
      if (!res.ok) {
        toast(outcomeErrorMessage(res, t("Couldn’t send message. Try again.")), true);
        return;
      }
      setDrafts((prev) => ({ ...prev, [item.id]: "" }));
      setSteeredIds((prev) => ({ ...prev, [item.id]: true }));
    } finally {
      setSendingId(undefined);
    }
  };

  return (
    <div className="dm-tasks-peek-bar">
      {activeCount > 0 ? (
        <button
          type="button"
          className="dm-tasks-peek-trigger"
          data-tasks-peek-trigger={snap.activeBot.id}
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => setOpen(true)}
        >
          <span className="dm-tasks-peek-dot" aria-hidden="true" />
          <span className="dm-tasks-peek-label" dir="auto">
            {triggerLabel}
          </span>
          <DrawerIcon icon="chevron" />
        </button>
      ) : null}

      {open ? (
        <Sheet
          open
          title={t("Task Thread")}
          closeLabel={t("Close")}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) setOpen(false);
          }}
          className="dm-tasks-peek-sheet"
        >
          <div className="dm-tasks-peek-list" data-tasks-peek-sheet={snap.activeBot.id}>
            {items.map((item) => {
              const draft = drafts[item.id] ?? "";
              const isSending = sendingId === item.id;
              return (
                <article key={item.id} className="dm-tasks-peek-card" data-peek-task={item.job} data-state={item.state}>
                  <div className="dm-tasks-peek-head">
                    <div className="dm-tasks-peek-identity">
                      <BotAvatar bot={item.bot} state={item.active ? "working" : "idle"} className="dm-tasks-peek-avatar" />
                      <strong className="dm-tasks-peek-title" dir="auto">
                        {item.title}
                      </strong>
                    </div>
                    <div className="dm-acts">
                      {steeredIds[item.id] ? (
                        <span className="dm-badge" data-steer-status="steered">
                          {t("Steered")}
                        </span>
                      ) : null}
                      <span className="dm-badge" data-tone={item.active ? "ok" : item.state === "failed" ? "warn" : undefined}>
                        {item.statusLabel}
                      </span>
                    </div>
                  </div>

                  {item.plan.length > 0 ? (
                    <ul className="dm-tasks-peek-plan">
                      {(() => {
                        const seenSteps = new Map<string, number>();
                        return item.plan.map((step) => {
                          const count = (seenSteps.get(step.title) ?? 0) + 1;
                          seenSteps.set(step.title, count);
                          return (
                            <li key={`${step.title}:${count}`} data-plan-status={step.status} dir="auto">
                              {step.status === "done" ? "✓ " : step.status === "in_progress" ? "• " : "○ "}
                              {step.title}
                            </li>
                          );
                        });
                      })()}
                    </ul>
                  ) : null}

                  {item.log ? (
                    <div className="dm-worklog dm-tasks-peek-steps">
                      <WorkSteps log={item.log} appLabel={appLabelOf} t={t} />
                    </div>
                  ) : null}

                  {item.active && item.steerJob && !snap.cityClosed && snap.mode === "agent" ? (
                    <form className="dm-tasks-peek-steer" onSubmit={(e) => void submitSteer(e, item)}>
                      <input
                        type="text"
                        className="dm-tasks-peek-input"
                        dir="auto"
                        aria-label={t("Steer task")}
                        placeholder={t("Add an instruction…")}
                        maxLength={4000}
                        value={draft}
                        disabled={isSending || snap.busy}
                        onChange={(e) => {
                          const value = e.currentTarget.value;
                          setDrafts((prev) => ({ ...prev, [item.id]: value }));
                        }}
                      />
                      <Button type="submit" variant="primary" disabled={!draft.trim() || isSending || snap.busy}>
                        {t("Send")}
                      </Button>
                    </form>
                  ) : null}
                </article>
              );
            })}
          </div>
        </Sheet>
      ) : null}
    </div>
  );
}
