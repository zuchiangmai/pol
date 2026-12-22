import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useCallback, useEffect, useRef, useState } from "react";
import type { DemosSnapshot } from "../model.ts";
import type { MailItem } from "../team.ts";
import type { DemosProps, DemosTranslator } from "./shared.ts";

type Api = NonNullable<DemosProps["work"]>;
type Kind = "ask" | "handoff" | "notice";
type Intent = Parameters<Api["teamAction"]>[0];
type Act = (input: Omit<Intent, "cityId" | "owner" | "confirmed">) => Promise<boolean>;

function status(state: string, t: DemosTranslator) {
  switch (state) {
    case "draft":
      return t("Review before sending");
    case "pending":
      return t("Waiting for acceptance");
    case "running":
      return t("In progress");
    case "ready":
      return t("Review reply");
    case "replied":
      return t("Completed");
    case "withdrawn":
      return t("Withdrawn");
    case "declined":
      return t("Declined");
    case "failed":
      return t("Failed");
    case "check":
      return t("Check the job and charges before retrying.");
    case "sent":
      return t("Sent");
    default:
      return t("Refresh");
  }
}

function MailCard({ item, snap, act, busy, t }: { item: MailItem; snap: DemosSnapshot; act: Act; busy: boolean; t: DemosTranslator }) {
  const { from, to, state, id } = item;
  const outgoing = from === snap.me;
  const [bot, setBot] = useState("");
  const [reply, setReply] = useState(item.answer);
  const recipient = outgoing ? to : from;
  const kind = item.kind === "ask" ? t("Question") : item.kind === "handoff" ? t("Handoff") : t("Message");
  return (
    <article data-own={outgoing}>
      <div className="dm-work-row">
        <strong>{kind}</strong>
        <span>{outgoing && state === "ready" ? t("Waiting for reply") : status(state, t)}</span>
      </div>
      <small>
        {from === to ? (
          (snap.bots.find((b) => b.id === item.bot)?.name ?? t("My assistants"))
        ) : (
          <>
            {outgoing ? t("To") : t("From")} · <bdi>{recipient}</bdi>
          </>
        )}
      </small>
      <p dir="auto">{item.text}</p>
      {item.reply && (
        <>
          <strong>{t("Reply")}</strong>
          <p dir="auto">{item.reply}</p>
        </>
      )}
      {!outgoing && state !== "ready" && item.answer && item.answer !== item.reply && (
        <details>
          <summary>{t("Private draft")}</summary>
          <p dir="auto">{item.answer}</p>
        </details>
      )}
      {outgoing && state === "draft" && (
        <Button disabled={busy} variant="primary" onClick={() => void act({ id, action: "approve" })}>
          {from === to ? t("Run and Share with Main Assistant") : t("Confirm and Send")}
        </Button>
      )}
      {!outgoing && state === "pending" && (
        <>
          <label>
            {t("Assign to")}
            <select value={bot} disabled={busy} onChange={(e) => setBot(e.target.value)}>
              <option value="">{t("Main Assistant")}</option>
              {snap.bots
                .filter((b) => b.id !== snap.mainBot)
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          </label>
          <p>{t("This uses your AI budget. You review the answer before it is shared.")}</p>
          <Button variant="primary" disabled={busy} onClick={() => void act({ id, action: "accept", ...(bot ? { bot } : {}) })}>
            {t("Accept and Run")}
          </Button>
        </>
      )}
      {!outgoing && state === "ready" && (
        <>
          <label>
            {t("Reply to sender")}
            <textarea dir="auto" maxLength={16000} value={reply} onChange={(e) => setReply(e.target.value)} disabled={busy} />
          </label>
          <Button
            variant="primary"
            disabled={busy || !reply.trim() || reply.length > 16000}
            onClick={() => void act({ id, action: "reply", text: reply.trim() })}
          >
            {t("Send Reply")}
          </Button>
        </>
      )}
      {["pending", "running", "ready", "draft"].includes(state) && (
        <Button variant="ghost" disabled={busy} onClick={() => void act({ id, action: outgoing ? "withdraw" : "decline" })}>
          {outgoing ? t("Withdraw") : t("Decline")}
        </Button>
      )}
    </article>
  );
}

export function TeamInbox({
  api: { teamAction, teamInbox, peekTeamInbox, onWake },
  snap,
  t,
  close,
}: {
  api: Api;
  snap: DemosSnapshot;
  t: DemosTranslator;
  close: () => void;
}) {
  const cityId = snap.city ?? "",
    owner = snap.me;
  const initialCached = owner ? peekTeamInbox?.({ cityId, owner }) : undefined;
  const [items, setItems] = useState<readonly MailItem[] | undefined>(() => initialCached?.items);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [compose, setCompose] = useState(false);
  const [to, setTo] = useState("");
  const [bot, setBot] = useState("");
  const [kind, setKind] = useState<Kind>("ask");
  const [text, setText] = useState("");
  const request = useRef(initialCached?.requestId ?? "");
  const seq = useRef(0);
  const pending = useRef(false);
  const refresh = useCallback(async () => {
    if (!owner || pending.current) return;
    const current = ++seq.current;
    const res = await teamInbox({ cityId, owner }).catch(() => undefined);
    if (current !== seq.current) return;
    if (res?.ok) {
      request.current ||= res.data.requestId;
      setItems(res.data.items);
      setError("");
    } else {
      setError(res?.error.messageKey ?? "Couldn’t reach the assistant. Try again.");
    }
  }, [cityId, owner, teamInbox]);
  useEffect(() => {
    void refresh();
    const off = onWake?.(refresh);
    return () => {
      ++seq.current;
      off?.();
    };
  }, [refresh, onWake]);
  const running = items?.some((i) => i.state === "running");
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      if (!document.hidden) void refresh();
    }, 6000);
    return () => clearInterval(timer);
  }, [refresh, running]);
  const act: Act = async (input) => {
    if (!owner || pending.current) return false;
    pending.current = true;
    ++seq.current;
    setBusy(true);
    setError("");
    try {
      const res = await teamAction({ ...input, cityId, owner, confirmed: true });
      if (!res.ok) {
        setError(res.error.messageKey);
        return false;
      }
      setItems((list) => [res.data, ...(list ?? []).filter((i) => i.id !== res.data.id)]);
      if (input.action === "send") {
        request.current = "";
        setText("");
        setTo("");
        setBot("");
        setCompose(false);
      }
      return true;
    } catch {
      setError("Couldn’t reach the assistant. Try again.");
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  };
  const own = !!bot;
  const full =
    !own &&
    kind !== "notice" &&
    (items?.filter((item) => item.from === owner && item.to === to.trim() && ["pending", "running", "ready"].includes(item.state)).length ??
      0) >= 4;
  return (
    <Sheet
      className="dm-work-sheet"
      open
      title={t("Assistant Inbox")}
      closeLabel={t("Close")}
      closable={!busy}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      error={error ? t(error) : ""}
    >
      <div className="dm-work">
        <div className="dm-work-row">
          <Button variant="ghost" disabled={busy} onClick={() => void refresh()}>
            {t("Refresh")}
          </Button>
          <Button
            variant="ghost"
            disabled={busy || !items}
            onClick={() => {
              setCompose(!compose);
              if (!request.current) void refresh();
            }}
          >
            {compose ? t("Cancel") : t("New Request")}
          </Button>
        </div>
        {compose ? (
          <section>
            <label>
              {t("Assign to")}
              <select
                value={bot}
                onChange={(e) => {
                  setBot(e.target.value);
                  setKind("ask");
                }}
                disabled={busy}
              >
                <option value="">{t("Another person’s main assistant")}</option>
                {snap.bots.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                    {b.id === snap.mainBot ? " · " + t("Main Assistant") : ""}
                  </option>
                ))}
              </select>
            </label>
            {!own && (
              <>
                <label>
                  {t("Recipient DID")}
                  <input dir="ltr" maxLength={256} disabled={busy} value={to} onChange={(e) => setTo(e.target.value)} />
                </label>
                <div className="dm-work-row">
                  {(["ask", "handoff", "notice"] as const).map((k) => (
                    <Button key={k} disabled={busy} variant={kind === k ? "primary" : "ghost"} onClick={() => setKind(k)}>
                      {k === "notice" ? t("Message") : k === "handoff" ? t("Handoff") : t("Question")}
                    </Button>
                  ))}
                </div>
              </>
            )}
            <label>
              {own ? t("Task") : t("Text to share")}
              <textarea dir="auto" maxLength={4000} value={text} disabled={busy} onChange={(e) => setText(e.target.value)} />
            </label>
            {full && <p>{t("You already have four open requests with this person.")}</p>}
            <Button
              variant="primary"
              disabled={busy || full || !text.trim() || !request.current || (!own && (!to.trim() || to.trim() === owner))}
              onClick={() =>
                void act({
                  action: "send",
                  requestId: request.current,
                  kind,
                  to: own ? (owner ?? "") : to.trim(),
                  text: text.trim(),
                  ...(own ? { bot } : {}),
                })
              }
            >
              {own ? t("Run on My Budget") : t("Send")}
            </Button>
          </section>
        ) : items?.length === 0 ? (
          <p>{t("No requests yet.")}</p>
        ) : (
          items?.map((item) => <MailCard key={item.id + item.state} item={item} snap={snap} act={act} busy={busy} t={t} />)
        )}
      </div>
    </Sheet>
  );
}
