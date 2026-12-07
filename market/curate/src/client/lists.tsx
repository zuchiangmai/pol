import { recordCodeMap, recordSlug, resolveRecordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { Menu } from "@pol/ui-kit/menu";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Drawer } from "./drawer.tsx";
import { Ico } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { dayLabel, findEvents, monthLabel, over, type Wall, wall } from "./lib/ev.ts";
import { DateTile, Find, Head, hostName, ORDER, type Step, startOf, stateOf, stepsOf, Tags, titleOf, trashStep } from "./parts.tsx";

const RECENT = 14 * 864e5;

const soonest =
  (now: number) =>
  (a: CurateEvent, b: CurateEvent): number =>
    Number(over(a, now)) - Number(over(b, now)) || (over(a, now) ? b.start - a.start : a.start - b.start);

interface Pick {
  readonly keep: CurateEvent[];
  readonly all: boolean;
  has(id: string): boolean;
  toggle(id: string): void;
  toggleAll(): void;
  drop(done: readonly CurateEvent[]): void;
  clear(): void;
}

const EMPTY_PICK: ReadonlySet<string> = new Set();

function usePick(list: readonly CurateEvent[], reset: string): Pick {
  const [state, setState] = useState<{ readonly reset: string; readonly ids: ReadonlySet<string> }>(() => ({
    reset,
    ids: EMPTY_PICK,
  }));
  const picked = state.reset === reset ? state.ids : EMPTY_PICK;
  const update = (next: (prev: ReadonlySet<string>) => ReadonlySet<string>): void =>
    setState((prev) => ({ reset, ids: next(prev.reset === reset ? prev.ids : EMPTY_PICK) }));
  const keep = list.filter((e) => picked.has(e.id));
  const all = list.length > 0 && keep.length === list.length;
  return {
    keep,
    all,
    has: (id) => picked.has(id),
    toggle: (id) =>
      update((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    toggleAll: () => setState({ reset, ids: all ? EMPTY_PICK : new Set(list.map((e) => e.id)) }),
    drop: (done) =>
      update((s) => {
        const n = new Set(s);
        for (const e of done) n.delete(e.id);
        return n;
      }),
    clear: () => setState({ reset, ids: EMPTY_PICK }),
  };
}

function Row({
  k,
  e,
  href,
  on,
  tags,
  pick,
  plain = "",
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly href: string;
  readonly on: boolean;
  readonly tags: ReactNode;
  readonly pick: Pick;
  readonly plain?: string;
}): ReactNode {
  const { t } = k;
  const steps = stepsOf(k, e);
  const menuSteps = e.trash || k.closed ? steps : [...steps, trashStep(k)];
  const st = stateOf(t, e);
  const quiet = st[0] === plain;
  const later = useRef<(() => unknown) | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const go = (): void => {
    if (timer.current !== undefined) {
      clearTimeout(timer.current);
      timer.current = undefined;
    }
    const f = later.current;
    later.current = null;
    f?.();
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      later.current = null;
    },
    [],
  );
  const items = menuSteps.map((s) => ({
    label: s.label,
    ...(s.danger ? { danger: true } : {}),
    onSelect: () => {
      later.current = k.run(() => s.run([e]));
      clearTimeout(timer.current);
      timer.current = setTimeout(go, 300);
    },
  }));
  return (
    <li className={on ? "on" : ""}>
      {k.closed ? null : <input type="checkbox" aria-label={titleOf(t, e)} checked={pick.has(e.id)} onChange={() => pick.toggle(e.id)} />}
      <a className="cu-plain cu-row" href={href}>
        <DateTile e={e} />
        <span className="cu-what">
          <b dir="auto">{titleOf(t, e)}</b>
          <span className="m" dir="auto">
            {hostName(k, e)} · {startOf(e)}
            {e.place ? ` · ${e.place}` : ""}
          </span>
        </span>
        <span className="cu-stcol">{tags}</span>
      </a>
      {quiet ? (
        items.length ? (
          <Menu
            trigger={
              <button type="button" className="cu-ib cu-row-more" onFocus={go} aria-label={t("More Actions")}>
                <Ico name="more" size={16} />
              </button>
            }
            items={items}
          />
        ) : null
      ) : items.length ? (
        <Menu
          trigger={
            <button
              type="button"
              className={`cu-tag cu-st cu-pill ${st[0]}`}
              onFocus={go}
              aria-label={t("Status: {state}. Select to change.", { state: st[1] })}
            >
              {st[1]}
              <Ico name="down" size={14} />
            </button>
          }
          items={items}
        />
      ) : (
        <i className={`cu-tag cu-st ${st[0]}`}>{st[1]}</i>
      )}
    </li>
  );
}

function ListHead({ k, pick, children }: { readonly k: Kit; readonly pick: Pick; readonly children?: ReactNode }): ReactNode {
  const { t } = k;
  if (k.closed) return children ? <div className="cu-lhead">{children}</div> : null;
  return (
    <label className="cu-lhead">
      <input
        type="checkbox"
        aria-label={t("Select All")}
        checked={pick.all}
        ref={(el) => {
          if (el) el.indeterminate = !pick.all && pick.keep.length > 0;
        }}
        onChange={pick.toggleAll}
      />
      <span>{children || t("Select All")}</span>
    </label>
  );
}

function Bulk({ k, pick }: { readonly k: Kit; readonly pick: Pick }): ReactNode {
  const { t } = k;
  const n = pick.keep.length;
  if (!n || k.closed) return null;
  const by = new Map<string, Step & { list: CurateEvent[] }>();
  for (const e of pick.keep)
    for (const s of stepsOf(k, e)) {
      let held = by.get(s.key);
      if (!held) {
        held = { ...s, list: [] };
        by.set(s.key, held);
      }
      held.list.push(e);
    }
  const trashable = pick.keep.filter((e) => !e.trash);
  if (trashable.length) by.set("trash", { ...trashStep(k), list: trashable });
  const steps = [...by.values()].sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
  return (
    <BulkBar label={t("{n} selected", { n })} onClear={pick.clear} clearLabel={t("Clear Selection")}>
      {steps.map((s) => (
        <Button
          key={s.key}
          variant={s.danger ? "danger" : s.main ? "primary" : "secondary"}
          onClick={k.run(async () => {
            if ((await s.run(s.list)) !== false) pick.drop(s.list);
          })}
        >
          {s.list.length === n
            ? s.label
            : t("{action} ({n})", {
                $ctx: "Button at the bottom bar: this action, and how many checked events it applies to",
                action: s.label,
                n: s.list.length,
              })}
        </Button>
      ))}
    </BulkBar>
  );
}

export function Inbox({ k, item, section }: { readonly k: Kit; readonly item: string; readonly section: string }): ReactNode {
  const { t, evs, base, now } = k;
  const q = k.useStore((s) => s.inboxQuery);
  const setQ = k.ui.setInboxQuery;
  const found = findEvents(evs, q, k.nameOf);
  const finding = q.trim() !== "";
  const wait = found.filter((e) => e.review === "wait").sort(soonest(now));
  const back = found.filter((e) => e.review === "no").sort((a, b) => b.reviewAt - a.reviewAt);
  const ok = found.filter((e) => e.review === "ok" && (finding || !over(e, now) || (e.end || e.start) > now - RECENT)).sort(soonest(now));
  const returned = section === "returned";
  const passed = section === "passed";
  const list = returned ? back : passed ? ok : wait;
  const codes = useMemo(() => recordCodeMap(evs.map((e) => e.id)), [evs]);
  const pick = usePick(list, `${section}\n${q}`);
  const sel =
    (item
      ? resolveRecordSlug(
          item,
          evs,
          (e) => e.id,
          (e) => e.title,
          codes,
        )
      : undefined) || null;
  const label: Readonly<Record<string, string>> = {
    inbox: t("To Review", { $ctx: "Title: events submitted to the city for review, not yet approved" }),
    returned: t("Declined", { $ctx: "Title: events reviewed and kept out of the city calendar, and ones withdrawn from the calendar" }),
    passed: t("Published", { $ctx: "Title: events approved and in the city calendar" }),
  };
  const tabs = (
    [
      ["inbox", wait.length],
      ["returned", back.length],
      ["passed", ok.length],
    ] as const
  ).filter(([key, n]) => key === "inbox" || n || section === key);
  const empty = finding
    ? t("No matching events")
    : returned
      ? t("No declined events")
      : passed
        ? t("No published events yet")
        : t("No events to review");
  return (
    <>
      <Head title={t("To Review", { $ctx: "Curation section: events submitted to the city for review, not yet approved" })}>
        <Find t={t} q={q} setQ={setQ} />
      </Head>
      <nav
        className="cu-seg"
        aria-label={t("To Review", { $ctx: "Curation section: events submitted to the city for review, not yet approved" })}
      >
        {tabs.map(([key, n]) => (
          <a key={key} href={`${base}/${key}`} className={section === key ? "on" : ""} aria-current={section === key ? "page" : undefined}>
            {label[key]}
            {n ? <i className={key === "inbox" ? "cu-badge" : undefined}>{fmt.number(n)}</i> : null}
          </a>
        ))}
      </nav>
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {list.length ? (
            <>
              <div className="cu-card cu-flush">
                <ListHead k={k} pick={pick} />
                <ul className="cu-rows cu-inbox">
                  {list.map((e) => (
                    <Row
                      key={e.id}
                      k={k}
                      e={e}
                      pick={pick}
                      href={`${base}/${section}/${recordSlug(e.id, e.title, codes)}`}
                      on={sel?.id === e.id}
                      tags={<Tags k={k} e={e} />}
                      plain={passed ? "pass" : ""}
                    />
                  ))}
                </ul>
              </div>
              <Bulk k={k} pick={pick} />
            </>
          ) : (
            <p className="cu-empty">{empty}</p>
          )}
        </div>
        {sel ? <Drawer k={k} e={sel} list={list} section={section} slots /> : null}
      </div>
    </>
  );
}

export function Calendar({ k, item }: { readonly k: Kit; readonly item: string }): ReactNode {
  const { t, evs, base, now, c } = k;
  const allowId = useId();
  const codes = useMemo(() => recordCodeMap(evs.map((e) => e.id)), [evs]);
  const sel =
    (item
      ? resolveRecordSlug(
          item,
          evs,
          (e) => e.id,
          (e) => e.title,
          codes,
        )
      : undefined) || null;
  const calendarTab = k.useStore((s) => s.calendarTab);
  const past = calendarTab === "auto" ? !!sel && over(sel, now) : calendarTab === "past";
  const setPast = (next: boolean): void => k.ui.setCalendarTab(next ? "past" : "upcoming");
  const q = k.useStore((s) => s.calendarQuery);
  const setQ = k.ui.setCalendarQuery;
  const on = findEvents(evs, q, k.nameOf).filter((e) => e.review === "ok");
  const up = on.filter((e) => !over(e, now)).sort((a, b) => a.start - b.start);
  const old = on.filter((e) => over(e, now)).sort((a, b) => b.start - a.start);
  const list = past ? old : up;
  const pick = usePick(list, `${past}\n${q}`);
  const days: { key: string; w: Wall; list: CurateEvent[]; month: boolean }[] = [];
  for (const e of list) {
    const w0 = wall(e.start, e.tz);
    let d = days[days.length - 1];
    if (!d || d.key !== w0.key) {
      d = { key: w0.key, w: w0, list: [], month: past && (!d || d.key.slice(0, 7) !== w0.key.slice(0, 7)) };
      days.push(d);
    }
    d.list.push(e);
  }
  return (
    <>
      <Head title={t("Calendar", { $ctx: "Curation section: events in the city calendar" })} sub={t("{city}’s Calendar", { city: c.name })}>
        <Find t={t} q={q} setQ={setQ} />
      </Head>
      <div className="cu-card cu-policy">
        <div className="cu-policy-t">
          <label htmlFor={allowId}>{t("Auto-publish approved visitors")}</label>
          <span className="m">{t("First events need review. Later events go straight onto the calendar.")}</span>
        </div>
        <Switch
          id={allowId}
          disabled={k.closed}
          checked={c.allowVisitors}
          onCheckedChange={(on) => void k.run(() => k.a.setAllowVisitors(on))()}
        />
      </div>
      <div className="cu-seg" role="tablist" aria-label={t("Calendar", { $ctx: "Curation section: events in the city calendar" })}>
        <button type="button" role="tab" aria-selected={!past} className={past ? "" : "on"} onClick={() => setPast(false)}>
          {t("Upcoming")}
          <i>{up.length}</i>
        </button>
        <button type="button" role="tab" aria-selected={past} className={past ? "on" : ""} onClick={() => setPast(true)}>
          {t("Past")}
          <i>{old.length}</i>
        </button>
      </div>
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {days.length ? (
            <>
              <ListHead k={k} pick={pick} />
              {days.map((d) => (
                <section key={d.key} className="cu-day">
                  {d.month ? <h2 className="cu-month">{monthLabel(d.w)}</h2> : null}
                  <h3>{dayLabel(d.w)}</h3>
                  <div className="cu-card cu-flush">
                    <ul className="cu-rows cu-inbox">
                      {d.list.map((e) => (
                        <Row
                          key={e.id}
                          k={k}
                          e={e}
                          pick={pick}
                          href={`${base}/calendar/${recordSlug(e.id, e.title, codes)}`}
                          on={sel?.id === e.id}
                          tags={<Tags k={k} e={e} ended={!past} />}
                          plain="pass"
                        />
                      ))}
                    </ul>
                  </div>
                </section>
              ))}
              <Bulk k={k} pick={pick} />
            </>
          ) : (
            <p className="cu-empty">{q.trim() ? t("No matching events") : past ? t("No past events yet") : t("No upcoming events")}</p>
          )}
        </div>
        {sel ? <Drawer k={k} e={sel} list={list} section="calendar" slots /> : null}
      </div>
    </>
  );
}

export function Trash({ k, item, bin }: { readonly k: Kit; readonly item: string; readonly bin: readonly CurateEvent[] }): ReactNode {
  const { t, base } = k;
  const codes = useMemo(() => recordCodeMap(bin.map((e) => e.id)), [bin]);
  const sel =
    (item
      ? resolveRecordSlug(
          item,
          bin,
          (e) => e.id,
          (e) => e.title,
          codes,
        )
      : undefined) || null;
  const pick = usePick(bin, "trash");
  const title = t("Deleted", { $ctx: "Curation section: deleted events, no longer shown in any app, can be restored" });
  return (
    <>
      <Head title={title} />
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {bin.length ? (
            <>
              <div className="cu-card cu-flush">
                <ListHead k={k} pick={pick}>
                  {t("{n, plural, one {# deleted event} other {# deleted events}}", { n: bin.length })}
                </ListHead>
                <ul className="cu-rows cu-inbox">
                  {bin.map((e) => (
                    <Row
                      key={e.id}
                      k={k}
                      e={e}
                      pick={pick}
                      href={`${base}/trash/${recordSlug(e.id, e.title, codes)}`}
                      on={sel?.id === e.id}
                      tags={<Tags k={k} e={e} />}
                    />
                  ))}
                </ul>
              </div>
              <Bulk k={k} pick={pick} />
            </>
          ) : (
            <p className="cu-empty">{t("No deleted events")}</p>
          )}
        </div>
        {sel ? <Drawer k={k} e={sel} list={bin} section="trash" slots={false} /> : null}
      </div>
    </>
  );
}
