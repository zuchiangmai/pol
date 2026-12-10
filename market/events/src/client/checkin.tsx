import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { GUESTS_MAX, type Person } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { type CheckHowUi, evSlug, type T, walkIns } from "./kit.ts";
import { Box, Count, Mark } from "./parts.tsx";

type How = CheckHowUi;
type Got = { readonly who: string; readonly tone: "ok" | "bad" | "ask"; readonly msg: string; readonly act?: readonly [string, How] };

const WHY = (t: T): Readonly<Record<string, string>> => ({
  bad: t("This isn’t a ticket, or the ticket has been altered."),
  city: t("This ticket is for a different event."),
  event: t("This ticket is for a different event."),
  who: t("The ticket doesn’t match the person showing it."),
  key: t("The ticket doesn’t match the person showing it."),
  unknown: t("This device has no record of this person, but the ticket’s signature is valid. The check-in counts as manual."),
  old: t(
    "The ticket has expired. It may be a screenshot. Ask them to open their ticket and show it live. If it still doesn’t work, ask them to set the correct time on their phone.",
  ),
  early: t("Their phone’s clock is ahead of this device. Ask them to set the correct time, then show the ticket again."),
});
const FILTERS = (t: T): [string, string][] => [
  ["todo", t("Not checked in")],
  ["done", t("Checked in", { $ctx: "Check-in page filter: people who have checked in" })],
  ["all", t("All")],
];
const WALK_MAX = 30;

export function CheckinPage(props: PageProps): ReactNode {
  const { t } = props.k;
  if (props.m !== "cancelled") return <Door {...props} />;
  return (
    <Box head={t("Check-In", { $ctx: "Title: check-in page" })}>
      <p className="ev-door-why">{t("This event was canceled.")}</p>
    </Box>
  );
}

function Door({ k, e, run }: PageProps): ReactNode {
  const { t } = k;
  const [q, setQ] = useState("");
  const [f, setF] = useState("todo");
  const [got, setGot] = useState<Got | null>(null);
  const [cam, setCam] = useState(k.pref.cam !== "off");
  const [undo, setUndo] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const seen = useRef(new Set<string>()),
    busy = useRef(false);
  const sign = async (who: string, how: How): Promise<Got> => {
    try {
      await k.a.checkIn(e.id, who, how);
      return {
        who,
        tone: "ok",
        msg: how.ok
          ? t("Approved and checked in")
          : how.add
            ? t("Added and checked in")
            : t("Checked in", { $ctx: "Check-in page: this person was just checked in" }),
      };
    } catch (x) {
      if ((x as { stale?: boolean }).stale) {
        const { ticketCode: _, ...manual } = how;
        return { who, tone: "ask", msg: (x as Error).message, act: [t("Check In Manually"), manual] };
      }
      return { who, tone: "bad", msg: (x as Error).message };
    }
  };
  const judge = async (code: string): Promise<Got> => {
    const r = await k.a.readTicket(e.id, code);
    if (r.why && r.why !== "unknown") return { who: r.who, tone: "bad", msg: WHY(t)[r.why] || WHY(t).bad || "" };
    const how: How = r.why === "unknown" ? {} : { ticketCode: r.code },
      note = r.why === "unknown" ? `${WHY(t).unknown} · ` : "";
    const p: Person | undefined = e.people.get(r.who);
    if (p?.status === "checked") return { who: r.who, tone: "ok", msg: t("Already checked in") };
    if (p?.status === "going") return sign(r.who, how);
    if (p?.status === "pending")
      return { who: r.who, tone: "ask", msg: note + t("Pending approval"), act: [t("Approve and Check In"), { ...how, ok: true }] };
    if (p?.status === "rejected") return { who: r.who, tone: "bad", msg: t("Not approved, so they can’t check in.") };
    if (!e.guests.includes(r.who) && e.guests.length >= GUESTS_MAX)
      return {
        who: r.who,
        tone: "bad",
        msg: t("Not signed up. All {n} spots for directly added people are taken, so you can’t add and check in anyone else.", {
          n: GUESTS_MAX,
        }),
      };
    return { who: r.who, tone: "ask", msg: note + t("Not signed up"), act: [t("Add and Check In"), { ...how, add: true }] };
  };
  const hit = useRef<(code: string) => void>(() => {});
  hit.current = async (code) => {
    if (busy.current || seen.current.has(code)) return;
    busy.current = true;
    seen.current.add(code);
    try {
      setGot(await judge(code));
    } finally {
      busy.current = false;
    }
  };
  useEffect(() => (cam && box.current ? k.a.lens(box.current, (code: string) => void hit.current(code)) : undefined), [cam, k.a.lens]);
  const fold = () => {
    void k.a.setPref("cam", cam ? "off" : "on").catch(() => undefined);
    setCam(!cam);
  };

  const all: Person[] = [...e.people.values()];
  const n: Record<string, number> = {
    todo: all.filter((p) => p.status === "going").length,
    done: all.filter((p) => p.status === "checked").length,
    all: all.length,
  };
  const total = all.filter((p) => p.status === "checked" || p.signup === "going").length;
  const want = q.trim().toLowerCase();
  const wantHandle = want.startsWith("@") ? want.slice(1) : want;
  const matches = (who: string): boolean =>
    !want ||
    k.nameOf(who).toLowerCase().includes(want) ||
    (wantHandle !== "" && (k.nameOf.handle?.(who)?.toLowerCase().includes(wantHandle) ?? false)) ||
    who.startsWith(want);
  const byName = (a: string, b: string): number => k.nameOf(a).localeCompare(k.nameOf(b));
  const list = all
    .filter((p) => (f === "todo" ? p.status === "going" : f === "done" ? p.status === "checked" : true))
    .filter((p) => matches(p.who))
    .sort((a, b) => byName(a.who, b.who));
  const none = !!want && !all.some((p) => matches(p.who)),
    full = e.guests.length >= GUESTS_MAX;
  const walk = none && !full ? walkIns(k, e).filter(matches).sort(byName).slice(0, WALK_MAX) : [];
  const twins = new Map<string, number>();
  for (const who of [...list.map((p) => p.who), ...walk]) twins.set(k.nameOf(who), (twins.get(k.nameOf(who)) || 0) + 1);
  const named = (who: string): ReactNode => (
    <span className="grow">
      {k.nameOf(who)}
      {(twins.get(k.nameOf(who)) || 0) > 1 ? <span className="ev-door-id">{who.slice(0, 8)}</span> : null}
    </span>
  );
  return (
    <section className="ev-door">
      <h2 className="ev-title">{e.title || t("No name")}</h2>
      <div className="ev-door-top">
        <p className="ev-door-n">{t("{n} of {m} checked in", { n: n.done, m: total })}</p>
        <button type="button" className="btn" aria-expanded={cam} onClick={fold}>
          {cam ? t("Hide Scanner") : t("Show Scanner")}
        </button>
      </div>
      <input
        className="field"
        type="search"
        value={q}
        onChange={(x) => setQ(x.target.value)}
        placeholder={t("Search by Name")}
        aria-label={t("Search by Name")}
      />
      <div className="ev-door-f">
        {FILTERS(t).map(([key, name]) => (
          <button key={key} type="button" className={`chip${f === key ? " solid" : ""}`} aria-pressed={f === key} onClick={() => setF(key)}>
            {name} <Count n={n[key] ?? 0} />
          </button>
        ))}
      </div>
      {cam ? <div className="ev-door-cam" ref={box} /> : null}
      {got ? (
        <div className={`ev-door-got ${got.tone}`} role="status">
          {got.who ? <Mark who={got.who} size={40} /> : null}
          <div className="grow">
            {got.who ? <b>{k.nameOf(got.who)}</b> : null}
            <p>{got.msg}</p>
          </div>
          {got.act ? (
            <button type="button" className="btn primary" onClick={async () => got.act && setGot(await sign(got.who, got.act[1]))}>
              {got.act[0]}
            </button>
          ) : null}
        </div>
      ) : cam ? (
        <p className="meta">{t("Ask the guest to open their ticket and hold it up to the scanner.")}</p>
      ) : null}
      <ul className="plain ev-door-list">
        {list.map((p) => (
          <li key={p.who} className="ev-who">
            <Mark who={p.who} size={28} />
            {named(p.who)}
            {p.status === "checked" ? (
              <span className="ev-tag ok">
                {p.kind === "scan" ? t("Scan", { $ctx: "Check-in method" }) : t("Manual", { $ctx: "Check-in method" })}
              </span>
            ) : null}
            {p.status === "checked" ? (
              <button type="button" className="link" onClick={() => setUndo(p.who)}>
                {t("Undo", { $ctx: "Button: undo this person's check-in" })}
              </button>
            ) : p.status === "going" ? (
              <button type="button" className="btn primary" onClick={run(() => k.a.checkIn(e.id, p.who, {}))}>
                {t("Check In", { $ctx: "Button: check this person in manually" })}
              </button>
            ) : p.status === "pending" ? (
              <button type="button" className="btn" onClick={run(() => k.a.checkIn(e.id, p.who, { ok: true }))}>
                {t("Approve and Check In")}
              </button>
            ) : (
              <span className="ev-tag bad">{t("Not approved", { $ctx: "Check-in page: this person was not approved" })}</span>
            )}
          </li>
        ))}
      </ul>
      {list.length ? null : !none ? (
        <p className="meta">{want ? t("No matches") : t("No one here")}</p>
      ) : full ? (
        <p className="meta">
          {t("Not signed up. All {n} spots for directly added people are taken, so you can’t add and check in anyone else.", {
            n: GUESTS_MAX,
          })}
        </p>
      ) : walk.length ? (
        <>
          <p className="meta">{t("Not on the list. You can add them as a walk-in.")}</p>
          <ul className="plain ev-door-list">
            {walk.map((who) => (
              <li key={who} className="ev-who">
                <Mark who={who} size={28} />
                {named(who)}
                <button type="button" className="btn primary" onClick={async () => setGot(await sign(who, { add: true }))}>
                  {t("Add and Check In")}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="meta">{t("No one found. Ask them to show their ticket.")}</p>
      )}
      <AlertDialog
        tone="warm"
        open={!!undo}
        onOpenChange={(open) => open || setUndo("")}
        title={t("Undo check-in for “{name}”?", { name: undo ? k.nameOf(undo) : "" })}
        cancelLabel={t("Cancel")}
        actionLabel={t("Undo Check-In")}
        className="ev-sheet"
        onAction={run(() => k.a.undoCheck(e.id, undo))}
      />
    </section>
  );
}

export function SelfCheckinPage({ k, e, m, run }: PageProps): ReactNode {
  const { t } = k;
  const code = k.a.query("k");
  const p = e.people.get(k.me);
  const checked = p?.status === "checked";
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const valid = e.checkin === "self" && e.checkinCode !== "" && code.trim() === e.checkinCode;
  const disabled = m === "cancelled" || m === "after" || !valid || busy;
  const doCheck = run(async () => {
    setBusy(true);
    setErr("");
    try {
      await k.a.selfCheckIn(e.id, code);
      k.toast(t("Checked in", { $ctx: "Check-in page: this person was just checked in" }));
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  });
  return (
    <section className="ev-door ev-self-checkin">
      <h2 className="ev-title">{e.title || t("No name")}</h2>
      <Box head={t("Self Check-in")}>
        {checked ? (
          <>
            <div className="ev-line">
              <span className="ev-tag ok">{t("Checked in", { $ctx: "Small badge: the host checked me in" })}</span>
            </div>
            <a className="btn primary wide" href={`/events/${evSlug(k, e)}`}>
              {t("Back to Event")}
            </a>
          </>
        ) : m === "cancelled" ? (
          <p className="ev-door-why">{t("This event was canceled.")}</p>
        ) : m === "after" ? (
          <p className="ev-door-why">{t("Event ended")}</p>
        ) : e.checkin !== "self" ? (
          <p className="ev-door-why">{t("Self check-in isn’t enabled for this event.")}</p>
        ) : !valid ? (
          <p className="ev-door-why">{t("Invalid check-in QR code.")}</p>
        ) : (
          <>
            <p className="meta">{t("Confirm to check in now. No host approval is needed.")}</p>
            {err ? (
              <p className="say bad" role="alert">
                {err}
              </p>
            ) : null}
            <button type="button" className="btn primary wide" disabled={disabled} onClick={() => void doCheck()}>
              {busy ? t("Checking in…") : t("Confirm Check-in")}
            </button>
          </>
        )}
      </Box>
    </section>
  );
}
