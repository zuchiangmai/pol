import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Flame, Navigation } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { daysBetween } from "../count.ts";
import { DEVICE_MODEL, deviceTitle } from "../devices/device-names.ts";
import { localToday, useToday } from "./sleep-today.ts";
import { Stamp } from "./stamp.tsx";
import { keepSeen, wasSeen } from "./stations-seen.ts";

const t = domain("health");

export type Kind = keyof typeof DEVICE_MODEL;

const MAP_URL = "https://maps.app.goo.gl/uhbgd1BNYyjgz4Gr5?g_st=ic";
const SOON = 2;
const DOTS = [5, 4, 3, 2, 1, 0];

const STATIONS: { kind: Kind; period: number; icon: ReactNode }[] = [
  {
    kind: "seca",
    period: 28,
    icon: (
      <>
        <rect x="8" y="38" width="32" height="5" rx="2" />
        <path d="M24 38V5h-9M12 38V29a4 4 0 0 1 4-4h16a4 4 0 0 1 4 4v9M24 15h4" />
        <rect x="28" y="11" width="7" height="9" rx="1.5" />
      </>
    ),
  },
  {
    kind: "dynamo",
    period: 28,
    icon: (
      <>
        <path d="M33 15H6a3 3 0 0 0-3 3v12a3 3 0 0 0 3 3h27l4 3V12zM10 15v18" />
        <path d="M37 12h5a3 3 0 0 1 3 3v18a3 3 0 0 1-3 3h-5" />
        <rect x="15" y="19" width="14" height="6" rx="1" />
        <path d="M15.5 29H18M20.8 29h2.5M26 29h2.5" />
      </>
    ),
  },
  {
    kind: "fd",
    period: 14,
    icon: (
      <>
        <path d="M9 13h13v20H4zM39 13H26v20h18zM4 33v3h18v-3M26 33v3h18v-3" />
        <path d="M7 36v3M19 36v3M29 36v3M41 36v3" />
      </>
    ),
  },
  {
    kind: "bike",
    period: 7,
    icon: (
      <>
        <circle cx="14" cy="31" r="9" />
        <circle cx="31" cy="33" r="5" />
        <path d="M14 22l12-1 6 7M14 40h17v-2M26 21V15h12M18 15h8M20 8v7M15 8h10M31 33l5 3M5 43h38" />
        <path d="M38 17V9h3a4 4 0 0 1 0 8" />
      </>
    ),
  },
];

export function checkIn(days: readonly string[], period: number, today: string) {
  const newest = [...days].sort().reverse();
  const last = newest[0];
  if (!last) return { state: "none" as const, last: "", left: 0, streak: 0, dots: DOTS.map(() => false) };
  const ago = daysBetween(last, today);
  const left = period - ago;
  const missed = Math.max(0, Math.ceil(ago / period) - 1);
  const hit = new Set(days.map((d) => Math.floor(daysBetween(d, last) / period)));
  let first = last;
  for (const d of newest) if (daysBetween(d, first) <= period) first = d;
  const streak = left < 0 ? 0 : Math.floor(daysBetween(first, last) / period) + 1;
  const state = left < 0 ? ("late" as const) : left <= SOON ? ("due" as const) : ("done" as const);
  return { state, last, left, streak, dots: DOTS.map((i) => hit.has(i - missed)) };
}

function statusText({ state, last, left }: ReturnType<typeof checkIn>, date: string): string {
  if (!last) return t("No check-ins yet");
  if (state === "late")
    return t("{n, plural, one {Last visit {date} · # day overdue} other {Last visit {date} · # days overdue}}", { n: -left, date });
  if (state === "done") return t("{n, plural, one {Next in # day} other {Next in # days}}", { n: left });
  return left ? t("{n, plural, one {Due in # day} other {Due in # days}}", { n: left }) : t("Due today");
}

export function CheckIns({ visits, go }: { visits: Record<Kind, number[]>; go(path: string): void }) {
  const now = useToday();
  const today = localToday(now);
  const [seen, setSeen] = useState(wasSeen);
  const list = useRef<HTMLUListElement>(null);
  const confirmed = useRef(false);
  useEffect(() => {
    if (seen && confirmed.current) list.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [seen]);
  const rows = STATIONS.map((s) => {
    const days = visits[s.kind].map((ms) => localToday(Math.min(ms, now)));
    return { ...s, ...checkIn(days, s.period, today) };
  });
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
          return (
            <li key={r.kind}>
              <button
                type="button"
                className="h-ci-c"
                data-state={r.state}
                onClick={() => go(r.state === "done" ? `health/${r.kind}` : `health/check-in/${r.kind}`)}
              >
                <svg className="h-ci-i" viewBox="0 0 48 48" aria-hidden="true">
                  {r.icon}
                </svg>
                <span className="h-ci-n">
                  <b>{deviceTitle(r.kind)}</b>
                  <small>{DEVICE_MODEL[r.kind]}</small>
                </span>
                {r.state === "done" ? (
                  <span className="visually-hidden">
                    {t("Checked in", { $ctx: "body check-in" })} {date}
                  </span>
                ) : null}
                <span className="h-ci-s">{r.state === "done" ? <Stamp day={r.last} /> : null}</span>
                <span className="h-ci-f">
                  <span className="h-ci-w">{statusText(r, date)}</span>
                  {r.streak > 1 ? (
                    <span className="h-ci-r">
                      <Flame aria-hidden="true" /> {t("{n, number} in a row", { n: r.streak })}
                    </span>
                  ) : null}
                </span>
                <span className="h-ci-d" aria-hidden="true">
                  {DOTS.map((d, i) => (
                    <i key={d} data-on={r.dots[i] ? "" : undefined} />
                  ))}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
