import {
  defaultEventFeedbackDef,
  defaultHostApplyDef,
  type EventFeedbackSummary,
  type FoldedFormEntry,
  type FormReviewStatus,
  recordCodeMap,
  recordSlug,
  resolveRecordSlug,
} from "@pol/app-kit";
import { isSafeInternalRoute, withFrom } from "@pol/contract/routes";
import { fmt } from "@pol/ui/helpers";
import { Qr } from "@pol/ui-kit/figures";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Ico, Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { clock, dayLabel, gmt, wall } from "./lib/ev.ts";
import { contactLine, Find, Head, hostName, reviewStatusBadge, startOf, titleOf } from "./parts.tsx";

const fmtScore = (val: number | null): string => (val === null ? "—" : val.toFixed(1));

const entryAverage = (entry: FoldedFormEntry): string => {
  let sum = 0;
  let n = 0;
  for (const key of ["overall", "communication", "support"] as const) {
    const v = entry.answers[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      sum += v;
      n += 1;
    }
  }
  return n > 0 ? (sum / n).toFixed(1) : "—";
};

const emptySummary = (target: string): EventFeedbackSummary => ({
  target,
  count: 0,
  pendingCount: 0,
  averages: { overall: null, communication: null, support: null },
  entries: [],
});

const safeWithFrom = (path: string, from: string): string =>
  isSafeInternalRoute(path) && isSafeInternalRoute(from) ? withFrom(path, from) : path;

/** Coordinator and curator directory for external hosts and standalone inquiries (`/curate/hosts`). */
export function ApplicationsView({ k, item }: { readonly k: Kit; readonly item: string }): ReactNode {
  const { t, c, forms } = k;
  const applyOpenId = useId();
  const [togglingApply, setTogglingApply] = useState(false);
  const filter = k.useStore((s) => s.appFilter);
  const setFilter = k.ui.setAppFilter;
  const query = k.useStore((s) => s.appQuery);
  const setQuery = k.ui.setAppQuery;
  const all = forms.applications;
  const needle = query.trim().toLowerCase();

  const searched = useMemo(() => {
    if (!needle) return all;
    return all.filter((entry) => {
      const name = typeof entry.answers.name === "string" ? entry.answers.name : "";
      const topic = typeof entry.answers.topic === "string" ? entry.answers.topic : "";
      const background = typeof entry.answers.background === "string" ? entry.answers.background : "";
      const contact = contactLine(entry.answers.contact).label;
      return [name, topic, background, contact, k.nameOf(entry.by), entry.note].join(" ").toLowerCase().includes(needle);
    });
  }, [all, needle, k]);

  const counts = useMemo(
    () => ({
      all: searched.length,
      wait: searched.filter((x) => x.status === "wait").length,
      ok: searched.filter((x) => x.status === "ok").length,
      no: searched.filter((x) => x.status === "no").length,
    }),
    [searched],
  );

  const list = useMemo(() => (filter === "all" ? searched : searched.filter((x) => x.status === filter)), [searched, filter]);
  const appCodes = useMemo(() => recordCodeMap(all.map((x) => x.id)), [all]);
  const appTitleOf = (entry: FoldedFormEntry): string => (typeof entry.answers.topic === "string" ? entry.answers.topic : "");
  const appSlug = (entry: FoldedFormEntry): string => recordSlug(entry.id, appTitleOf(entry), appCodes);
  const picked = item ? resolveRecordSlug(item, all, (x) => x.id, appTitleOf, appCodes) : undefined;
  const pendingCount = all.filter((x) => x.status === "wait").length;

  const idx = picked ? list.findIndex((x) => x.id === picked.id) : -1;
  const prev = idx > 0 ? (list[idx - 1] ?? null) : null;
  const next = idx >= 0 && idx + 1 < list.length ? (list[idx + 1] ?? null) : null;
  const basePath = `${k.base}/hosts`;

  const baseApplyDef = defaultHostApplyDef(c.id);
  const resolvedApplyDef = forms.defs.get(baseApplyDef.id) ?? baseApplyDef;
  const applyHref = safeWithFrom("/events/host-apply", picked ? `${basePath}/${appSlug(picked)}` : basePath);

  const copyApplyLink = k.run(async () => {
    const url = k.a.publicUrl("/events/host-apply");
    if (await k.a.copyText(url)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  });

  const toggleApplyOpen = (nextOpen: boolean): void => {
    void k.run(async () => {
      setTogglingApply(true);
      try {
        await k.a.setFormOpen(resolvedApplyDef, nextOpen);
        k.toast(nextOpen ? t("Applications opened") : t("Applications closed"));
      } finally {
        setTogglingApply(false);
      }
    })();
  };

  return (
    <>
      <Head title={t("Hosts")} sub={pendingCount ? t("{n} pending", { n: pendingCount }) : null}>
        <div className="cu-form-headacts">
          <a className="cu-b sm ghost" href={applyHref}>
            {t("Form")}
          </a>
          <button type="button" className="cu-b sm ghost" onClick={copyApplyLink}>
            <Ico name="link" size={16} />
            {t("Copy Link")}
          </button>
          <button
            type="button"
            className="cu-b sm"
            onClick={() => k.open({ kind: "host-qr", from: picked ? `${basePath}/${appSlug(picked)}` : basePath })}
          >
            <Ico name="qr" size={16} />
            {t("QR Code")}
          </button>
        </div>
        {all.length > 0 ? <Find t={t} q={query} setQ={setQuery} label={t("Search hosts or contacts")} /> : null}
      </Head>

      <div className="cu-card cu-policy">
        <div className="cu-policy-t">
          <label htmlFor={applyOpenId}>
            {t("Accept applications")}
            {!resolvedApplyDef.open ? <span className="cu-fb-shut"> · {t("Closed")}</span> : null}
          </label>
        </div>
        <Switch id={applyOpenId} disabled={k.closed || togglingApply} checked={resolvedApplyDef.open} onCheckedChange={toggleApplyOpen} />
      </div>

      {all.length > 0 ? (
        <div className="cu-chips">
          {(
            [
              ["all", t("All"), counts.all],
              ["wait", t("Pending", { $ctx: "Status: awaiting review" }), counts.wait],
              ["ok", t("Approved"), counts.ok],
              ["no", t("Declined", { $ctx: "Event review status: kept out of the city calendar" }), counts.no],
            ] as const
          ).map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className={`cu-chip${filter === key ? " on" : ""}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
              <i>{fmt.number(n)}</i>
            </button>
          ))}
        </div>
      ) : null}

      <div className="cu-split" data-item={picked ? "1" : ""}>
        <div className="cu-listcol">
          {list.length > 0 ? (
            <div className="cu-card cu-flush">
              <ul className="cu-rows cu-pad">
                {list.map((entry) => {
                  const name = (typeof entry.answers.name === "string" && entry.answers.name) || k.nameOf(entry.by);
                  const topic = typeof entry.answers.topic === "string" ? entry.answers.topic : "";
                  const background = typeof entry.answers.background === "string" ? entry.answers.background : "";
                  const contact = contactLine(entry.answers.contact).label;
                  const detail = !entry.ref && topic ? topic : background;
                  const badge = reviewStatusBadge(t, entry.status);
                  return (
                    <li key={entry.id}>
                      <a
                        href={`${basePath}/${appSlug(entry)}`}
                        className={`cu-rowlink${picked?.id === entry.id ? " on" : ""}`}
                        aria-current={picked?.id === entry.id ? "page" : undefined}
                      >
                        <Mark id={entry.by} size={32} />
                        <span className="grow">
                          <b dir="auto">{name}</b>
                          <span className="m cu-wrap" dir="auto">
                            {[contact, detail].filter(Boolean).join(" · ")}
                          </span>
                        </span>
                        <span className="cu-form-tags">
                          <i className={`cu-tag cu-st-${badge.cls}`}>{badge.text}</i>
                          {entry.pending ? <i className="cu-tag">{t("Not sent yet")}</i> : null}
                        </span>
                        <Ico name="go" size={16} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="cu-empty">{needle ? t("No matching hosts") : t("No external hosts yet")}</p>
          )}
        </div>
        {picked ? (
          <ApplicationDrawer k={k} entry={picked} cityName={c.name} close={basePath} slugOf={appSlug} prev={prev} next={next} />
        ) : null}
      </div>
    </>
  );
}

function ApplicationDrawer({
  k,
  entry,
  cityName,
  close,
  slugOf,
  prev,
  next,
}: {
  readonly k: Kit;
  readonly entry: FoldedFormEntry;
  readonly cityName: string;
  readonly close: string;
  readonly slugOf: (entry: FoldedFormEntry) => string;
  readonly prev: FoldedFormEntry | null;
  readonly next: FoldedFormEntry | null;
}): ReactNode {
  const { t } = k;
  const [note, setNote] = useState(entry.note);
  const [busy, setBusy] = useState(false);
  const lastId = useRef(entry.id);
  useEffect(() => {
    if (lastId.current !== entry.id) {
      lastId.current = entry.id;
      setNote(entry.note);
    }
  }, [entry.id, entry.note]);

  const name = (typeof entry.answers.name === "string" && entry.answers.name) || k.nameOf(entry.by);
  const contactInfo = contactLine(entry.answers.contact);
  const background = typeof entry.answers.background === "string" ? entry.answers.background : "";
  const topic = typeof entry.answers.topic === "string" ? entry.answers.topic : "";
  const link = typeof entry.answers.link === "string" ? entry.answers.link : "";
  const linkedEv = entry.ref ? k.evs.find((ev) => ev.id === entry.ref) : undefined;
  const badge = reviewStatusBadge(t, entry.status);

  const copyContact = async (): Promise<void> => {
    if (!contactInfo.copyValue) return;
    if (await k.a.copyText(contactInfo.copyValue)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  };

  const decide = (status: FormReviewStatus, noteOnly = false) =>
    k.run(async () => {
      setBusy(true);
      try {
        await k.a.reviewApplication(entry.id, status, note);
        k.toast(
          noteOnly
            ? t("Saved")
            : status === "ok"
              ? t("Approved")
              : t("Declined", { $ctx: "Event review status: kept out of the city calendar" }),
        );
      } finally {
        setBusy(false);
      }
    });

  const step = (x: FoldedFormEntry | null, label: string, icon: "up" | "down"): ReactNode =>
    x ? (
      <a className="cu-ib" href={`${close}/${slugOf(x)}`} aria-label={label} title={label}>
        <Ico name={icon} size={18} />
      </a>
    ) : (
      <button type="button" className="cu-ib" disabled aria-label={label}>
        <Ico name={icon} size={18} />
      </button>
    );

  return (
    <aside className="cu-drawer" aria-label={name}>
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
        <span className="grow" />
        {step(prev, t("Previous host"), "up")}
        {step(next, t("Next host"), "down")}
      </div>
      <div className="cu-dbody">
        <div className="cu-form-applicant">
          <Mark id={entry.by} size={38} />
          <div className="grow">
            <h2 className="cu-dtitle" dir="auto">
              {name}
            </h2>
            <p className="cu-sub">
              {cityName} · {fmt.dateTime(entry.at)}
            </p>
          </div>
          <span className="cu-form-tags">
            <i className={`cu-tag cu-st-${badge.cls}`}>{badge.text}</i>
            {entry.pending ? <i className="cu-tag">{t("Not sent yet")}</i> : null}
          </span>
        </div>

        <dl className="cu-form-dl">
          <div>
            <dt>{t("Contact")}</dt>
            <dd className="cu-vetting-contact" dir="auto">
              <span>{contactInfo.label || "—"}</span>
              {contactInfo.copyValue ? (
                <button type="button" className="cu-b ghost cu-vetting-copy" onClick={() => void copyContact()}>
                  <Ico name="link" size={14} />
                  {t("Copy")}
                </button>
              ) : null}
            </dd>
          </div>
          {linkedEv ? (
            <div>
              <dt>{t("Event", { $ctx: "Title: the linked event" })}</dt>
              <dd dir="auto">
                <a
                  className="link"
                  href={`${k.base}/${linkedEv.review === "wait" ? "inbox" : linkedEv.review === "no" ? "returned" : "calendar"}/${recordSlug(linkedEv.id, linkedEv.title, recordCodeMap(k.evs.map((ev) => ev.id)))}`}
                >
                  {titleOf(t, linkedEv)}
                </a>
              </dd>
            </div>
          ) : topic ? (
            <div>
              <dt>{t("Event Idea")}</dt>
              <dd dir="auto">{topic}</dd>
            </div>
          ) : null}
          <div>
            <dt>{t("Background")}</dt>
            <dd dir="auto">{background || "—"}</dd>
          </div>
          {link ? (
            <div>
              <dt>{t("Link")}</dt>
              <dd>
                <a className="link" href={link} target="_blank" rel="noopener noreferrer">
                  {link}
                </a>
              </dd>
            </div>
          ) : null}
          {entry.reviewBy ? (
            <div>
              <dt>{t("Last Reviewed")}</dt>
              <dd>
                {k.nameOf(entry.reviewBy)} · {fmt.dateTime(entry.reviewAt)}
              </dd>
            </div>
          ) : null}
        </dl>

        {k.closed ? (
          <p className="cu-closed">{t("This city has closed. Host statuses can no longer be changed.")}</p>
        ) : (
          <div className="cu-form-vet">
            <label className="cu-form-lbl">
              <span>{t("Note")}</span>
              <textarea
                data-note="1"
                className="cu-sheet-in"
                rows={3}
                disabled={busy}
                placeholder={t("Notes from chat")}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <div className="cu-actions">
              <button type="button" className="cu-b primary" disabled={busy} onClick={decide("ok")}>
                {t("Approve", { $ctx: "Button: let this event into the city calendar" })}
              </button>
              <button type="button" className="cu-b ghost" disabled={busy} onClick={decide(entry.status, true)}>
                {t("Save")}
              </button>
              <button type="button" className="cu-b danger" disabled={busy} onClick={decide("no")}>
                {t("Decline", { $ctx: "Button: keep this event out of the city calendar" })}
              </button>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
}

interface FeedbackRow {
  readonly target: string;
  readonly ev: CurateEvent | undefined;
  readonly summary: EventFeedbackSummary;
}

/** Curate dashboard for all city events' feedback links, QR codes, switches, and submitted ratings (`/curate/feedback`). */
export function FeedbackView({ k, item }: { readonly k: Kit; readonly item: string }): ReactNode {
  const { t, evs, forms } = k;
  const filter = k.useStore((s) => s.feedbackFilter);
  const setFilter = k.ui.setFeedbackFilter;
  const query = k.useStore((s) => s.feedbackQuery);
  const setQuery = k.ui.setFeedbackQuery;
  const byId = useMemo(() => new Map(evs.map((e) => [e.id, e])), [evs]);
  const needle = query.trim().toLowerCase();

  const allRows = useMemo((): readonly FeedbackRow[] => {
    const summaryByTarget = new Map(forms.feedback.map((s) => [s.target, s]));
    const activeEvs = evs.filter((e) => !e.archived && e.review !== "no").sort((a, b) => b.start - a.start || a.id.localeCompare(b.id));
    const seen = new Set(activeEvs.map((e) => e.id));
    const rows: FeedbackRow[] = activeEvs.map((ev) => ({
      target: ev.id,
      ev,
      summary: summaryByTarget.get(ev.id) ?? emptySummary(ev.id),
    }));
    for (const s of forms.feedback) {
      if (!seen.has(s.target)) rows.push({ target: s.target, ev: byId.get(s.target), summary: s });
    }
    return rows;
  }, [evs, forms.feedback, byId]);

  const searched = useMemo(() => {
    if (!needle) return allRows;
    return allRows.filter((row) => {
      const title = row.ev ? titleOf(t, row.ev) : row.target;
      const hosts = (row.ev?.hosts ?? []).map((h) => k.nameOf(h)).join(" ");
      const place = row.ev?.place ?? "";
      return `${title} ${hosts} ${place} ${row.target}`.toLowerCase().includes(needle);
    });
  }, [allRows, needle, k, t]);

  const counts = useMemo(() => {
    const has = searched.filter((r) => r.summary.count > 0).length;
    return { all: searched.length, has, none: searched.length - has };
  }, [searched]);

  const list = useMemo(
    () =>
      filter === "has"
        ? searched.filter((r) => r.summary.count > 0)
        : filter === "none"
          ? searched.filter((r) => r.summary.count === 0)
          : searched,
    [searched, filter],
  );

  const fbCodes = useMemo(() => recordCodeMap([...evs.map((e) => e.id), ...allRows.map((x) => x.target)]), [evs, allRows]);
  const fbSlug = (target: string): string => recordSlug(target, byId.get(target)?.title ?? "", fbCodes);
  const picked = item
    ? resolveRecordSlug(
        item,
        allRows,
        (x) => x.target,
        (x) => byId.get(x.target)?.title ?? "",
        fbCodes,
      )
    : undefined;
  const basePath = `${k.base}/feedback`;
  const idx = picked ? list.findIndex((x) => x.target === picked.target) : -1;
  const prev = idx > 0 ? (list[idx - 1] ?? null) : null;
  const next = idx >= 0 && idx + 1 < list.length ? (list[idx + 1] ?? null) : null;

  return (
    <>
      <Head title={t("Feedback")}>{allRows.length > 0 ? <Find t={t} q={query} setQ={setQuery} label={t("Search events")} /> : null}</Head>

      {allRows.length > 0 ? (
        <div className="cu-chips">
          {(
            [
              ["all", t("All"), counts.all],
              ["has", t("With Feedback"), counts.has],
              ["none", t("No Feedback"), counts.none],
            ] as const
          ).map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className={`cu-chip${filter === key ? " on" : ""}`}
              aria-pressed={filter === key}
              onClick={() => setFilter(key)}
            >
              {label}
              <i>{fmt.number(n)}</i>
            </button>
          ))}
        </div>
      ) : null}

      <div className="cu-split" data-item={picked ? "1" : ""}>
        <div className="cu-listcol">
          {list.length > 0 ? (
            <div className="cu-card cu-flush">
              <ul className="cu-rows cu-pad">
                {list.map((row) => {
                  const title = row.ev ? titleOf(t, row.ev) : row.target;
                  const time = row.ev ? startOf(row.ev) : "";
                  const overall = row.summary.averages.overall;
                  return (
                    <li key={row.target}>
                      <a
                        href={`${basePath}/${fbSlug(row.target)}`}
                        className={`cu-rowlink${picked?.target === row.target ? " on" : ""}`}
                        aria-current={picked?.target === row.target ? "page" : undefined}
                      >
                        <span className="grow">
                          <b dir="auto">{title}</b>
                          {time ? <span className="m">{time}</span> : null}
                        </span>
                        <span className={overall !== null ? "cu-fb-rate on" : "cu-fb-rate"}>
                          {overall !== null ? `★ ${overall.toFixed(1)}` : "—"}
                        </span>
                        <Ico name="go" size={16} />
                      </a>
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : (
            <p className="cu-empty">{needle ? t("No matching events") : t("No events yet")}</p>
          )}
        </div>
        {picked ? <FeedbackDrawer k={k} row={picked} close={basePath} codes={fbCodes} slugOf={fbSlug} prev={prev} next={next} /> : null}
      </div>
    </>
  );
}

function FeedbackDrawer({
  k,
  row,
  close,
  codes,
  slugOf,
  prev,
  next,
}: {
  readonly k: Kit;
  readonly row: FeedbackRow;
  readonly close: string;
  readonly codes: ReadonlyMap<string, string>;
  readonly slugOf: (target: string) => string;
  readonly prev: FeedbackRow | null;
  readonly next: FeedbackRow | null;
}): ReactNode {
  const { t } = k;
  const fbOpenId = useId();
  const [toggling, setToggling] = useState(false);
  const { ev, summary, target } = row;
  const title = ev ? titleOf(t, ev) : target;
  const slug = slugOf(target);
  const drawerPath = `${close}/${slug}`;
  const fbPath = `/events/${slug}/feedback`;
  const fbUrl = k.a.publicUrl(fbPath);
  const shortUrl = fbUrl.replace(/^https?:\/\//, "");
  const fbHref = safeWithFrom(fbPath, drawerPath);

  const baseDef = defaultEventFeedbackDef(target, title);
  const resolvedDef = k.forms.defs.get(baseDef.id) ?? baseDef;

  const eventDetailHref = ev
    ? `${k.base}/${ev.review === "wait" ? "inbox" : ev.review === "no" ? "returned" : "calendar"}/${recordSlug(ev.id, ev.title, codes)}`
    : "";

  const timeLine = useMemo(() => {
    if (!ev) return "";
    const w0 = wall(ev.start, ev.tz);
    const w1 = ev.end ? wall(ev.end, ev.tz) : null;
    return `${dayLabel(w0)} ${clock(w0)}${w1 ? ` – ${w1.key === w0.key ? "" : `${dayLabel(w1)} `}${clock(w1)}` : ""} ${gmt(ev.start, ev.tz)}`;
  }, [ev]);

  const metaLine = useMemo(() => {
    if (!ev) return "";
    const hosts = ev.src ? hostName(k, ev) : (ev.hosts.length ? ev.hosts : [ev.host]).map((h) => k.nameOf(h)).join("、");
    const going = ev.going.size ? t("{n, plural, one {# going} other {# going}}", { n: ev.going.size }) : "";
    return [ev.place, hosts, going].filter(Boolean).join(" · ");
  }, [ev, k, t]);

  const copyFeedback = k.run(async () => {
    if (await k.a.copyText(fbUrl)) k.toast(t("Copied"));
    else k.toast(t("Couldn’t copy."), true);
  });

  const openQr = (): void =>
    k.open({
      kind: "qr",
      title,
      slug,
      mode: "feedback",
      from: drawerPath,
      allowEventMode: ev !== undefined,
    });

  const toggleOpen = (nextOpen: boolean): void => {
    void k.run(async () => {
      setToggling(true);
      try {
        await k.a.setFormOpen(resolvedDef, nextOpen);
        k.toast(nextOpen ? t("Feedback opened") : t("Feedback closed"));
      } finally {
        setToggling(false);
      }
    })();
  };

  const step = (x: FeedbackRow | null, label: string, icon: "up" | "down"): ReactNode =>
    x ? (
      <a className="cu-ib" href={`${close}/${slugOf(x.target)}`} aria-label={label} title={label}>
        <Ico name={icon} size={18} />
      </a>
    ) : (
      <button type="button" className="cu-ib" disabled aria-label={label}>
        <Ico name={icon} size={18} />
      </button>
    );

  return (
    <aside className="cu-drawer" aria-label={title}>
      <div className="cu-dbar">
        <a
          className="cu-ib cu-dclose"
          href={close}
          data-up=""
          aria-label={t("Close")}
          title={t("Close")}
          onClick={(evClick) => {
            if (
              evClick.defaultPrevented ||
              evClick.metaKey ||
              evClick.ctrlKey ||
              evClick.shiftKey ||
              evClick.altKey ||
              evClick.button !== 0
            )
              return;
            evClick.preventDefault();
            if (k.up) k.up(close);
            else k.go(close);
          }}
        >
          <Ico name="x" size={18} />
        </a>
        {eventDetailHref ? (
          <a className="cu-b sm ghost" href={eventDetailHref}>
            {t("Event Details")}
          </a>
        ) : null}
        <span className="grow" />
        {step(prev, t("Previous Event"), "up")}
        {step(next, t("Next Event"), "down")}
      </div>
      <div className="cu-dbody">
        <div>
          <h2 className="cu-dtitle" dir="auto">
            {title}
          </h2>
          {timeLine ? <p className="cu-sub cu-fb-meta">{timeLine}</p> : null}
          {metaLine ? (
            <p className="cu-sub cu-fb-meta" dir="auto">
              {metaLine}
            </p>
          ) : null}
        </div>

        <div className="cu-fb-share">
          <div className="cu-fb-share-main">
            <button type="button" className="cu-qr-thumb" aria-label={t("QR Code")} title={t("QR Code")} onClick={openQr}>
              <Qr value={fbUrl} className="cu-qr-svg" />
            </button>
            <div className="cu-fb-share-acts">
              <a className="cu-fb-url" href={fbHref} title={fbUrl}>
                <span>{shortUrl}</span>
                <Ico name="open" size={14} />
              </a>
              <div className="cu-inline">
                <a className="cu-b sm primary" href={fbHref}>
                  {t("Open Form")}
                </a>
                <button type="button" className="cu-b sm ghost" onClick={copyFeedback}>
                  {t("Copy Link")}
                </button>
                <button type="button" className="cu-b sm ghost" onClick={openQr}>
                  {t("QR Code")}
                </button>
              </div>
            </div>
          </div>
          {k.closed ? null : (
            <div className="cu-fb-toggle">
              <label htmlFor={fbOpenId}>
                {t("Accept feedback")}
                {!resolvedDef.open ? <span className="cu-fb-shut"> · {t("Closed")}</span> : null}
              </label>
              <Switch id={fbOpenId} disabled={toggling} checked={resolvedDef.open} onCheckedChange={toggleOpen} />
            </div>
          )}
        </div>

        <dl className="cu-fb-stats">
          <div>
            <dt>{t("Overall")}</dt>
            <dd>{fmtScore(summary.averages.overall)}</dd>
          </div>
          <div>
            <dt>{t("Comms")}</dt>
            <dd>{fmtScore(summary.averages.communication)}</dd>
          </div>
          <div>
            <dt>{t("Support")}</dt>
            <dd>{fmtScore(summary.averages.support)}</dd>
          </div>
        </dl>

        {summary.entries.length === 0 ? (
          <p className="cu-fb-none">{t("No feedback yet")}</p>
        ) : (
          <div className="cu-fb-sec">
            <div className="cu-fb-cnt">{t("{n, plural, one {# response} other {# responses}}", { n: summary.count })}</div>
            <ul className="cu-fb-list">
              {summary.entries.map((entry, entryIdx) => {
                const highlights = typeof entry.answers.highlights === "string" ? entry.answers.highlights : "";
                const issues = typeof entry.answers.issues === "string" ? entry.answers.issues : "";
                const preview = [highlights, issues ? `${t("Suggestions")}：${issues}` : ""].filter(Boolean).join(" · ") || t("Rated");
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      className="cu-fb-card"
                      onClick={() => k.open({ kind: "comment", title, entries: summary.entries, index: entryIdx })}
                    >
                      <span className="cu-fb-top">
                        <Mark id={entry.by} size={24} />
                        <b className="grow">{k.nameOf(entry.by)}</b>
                        {entry.pending ? <i className="cu-tag">{t("Not sent yet")}</i> : null}
                        <span className="cu-fb-entry-score">★ {entryAverage(entry)}</span>
                        <Ico name="go" size={14} />
                      </span>
                      <span className="cu-fb-preview" dir="auto">
                        {preview}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
      </div>
    </aside>
  );
}
