import { hostsEvent, isStandIn } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Textarea } from "@pol/ui-kit/textarea";
import { CalendarRange, ChevronLeft, Copy, ImagePlus, Plus, X } from "lucide-react";
import { type ReactNode, useState } from "react";
import type { Ev, EvCity, EvFields } from "../model.ts";
import { type EventsProps, evSlug, isAccountHost, resolveEv, type T } from "./kit.ts";
import { cleanTags, clock, dayLabel, findEvents, localTz, over, partOf, shiftDay, wall, zoned } from "./lib/ev.ts";
import { eventsIn, seasonSpan, seasonsOf } from "./lib/season.ts";
import "./seasons.css";

interface SectionOwner {
  readonly place: string;
  readonly city: string;
  readonly base: string;
  readonly item?: string;
}

type Props = Omit<EventsProps, "renderSlot"> & SectionOwner;

interface Here {
  readonly t: T;
  readonly world: ReadonlyMap<string, Ev>;
  readonly city: EvCity | null;
  readonly me: string;
  readonly now: number;
  readonly nameOf: ((did: string) => string) & { readonly handle?: (did: string) => string | undefined };
  readonly known: readonly string[];
  readonly base: string;
  readonly props: Props;
}

const KEY = "seasons";

/** 策展's 主题季 section: the city's Seasons, a new one, the events in each, and many events made at once. */
export function SeasonsSection(props: Props): ReactNode {
  const { sub, place, base, t } = props;
  const reviewer = props.useEvents((s) => s.city?.reviewer === true);
  if (!reviewer) return null;
  const on = sub === KEY;
  const href = `${base}/${KEY}`;
  if (place === "nav")
    return (
      <a href={href} className={on ? "on" : ""} aria-current={on ? "page" : undefined} {...(sub === "more" ? {} : { "data-replace": "" })}>
        <CalendarRange size={20} aria-hidden />
        <span className="grow">{t("Seasons")}</span>
      </a>
    );
  if (place !== "pane" || !on) return null;
  return <Pane {...props} />;
}

function Pane(props: Props): ReactNode {
  const { item = "", base, t } = props;
  const world = props.useEvents((s) => s.world);
  const city = props.useEvents((s) => s.city);
  const me = props.useEvents((s) => s.me);
  const nameOf = props.useNames((n) => n);
  const now = props.useClock((n) => n);
  const h: Here = { t, world, city, me, now, nameOf, known: nameOf.known ?? [], base: `${base}/${KEY}`, props };
  if (item === "new") return <NewSeason h={h} />;
  if (item === "convert") return <Convert h={h} />;
  if (item !== "") {
    const s = resolveEv({ world }, item);
    if (s?.kind !== "season") return <p className="cu-quiet">{t("This Season can’t be found.")}</p>;
    return <Detail key={s.id} h={h} s={s} />;
  }
  return <List h={h} />;
}

function Head({
  t,
  title,
  back,
  children,
}: {
  readonly t: T;
  readonly title: string;
  readonly back?: string;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="cu-head se-head">
      {back ? (
        <a className="se-back" href={back} aria-label={t("Seasons")} data-replace="">
          <ChevronLeft aria-hidden />
        </a>
      ) : null}
      <h2 className="grow">{title}</h2>
      {children}
    </header>
  );
}

function List({ h }: { readonly h: Here }): ReactNode {
  const { t } = h;
  const all = seasonsOf(h);
  const on = all.filter((s) => !over(s, h.now));
  const done = all.filter((s) => over(s, h.now)).reverse();
  const row = (s: Ev): ReactNode => (
    <li key={s.id}>
      <a className="se-row" href={`${h.base}/${evSlug(h, s)}`}>
        <CalendarRange aria-hidden />
        <span className="se-name">
          <b>{s.title}</b>
          <span>{`${seasonSpan(s)} · ${t("{n, plural, one {# event} other {# events}}", { n: eventsIn(h, s.id).length })}`}</span>
        </span>
      </a>
    </li>
  );
  return (
    <>
      <Head t={t} title={t("Seasons")}>
        <a className="cu-b" href={`${h.base}/convert`}>
          {t("Turn an Event into a Season")}
        </a>
        <a className="cu-b primary" href={`${h.base}/new`}>
          {t("New Season")}
        </a>
      </Head>
      <p className="cu-quiet">
        {t("A Season holds many events over weeks, such as a theme month. It takes no space and has no sign-up of its own.")}
      </p>
      {on.length ? <ul className="cu-card se-list">{on.map(row)}</ul> : <p className="cu-quiet">{t("No Seasons on now or coming")}</p>}
      {done.length ? (
        <>
          <h3 className="se-h">{t("Ended", { $ctx: "Heading: Seasons that are over" })}</h3>
          <ul className="cu-card se-list">{done.map(row)}</ul>
        </>
      ) : null}
    </>
  );
}

function useBusy(h: Here): [boolean, (fn: () => Promise<unknown>) => Promise<boolean>] {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    try {
      await fn();
      return true;
    } catch (x) {
      h.props.toast((x as Error).message, true);
      return false;
    } finally {
      setBusy(false);
    }
  };
  return [busy, run];
}

const today = (now: number, tz: string): string => wall(now, tz).key;

function Poster({ t, file, set }: { readonly t: T; readonly file: File | null; readonly set: (f: File | null) => void }): ReactNode {
  return (
    <span className="se-file">
      <label className="cu-b">
        <ImagePlus aria-hidden />
        <span>{file ? file.name : t("Poster")}</span>
        <input type="file" accept="image/*" hidden onChange={(x) => set(x.currentTarget.files?.[0] ?? null)} />
      </label>
      {file ? (
        <button type="button" className="se-x" aria-label={t("Remove")} onClick={() => set(null)}>
          <X aria-hidden />
        </button>
      ) : null}
    </span>
  );
}

function NewSeason({ h }: { readonly h: Here }): ReactNode {
  const { t } = h;
  const tz = localTz();
  const [title, setTitle] = useState("");
  const [from, setFrom] = useState(today(h.now, tz));
  const [to, setTo] = useState(shiftDay(today(h.now, tz), 30));
  const [about, setAbout] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, run] = useBusy(h);
  const bad =
    title.trim() === "" ? t("Enter a name first.") : !from || !to || to < from ? t("Choose an end day on or after the first day.") : "";
  const save = async (): Promise<void> => {
    const fields: EvFields = {
      kind: "season",
      title: title.trim(),
      about,
      place: "",
      allDay: true,
      tz,
      scope: "public",
      start: zoned(`${from}T00:00`, tz),
      end: zoned(`${shiftDay(to, 1)}T00:00`, tz),
    };
    if (await run(() => h.props.create(fields, file))) {
      h.props.toast(t("Season created"));
      h.props.go(h.base);
    }
  };
  return (
    <>
      <Head t={t} title={t("New Season")} back={h.base} />
      <div className="cu-card se-form">
        <Input label={t("Name")} value={title} maxLength={80} onChange={(x) => setTitle(x.currentTarget.value)} />
        <div className="se-two">
          <Input label={t("First day")} type="date" value={from} onChange={(x) => setFrom(x.currentTarget.value)} />
          <Input label={t("Last day")} type="date" value={to} onChange={(x) => setTo(x.currentTarget.value)} />
        </div>
        <Textarea label={t("About")} rows={5} value={about} maxLength={4000} onChange={(x) => setAbout(x.currentTarget.value)} />
        <Poster t={t} file={file} set={setFile} />
        {bad && title !== "" ? <p className="se-bad">{bad}</p> : null}
        <div className="se-acts">
          <Button variant="primary" disabled={busy || bad !== ""} onClick={() => void save()}>
            {t("Create")}
          </Button>
        </div>
      </div>
    </>
  );
}

function Convert({ h }: { readonly h: Here }): ReactNode {
  const { t } = h;
  const [q, setQ] = useState("");
  const [sure, setSure] = useState("");
  const [busy, run] = useBusy(h);
  const mine = [...h.world.values()].filter(
    (e) =>
      e.kind !== "season" &&
      e.state !== "cancelled" &&
      !over(e, h.now) &&
      e.archived !== true &&
      (!h.city || e.polis === h.city.id) &&
      hostsEvent(partOf(e, h.me, h.city)),
  );
  const list = findEvents(mine, q, h.nameOf)
    .sort((a, b) => a.start - b.start)
    .slice(0, 40);
  const go = async (e: Ev): Promise<void> => {
    if (sure !== e.id) {
      setSure(e.id);
      return;
    }
    if (await run(() => h.props.edit(e, { kind: "season", place: "", space: "" }))) {
      h.props.toast(t("It is a Season now"));
      h.props.go(`${h.base}/${evSlug(h, e)}`);
    }
  };
  return (
    <>
      <Head t={t} title={t("Turn an Event into a Season")} back={h.base} />
      <p className="cu-quiet">
        {t(
          "For an event that is really a theme month: it leaves the calendar and the spaces, gives up its place, and holds the events put into it.",
        )}
      </p>
      <Input placeholder={t("Search events")} value={q} onChange={(x) => setQ(x.currentTarget.value)} />
      <ul className="cu-card se-list">
        {list.map((e) => {
          const w = wall(e.start, e.tz);
          return (
            <li key={e.id} className="se-pick">
              <span className="se-name">
                <b>{e.title}</b>
                <span>{[dayLabel(w), e.place].filter((s) => s !== "").join(" · ")}</span>
              </span>
              <Button variant={sure === e.id ? "danger" : "secondary"} disabled={busy} onClick={() => void go(e)}>
                {sure === e.id ? t("Confirm") : t("Make It a Season")}
              </Button>
            </li>
          );
        })}
        {list.length ? null : <li className="cu-quiet">{t("No events you run that are coming")}</li>}
      </ul>
    </>
  );
}

function Detail({ h, s }: { readonly h: Here; readonly s: Ev }): ReactNode {
  const { t } = h;
  const [mode, setMode] = useState<"" | "add" | "make">("");
  const [busy, run] = useBusy(h);
  const items = eventsIn(h, s.id);
  const out = (e: Ev): void => void run(() => h.props.pickSeason(e, ""));
  return (
    <>
      <Head t={t} title={s.title} back={h.base}>
        <a className="cu-b" href={`/events/${evSlug(h, s)}`}>
          {t("Open", { $ctx: "Button: open the Season's page in Events" })}
        </a>
        <a className="cu-b" href={`/events/${evSlug(h, s)}/edit`}>
          {t("Edit")}
        </a>
      </Head>
      <p className="cu-quiet">{`${seasonSpan(s)} · ${s.hosts.map((x) => h.nameOf(x)).join("、")}`}</p>
      <div className="se-tabs" role="tablist">
        {(
          [
            ["", t("Events", { $ctx: "Tab: the events in this Season" })],
            ["add", t("Add Events", { $ctx: "Tab: put events already on the calendar into this Season" })],
            ["make", t("Create Events", { $ctx: "Tab: create many events in this Season at once" })],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={mode === key}
            className={mode === key ? "on" : ""}
            onClick={() => setMode(key)}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "add" ? (
        <Add h={h} s={s} />
      ) : mode === "make" ? (
        <Make h={h} s={s} done={() => setMode("")} />
      ) : (
        <ul className="cu-card se-list">
          {items.map((e) => {
            const w = wall(e.start, e.tz);
            return (
              <li key={e.id} className="se-pick">
                <a className="se-name" href={`/events/${evSlug(h, e)}`}>
                  <b>{e.title}</b>
                  <span>{[dayLabel(w), e.allDay ? "" : clock(w), e.place].filter((x) => x !== "").join(" · ")}</span>
                </a>
                <Button variant="secondary" disabled={busy} onClick={() => out(e)}>
                  {t("Take Out", { $ctx: "Button: take an event out of the Season; the event stays on the calendar" })}
                </Button>
              </li>
            );
          })}
          {items.length ? null : <li className="cu-quiet">{t("No events in this Season yet")}</li>}
        </ul>
      )}
    </>
  );
}

function Add({ h, s }: { readonly h: Here; readonly s: Ev }): ReactNode {
  const { t } = h;
  const [q, setQ] = useState("");
  const [busy, run] = useBusy(h);
  const end = s.end ?? s.start;
  const pool = [...h.world.values()].filter(
    (e) =>
      e.kind !== "season" &&
      e.season !== s.id &&
      e.state !== "cancelled" &&
      e.archived !== true &&
      (e.review === "" || e.review === "ok") &&
      (!h.city || e.polis === h.city.id) &&
      (q.trim() !== "" || (e.start < end && (e.end ?? e.start) > s.start)),
  );
  const list = findEvents(pool, q, h.nameOf)
    .sort((a, b) => a.start - b.start)
    .slice(0, 60);
  return (
    <>
      <Input placeholder={t("Search all events")} value={q} onChange={(x) => setQ(x.currentTarget.value)} />
      <p className="cu-quiet">{q.trim() ? "" : t("Events on the calendar during this Season")}</p>
      <ul className="cu-card se-list">
        {list.map((e) => {
          const w = wall(e.start, e.tz);
          const other = e.season ? h.world.get(e.season)?.title : undefined;
          return (
            <li key={e.id} className="se-pick">
              <span className="se-name">
                <b>{e.title}</b>
                <span>{[dayLabel(w), e.place, other ? t("In {name}", { name: other }) : ""].filter((x) => x !== "").join(" · ")}</span>
              </span>
              <Button variant="secondary" disabled={busy} onClick={() => void run(() => h.props.pickSeason(e, s.id))}>
                <Plus aria-hidden />
                {t("Add")}
              </Button>
            </li>
          );
        })}
        {list.length ? null : <li className="cu-quiet">{t("No matching events")}</li>}
      </ul>
    </>
  );
}

interface Draft {
  readonly key: number;
  readonly title: string;
  readonly day: string;
  readonly from: string;
  readonly to: string;
  readonly place: string;
  readonly host: string;
  readonly about: string;
  readonly link: string;
  readonly tags: string;
  readonly file: File | null;
  readonly why: string;
}

let drafts = 0;
const blank = (day: string, like?: Partial<Draft>): Draft => ({
  title: "",
  from: "19:00",
  to: "21:00",
  place: "",
  host: "",
  about: "",
  link: "",
  tags: "",
  file: null,
  why: "",
  ...like,
  day,
  key: ++drafts,
});

function Make({ h, s, done }: { readonly h: Here; readonly s: Ev; readonly done: () => void }): ReactNode {
  const { t } = h;
  const tz = s.tz || localTz();
  const first = wall(Math.max(s.start, h.now), tz).key;
  const [rows, setRows] = useState<Draft[]>(() => [blank(first)]);
  const [busy, setBusy] = useState(false);
  const people = [...new Set([h.me, ...(h.city?.members ?? []), ...h.known])]
    .filter((who) => isAccountHost(who) && !isStandIn(who))
    .sort((a, b) => h.nameOf(a).localeCompare(h.nameOf(b)));
  const set = (key: number, patch: Partial<Draft>): void =>
    setRows((list) => list.map((r) => (r.key === key ? { ...r, ...patch, why: "" } : r)));
  const whyOf = (r: Draft): string =>
    r.title.trim() === ""
      ? t("Enter an event name first.")
      : !r.day || !r.from || !r.to
        ? t("Choose a day and times.")
        : r.to <= r.from
          ? t("Choose an end time after the start time.")
          : "";
  const save = async (): Promise<void> => {
    setBusy(true);
    let made = 0;
    const left: Draft[] = [];
    for (const r of rows) {
      const why = whyOf(r);
      if (why) {
        left.push({ ...r, why });
        continue;
      }
      const fields: EvFields = {
        title: r.title.trim(),
        about: r.about,
        place: r.place.trim(),
        link: r.link.trim(),
        tags: cleanTags(r.tags.split(/[,，、\s]+/)),
        tz,
        scope: "public",
        start: zoned(`${r.day}T${r.from}`, tz),
        end: zoned(`${r.day}T${r.to}`, tz),
        season: s.id,
        ...(r.host ? { hosts: [r.host] } : {}),
      };
      try {
        await h.props.create(fields, r.file);
        made += 1;
      } catch (x) {
        left.push({ ...r, why: (x as Error).message });
      }
    }
    setBusy(false);
    setRows(left);
    if (made) h.props.toast(t("{n, plural, one {# event created} other {# events created}}", { n: made }));
    if (!left.length) done();
  };
  return (
    <>
      <p className="cu-quiet">
        {t("Each line is one event in this Season. It goes on the calendar like any event you create, with the host you choose.")}
      </p>
      {rows.map((r, i) => (
        <div key={r.key} className="cu-card se-form se-draft">
          <div className="se-draft-h">
            <b>{t("Event {n}", { n: i + 1 })}</b>
            <button
              type="button"
              className="se-x"
              aria-label={t("Duplicate")}
              title={t("Duplicate")}
              onClick={() =>
                setRows((list) => [...list.slice(0, i + 1), blank(shiftDay(r.day, 1), { ...r, file: r.file }), ...list.slice(i + 1)])
              }
            >
              <Copy aria-hidden />
            </button>
            <button
              type="button"
              className="se-x"
              aria-label={t("Remove")}
              title={t("Remove")}
              disabled={rows.length === 1}
              onClick={() => setRows((list) => list.filter((x) => x.key !== r.key))}
            >
              <X aria-hidden />
            </button>
          </div>
          <Input label={t("Name")} value={r.title} maxLength={80} onChange={(x) => set(r.key, { title: x.currentTarget.value })} />
          <div className="se-three">
            <Input label={t("Day")} type="date" value={r.day} onChange={(x) => set(r.key, { day: x.currentTarget.value })} />
            <Input label={t("Starts")} type="time" value={r.from} onChange={(x) => set(r.key, { from: x.currentTarget.value })} />
            <Input label={t("Ends")} type="time" value={r.to} onChange={(x) => set(r.key, { to: x.currentTarget.value })} />
          </div>
          <div className="se-two">
            <Input label={t("Place")} value={r.place} maxLength={120} onChange={(x) => set(r.key, { place: x.currentTarget.value })} />
            <label className="se-sel">
              <span>{t("Host")}</span>
              <select className="sl-select" value={r.host} onChange={(x) => set(r.key, { host: x.currentTarget.value })}>
                <option value="">{t("Me", { $ctx: "Host choice: the person creating the events hosts it" })}</option>
                {people
                  .filter((who) => who !== h.me)
                  .map((who) => (
                    <option key={who} value={who}>
                      {h.nameOf(who)}
                    </option>
                  ))}
              </select>
            </label>
          </div>
          <Textarea
            label={t("About")}
            rows={3}
            value={r.about}
            maxLength={4000}
            onChange={(x) => set(r.key, { about: x.currentTarget.value })}
          />
          <div className="se-two">
            <Input
              label={t("Link")}
              value={r.link}
              maxLength={500}
              placeholder="https://"
              onChange={(x) => set(r.key, { link: x.currentTarget.value })}
            />
            <Input
              label={t("Tags")}
              value={r.tags}
              placeholder={t("Up to 3, separated by commas")}
              onChange={(x) => set(r.key, { tags: x.currentTarget.value })}
            />
          </div>
          <Poster t={t} file={r.file} set={(file) => set(r.key, { file })} />
          {r.why ? <p className="se-bad">{r.why}</p> : null}
        </div>
      ))}
      <div className="se-acts">
        <Button
          variant="secondary"
          onClick={() =>
            setRows((list) => [
              ...list,
              blank(shiftDay(list.at(-1)?.day ?? first, 1), {
                from: list.at(-1)?.from ?? "19:00",
                to: list.at(-1)?.to ?? "21:00",
                place: list.at(-1)?.place ?? "",
                host: list.at(-1)?.host ?? "",
              }),
            ])
          }
        >
          <Plus aria-hidden />
          {t("Add a Line", { $ctx: "Button: add one more event to the batch being created" })}
        </Button>
        <Button variant="primary" disabled={busy || rows.length === 0} onClick={() => void save()}>
          {t("Create All", { $ctx: "Button: create every event listed in the batch" })}
        </Button>
      </div>
    </>
  );
}
