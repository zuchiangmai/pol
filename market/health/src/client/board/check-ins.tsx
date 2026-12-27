import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Navigation } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { daysBetween, localToday, useToday } from "../day.ts";
import { sayOf } from "../devices/change-words.ts";
import { DeviceIcon } from "../devices/device-icon.tsx";
import { DEVICES, deviceTitle, KINDS, type Kind } from "../devices/registry.tsx";
import { Spark } from "../devices/spark.tsx";
import { TRACKED } from "../devices/tracked.ts";
import { fixed } from "../devices/visit/outcome.ts";
import { Stamp } from "../devices/visit/stamp.tsx";
import { type Stamped, type Visits, visitDay } from "../devices/visit/visits.ts";
import { changeOf, isHighest } from "../lib/health/score/change.ts";
import { localDay } from "../lib/health/score/sleep/clock.ts";
import { StampAward } from "./stamp-award.tsx";
import { keepSeen, wasSeen } from "./stations-seen.ts";
import type { Track } from "./tracks.ts";

const t = domain("health");

const MAP_URL = "https://maps.app.goo.gl/uhbgd1BNYyjgz4Gr5?g_st=ic";

export function checkIn(days: readonly string[], period: number, today: string) {
  const visits = new Set(days).size;
  const last = [...days].sort().at(-1);
  if (!last) return { state: "none" as const, last: "", left: 0, visits, since: 0 };
  const left = period - daysBetween(last, today);
  const state = left < 0 ? ("late" as const) : left === 0 ? ("due" as const) : ("done" as const);
  return { state, last, left, visits, since: period - left };
}

const NEWS_DAYS = 7;

function learnText(kind: Kind): string {
  switch (kind) {
    case "seca":
      return t("How much muscle and fat you have");
    case "dynamo":
      return t("How strong your grip is");
    case "fd":
      return t("How high you can jump");
    default:
      return t("How well your body uses oxygen");
  }
}

export function newsOf(kind: Kind, track: Track | null | undefined, today: string): string | null {
  const last = track?.days.at(-1);
  if (!track || !last) return null;
  const { noise, unit, digits } = TRACKED[kind];
  const change = changeOf(track.days, noise);
  if (!change) return null;
  const age = daysBetween(localDay(last.at, last.tz), today);
  if (change.way === "same" && age < NEWS_DAYS && isHighest(track.days, digits)) return t("Highest so far");
  return age <= 0 || (change.way !== "same" && age < NEWS_DAYS) ? sayOf(change, `${fixed(change.by, digits)} ${unit}`) : null;
}

function statusText({ last, left, since }: ReturnType<typeof checkIn>): string {
  if (!last) return t("Not tested yet");
  if (left < 0) return t("{n, plural, one {# day} other {# days}} since your last visit", { n: since });
  return left ? t("{n, plural, one {Next in # day} other {Next in # days}}", { n: left }) : t("You can test again today");
}

const rowsOf = (visits: Visits, now: number) =>
  KINDS.map((kind) => {
    const days = visits[kind].map((ms) => visitDay(ms, now));
    return { kind, ...checkIn(days, DEVICES[kind].everyDays, localToday(now)), newest: Math.max(0, ...visits[kind]) };
  });

export type Row = ReturnType<typeof rowsOf>[number];

export function dueStamps(visits: Visits, stamped: Stamped, now: number): Stamped {
  const due: Stamped = {};
  for (const r of rowsOf(visits, now)) {
    const was = stamped[r.kind] ?? 0;
    if (r.state === "done" && r.newest > was && visitDay(r.newest, now) !== visitDay(was, now)) due[r.kind] = r.newest;
  }
  return due;
}

export interface Award {
  due: Stamped;
  hold: boolean;
  opened(due: Stamped): void;
  landed(due: Stamped): void;
  showing(on: boolean): void;
}

const canAward = (): boolean => typeof IntersectionObserver !== "undefined" && "showModal" in HTMLDialogElement.prototype;

export function CheckIns({
  visits,
  heads,
  go,
  award,
}: {
  visits: Visits;
  heads?: Record<Kind, Track | null>;
  go(path: string): void;
  award?: Award | undefined;
}) {
  const now = useToday();
  const [seen, setSeen] = useState(wasSeen);
  const list = useRef<HTMLUListElement>(null);
  const confirmed = useRef(false);
  useEffect(() => {
    if (seen && confirmed.current) list.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [seen]);
  const rows = rowsOf(visits, now);
  const [giving, setGiving] = useState<Stamped | null>(null);
  const spots = useRef(new Map<Kind, HTMLSpanElement>());
  const ask = useRef(award);
  ask.current = award;
  const due = award?.due ?? {};
  const waiting = !giving && !award?.hold && Object.keys(due).length > 0;
  useEffect(() => {
    if (!waiting) return;
    const start = () => {
      const a = ask.current;
      if (!a) return;
      a.opened(a.due);
      if (canAward()) setGiving(a.due);
      else a.landed(a.due);
    };
    if (!canAward()) return start();
    const cards = KINDS.flatMap((k) => (k in (ask.current?.due ?? {}) ? (spots.current.get(k)?.closest("button") ?? []) : []));
    const seen = new IntersectionObserver((e) => e.some((x) => x.intersectionRatio >= 0.5) && start(), { threshold: 0.5 });
    for (const card of cards) seen.observe(card);
    return () => seen.disconnect();
  }, [waiting]);
  useEffect(() => {
    if (!giving) return;
    ask.current?.showing(true);
    return () => ask.current?.showing(false);
  }, [giving]);
  const held = (kind: Kind): boolean => canAward() && kind in (giving ?? due);
  const none = rows.every((r) => r.state === "none");
  if (none && !seen)
    return (
      <section className="h-start h-ci-go" aria-labelledby="h-ci-go">
        <div className="h-start-h">
          <h2 id="h-ci-go">{t("Get tested at {place}", { place: "Zuzalu Longevity Building" })}</h2>
          <p>{t("Measure your body fat and muscle, grip strength, jumps and VO2 max. Your results will show up here.")}</p>
        </div>
        <div className="h-ci-go-i">
          {KINDS.map((k) => (
            <DeviceIcon key={k} kind={k} />
          ))}
        </div>
        <div className="h-ci-go-a">
          <Button
            variant="primary"
            onClick={() => {
              keepSeen();
              confirmed.current = true;
              setSeen(true);
            }}
          >
            {t("Confirm")}
          </Button>
          <a href={MAP_URL} target="_blank" rel="noopener noreferrer">
            <Navigation aria-hidden="true" /> {t("Directions in Google Maps")}
          </a>
        </div>
      </section>
    );
  return (
    <div className="h-ci">
      {none ? (
        <a
          className="h-ci-map"
          href={MAP_URL}
          target="_blank"
          rel="noopener noreferrer"
          aria-label={t("Directions in Google Maps")}
          title={t("Directions in Google Maps")}
        >
          <Navigation aria-hidden="true" />
        </a>
      ) : null}
      <ul className="h-ci-l" ref={list}>
        {rows.map((r) => {
          const date = r.last ? fmt.dateTime(new Date(`${r.last}T12:00`), { month: "short", day: "numeric" }) : "";
          const head = heads?.[r.kind];
          const news = r.state === "done" ? newsOf(r.kind, head, localToday(now)) : null;
          return (
            <li key={r.kind}>
              <button
                type="button"
                className="h-ci-c"
                data-state={r.state}
                onClick={() => go(r.state === "done" ? `health/${r.kind}` : `health/check-in/${r.kind}`)}
              >
                <DeviceIcon kind={r.kind} />
                <span className="h-ci-n">
                  <b>{deviceTitle(r.kind)}</b>
                </span>
                {head ? (
                  <span className="h-ci-h">
                    <b>
                      {head.value}
                      {head.unit ? <small> {head.unit}</small> : null}
                    </b>
                    <span>{head.label}</span>
                  </span>
                ) : (
                  <span className="h-ci-h">
                    <span>{r.state === "none" ? learnText(r.kind) : DEVICES[r.kind].model}</span>
                  </span>
                )}
                {r.state === "done" ? (
                  <span className="visually-hidden">
                    {t("Checked in", { $ctx: "body check-in" })} {date}
                  </span>
                ) : null}
                <span
                  className="h-ci-s"
                  data-held={held(r.kind) ? "" : undefined}
                  ref={(el) => {
                    if (el) spots.current.set(r.kind, el);
                    else spots.current.delete(r.kind);
                  }}
                >
                  {r.state === "done" && !held(r.kind) ? <Stamp kind={r.kind} day={r.last} /> : null}
                </span>
                {head?.days.length ? <Spark days={head.days} noise={TRACKED[r.kind].noise} /> : null}
                <span className="h-ci-f" data-news={news ? "" : undefined}>
                  {news ?? statusText(r)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      {giving ? (
        <StampAward
          rows={rows.filter((r) => r.kind in giving)}
          spot={(kind) => spots.current.get(kind)}
          landed={() => ask.current?.landed(giving)}
          close={() => {
            const first = rows.find((r) => r.kind in giving)?.kind;
            setGiving(null);
            if (first) spots.current.get(first)?.closest("button")?.focus({ preventScroll: true });
          }}
        />
      ) : null}
    </div>
  );
}
