import { cityWorkStatus } from "@pol/app-kit";
import type { NamesSnapshot } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { assignedRecaps } from "../chat.ts";
import type { DemosSnapshot } from "../model.ts";
import type { MailItem } from "../team.ts";
import { isMailTool, parseEventJson } from "../turns.ts";
import { projectDemosHandoffs, type RoutedMailItem, resolvePrimaryBotId, type WorkInbox, type WorkIntent } from "../work.ts";
import { BotSkills } from "./bot-skills.tsx";
import { botTitleOf, type DemosProps, type DemosTranslator } from "./shared.ts";
import { PrivateSkills, type SkillsFace } from "./work-skills.tsx";
import "./work.css";

type Panel = { kind: "catalog"; cityAgent?: string; keepManage?: boolean } | { kind: "skills" };
type WorkFace = SkillsFace & Pick<DemosProps, "work" | "actions" | "home" | "configure">;
type WorkApi = NonNullable<DemosProps["work"]>;
type MailActionInput = Omit<Parameters<WorkApi["teamAction"]>[0], "cityId" | "owner" | "confirmed">;
type Decision = WorkIntent["action"];

const REVIEW_REFRESH_MS = 60_000;
const ACTIVE_WORK_ROOM_REFRESH_MS = 8_000;
const RUNNING_MAIL_REFRESH_MS = 6_000;
const WORKFLOW_WAIT_TIMEOUT_MS = 25_000;

export function useWorkPanel(props: WorkFace, snap: DemosSnapshot, ready: boolean, search: string) {
  const [panel, setPanel] = useState<Panel>();
  const { actions, t } = props;
  const active = ready && snap.me && snap.city && snap.canManageCity && !snap.cityClosed;
  const open = (next: Panel) => {
    actions.setDrawerOpen(false);
    if (!(next.kind === "catalog" && next.keepManage)) actions.setShareMenuOpen(false);
    actions.setAllAgentsOpen(false);
    setPanel(next);
  };
  useEffect(() => {
    if (!active) {
      setPanel(undefined);
      return;
    }
    const params = new URLSearchParams(search);
    if (params.get("citySkills")) setPanel({ kind: "catalog", cityAgent: params.get("citySkills") ?? "" });
    else if (params.get("skills") === "1") setPanel({ kind: "skills" });
    else setPanel(undefined);
  }, [active, search]);
  if (!active || !props.work) return {};
  const close = () => {
    setPanel(undefined);
    const params = new URLSearchParams(search);
    if (params.has("citySkills") || params.has("skills")) props.go(props.home ? "/" : "/demos");
  };
  const dialog =
    panel?.kind === "catalog" ? (
      <BotSkills
        key={JSON.stringify([snap.city, snap.me, !!panel.cityAgent, panel.cityAgent ?? snap.activeBot.id])}
        api={props.work}
        t={t}
        snap={snap}
        {...(panel.cityAgent ? { cityAgent: panel.cityAgent } : {})}
        close={panel.cityAgent || panel.keepManage ? close : () => open({ kind: "skills" })}
      />
    ) : panel?.kind === "skills" ? (
      <PrivateSkills
        onCatalog={() => open({ kind: "catalog" })}
        key={JSON.stringify([snap.city, snap.me, snap.activeBot.id])}
        api={props.work}
        props={props}
        snap={snap}
        close={close}
      />
    ) : null;
  return {
    dialog,
    panelOpen: Boolean(panel),
    showSkills: () => open({ kind: "skills" }),
    showBotSkills: () => open({ kind: "catalog" }),
    showManageBotSkills: () => open({ kind: "catalog", keepManage: true }),
  };
}

function countMailToolResults(snap: DemosSnapshot): number {
  const entries = snap.active?.entries;
  if (entries?.length) {
    let count = 0;
    for (const entry of entries) {
      if (entry.kind === "tool_result" && isMailTool(entry.tool)) count += 1;
    }
    return count;
  }
  const events = snap.active?.events;
  if (!events?.length) return 0;
  let count = 0;
  for (const ev of events) {
    if (ev.kind === "tool_result" && isMailTool(parseEventJson(ev.data)?.tool)) count += 1;
  }
  return count;
}

function displayPerson(names: NamesSnapshot, did: string): string {
  const name = names.of(did).trim();
  if (name && !name.startsWith("did:")) return name;
  const handle = names.handle(did)?.trim();
  if (handle) return `@${handle.replace(/^@+/, "")}`;
  return did;
}

export function useDemosHandoffs({
  work,
  snap,
  ready,
  openedWorkRoomId,
  focusedEventRef,
}: {
  readonly work: DemosProps["work"];
  readonly snap: DemosSnapshot;
  readonly ready: boolean;
  readonly openedWorkRoomId?: string | undefined;
  readonly focusedEventRef?: string | undefined;
}) {
  const cityId = snap.city ?? "";
  const owner = snap.me ?? "";
  const scopeKey = cityId && owner ? `${cityId}\n${owner}` : "";
  const canSync = Boolean(ready && scopeKey && snap.canManageCity && !snap.cityClosed && !snap.syncingHistory && work);
  const workflowWaiting = snap.workflowReadiness !== undefined ? snap.workflowReadiness !== "ready" : Boolean(snap.waitingForWorkflow);

  const [mailState, setMailState] = useState<{ readonly scope: string; readonly items?: readonly MailItem[] } | undefined>(() => {
    const items = canSync ? work?.peekTeamInbox?.({ cityId, owner }) : undefined;
    return items ? { scope: scopeKey, items } : undefined;
  });
  const [dismissedState, setDismissedState] = useState<{ readonly scope: string; readonly ids: ReadonlySet<string> }>();
  const [workState, setWorkState] = useState<{ readonly scope: string; readonly data?: WorkInbox; readonly failed: boolean } | undefined>(
    () => {
      const cached = canSync && !workflowWaiting ? work?.peekWorkInbox?.(cityId) : undefined;
      return cached ? { scope: scopeKey, data: cached, failed: false } : undefined;
    },
  );

  const mailGen = useRef(0);
  const mailReading = useRef(false);
  const mailQueued = useRef(false);
  const workGen = useRef(0);
  const workReading = useRef(false);
  const retryWorkRef = useRef<(() => void) | undefined>(undefined);

  const teamInbox = work?.teamInbox;
  const peekTeamInbox = work?.peekTeamInbox;
  const teamAction = work?.teamAction;
  const workInbox = work?.workInbox;
  const peekWorkInbox = work?.peekWorkInbox;
  const workDecision = work?.workDecision;
  const onWake = work?.onWake;

  const refreshMail = useCallback(
    async (queueIfBusy = true) => {
      if (!canSync || !teamInbox) return;
      if (mailReading.current) {
        if (queueIfBusy) mailQueued.current = true;
        return;
      }
      const gen = mailGen.current;
      mailReading.current = true;
      try {
        do {
          mailQueued.current = false;
          const res = await teamInbox({ cityId, owner }).catch(() => undefined);
          if (gen !== mailGen.current) return;
          setMailState(res?.ok ? { scope: scopeKey, items: res.data.items } : { scope: scopeKey });
        } while (mailQueued.current && gen === mailGen.current);
      } finally {
        mailReading.current = false;
      }
    },
    [canSync, teamInbox, cityId, owner, scopeKey],
  );

  useEffect(() => {
    ++mailGen.current;
    mailReading.current = false;
    mailQueued.current = false;
    if (!canSync || !teamInbox) return;
    const run = () => {
      if (typeof document === "undefined" || !document.hidden) void refreshMail();
    };
    void refreshMail();
    const off = onWake?.(run);
    return () => {
      ++mailGen.current;
      mailReading.current = false;
      mailQueued.current = false;
      off?.();
    };
  }, [canSync, teamInbox, refreshMail, onWake]);

  const activeMailJob = snap.active?.job;
  const liveMailToolResults = countMailToolResults(snap);
  const prevMailJob = useRef<string | undefined>(undefined);
  const prevMailToolResults = useRef(0);
  useEffect(() => {
    const shouldRefresh =
      activeMailJob !== prevMailJob.current ? liveMailToolResults > 0 : liveMailToolResults > prevMailToolResults.current;
    prevMailJob.current = activeMailJob;
    prevMailToolResults.current = liveMailToolResults;
    if (shouldRefresh) {
      void refreshMail();
    }
  }, [activeMailJob, liveMailToolResults, refreshMail]);

  const currentMailItems = canSync ? (mailState?.scope === scopeKey ? mailState.items : peekTeamInbox?.({ cityId, owner })) : undefined;
  const hasRunningIncomingMail = Boolean(
    currentMailItems?.some((item) => item.to === owner && item.from !== owner && item.state === "running"),
  );
  useEffect(() => {
    if (!canSync || !hasRunningIncomingMail) return;
    const timer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) void refreshMail(false);
    }, RUNNING_MAIL_REFRESH_MS);
    return () => clearInterval(timer);
  }, [canSync, hasRunningIncomingMail, refreshMail]);

  const actMail = useCallback(
    async (input: MailActionInput): Promise<{ ok: true } | { ok: false; messageKey: string }> => {
      if (!canSync || !teamAction) return { ok: false, messageKey: "Couldn’t reach the assistant. Try again." };
      ++mailGen.current;
      mailReading.current = false;
      mailQueued.current = false;
      try {
        const res = await teamAction({ ...input, cityId, owner, confirmed: true });
        if (!res.ok) return { ok: false, messageKey: res.error.messageKey };
        setMailState((prev) => {
          const list = prev?.scope === scopeKey ? (prev.items ?? []) : (peekTeamInbox?.({ cityId, owner }) ?? []);
          return { scope: scopeKey, items: [res.data, ...list.filter((i) => i.id !== res.data.id)] };
        });
        return { ok: true };
      } catch {
        return { ok: false, messageKey: "Couldn’t reach the assistant. Try again." };
      }
    },
    [canSync, teamAction, peekTeamInbox, cityId, owner, scopeKey],
  );

  const dismissCheck = useCallback(
    (id: string) => {
      if (!scopeKey) return;
      setDismissedState((prev) => {
        const next = new Set(prev?.scope === scopeKey ? prev.ids : []);
        next.add(id);
        return { scope: scopeKey, ids: next };
      });
    },
    [scopeKey],
  );

  const hasOpenWorkRoom = Boolean(openedWorkRoomId);
  useEffect(() => {
    const request = ++workGen.current;
    workReading.current = false;
    if (!canSync || !workInbox) {
      retryWorkRef.current = undefined;
      return;
    }
    if (workflowWaiting) {
      setWorkState({ scope: scopeKey, failed: false });
      if (!hasOpenWorkRoom) {
        retryWorkRef.current = undefined;
        return;
      }
      const armTimeout = () =>
        setTimeout(() => {
          if (request === workGen.current) setWorkState({ scope: scopeKey, failed: true });
        }, WORKFLOW_WAIT_TIMEOUT_MS);
      let timer = armTimeout();
      retryWorkRef.current = () => {
        setWorkState({ scope: scopeKey, failed: false });
        void workInbox({ cityId }).catch(() => undefined);
        clearTimeout(timer);
        timer = armTimeout();
      };
      return () => {
        retryWorkRef.current = undefined;
        clearTimeout(timer);
      };
    }

    const readWork = async () => {
      if (workReading.current || request !== workGen.current) return;
      workReading.current = true;
      try {
        const res = await workInbox({ cityId }).catch(() => undefined);
        if (request !== workGen.current) return;
        setWorkState(res?.ok ? { scope: scopeKey, data: res.data, failed: false } : { scope: scopeKey, failed: true });
      } finally {
        workReading.current = false;
      }
    };

    retryWorkRef.current = () => {
      setWorkState((prev) => (prev?.scope === scopeKey ? { ...prev, failed: false } : { scope: scopeKey, failed: false }));
      void readWork();
    };
    void readWork();
    const wakeHandler = () => {
      if (typeof document === "undefined" || !document.hidden) void readWork();
    };
    const off = onWake?.(wakeHandler);
    const intervalMs = hasOpenWorkRoom ? ACTIVE_WORK_ROOM_REFRESH_MS : REVIEW_REFRESH_MS;
    const timer = setInterval(() => {
      if (typeof document === "undefined" || !document.hidden) void readWork();
    }, intervalMs);
    return () => {
      ++workGen.current;
      workReading.current = false;
      retryWorkRef.current = undefined;
      off?.();
      clearInterval(timer);
    };
  }, [canSync, workInbox, cityId, scopeKey, workflowWaiting, hasOpenWorkRoom, onWake]);

  const actWork = useCallback(
    async (input: Omit<WorkIntent, "confirmed">): Promise<{ ok: true; data: WorkInbox } | { ok: false }> => {
      if (!canSync || !workDecision) return { ok: false };
      ++workGen.current;
      workReading.current = false;
      try {
        const res = await workDecision({ ...input, confirmed: true });
        if (!res.ok) return { ok: false };
        setWorkState({ scope: scopeKey, data: res.data, failed: false });
        return { ok: true, data: res.data };
      } catch {
        return { ok: false };
      }
    },
    [canSync, workDecision, scopeKey],
  );

  const currentWorkData =
    canSync && !workflowWaiting ? (workState?.scope === scopeKey ? workState.data : peekWorkInbox?.(cityId)) : undefined;
  const workFailed = Boolean(canSync && workState?.scope === scopeKey && workState.failed);
  const dismissedIds = dismissedState?.scope === scopeKey ? dismissedState.ids : undefined;

  const projected = useMemo(
    () =>
      projectDemosHandoffs({
        snap,
        mailItems: currentMailItems,
        dismissedCheckIds: dismissedIds,
        workData: currentWorkData,
        openedWorkRoomId,
        focusedEventRef,
      }),
    [snap, currentMailItems, dismissedIds, currentWorkData, openedWorkRoomId, focusedEventRef],
  );

  return {
    ...projected,
    workData: currentWorkData,
    workWaiting: workflowWaiting,
    workFailed,
    retryWorkRead: () => retryWorkRef.current?.(),
    refreshMail,
    actMail,
    dismissCheck,
    actWork,
  };
}

type EscalatedWorkTask = Omit<WorkInbox["tasks"][number], "owner"> & {
  readonly coordinator?: string | undefined;
  readonly owner?: string | undefined;
};

type EscalatedWorkRoom = Omit<WorkInbox["items"][number], "owner"> & {
  readonly coordinator?: string | undefined;
  readonly owner?: string | undefined;
};

type EscalatedWorkInbox = Omit<WorkInbox, "tasks" | "items"> & {
  readonly tasks: readonly EscalatedWorkTask[];
  readonly items: readonly EscalatedWorkRoom[];
};

function resolveWaitingTarget(input: {
  readonly me: string;
  readonly owner: string | undefined;
  readonly names: NamesSnapshot;
}): { readonly id: string; readonly name: string } | null {
  const target = input.owner?.trim() ?? "";
  if (!target || target === input.me) return null;
  const label = displayPerson(input.names, target);
  return { id: target, name: label.startsWith("did:") ? "" : label };
}

function transferTargetsFor(coordinators: readonly string[], currentOwner: string | undefined): readonly string[] {
  const excluded = currentOwner?.trim() ?? "";
  return coordinators.filter((c) => Boolean(c) && c !== excluded);
}

function coordinatorOptionLabel(names: NamesSnapshot, did: string, me: string, t: DemosTranslator): string {
  const label = displayPerson(names, did);
  if (did === me && label.startsWith("did:")) return t("You");
  return label;
}

export function WorkRoomStage({
  roomId,
  data,
  waiting,
  failed,
  onRetry,
  actWork,
  snap,
  names,
  go,
  t,
}: {
  readonly roomId: string;
  readonly data: EscalatedWorkInbox | undefined;
  readonly waiting: boolean;
  readonly failed: boolean;
  readonly onRetry: () => void;
  readonly actWork: (input: Omit<WorkIntent, "confirmed">) => Promise<{ ok: true; data: WorkInbox } | { ok: false }>;
  readonly snap: DemosSnapshot;
  readonly names: NamesSnapshot;
  readonly go: DemosProps["go"];
  readonly t: DemosTranslator;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const runningRef = useRef(false);
  const [error, setError] = useState("");
  const [text, setText] = useState("");
  const [next, setNext] = useState("");
  const [approved, setApproved] = useState<string>();
  const [transferred, setTransferred] = useState<{ readonly stamp: string; readonly coordinator: string }>();

  const room = waiting ? undefined : data?.items.find((item) => item.id === roomId);
  const roomTask = room ? data?.tasks.find((item) => item.id === room.taskId) : undefined;
  const source = room?.source;
  const stamp = room ? JSON.stringify([room.id, room.revision]) : "";
  const roomOpen = room
    ? room.state !== "closed" &&
      (!roomTask || ["consulting", "waiting_review", "needs_attention"].includes(roomTask.status) || room.state === "human")
    : false;
  const activeTransfer = transferred?.stamp === stamp ? transferred.coordinator : undefined;
  const roomOwner =
    activeTransfer ?? roomTask?.coordinator ?? roomTask?.owner ?? room?.coordinator ?? room?.owner ?? (roomTask?.mine ? snap.me : "");
  const waitingOn =
    room && roomOpen
      ? resolveWaitingTarget({
          me: snap.me,
          owner: roomOwner,
          names,
        })
      : null;
  const transferTargets = room && roomOpen ? transferTargetsFor(data?.coordinators ?? [], roomOwner) : [];

  const send = async (action: Decision) => {
    const canAct = action === "transfer" ? Boolean(room && roomOpen) : Boolean(room?.active && !waitingOn);
    if (!data || !canAct || !room || busy || runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError("");
    try {
      const targetCoordinator = next;
      const res = await actWork({
        action,
        id: room.taskId,
        revision: room.revision,
        ...(action === "reply" || action === "return" ? { text: text.trim() } : {}),
        ...(action === "transfer" ? { coordinator: targetCoordinator } : {}),
      });
      if (!res.ok) {
        setError(t("Review the latest task and try again."));
        return;
      }
      if (action === "transfer" && targetCoordinator) setTransferred({ stamp, coordinator: targetCoordinator });
      setText("");
      setNext("");
      setApproved(undefined);
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  };

  return (
    <main className="dm-stage dm-room dm-work-stage" data-work-stage={roomId}>
      <div className="dm-room-log">
        <div className="dm-room-thread dm-work">
          {waiting || (!data && !failed) ? (
            <SectionSkeleton label={t("Loading…")} />
          ) : failed && !data ? (
            <>
              <p role="alert">{t("Couldn’t open city work. Try again.")}</p>
              <div className="dm-work-row">
                <Button onClick={onRetry}>{t("Retry")}</Button>
              </div>
            </>
          ) : room ? (
            <>
              <div className="dm-work-row">
                <Button variant="ghost" onClick={() => go(`/board?task=${encodeURIComponent(room.taskId)}`)}>
                  {t("Open Task")}
                </Button>
                {!room.active && !waitingOn ? <span className="dm-badge">{t("Closed")}</span> : null}
              </div>
              {!source && room.summary ? <p dir="auto">{room.summary}</p> : null}
              <section role="log">
                {room.messages.map((m, index) => (
                  <article key={JSON.stringify([m.at, index])} data-own={m.role === "human"}>
                    <strong>
                      {m.role === "human" && m.name === snap.me
                        ? t("You")
                        : m.role === "bot"
                          ? (snap.bots.find((b) => b.id === m.name && b.scope === "self")?.name ?? m.name)
                          : m.name}
                    </strong>
                    {index === 0 && source ? (
                      <>
                        <p>
                          {source.multiple
                            ? t("Which slides go with this recording?")
                            : t("What confirms that these slides match the recording?")}
                        </p>
                        {source.titles ? <p>{source.titles}</p> : null}
                        <p>{t("Approval saves the report and leaves the slides unchanged.")}</p>
                        {source.href ? (
                          <div className="dm-work-row">
                            <Button variant="ghost" onClick={() => go(source.href)}>
                              {t("Open Recording")}
                            </Button>
                          </div>
                        ) : null}
                      </>
                    ) : (
                      <p dir="auto">{m.text}</p>
                    )}
                  </article>
                ))}
              </section>
              {waitingOn ? (
                <>
                  {error ? <p role="alert">{error}</p> : null}
                  <section role="status" data-waiting-coordinator={waitingOn.id}>
                    <p dir="auto">
                      {waitingOn.name
                        ? t("Waiting on {name} to review…", { name: waitingOn.name })
                        : t("Waiting on another coordinator to review…")}
                    </p>
                  </section>
                </>
              ) : room.active ? (
                <>
                  {error ? <p role="alert">{error}</p> : null}
                  {approved === "stop" + stamp ? <p role="status">{t("Stop this task without changing the recording?")}</p> : null}
                  <textarea
                    value={text}
                    disabled={busy}
                    aria-label={t("Reply")}
                    placeholder={t("Reply")}
                    maxLength={2000}
                    onChange={(e) => setText(e.currentTarget.value)}
                  />
                  <div className="dm-work-row">
                    <Button disabled={busy || !text.trim()} onClick={() => void send("reply")}>
                      {t("Reply")}
                    </Button>
                    {room.state === "open" ? (
                      <Button disabled={busy} onClick={() => void send("takeover")}>
                        {t("Take Over")}
                      </Button>
                    ) : null}
                    <Button
                      variant="primary"
                      disabled={busy}
                      onClick={() => (approved === stamp ? void send("approve") : setApproved(stamp))}
                    >
                      {approved === stamp ? t("Confirm Approval") : t("Approve")}
                    </Button>
                    {room.canReturn ? (
                      <Button disabled={busy || !text.trim()} onClick={() => void send("return")}>
                        {t("Return")}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      disabled={busy}
                      onClick={() => (approved === "stop" + stamp ? void send("defer") : setApproved("stop" + stamp))}
                    >
                      {approved === "stop" + stamp ? t("Confirm Stop") : t("Stop Task")}
                    </Button>
                  </div>
                </>
              ) : null}
              {(waitingOn || room.active) && transferTargets.length > 0 ? (
                <div className="dm-work-row">
                  <select aria-label={t("Coordinator")} value={next} onChange={(e) => setNext(e.currentTarget.value)}>
                    <option value="">{t("Choose Coordinator")}</option>
                    {transferTargets.map((c) => (
                      <option key={c} value={c}>
                        {coordinatorOptionLabel(names, c, snap.me, t)}
                      </option>
                    ))}
                  </select>
                  <Button disabled={busy || !next} onClick={() => void send("transfer")}>
                    {t("Transfer")}
                  </Button>
                </div>
              ) : null}
            </>
          ) : (
            <p role="status">{t("This chat is unavailable.")}</p>
          )}
        </div>
      </div>
    </main>
  );
}

function InlineMailCard({
  entry,
  snap,
  names,
  actMail,
  dismissCheck,
  t,
}: {
  readonly entry: RoutedMailItem;
  readonly snap: DemosSnapshot;
  readonly names: NamesSnapshot;
  readonly actMail: (input: MailActionInput) => Promise<{ ok: true } | { ok: false; messageKey: string }>;
  readonly dismissCheck: (id: string) => void;
  readonly t: DemosTranslator;
}): ReactNode {
  const { item, outgoing } = entry;
  const selfBots = snap.bots.filter((b) => b.scope === "self");
  const primaryId = resolvePrimaryBotId(snap);
  const [chosenBot, setChosenBot] = useState(primaryId);
  const [reply, setReply] = useState(item.answer);
  const [busy, setBusy] = useState(false);
  const runningRef = useRef(false);
  const [error, setError] = useState("");

  useEffect(() => {
    setReply(item.answer);
  }, [item.answer]);

  const run = async (input: MailActionInput) => {
    if (busy || runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError("");
    try {
      const res = await actMail(input);
      if (!res.ok) setError(t(res.messageKey));
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  };

  const kindLabel = item.kind === "ask" ? t("Question") : item.kind === "handoff" ? t("Handoff") : t("Message");
  const peerText =
    item.from === item.to
      ? (selfBots.find((b) => b.id === item.bot)?.name ?? "")
      : `${outgoing ? t("To") : t("From")} · ${displayPerson(names, outgoing ? item.to : item.from)}`;

  return (
    <article className="dm-control-card" data-handoff-mail={item.id} data-mail-state={item.state}>
      <div className="dm-work-row">
        <strong>{kindLabel}</strong>
        {peerText ? (
          <small>
            <bdi>{peerText}</bdi>
          </small>
        ) : null}
      </div>
      <p dir="auto">{item.text}</p>
      {error ? <p role="alert">{error}</p> : null}
      {item.to && item.to !== snap.me && item.state !== "draft" && item.state !== "check" ? (
        <p role="status" data-waiting-coordinator={item.to} dir="auto">
          {t("Waiting on {name} to review…", { name: displayPerson(names, item.to) })}
        </p>
      ) : item.state === "draft" ? (
        <div className="dm-work-row">
          <Button variant="primary" disabled={busy} onClick={() => void run({ id: item.id, action: "approve" })}>
            {t("Send")}
          </Button>
          <Button variant="ghost" disabled={busy} onClick={() => void run({ id: item.id, action: "withdraw" })}>
            {t("Withdraw")}
          </Button>
        </div>
      ) : item.state === "pending" ? (
        <>
          {selfBots.length > 1 ? (
            <select aria-label={t("Bot")} value={chosenBot} disabled={busy} onChange={(e) => setChosenBot(e.target.value)}>
              {selfBots.map((b) => (
                <option key={b.id} value={b.id}>
                  {botTitleOf(b, t)}
                </option>
              ))}
            </select>
          ) : null}
          <div className="dm-work-row">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => void run({ id: item.id, action: "accept", ...(chosenBot ? { bot: chosenBot } : {}) })}
            >
              {t("Accept")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void run({ id: item.id, action: "decline" })}>
              {t("Decline")}
            </Button>
          </div>
        </>
      ) : item.state === "ready" ? (
        <>
          <textarea
            dir="auto"
            aria-label={t("Reply")}
            maxLength={16000}
            value={reply}
            disabled={busy}
            onChange={(e) => setReply(e.target.value)}
          />
          <div className="dm-work-row">
            <Button
              variant="primary"
              disabled={busy || !reply.trim() || reply.length > 16000}
              onClick={() => void run({ id: item.id, action: "reply", text: reply.trim() })}
            >
              {t("Send Reply")}
            </Button>
            <Button variant="ghost" disabled={busy} onClick={() => void run({ id: item.id, action: "decline" })}>
              {t("Decline")}
            </Button>
          </div>
        </>
      ) : item.state === "check" ? (
        <>
          <p dir="auto">{t("Check the job and charges before retrying.")}</p>
          <div className="dm-work-row">
            <Button variant="ghost" disabled={busy} onClick={() => dismissCheck(item.id)}>
              {t("Dismiss")}
            </Button>
          </div>
        </>
      ) : null}
    </article>
  );
}

function InlineEscalatedTaskCard({
  task,
  me = "",
  coordinators,
  names,
  actWork,
  go,
  t,
}: {
  readonly task: EscalatedWorkTask;
  readonly me?: string | undefined;
  readonly coordinators: readonly string[];
  readonly names: NamesSnapshot;
  readonly actWork: (input: Omit<WorkIntent, "confirmed">) => Promise<{ ok: true; data: WorkInbox } | { ok: false }>;
  readonly go: DemosProps["go"];
  readonly t: DemosTranslator;
}): ReactNode {
  const [busy, setBusy] = useState(false);
  const runningRef = useRef(false);
  const [error, setError] = useState("");
  const [nextCoord, setNextCoord] = useState("");
  const [confirmStamp, setConfirmStamp] = useState<string>();
  const [transferred, setTransferred] = useState<{ readonly stamp: string; readonly coordinator: string }>();
  const stamp = `${task.id}:${task.revision}`;
  const activeTransfer = transferred?.stamp === stamp ? transferred.coordinator : undefined;
  const taskOwner = activeTransfer ?? task.coordinator ?? task.owner ?? (task.mine ? me : "");
  const waitingOn = resolveWaitingTarget({
    me,
    owner: taskOwner,
    names,
  });
  const transferTargets = transferTargetsFor(coordinators, taskOwner);

  const decide = async (action: "approve" | "defer" | "transfer") => {
    if ((waitingOn && action !== "transfer") || busy || runningRef.current) return;
    runningRef.current = true;
    setBusy(true);
    setError("");
    try {
      const targetCoordinator = nextCoord;
      const res = await actWork({
        action,
        id: task.id,
        revision: task.revision,
        ...(action === "transfer" ? { coordinator: targetCoordinator } : {}),
      });
      if (!res.ok) {
        setError(t("Review the latest task and try again."));
        return;
      }
      if (action === "transfer" && targetCoordinator) setTransferred({ stamp, coordinator: targetCoordinator });
      setConfirmStamp(undefined);
      setNextCoord("");
    } finally {
      runningRef.current = false;
      setBusy(false);
    }
  };

  const stageLabel = task.stage === "Delivery" ? t("Delivery") : task.stage === "Review" ? t("Review") : task.stage;
  const metaLine = [...task.contributors, task.agent, task.stage !== task.agent ? stageLabel : ""].filter(Boolean).join(" · ");

  return (
    <article className="dm-control-card" data-handoff-task={task.id} {...(waitingOn ? { "data-waiting-coordinator": waitingOn.id } : {})}>
      <div className="dm-work-row">
        <strong dir="auto">{task.title}</strong>
        <span className="dm-badge" data-tone="warn">
          {cityWorkStatus(t, task.status)}
        </span>
      </div>
      {metaLine ? <small dir="auto">{metaLine}</small> : null}
      {task.summary ? <p dir="auto">{task.summary}</p> : null}
      {error ? <p role="alert">{error}</p> : null}
      {waitingOn ? (
        <>
          <p role="status" dir="auto">
            {waitingOn.name ? t("Waiting on {name} to review…", { name: waitingOn.name }) : t("Waiting on another coordinator to review…")}
          </p>
          <div className="dm-work-row">
            <Button variant="ghost" onClick={() => go(`/board?task=${encodeURIComponent(task.id)}`)}>
              {t("Open Board")}
            </Button>
          </div>
        </>
      ) : (
        <>
          {confirmStamp === `stop:${stamp}` ? <p role="status">{t("Stop this task without changing the recording?")}</p> : null}
          <div className="dm-work-row">
            <Button
              variant="primary"
              disabled={busy}
              onClick={() => (confirmStamp === `approve:${stamp}` ? void decide("approve") : setConfirmStamp(`approve:${stamp}`))}
            >
              {confirmStamp === `approve:${stamp}` ? t("Confirm Approval") : t("Approve")}
            </Button>
            <Button
              variant="ghost"
              disabled={busy}
              onClick={() => (confirmStamp === `stop:${stamp}` ? void decide("defer") : setConfirmStamp(`stop:${stamp}`))}
            >
              {confirmStamp === `stop:${stamp}` ? t("Confirm Stop") : t("Stop Task")}
            </Button>
            <Button variant="ghost" onClick={() => go(`/board?task=${encodeURIComponent(task.id)}`)}>
              {t("Open Board")}
            </Button>
          </div>
        </>
      )}
      {transferTargets.length > 0 ? (
        <div className="dm-work-row">
          <select aria-label={t("Coordinator")} value={nextCoord} onChange={(e) => setNextCoord(e.currentTarget.value)}>
            <option value="">{t("Choose Coordinator")}</option>
            {transferTargets.map((c) => (
              <option key={c} value={c}>
                {coordinatorOptionLabel(names, c, me, t)}
              </option>
            ))}
          </select>
          <Button disabled={busy || !nextCoord} onClick={() => void decide("transfer")}>
            {t("Transfer")}
          </Button>
        </div>
      ) : null}
    </article>
  );
}

export function renderInlineBotHandoffCards({
  snap,
  names,
  primaryBotId,
  mailItems,
  roomlessTasks,
  editorialItems,
  focusedEventRef,
  coordinators,
  actMail,
  dismissCheck,
  actWork,
  go,
  t,
}: {
  readonly snap: DemosSnapshot;
  readonly names: NamesSnapshot;
  readonly primaryBotId: string;
  readonly mailItems: readonly RoutedMailItem[];
  readonly roomlessTasks: readonly EscalatedWorkTask[];
  readonly editorialItems: readonly WorkInbox["editorial"][number][];
  readonly focusedEventRef?: string | undefined;
  readonly coordinators: readonly string[];
  readonly actMail: (input: MailActionInput) => Promise<{ ok: true } | { ok: false; messageKey: string }>;
  readonly dismissCheck: (id: string) => void;
  readonly actWork: (input: Omit<WorkIntent, "confirmed">) => Promise<{ ok: true; data: WorkInbox } | { ok: false }>;
  readonly go: DemosProps["go"];
  readonly t: DemosTranslator;
}): ReactNode {
  const isPrimary = snap.activeBot.id === primaryBotId;
  const tasks = isPrimary ? roomlessTasks : [];
  const recaps = isPrimary && snap.me ? assignedRecaps(snap.libraryTasks, snap.me, primaryBotId) : [];
  const recapEvents = new Set(recaps.map((r) => r.event));
  const editorial = isPrimary ? editorialItems.filter((item) => !recapEvents.has(item.event) || item.event === focusedEventRef) : [];

  if (!mailItems.length && !tasks.length && !editorial.length) return null;

  return (
    <div className="dm-handoff-list dm-work">
      {mailItems.map((entry) => (
        <InlineMailCard
          key={`${entry.item.id}:${entry.item.state}`}
          entry={entry}
          snap={snap}
          names={names}
          actMail={actMail}
          dismissCheck={dismissCheck}
          t={t}
        />
      ))}
      {tasks.map((task) => (
        <InlineEscalatedTaskCard
          key={`${task.id}:${task.revision}:${task.status}`}
          task={task}
          me={snap.me}
          coordinators={coordinators}
          names={names}
          actWork={actWork}
          go={go}
          t={t}
        />
      ))}
      {editorial.map((item) => (
        <article key={item.event} className="dm-control-card" data-handoff-editorial={item.event}>
          <div className="dm-work-row">
            <strong dir="auto">{item.title}</strong>
            <span className="dm-badge" data-tone="warn">
              {cityWorkStatus(t, item.assignment)}
            </span>
          </div>
          <div className="dm-work-row">
            {item.href ? (
              <Button variant="primary" onClick={() => go(item.href)}>
                {t("Open Archive")}
              </Button>
            ) : null}
            <Button variant="ghost" onClick={() => go("/board")}>
              {t("Open Board")}
            </Button>
          </div>
        </article>
      ))}
    </div>
  );
}
