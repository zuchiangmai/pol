import { type Creator, eventCredits, isStandIn, personSlug } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { Link2 } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { type HostFace, hostFaces } from "../helpers.ts";
import type { Ev, EvAgendaPart, PictureRef } from "../model.ts";
import { Editable } from "./editable.tsx";
import { MAP, PIN, Raw } from "./icons.tsx";
import { handleOf, type Kit, type T } from "./kit.ts";
import {
  clock,
  dayLabel,
  gmt,
  HOUR,
  hm,
  hue,
  hueOf,
  localeNow,
  localTz,
  mapLinks,
  mdLabel,
  motifOf,
  nowIn,
  wall,
  wallFmt,
  zoned,
} from "./lib/ev.ts";

export const speakersOf = (e: Ev): readonly Creator[] => eventCredits(e.agenda, []).performer ?? [];

export function personHref(k: Kit, did: string): string {
  const slug = personSlug(did, handleOf(k, did), k.city?.members);
  return `/@${slug.replace(/^@/, "")}`;
}

export function SpeakerLine({
  k,
  people,
  links = true,
}: {
  readonly k: Kit;
  readonly people: readonly Creator[];
  readonly links?: boolean;
}) {
  return (
    <span className="ev-performers">
      <span className="ev-credit-label">{k.t("Speakers")}</span>
      {people.map((person, i) => {
        const did = person.did;
        const name = person.name || (did ? k.nameOf(did) : "");
        const body = (
          <>
            {did && <Mark who={did} size={links ? 22 : 18} />}
            <span dir="auto">{name}</span>
          </>
        );
        if (links && did && !isStandIn(did))
          return (
            <a key={did} className="ev-performer" href={personHref(k, did)}>
              {body}
            </a>
          );
        return (
          <span className="ev-performer" key={did ?? `${person.name}-${i}`}>
            {body}
          </span>
        );
      })}
    </span>
  );
}

export const facesOf = (e: Ev, city?: { readonly id: string; readonly name: string } | null): HostFace[] =>
  hostFaces(e, city ? { did: city.id, label: city.name } : undefined);
export const faceName = (k: Kit, f: HostFace): string => ("who" in f ? k.nameOf(f.who) : f.name);
export const faceKey = (f: HostFace): string => ("who" in f ? f.who : `n:${f.name} ${f.url}`);
export function FaceIcon({ f, size, ph = false }: { readonly f: HostFace; readonly size: number; readonly ph?: boolean }): ReactNode {
  if ("who" in f)
    return (
      <Raw>
        <Sigil value={f.who} size={size} />
      </Raw>
    );
  if (f.image)
    return (
      <img
        className="ev-face"
        src={f.image}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        referrerPolicy="no-referrer"
        draggable={false}
      />
    );
  return ph ? <span className="ev-who-ph" aria-hidden="true" /> : null;
}
export const Mark = ({ who, size }: { readonly who: string; readonly size: number }): ReactNode =>
  who.startsWith("did:") ? (
    <Raw>
      <Sigil value={who} size={size} />
    </Raw>
  ) : (
    <span
      className="ev-init"
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.48)), "--h": hue(who) } as CSSProperties}
      aria-hidden="true"
    >
      {Array.from(who.trim())[0] ?? "?"}
    </span>
  );

export const REVIEW = (t: T): Readonly<Record<string, string>> => ({
  wait: t("Pending review", { $ctx: "Event status: submitted to the city, not yet approved" }),
  no: t("Declined", { $ctx: "Event status: reviewed by the city and kept off the city calendar" }),
  off: t("Removed", { $ctx: "Event status: was on the city calendar, then removed by the city" }),
});
export const LISTED = (t: T): string => t("Published", { $ctx: "Event status: on the calendar or needs no review; visible to everyone" });
export const reviewOf = (e: Ev): string => (e.review === "no" && e.everListed ? "off" : e.review);
export const rejected = (e: Ev): boolean => reviewOf(e) === "no";
export const STATUS = (t: T): Readonly<Record<string, string>> => ({
  checked: t("Checked in"),
  going: t("Signed up"),
  pending: t("Pending approval"),
  rejected: t("Declined", { $ctx: "List: the host declined this person's sign-up" }),
});
const TONES: Readonly<Record<string, string>> = {
  wait: "wait",
  pending: "wait",
  on: "ok",
  going: "ok",
  checked: "ok",
  no: "bad",
  rejected: "bad",
  off: "pulled",
  live: "live",
  cancelled: "dim",
  ended: "dim",
  unchecked: "dim",
};
export const tone = (state: string): string => TONES[state] ?? "";
export const Count = ({ n, due = false }: { readonly n: number; readonly due?: boolean }): ReactNode => (
  <span className={`ev-count-n${due ? " due" : ""}`}>{n}</span>
);
const PHASE = (t: T): Readonly<Record<string, string>> => ({
  live: t("Happening now"),
  due: t("Happening now"),
  upcoming: "",
  past: t("Ended"),
  ended: t("Ended"),
  cancelled: t("Canceled"),
});
export const kickerOf = (t: T, p: string, m: string, e: Pick<Ev, "start" | "tz">): string =>
  PHASE(t)[p] || (m === "day" ? t("Starts {time}", { time: clock(wall(e.start, e.tz)) + zoneSuffix(e.tz, e.start) }) : "");

type PosterOf = Pick<Ev, "id" | "title" | "start" | "tz"> & { readonly tint?: string; readonly motif?: string };
export function Poster({
  k,
  e,
  kind,
  src = "",
  cover = null,
}: {
  readonly k: Kit;
  readonly e: PosterOf;
  readonly kind: string;
  readonly src?: string;
  readonly cover?: PictureRef | null;
}): ReactNode {
  if (!src && cover && "cid" in cover) return <KeptPoster k={k} e={e} kind={kind} cid={cover.cid} type={cover.type} />;
  return <Drawn k={k} e={e} kind={kind} shown={src || (cover && "url" in cover ? cover.url : "")} />;
}
function KeptPoster({
  k,
  e,
  kind,
  cid,
  type,
}: {
  readonly k: Kit;
  readonly e: PosterOf;
  readonly kind: string;
  readonly cid: string;
  readonly type: string;
}): ReactNode {
  const kept = k.useFile(cid, type);
  return <Drawn k={k} e={e} kind={kind} shown={kept ?? ""} />;
}
function Drawn({ k, e, kind, shown }: { readonly k: Kit; readonly e: PosterOf; readonly kind: string; readonly shown: string }): ReactNode {
  const { t } = k;
  if (shown)
    return (
      <span className={`ev-poster cover ${kind}`} aria-hidden="true">
        <img src={shown} alt="" draggable={false} referrerPolicy="no-referrer" />
      </span>
    );
  const w = wall(e.start, e.tz);
  const date = kind.includes("thumb") ? wallFmt(w, { month: "numeric", day: "numeric" }) : dayLabel(w);
  return (
    <span className={`ev-poster ${kind}`} data-motif={motifOf(e)} style={{ "--h": hueOf(e) } as CSSProperties} aria-hidden="true">
      <b>{e.title || t("No name")}</b>
      <i>{date}</i>
    </span>
  );
}

export function WhenWhere({
  hideLink,
  k,
  e,
}: {
  readonly k: Pick<Kit, "t"> & Partial<Pick<Kit, "open">>;
  readonly hideLink?: boolean;
  readonly e: Pick<Ev, "start" | "end" | "tz" | "place" | "allDay" | "link">;
}): ReactNode {
  const { t } = k;
  const w0 = wall(e.start, e.tz);
  const w1 = e.end ? wall(e.end, e.tz) : null;
  const span = e.allDay
    ? t("All day") + (w1 && w1.key !== w0.key ? ` – ${dayLabel(w1)}` : "") + zoneSuffix(e.tz, e.start)
    : clock(w0) + (w1 ? ` – ${w1.key === w0.key ? "" : `${dayLabel(w1)} `}${clock(w1)}` : "") + zoneSuffix(e.tz, e.start);
  const here = localTz();
  const local = !e.allDay && gmt(e.start, here) !== gmt(e.start, e.tz) ? wall(e.start, here) : null;
  return (
    <>
      <div className="ev-row">
        <span className="ev-tile">
          <b>{wallFmt(w0, { month: "short" })}</b>
          <i>{w0.d}</i>
        </span>
        <span className="ev-row-t">
          <b>{dayLabel(w0)}</b>
          <span className="m">
            {span}
            {local
              ? ` · ${
                  local.key === w0.key
                    ? t("Your time: {time}", { time: clock(local) })
                    : t("Your time: {date} {time}", { date: mdLabel(local), time: clock(local) })
                }`
              : ""}
          </span>
        </span>
      </div>
      <div className="ev-row">
        <span className="ev-tile pin">
          <Raw>{PIN}</Raw>
        </span>
        <span className="ev-row-t">
          <b>{e.place}</b>
          {!e.place ? <span className="m">{t("Location not decided yet")}</span> : null}
        </span>
        {k.open && mapLinks(e.place).length ? (
          <button type="button" className="ev-map" onClick={() => k.open?.({ kind: "map", place: e.place })}>
            <Raw>{MAP}</Raw>
            {t("Map")}
          </button>
        ) : null}
      </div>
      {!hideLink && k.open && e.link && <MeetingLink t={t} link={e.link} />}
    </>
  );
}

export function MeetingLink({ t, link }: { t: T; link: string }) {
  return (
    <div className="ev-row">
      <span className="ev-tile pin">
        <Link2 aria-hidden />
      </span>
      <span className="ev-row-t">
        <a className="link" href={link} target="_blank" rel="noopener noreferrer">
          {link}
        </a>
        <span className="m">{t("Meeting link")}</span>
      </span>
    </div>
  );
}

function Speaker({
  k,
  x,
  host,
  onPick,
}: {
  readonly k: Kit;
  readonly x: EvAgendaPart;
  readonly host: boolean;
  readonly onPick: () => void;
}): ReactNode {
  const { t } = k;
  const face = x.by ? (
    <>
      <Mark who={x.by} size={16} />
      <span>{x.who || k.nameOf(x.by)}</span>
    </>
  ) : (
    x.who
  );
  if (host)
    return (
      <button type="button" className={`m${x.by ? " ev-ag-who" : face ? "" : " ph"}`} onClick={onPick}>
        {face || t("Speaker")}
      </button>
    );
  if (x.by?.startsWith("did:") && !isStandIn(x.by))
    return (
      <a className="m ev-ag-who" href={personHref(k, x.by)}>
        {face}
      </a>
    );
  return face ? <span className={`m${x.by ? " ev-ag-who" : ""}`}>{face}</span> : null;
}

type Seg = EvAgendaPart;
function changeSeg(k: Kit, queue: RefObject<Promise<unknown>>, e: Ev, i: number, at: number, fn: (x: Seg) => Seg | null): Promise<unknown> {
  const go = async (): Promise<void> => {
    const cur = k.a.latest(e.id) ?? e;
    const list = cur.agenda;
    const n = list[i]?.at === at ? i : list.findIndex((x) => x.at === at);
    const was = list[n];
    if (n < 0 || !was) return;
    const y = fn(was);
    if (y === was) return;
    await k.a.edit(cur.id, { agenda: y ? list.map((x, j) => (j === n ? y : x)) : list.filter((_, j) => j !== n) });
  };
  const next = queue.current.catch(() => {}).then(go);
  queue.current = next;
  return next;
}

export function Agenda({ k, e, host, run }: { readonly k: Kit; readonly e: Ev; readonly host: boolean; readonly run: Run }): ReactNode {
  const { t } = k;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const head = useRef<HTMLHeadingElement>(null);
  if (!host && !e.agenda.length) return null;
  const at = nowIn(e, k.now);
  const list = e.agenda;
  const change = (i: number, fn: (x: Seg) => Seg | null): Promise<unknown> => changeSeg(k, queue, e, i, list[i]?.at ?? Number.NaN, fn);
  const add = async (): Promise<void> => {
    const last = e.agenda[e.agenda.length - 1];
    await k.a.edit(e.id, { agenda: [...e.agenda, { at: last ? last.at + HOUR / 2 : e.start, title: "", who: "" }] });
    setTimeout(() => head.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const field = (i: number) => async (v: string) => {
    try {
      await change(i, (x) => (x.title === v ? x : { ...x, title: v }));
      return true;
    } catch (x) {
      return (x as Error).message;
    }
  };
  const time = (i: number) => (v: string) => {
    const x = list[i];
    if (!x || !v || v === hm(wall(x.at, e.tz))) return;
    const day = Date.parse(`${wall(x.at, e.tz).key}T00:00Z`);
    const ts = [-1, 0, 1]
      .map((n) => zoned(`${new Date(day + n * 24 * HOUR).toISOString().slice(0, 10)}T${v}`, e.tz))
      .filter(Number.isFinite)
      .sort((a, b) => Math.abs(a - x.at) - Math.abs(b - x.at))[0];
    if (ts !== undefined && Number.isFinite(ts) && ts !== x.at) run(() => change(i, (y) => ({ ...y, at: ts })))();
  };
  return (
    <>
      <h4 className="ev-sec" id="ev-agenda" ref={head}>
        <span>{t("Agenda")}</span>
        {host ? (
          <span className="ev-n">
            {list.length ? `${t("{n, plural, one {# item} other {# items}}", { n: list.length })} · ` : ""}
            {t("Changes save right away", {
              $ctx: "Gray text by the agenda subheading: agenda changes are saved immediately, no need to tap Save",
            })}
          </span>
        ) : null}
      </h4>
      {list.length ? (
        <ol className="ev-ag">
          {list.map((x, i) => (
            <li key={`${x.at}:${x.title}:${x.by ?? ""}`} className={i === at ? "now" : ""}>
              {host ? (
                <TimePicker
                  tone="warm"
                  className="ev-ag-t"
                  lang={localeNow()}
                  value={hm(wall(x.at, e.tz))}
                  aria-label={t("Time")}
                  onChange={time(i)}
                />
              ) : (
                <span className="ev-ag-t">{clock(wall(x.at, e.tz))}</span>
              )}
              <div className="ev-ag-b">
                {host ? (
                  <Editable t={t} as="b" value={x.title} onSave={field(i)} ph={t("Agenda item title")} max={120} />
                ) : (
                  <b>{x.title}</b>
                )}
                <div className="ev-ag-m">
                  <Speaker k={k} x={x} host={host} onPick={() => k.open({ kind: "speaker", e, i })} />
                </div>
              </div>
              {i === at ? <span className="ev-now">{t("Now")}</span> : null}
              {host ? (
                <button type="button" className="ev-ag-x" aria-label={t("Delete This Item")} onClick={run(() => change(i, () => null))}>
                  ×
                </button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {host ? (
        <button type="button" className="link ev-ag-add" onClick={run(add)}>
          {t("Add Item")}
        </button>
      ) : null}
    </>
  );
}

export const Unheld = ({ t }: { readonly t: T }): ReactNode => <span className="ev-unheld">{t("Not held: the city closed")}</span>;

export type Run = (fn: () => unknown) => () => void;

const LATE = 15000;
export function Missing({ k, id, wait = true }: { readonly k: Kit; readonly id: string; readonly wait?: boolean }): ReactNode {
  const { t } = k;
  const [late, setLate] = useState(false);
  useEffect(() => {
    void id;
    setLate(false);
    const n = setTimeout(() => setLate(true), LATE);
    return () => clearTimeout(n);
  }, [id]);
  const pending = wait && !k.gone.has(id) && (!late || k.syncing);
  if (pending && !late) return <p className="empty">{t("Looking for the event…")}</p>;
  return (
    <div className="empty">
      <p role="status">{pending ? t("Looking for the event…") : t("Event not found")}</p>
      <Button onClick={() => k.go("/events")}>{t("Back to Events")}</Button>
    </div>
  );
}

export function Box({
  head,
  right,
  children,
}: {
  readonly head: ReactNode;
  readonly right?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section className="ev-box">
      <h4>
        <span>{head}</span>
        {right}
      </h4>
      <div className="in">{children}</div>
    </section>
  );
}
