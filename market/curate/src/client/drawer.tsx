import { latestHostApplyOf, recordCodeMap, recordSlug } from "@pol/app-kit";
import { isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { type CSSProperties, type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Hosts } from "./hosts.tsx";
import { Ico, type IconName, Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { clock, dayLabel, gmt, hueOf, placeKey, SCOPES, wall } from "./lib/ev.ts";
import { contactLine, DateTile, hostName, reviewStatusBadge, stepsOf, Tags, titleOf, trashStep } from "./parts.tsx";

const when = (at: number): string => (at ? fmt.date(at) : "");

const eventRoute = (path: string, from: string): string => {
  if (!isSafeInternalRoute(path)) return "/events";
  return isSafeInternalRoute(from) ? withFrom(path, from) : path;
};

/** Where 策展 left the event the drawer shows: `section` of the page, in `list`; `slots` when other apps add to it there. */
export function Drawer({
  k,
  e,
  list,
  section,
  slots,
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly list: readonly CurateEvent[];
  readonly section: string;
  readonly slots: boolean;
}): ReactNode {
  const { t, c } = k;
  const close = `${k.base}/${section}`;
  const codes = useMemo(() => recordCodeMap([...k.evs.map((x) => x.id), ...list.map((x) => x.id)]), [k.evs, list]);
  const slugOf = (x: CurateEvent): string => recordSlug(x.id, x.title, codes);
  const evSlug = slugOf(e);
  const href = (x: CurateEvent): string => `${close}/${slugOf(x)}`;
  const here = href(e);
  const at = list.findIndex((x) => x.id === e.id);
  const prev = at > 0 ? (list[at - 1] ?? null) : null;
  const next = at >= 0 ? list[at + 1] || null : null;
  const onward = (): void => k.go(next ? href(next) : prev ? href(prev) : close);
  const act = (fn: () => Promise<unknown>): (() => Promise<void>) =>
    k.run(async () => {
      if ((await fn()) !== false) onward();
    });
  const w0 = wall(e.start, e.tz);
  const w1 = e.end ? wall(e.end, e.tz) : null;
  const span = `${clock(w0)}${w1 ? ` – ${w1.key === w0.key ? "" : `${dayLabel(w1)} `}${clock(w1)}` : ""} ${gmt(e.start, e.tz)}`;
  const common = c.places.some((p) => placeKey(p) === placeKey(e.place));
  const canFeedback = !e.trash && !e.archived && e.review !== "no";
  const fbSummary = useMemo(
    () => (canFeedback ? k.forms.feedback.find((f) => f.target === e.id) : undefined),
    [canFeedback, k.forms.feedback, e.id],
  );
  const copyLink = async (): Promise<void> => {
    if (await k.a.copyText(k.a.publicUrl(`/events/${evSlug}`))) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  const copyFeedbackLink = async (): Promise<void> => {
    if (await k.a.copyText(k.a.publicUrl(`/events/${evSlug}/feedback`))) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  const openQr = (mode: "event" | "feedback"): void => k.open({ kind: "qr", title: titleOf(t, e), slug: evSlug, mode, from: here });

  const hostVetting = !e.src ? latestHostApplyOf(k.forms.vetting ?? k.forms.applications, e.host, e.id) : undefined;
  const [note, setNote] = useState(hostVetting?.note ?? "");
  const [savingNote, setSavingNote] = useState(false);
  const lastNoteKey = useRef(`${e.id}:${hostVetting?.id ?? ""}:${hostVetting?.note ?? ""}`);
  useEffect(() => {
    const nextKey = `${e.id}:${hostVetting?.id ?? ""}:${hostVetting?.note ?? ""}`;
    if (lastNoteKey.current !== nextKey) {
      lastNoteKey.current = nextKey;
      setNote(hostVetting?.note ?? "");
    }
  }, [e.id, hostVetting?.id, hostVetting?.note]);
  const vettingBadge = hostVetting ? reviewStatusBadge(t, hostVetting.status) : null;
  const vettingContact = hostVetting ? contactLine(hostVetting.answers.contact) : { label: "", copyValue: "" };
  const vettingName = hostVetting && typeof hostVetting.answers.name === "string" ? hostVetting.answers.name : "";
  const vettingBackground = hostVetting && typeof hostVetting.answers.background === "string" ? hostVetting.answers.background : "";
  const vettingLink = hostVetting && typeof hostVetting.answers.link === "string" ? hostVetting.answers.link : "";
  const copyVettingContact = async (): Promise<void> => {
    if (!vettingContact.copyValue) return;
    if (await k.a.copyText(vettingContact.copyValue)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };
  const saveVettingNote = hostVetting
    ? k.run(async () => {
        setSavingNote(true);
        try {
          await k.a.reviewApplication(hostVetting.id, hostVetting.status, note);
          k.toast(t("Saved"));
        } finally {
          setSavingNote(false);
        }
      })
    : undefined;
  const noteArg = hostVetting && note.trim() !== hostVetting.note ? note : "";
  const step = (x: CurateEvent | null, label: string, icon: IconName): ReactNode =>
    x ? (
      <a className="cu-ib" href={href(x)} aria-label={label} title={label}>
        <Ico name={icon} size={18} />
      </a>
    ) : (
      <button type="button" className="cu-ib" disabled aria-label={label}>
        <Ico name={icon} size={18} />
      </button>
    );
  return (
    <aside className="cu-drawer" aria-label={titleOf(t, e)}>
      <div className="cu-dbar">
        <a
          className="cu-ib cu-dclose"
          href={close}
          data-up=""
          aria-label={t("Close")}
          title={t("Close")}
          onClick={(ev) => {
            if (ev.defaultPrevented || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey || ev.button !== 0) return;
            ev.preventDefault();
            if (k.up) k.up(close);
            else k.go(close);
          }}
        >
          <Ico name="x" size={18} />
        </a>
        {e.trash ? null : (
          <>
            <button type="button" className="cu-b sm ghost" onClick={() => void copyLink()}>
              <Ico name="link" size={16} />
              {t("Copy Link")}
            </button>
            {canFeedback ? (
              <button type="button" className="cu-b sm ghost" onClick={() => openQr("event")}>
                <Ico name="qr" size={16} />
                {t("QR Code")}
              </button>
            ) : null}
            <a className="cu-b sm ghost" href={eventRoute(`/events/${evSlug}`, here)}>
              {t("Event Page")}
              <Ico name="open" size={16} />
            </a>
          </>
        )}
        <span className="grow" />
        {step(prev, t("Previous Event"), "up")}
        {step(next, t("Next Event"), "down")}
      </div>
      <div className="cu-dbody">
        <Cover k={k} e={e} />
        <div>
          <h2 className="cu-dtitle" dir="auto">
            {titleOf(t, e)}
          </h2>
          <div className="cu-marks">
            <Tags k={k} e={e} review />
            {slots
              ? k.renderSlot(
                  "curate.row",
                  k.owner(`row:${e.id}`, () => ({ sub: e.id })),
                )
              : null}
          </div>
        </div>
        {e.src ? (
          <p className="cu-note src">
            {t("From {from} · {group}", { from: e.src.from, group: e.src.group })}
            {e.src.url ? (
              <>
                {" "}
                <a href={e.src.url} target="_blank" rel="noopener">
                  {t("View at Source")}
                </a>
              </>
            ) : null}
          </p>
        ) : null}
        <div className="cu-facts">
          <div className="cu-fact">
            <DateTile e={e} />
            <span>
              <b>{dayLabel(w0)}</b>
              <span className="m">{span}</span>
            </span>
          </div>
          {e.place ? (
            <div className="cu-fact">
              <span className="cu-ico">
                <Ico name="pin" size={19} />
              </span>
              <span className="cu-inline" dir="auto">
                <b>{e.place}</b>
                {common ? <i className="cu-tag">{t("Usual place")}</i> : null}
              </span>
            </div>
          ) : null}
        </div>
        <dl className="cu-dl cu-dhosts">
          <dt>{t("Hosts")}</dt>
          {e.trash || e.archived ? (
            <dd className="cu-inline">
              {e.src ? null : <Mark id={e.host} size={20} />}
              {hostName(k, e)}
            </dd>
          ) : (
            <dd>
              {e.src ? <span className="cu-inline">{hostName(k, e)}</span> : null}
              <Hosts k={k} e={e} />
            </dd>
          )}
        </dl>
        {hostVetting && vettingBadge ? (
          <section className="cu-about cu-vetting">
            <div className="cu-vetting-head">
              <h3>{t("Host Info")}</h3>
              <i className={`cu-tag cu-st-${vettingBadge.cls}`}>{vettingBadge.text}</i>
            </div>
            <dl className="cu-form-dl">
              <div>
                <dt>{t("Name")}</dt>
                <dd dir="auto">{vettingName || k.nameOf(e.host)}</dd>
              </div>
              {vettingContact.label ? (
                <div>
                  <dt>{t("Contact")}</dt>
                  <dd className="cu-vetting-contact" dir="auto">
                    <span>{vettingContact.label}</span>
                    <button type="button" className="cu-b ghost cu-vetting-copy" onClick={copyVettingContact}>
                      <Ico name="link" size={14} />
                      {t("Copy")}
                    </button>
                  </dd>
                </div>
              ) : null}
              {vettingBackground ? (
                <div>
                  <dt>{t("Background")}</dt>
                  <dd dir="auto">{vettingBackground}</dd>
                </div>
              ) : null}
              {vettingLink ? (
                <div>
                  <dt>{t("Link")}</dt>
                  <dd>
                    {/^https?:\/\//i.test(vettingLink) ? (
                      <a href={vettingLink} target="_blank" rel="noopener">
                        {vettingLink}
                      </a>
                    ) : (
                      vettingLink
                    )}
                  </dd>
                </div>
              ) : null}
              {k.closed && hostVetting.note ? (
                <div>
                  <dt>{t("Note")}</dt>
                  <dd dir="auto">{hostVetting.note}</dd>
                </div>
              ) : null}
            </dl>
            {k.closed ? null : (
              <div className="cu-form-vet">
                <label className="cu-form-lbl">
                  <span>{t("Note")}</span>
                  <textarea
                    data-note="1"
                    className="cu-sheet-in"
                    rows={2}
                    disabled={savingNote}
                    placeholder={t("Notes from chat")}
                    value={note}
                    onChange={(ev) => setNote(ev.target.value)}
                  />
                </label>
                {note.trim() !== hostVetting.note ? (
                  <div>
                    <button type="button" className="cu-b sm ghost" disabled={savingNote} onClick={saveVettingNote}>
                      {t("Save")}
                    </button>
                  </div>
                ) : null}
              </div>
            )}
          </section>
        ) : null}
        <dl className="cu-dl">
          {e.going.size > 0 ? (
            <>
              <dt>{t("Sign-ups")}</dt>
              <dd>{t("{n, plural, one {# going} other {# going}}", { n: e.going.size })}</dd>
            </>
          ) : null}
          {e.src ? (
            <>
              <dt>{t("Brought In", { $ctx: "Title: who brought this event into the city calendar from outside, and when" })}</dt>
              <dd>
                {e.autoBy ? t("Brought in automatically · turned on by {name}", { name: k.nameOf(e.autoBy) }) : k.nameOf(e.by)} ·{" "}
                {when(e.at)}
              </dd>
            </>
          ) : null}
          <dt>{t("Calendar scope")}</dt>
          <dd>{SCOPES(t)[e.scope]}</dd>
          {e.reviewBy && !e.src ? (
            <>
              <dt>
                {e.review === "ok"
                  ? t("Approved", { $ctx: "Title: who approved this event into the city calendar, and when" })
                  : e.everListed
                    ? t("Closed")
                    : t("Declined", { $ctx: "Title: who declined this event, and when" })}
              </dt>
              <dd>
                {k.nameOf(e.reviewBy)} · {when(e.reviewAt)}
              </dd>
            </>
          ) : null}
          {e.trash ? (
            <>
              <dt>{t("Deleted", { $ctx: "Title: who deleted this event, and when" })}</dt>
              <dd>
                {k.nameOf(e.trash.by)} · {when(e.trash.at)}
              </dd>
            </>
          ) : null}
        </dl>
        {canFeedback ? (
          <section className="cu-about cu-ev-fb">
            <div className="cu-ev-fb-head">
              <h3>
                {t("Feedback")}
                {fbSummary && fbSummary.count > 0 ? (
                  <span className="cu-ev-fb-score">
                    ★ {(fbSummary.averages.overall ?? 0).toFixed(1)}（
                    {t("{n, plural, one {# response} other {# responses}}", { n: fbSummary.count })}）
                  </span>
                ) : (
                  <span className="cu-ev-fb-empty">{t("None yet")}</span>
                )}
              </h3>
              {fbSummary && fbSummary.count > 0 ? (
                <a className="cu-ev-fb-more" href={`${k.base}/feedback/${evSlug}`}>
                  {t("View Details")}
                </a>
              ) : null}
            </div>
            <div className="cu-inline">
              <a className="cu-b sm" href={eventRoute(`/events/${evSlug}/feedback`, here)}>
                {t("Open Form")}
              </a>
              <button type="button" className="cu-b sm ghost" onClick={() => void copyFeedbackLink()}>
                {t("Copy Link")}
              </button>
              <button type="button" className="cu-b sm ghost" onClick={() => openQr("feedback")}>
                {t("QR Code")}
              </button>
            </div>
          </section>
        ) : null}
        {e.review === "no" && e.why ? (
          <div className={`cu-why ${e.everListed ? "off" : "no"}`}>
            <span className="cu-why-k">{t("Reason")}</span>
            <p dir="auto">{e.why}</p>
          </div>
        ) : null}
        {slots ? (
          <div className="cu-slot">
            {k.renderSlot(
              "curate.review",
              k.owner(`review:${e.id}:${c.id}`, () => ({ sub: e.id, city: c.id })),
            )}
          </div>
        ) : null}
        {e.about ? (
          <section className="cu-about">
            <h3>{t("About")}</h3>
            <p className="cu-bio" dir="auto">
              {e.about}
            </p>
          </section>
        ) : null}
        {k.closed ? (
          <p className="cu-actions cu-closed">{t("This city has closed. You can no longer review events.")}</p>
        ) : (
          <div className="cu-actions">
            {stepsOf(k, e, noteArg).map((s) => (
              <button key={s.key} type="button" className={`cu-b ${s.main ? "primary" : "ghost"}`} onClick={act(() => s.run([e]))}>
                {s.icon ? <Ico name="check" size={18} /> : null}
                {s.label}
              </button>
            ))}
            {e.trash ? null : (
              <>
                <span className="grow" />
                <button type="button" className="cu-b danger" onClick={act(() => trashStep(k).run([e]))}>
                  {t("Delete", { $ctx: 'Button: delete this event so no app shows it any more; can be restored under "Deleted"' })}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </aside>
  );
}

function Cover({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  if (e.cover !== "" && e.coverType !== "") return <Kept k={k} e={e} />;
  return <Shown e={e} url={e.src !== null ? e.image : ""} />;
}
function Kept({ k, e }: { readonly k: Kit; readonly e: CurateEvent }): ReactNode {
  return <Shown e={e} url={k.useFile(e.cover, e.coverType) ?? ""} />;
}
function Shown({ e, url }: { readonly e: CurateEvent; readonly url: string }): ReactNode {
  return url ? (
    <img className="cu-cover" src={url} alt="" draggable={false} />
  ) : (
    <span className="cu-cover" style={{ "--h": hueOf(e) } as CSSProperties} aria-hidden="true" />
  );
}
