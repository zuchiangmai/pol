import { Button } from "@pol/ui-kit/button";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { useEffect, useRef, useState } from "react";
import type { DemosSnapshot } from "../model.ts";
import type { WorkInbox, WorkIntent } from "../work.ts";
import { BotSkills } from "./bot-skills.tsx";
import type { DemosProps } from "./shared.ts";
import { TeamInbox } from "./team-inbox.tsx";
import { WorkAttention } from "./work-attention.tsx";
import { WorkProgress } from "./work-progress.tsx";
import { PrivateSkills, type SkillsFace } from "./work-skills.tsx";
import "./work.css";

type Panel =
  | { kind: "inbox" }
  | { kind: "catalog"; cityAgent?: string }
  | { kind: "skills" }
  | { kind: "work"; room: string; eventRef?: string };
type WorkFace = SkillsFace & Pick<DemosProps, "work" | "actions" | "home" | "configure">;
type WorkProps = { panel: Panel; snap: DemosSnapshot; props: WorkFace; close: () => void };
type Decision = WorkIntent["action"];

export function useWorkPanel(props: WorkFace, snap: DemosSnapshot, ready: boolean, search: string) {
  const [panel, setPanel] = useState<Panel>();
  const { actions, t } = props;
  const active = ready && snap.me && snap.city && snap.canManageCity && !snap.cityClosed;
  const open = (next: Panel) => {
    actions.setDrawerOpen(false);
    actions.setShareMenuOpen(false);
    actions.setAllAgentsOpen(false);
    setPanel(next);
  };
  useEffect(() => {
    if (!active) {
      setPanel(undefined);
      return;
    }
    const params = new URLSearchParams(search);
    const room = params.get("room");
    if (room || params.get("work") === "1") setPanel({ kind: "work", room: room ?? "", eventRef: params.get("eventRef") ?? "" });
    else if (params.get("inbox") === "1") setPanel({ kind: "inbox" });
    else if (params.get("citySkills")) setPanel({ kind: "catalog", cityAgent: params.get("citySkills") ?? "" });
    else if (params.get("skills") === "1") setPanel({ kind: "skills" });
    else setPanel(undefined);
  }, [active, search]);
  if (!active || !props.work) return {};
  const close = () => {
    setPanel(undefined);
    const params = new URLSearchParams(search);
    if (params.has("citySkills") || params.has("inbox") || params.has("room") || params.has("work") || params.has("skills"))
      props.go(props.home ? "/" : "/demos");
  };
  const menu = (
    <div className="dm-groups">
      <button type="button" onClick={() => open({ kind: "inbox" })}>
        {t("Assistant Inbox")}
      </button>
      <button type="button" onClick={() => open({ kind: "work", room: "" })}>
        {t("City Work")}
      </button>
      {snap.bots.length > 0 && (
        <button type="button" onClick={() => open({ kind: "skills" })}>
          {t("My Skills")}
        </button>
      )}
    </div>
  );
  const dialog =
    panel?.kind === "inbox" ? (
      <TeamInbox key={JSON.stringify([snap.me, snap.city, snap.mainBot])} api={props.work} t={t} snap={snap} close={close} />
    ) : panel?.kind === "catalog" ? (
      <BotSkills
        key={JSON.stringify([snap.city, snap.me, !!panel.cityAgent, panel.cityAgent ?? snap.activeBot.id])}
        api={props.work}
        t={t}
        snap={snap}
        {...(panel.cityAgent ? { cityAgent: panel.cityAgent } : {})}
        close={panel.cityAgent ? close : () => open({ kind: "skills" })}
      />
    ) : panel?.kind === "work" ? (
      <WorkChats
        key={JSON.stringify([snap.city, snap.me, panel.room, panel.eventRef])}
        panel={panel}
        props={props}
        snap={snap}
        close={close}
      />
    ) : panel?.kind === "skills" ? (
      <PrivateSkills
        onCatalog={() => open({ kind: "catalog" })}
        key={JSON.stringify([snap.city, snap.me, snap.activeBot.id, snap.learning?.current])}
        api={props.work}
        props={props}
        snap={snap}
        close={close}
      />
    ) : null;
  const workflowWaiting = snap.workflowReadiness !== undefined ? snap.workflowReadiness !== "ready" : Boolean(snap.waitingForWorkflow);
  const notice =
    !panel && snap.city && !workflowWaiting ? (
      <WorkAttention
        key={JSON.stringify([snap.city, snap.me])}
        api={props.work}
        cityId={snap.city}
        syncing={Boolean(snap.syncingHistory)}
        open={(room) => open({ kind: "work", room })}
        t={t}
      />
    ) : null;
  return {
    menu,
    dialog,
    notice,
    showInbox: () => open({ kind: "inbox" }),
    showWork: () => open({ kind: "work", room: "" }),
    showSkills: () => open({ kind: "skills" }),
    showBotSkills: () => open({ kind: "catalog" }),
  };
}

function WorkChats({ panel, snap, props, close }: WorkProps) {
  const { work, t, configure, go } = props;
  const cityId = snap.city;
  const [data, setData] = useState<WorkInbox | undefined>(() => (cityId ? work?.peekWorkInbox?.(cityId) : undefined));
  const [picked, setPicked] = useState(panel.kind === "work" ? panel.room : "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState("");
  const [next, setNext] = useState("");
  const [approved, setApproved] = useState<string>();
  const generation = useRef(0);
  const [readFailed, setReadFailed] = useState(false);
  const retryRead = useRef<() => void>(undefined);
  const refresh = work?.workInbox;
  const onWake = work?.onWake;
  const waiting = snap.workflowReadiness !== undefined ? snap.workflowReadiness !== "ready" : Boolean(snap.waitingForWorkflow);
  useEffect(() => {
    if (!refresh || busy || !cityId) return;
    const request = ++generation.current;
    let reading = false;
    const read = async () => {
      if (reading || request !== generation.current) return;
      reading = true;
      const result = await refresh({ cityId }).catch(() => undefined);
      reading = false;
      if (request !== generation.current) return;
      if (result?.ok) {
        setData(result.data);
        setReadFailed(false);
      } else {
        setReadFailed(true);
      }
    };
    setReadFailed(false);
    if (waiting) {
      setData(undefined);
      const timeout = () => setTimeout(() => setReadFailed(true), 25_000);
      let timer = timeout();
      retryRead.current = () => {
        setReadFailed(false);
        void refresh({ cityId }).catch(() => undefined);
        clearTimeout(timer);
        timer = timeout();
      };
      return () => {
        retryRead.current = undefined;
        clearTimeout(timer);
      };
    }
    retryRead.current = () => {
      setReadFailed(false);
      void read();
    };
    void read();
    const off = onWake?.(read);
    const timer = setInterval(() => {
      if (!document.hidden) void read();
    }, 8000);
    return () => {
      ++generation.current;
      retryRead.current = undefined;
      off?.();
      clearInterval(timer);
    };
  }, [refresh, busy, cityId, waiting, onWake]);
  const send = async (action: Decision) => {
    if (!data || busy || !work) return;
    const selected = data.items.find((i) => i.id === picked);
    const consent = action === "consent";
    if (!consent && !selected?.active) return;
    ++generation.current;
    setBusy(true);
    setError("");
    try {
      const result = await work.workDecision({
        action,
        id: consent ? data.primary : (selected?.taskId ?? ""),
        confirmed: true,
        ...(consent ? { enabled: !data.consent } : selected ? { revision: selected.revision } : {}),
        ...(action === "reply" || action === "return" ? { text: text.trim() } : {}),
        ...(action === "transfer" ? { coordinator: next } : {}),
      });
      if (!result.ok) {
        setError(t("Review the latest task and try again."));
        return;
      }
      setData(result.data);
      setText("");
      setNext("");
      setApproved(undefined);
    } catch {
      setError(t("Review the latest task and try again."));
    } finally {
      setBusy(false);
    }
  };
  const room = waiting ? undefined : data?.items.find((i) => i.id === picked);
  const source = room?.source;
  const primary = snap.bots.find((b) => b.id === data?.primary);
  const choose = async () => {
    setBusy(true);
    try {
      const result = await configure({ mainBot: snap.activeBot.id });
      if (!result.ok) setError(t("Choose a main assistant first."));
    } finally {
      setBusy(false);
    }
  };
  const select = (id: string) => {
    setPicked(id);
    setApproved(undefined);
    setText("");
    setNext("");
    setError("");
  };
  const eventRef = panel.kind === "work" ? (panel.eventRef ?? "") : "";
  const stamp = room ? JSON.stringify([room.id, room.revision]) : "";
  return (
    <Sheet
      className="dm-work-sheet"
      open
      title={room?.title || t("City Work")}
      closeLabel={t("Close")}
      onOpenChange={(value) => {
        if (!value) close();
      }}
      error={readFailed ? t("Couldn’t open city work. Try again.") : error}
      closable={!busy}
    >
      <div className="dm-work">
        {picked && data && !waiting && !room && (
          <Button variant="ghost" onClick={() => select("")}>
            {t("All Chats")}
          </Button>
        )}
        {waiting || !data ? (
          readFailed ? (
            <Button onClick={() => retryRead.current?.()}>{t("Retry")}</Button>
          ) : (
            <SectionSkeleton label={t("Loading…")} />
          )
        ) : !picked ? (
          <>
            <WorkProgress data={data} snap={snap} eventRef={eventRef} go={go} t={t} />
            {!eventRef && (
              <>
                <section>
                  <strong>{t("Main Assistant")}</strong>
                  {primary ? (
                    <>
                      <span>{primary.name}</span>
                      <label className="dm-work-toggle">
                        <input type="checkbox" disabled={busy} checked={data.consent} onChange={() => void send("consent")} />
                        {t("Allow replies using public task materials. The city pays for these replies.")}
                      </label>
                    </>
                  ) : snap.bots.length > 0 ? (
                    <Button disabled={busy} onClick={() => void choose()}>
                      {t("Set {name} as Main", { name: snap.activeBot.name })}
                    </Button>
                  ) : (
                    <p>{t("Choose a main assistant first.")}</p>
                  )}
                </section>
                {data.items.length === 0 && <p>{t("No work chats yet.")}</p>}
                {data.items.map((item) => (
                  <button className="dm-work-item" type="button" key={item.id} onClick={() => select(item.id)}>
                    <strong>{item.title}</strong>
                    <span>{item.active ? t("Open") : t("Closed")}</span>
                  </button>
                ))}
              </>
            )}
          </>
        ) : room ? (
          <>
            <div className="dm-work-row">
              <Button variant="ghost" onClick={() => select("")}>
                {t("All Chats")}
              </Button>
              <Button variant="ghost" onClick={() => go(`/board?task=${encodeURIComponent(room.taskId)}`)}>
                {t("Open Task")}
              </Button>
              {!room.active && <span>{t("Closed")}</span>}
            </div>
            {!source && room.summary && <p>{room.summary}</p>}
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
                      {source.titles && <p>{source.titles}</p>}
                      <p>{t("Approval saves the report and leaves the slides unchanged.")}</p>
                      {source.href && (
                        <Button variant="ghost" onClick={() => go(source.href)}>
                          {t("Open Recording")}
                        </Button>
                      )}
                    </>
                  ) : (
                    <p>{m.text}</p>
                  )}
                </article>
              ))}
            </section>
            {room.active && (
              <>
                {approved === "stop" + stamp && <p role="status">{t("Stop this task without changing the recording?")}</p>}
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
                    {t("Send")}
                  </Button>
                  {room.state === "open" && (
                    <Button disabled={busy} onClick={() => void send("takeover")}>
                      {t("Take Over")}
                    </Button>
                  )}
                  <Button disabled={busy} onClick={() => (approved === "stop" + stamp ? void send("defer") : setApproved("stop" + stamp))}>
                    {approved === "stop" + stamp ? t("Confirm Stop") : t("Stop Task")}
                  </Button>
                  {room.canReturn && (
                    <Button disabled={busy || !text.trim()} onClick={() => void send("return")}>
                      {t("Return")}
                    </Button>
                  )}
                  <Button
                    variant="primary"
                    disabled={busy}
                    onClick={() => (approved === stamp ? void send("approve") : setApproved(stamp))}
                  >
                    {approved === stamp ? t("Confirm Approval") : t("Approve")}
                  </Button>
                </div>
                {data.coordinators.length > 0 && (
                  <div className="dm-work-row">
                    <select aria-label={t("Coordinator")} value={next} onChange={(e) => setNext(e.currentTarget.value)}>
                      <option value="">{t("Choose Coordinator")}</option>
                      {data.coordinators.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                    <Button disabled={busy || !next} onClick={() => void send("transfer")}>
                      {t("Transfer")}
                    </Button>
                  </div>
                )}
              </>
            )}
          </>
        ) : (
          <p>{t("This chat is unavailable.")}</p>
        )}
      </div>
    </Sheet>
  );
}
