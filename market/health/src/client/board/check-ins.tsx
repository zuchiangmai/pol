import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Navigation } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { daysBetween } from "../count.ts";
import { DeviceIcon } from "../devices/device-icon.tsx";
import { DEVICE_MODEL, deviceTitle } from "../devices/device-names.ts";
import type { Figure } from "../devices/visit/outcome.ts";
import { localToday, useToday } from "./sleep-today.ts";
import { Stamp } from "./stamp.tsx";
import { StampAward } from "./stamp-award.tsx";
import { keepSeen, wasSeen } from "./stations-seen.ts";

const t = domain("health");

export type Kind = keyof typeof DEVICE_MODEL;

const MAP_URL = "https://maps.app.goo.gl/uhbgd1BNYyjgz4Gr5?g_st=ic";
const SOON = 2;

const STATIONS: { kind: Kind; period: number }[] = [
  { kind: "seca", period: 28 },
  { kind: "dynamo", period: 28 },
  { kind: "fd", period: 14 },
  { kind: "bike", period: 7 },
];

export const visitDay = (at: number, now: number): string => localToday(Math.min(at, now));

export function checkIn(days: readonly string[], period: number, today: string) {
  const visits = new Set(days).size;
  const last = [...days].sort().at(-1);
  if (!last) return { state: "none" as const, last: "", left: 0, visits, since: 0 };
  const left = period - daysBetween(last, today);
  const state = left < 0 ? ("late" as const) : left <= SOON ? ("due" as const) : ("done" as const);
  return { state, last, left, visits, since: period - left };
}

function statusText({ last, left, since }: ReturnType<typeof checkIn>): string {
  if (!last) return t("No check-ins yet");
  if (left < 0) return t("{n, plural, one {# day} other {# days}} since your last visit", { n: since });
  return left ? t("{n, plural, one {Next in # day} other {Next in # days}}", { n: left }) : t("You can test again today");
}

export type Visits = Record<Kind, number[]>;

const rowsOf = (visits: Visits, now: number) =>
  STATIONS.map((s) => {
    const days = visits[s.kind].map((ms) => visitDay(ms, now));
    return { ...s, ...checkIn(days, s.period, localToday(now)), newest: Math.max(0, ...visits[s.kind]) };
  });

export type Row = ReturnType<typeof rowsOf>[number];

export type Stamped = Partial<Record<Kind, number>>;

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
  heads?: Record<Kind, Figure | null>;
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
    if (!list.current) return;
    const seen = new IntersectionObserver((e) => e.some((x) => x.intersectionRatio >= 0.5) && start(), { threshold: 0.5 });
    seen.observe(list.current);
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
                  {head ? null : <small>{DEVICE_MODEL[r.kind]}</small>}
                </span>
                {head ? (
                  <span className="h-ci-h">
                    <b>
                      {head.value}
                      <small> {head.unit}</small>
                    </b>
                    <span>{head.label}</span>
                  </span>
                ) : null}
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
                <span className="h-ci-f">
                  <span className="h-ci-w">{statusText(r)}</span>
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
