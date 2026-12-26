import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, MessageCircle } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Stat } from "../board/sleep-page.tsx";
import { roomNightData } from "../chat/chat-room.ts";
import type { Deps } from "../deps.ts";
import type { RoomReport } from "../lib/health/db/room-report.ts";
import { type AirNight, type Finding, isGood, type RoomNight, type Vital } from "../lib/health/score/room/report.ts";
import { metricName } from "../names.ts";
import { Duration } from "../value.tsx";
import { type Mark, NightTimeline } from "./night-timeline.tsx";
import { num, withUnit } from "./room-chart.tsx";
import type { RoomSpan, Side } from "./room-self.tsx";
import { dayText, findingText, spanClock, stageName, together, vitalName, vitalValue, zoneOfNight } from "./room-words.ts";

const t = domain("health");

const FIRST_FINDINGS = 3;
const USUAL_AFTER = 7;
const SETTLED_AFTER = 14;
const TICK_MS = 15 * 60_000;

export interface ReportView {
  report: RoomReport | null;
  failed: boolean;
  older: (() => void) | null;
}

export function useOnline(deps: Deps): boolean {
  const [online, setOnline] = useState(deps.online);
  useEffect(() => deps.onOnline(() => setOnline(deps.online())), [deps]);
  return online;
}

export function useRoomReport(deps: Deps, stay: RoomSpan | null, key: string, limit?: number): ReportView {
  const [got, setGot] = useState<{ id: string; report: RoomReport | null; failed: boolean } | null>(null);
  const [before, setBefore] = useState<{ id: string; day: string } | null>(null);
  const span = useRef(stay);
  span.current = stay;
  const id = stay ? `${stay.room} ${stay.from}` : "";
  const heard = stay?.winTo ?? null;
  const round = stay?.to ?? `${Math.floor((heard ?? 0) / TICK_MS)} ${Math.floor(Date.now() / (2 * TICK_MS))}`;
  const back = before?.id === id ? before.day : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `round` and `key` change when a night may have new data, to ask again
  useEffect(() => {
    const s = span.current;
    if (!s || !id) return;
    let live = true;
    const ask = (b?: string) =>
      deps.db.rpc.roomReport({
        room: s.room,
        from: s.from,
        to: s.to ?? Date.now(),
        ended: s.to !== null,
        tz: s.tz ?? -new Date().getTimezoneOffset(),
        ...(s.winTo != null ? { heard: s.winTo } : {}),
        ...(b ? { before: b } : {}),
        ...(limit ? { limit } : {}),
      });
    void (async () => {
      let r = await ask();
      while (back && r.more && (r.nights[0]?.day ?? "") >= back) {
        const prev = await ask(r.nights[0]?.day);
        if (!prev.nights.length) break;
        r = { ...r, nights: [...prev.nights, ...r.nights], more: prev.more };
      }
      return r;
    })().then(
      (report) => live && setGot({ id, report, failed: false }),
      () => live && setGot((g) => ({ id, report: g?.id === id ? g.report : null, failed: true })),
    );
    return () => {
      live = false;
    };
  }, [deps, id, round, key, limit, back]);
  const here = got?.id === id ? got : null;
  const first = here?.report?.nights[0]?.day;
  return {
    report: here?.report ?? null,
    failed: here?.failed ?? false,
    older: here?.report?.more && first ? () => setBefore({ id, day: first }) : null,
  };
}

export const notedOf = (report: RoomReport): number => report.nights.filter((n) => n.kind === "night" && notable(n)).length;

const notable = (n: RoomNight): boolean => n.findings.some((f) => !isGood(f));

function Days({ nights, day, pick, older }: { nights: RoomNight[]; day: string; pick: (day: string) => void; older: (() => void) | null }) {
  const row = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = row.current;
    const el = box?.querySelector(`[data-day="${day}"]`);
    if (!box || !el) return;
    const [a, b] = [el.getBoundingClientRect(), box.getBoundingClientRect()];
    if (a.left < b.left) box.scrollLeft += a.left - b.left - 4;
    else if (a.right > b.right) box.scrollLeft += a.right - b.right + 4;
  }, [day]);
  const list = [...nights].reverse();
  const i = list.findIndex((n) => n.day === day);
  const step = (to: number) => {
    const n = list[to];
    if (n) pick(n.day);
  };
  return (
    <div className="h-nr-days">
      <Button variant="ghost" className="h-nr-step" aria-label={t("Later day")} disabled={i <= 0} onClick={() => step(i - 1)}>
        <ChevronLeft aria-hidden="true" />
      </Button>
      {/* biome-ignore lint/a11y/useSemanticElements: a row of day buttons, not a form */}
      <div className="h-nr-row" ref={row} role="group" aria-label={t("Choose a day")}>
        {list.map((n) => (
          <button key={n.day} type="button" data-day={n.day} aria-pressed={n.day === day} onClick={() => pick(n.day)}>
            {dayText(n.day)}
            {notable(n) ? (
              <>
                <span className="h-nr-dot" aria-hidden="true" />
                <span className="visually-hidden">{t("Something to note")}</span>
              </>
            ) : null}
          </button>
        ))}
        {older ? (
          <button type="button" onClick={older}>
            {t("Earlier days")}
          </button>
        ) : null}
      </div>
      <Button
        variant="ghost"
        className="h-nr-step"
        aria-label={t("Earlier day")}
        disabled={i < 0 || i >= list.length - 1}
        onClick={() => step(i + 1)}
      >
        <ChevronRight aria-hidden="true" />
      </Button>
    </div>
  );
}

function Stages({ n }: { n: RoomNight }) {
  const s = n.sleep?.stages;
  if (!s) return null;
  const parts = [
    { k: "deep", v: s.deep },
    { k: "light", v: s.core },
    { k: "rem", v: s.rem },
    { k: "awake", v: s.awake },
  ] as const;
  const shown = parts.filter((p) => p.v > 0);
  const all = shown.reduce((a, p) => a + p.v, 0);
  if (!all) return null;
  return (
    <div className="h-nr-st">
      <div className="h-nr-stb" aria-hidden="true">
        {shown.map((p) => (
          <span key={p.k} data-stage={p.k} style={{ flexGrow: p.v }} />
        ))}
      </div>
      <ul className="h-nr-stl">
        {shown.map((p) => (
          <li key={p.k} data-stage={p.k}>
            <span>{stageName(p.k)}</span>
            <b>
              <Duration ms={p.v} />
            </b>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Findings({ list, zone }: { list: Finding[]; zone: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? list : list.slice(0, FIRST_FINDINGS);
  return (
    <>
      <ul className="h-nr-f">
        {shown.map((f) => {
          const s = findingText(f, zone);
          return (
            <li key={f.id} data-tone={s.tone}>
              {s.tone === "ok" ? <CircleCheck aria-hidden="true" /> : <CircleAlert aria-hidden="true" />}
              <div>
                <h4>{s.title}</h4>
                <p>{s.body}</p>
              </div>
            </li>
          );
        })}
      </ul>
      {list.length > FIRST_FINDINGS ? (
        <button type="button" className="h-nt-all" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? t("Show less") : t("Show {n, number} more", { n: list.length - FIRST_FINDINGS })}
        </button>
      ) : null}
    </>
  );
}

function VitalRow({ v, plain }: { v: Vital; plain: boolean }) {
  const usual =
    v.usual === null
      ? t("{n, plural, one {Compared after # more night} other {Compared after # more nights}}", { n: USUAL_AFTER - v.nights })
      : t("Usually {value}", { value: vitalValue(v.key, v.usual) });
  const by = v.delta === null ? "" : vitalValue(v.key, Math.abs(v.delta));
  return (
    <li>
      <span className="h-nr-n">{vitalName(v.key)}</span>
      <b>{vitalValue(v.key, v.value)}</b>
      {plain ? null : <small>{usual}</small>}
      {v.usual !== null ? (
        <span className="h-tag" data-tone={v.worse ? "fair" : "ok"}>
          {v.off === "up" ? t("{by} higher", { by }) : v.off === "down" ? t("{by} lower", { by }) : t("As usual")}
        </span>
      ) : null}
    </li>
  );
}

function AirRow({ a, hush }: { a: AirNight; hush: boolean }) {
  const share = Math.round(a.share * 100);
  return (
    <li>
      <span className="h-nr-n">{metricName(a.code, a.code)}</span>
      <b>{withUnit(a.code, a.avg)}</b>
      <small>{t("{low} to {high}", { low: withUnit(a.code, a.min), high: withUnit(a.code, a.max) })}</small>
      {a.enough ? (
        <span className="h-nr-share" data-low={share < 75 ? "" : undefined}>
          <span className="h-nr-shb" aria-hidden="true">
            <span style={{ inlineSize: `${share}%` }} />
          </span>
          {t("In range {n, number}% of the time", { n: share })}
        </span>
      ) : hush ? null : (
        <span className="h-nr-share">{t("Too little data to judge")}</span>
      )}
    </li>
  );
}

function Card({ title, about, children }: { title: string; about?: string | undefined; children: ReactNode }) {
  const id = useId();
  return (
    <section className="h-sec" aria-labelledby={id}>
      <header className="h-sec-h">
        <h3 id={id}>{title}</h3>
        {about ? <span className="h-sec-ab">{about}</span> : null}
      </header>
      {children}
    </section>
  );
}

const marksOf = (n: RoomNight): Mark[] => n.findings.flatMap((f) => ("code" in f ? [{ code: f.code, from: f.from, to: f.to }] : []));

export function NightReport({
  deps,
  stay,
  name,
  view,
  first,
  setFirst,
  past = false,
}: {
  deps: Deps;
  stay: RoomSpan;
  name: string;
  view: ReportView;
  first: Side[];
  setFirst: ((side: Side) => void) | null;
  past?: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const online = useOnline(deps);
  const id = useId();
  const nights = view.report?.nights ?? [];
  const n = nights.find((x) => x.day === picked) ?? nights.at(-1);
  if (!n || !view.report) return null;
  const zone = zoneOfNight(n.window);
  const { sleep } = n;
  const latest = n === nights.at(-1) && !past;
  const thin = n.air.every((a) => !a.enough);
  const heading =
    n.kind === "stay"
      ? n.window.start - stay.from >= TICK_MS
        ? t("Last 24 hours")
        : past
          ? t("This stay")
          : t("Since you checked in")
      : n.kind === "nap"
        ? t("Nap")
        : latest
          ? t("Latest night")
          : dayText(n.day);
  const span = spanClock(n.window.start, n.window.end, zone);
  const young = n.vitals.some((v) => v.usual !== null && v.nights < SETTLED_AFTER);
  const ask = () => {
    deps.draft.put({
      text: t("Explain this Sleep Room report."),
      data: { label: t("Sleep Room · {day}", { day: dayText(n.day) }), text: roomNightData(n, name) },
    });
    deps.shell.go("health/chat/new");
  };
  return (
    <section className="h-nr" aria-labelledby={id}>
      <header className="h-nr-h">
        <h2 id={id}>{heading}</h2>
        <p>
          {latest || n.kind !== "night" ? `${dayText(n.day)} · ` : ""}
          {span}
        </p>
        {n.early ? <span className="h-tag">{t("Early result")}</span> : null}
      </header>
      {nights.length > 1 || view.older ? <Days nights={nights} day={n.day} pick={setPicked} older={view.older} /> : null}
      {view.report.unsure && setFirst && !first.length ? (
        <div className="h-nr-side">
          <p>{t("Someone slept on each side of the bed. Which side is yours?")}</p>
          <div>
            <Button variant="secondary" onClick={() => setFirst("left")}>
              {t("Left side")}
            </Button>
            <Button variant="secondary" onClick={() => setFirst("right")}>
              {t("Right side")}
            </Button>
          </div>
          <small>{t("Your Dashboard and Sleep page will use that side too. You can change it below.")}</small>
        </div>
      ) : null}
      <div className="h-nr-g">
        <div className="h-nr-c">
          {sleep ? (
            <Card
              title={t("Sleep")}
              about={
                n.basis === "own" && n.source ? t("From {source}", { source: n.source }) : n.basis === "bed" ? "Eight Sleep" : undefined
              }
            >
              <div className="h-slp-key">
                <Stat label={sleep.asleepMs === null ? t("In bed") : t("Asleep")}>
                  <Duration ms={sleep.asleepMs ?? sleep.bedMs} />
                </Stat>
                {sleep.efficiency !== null ? (
                  <Stat label={t("Efficiency")}>
                    {num(Math.round(sleep.efficiency))}
                    <small>%</small>
                  </Stat>
                ) : null}
                {n.wakes !== null ? <Stat label={t("Times awake")}>{num(n.wakes)}</Stat> : null}
              </div>
              <Stages n={n} />
              {n.bedAsleepMs !== null ? (
                <p className="h-nr-also">
                  {t("Eight Sleep recorded")} <Duration ms={n.bedAsleepMs} />
                </p>
              ) : null}
              {n.cut && sleep.efficiency === null ? (
                <p className="h-nr-also">
                  {t("Eight Sleep lost its connection for part of this night. Time in bed may be incomplete, so no efficiency is shown.")}
                </p>
              ) : sleep.efficiency !== null && n.basis === "bed" && !n.stages.length ? (
                <p className="h-nr-also">
                  {t("Eight Sleep notices you leaving bed 10–30 minutes late, so efficiency can read a little low.")}
                </p>
              ) : null}
              {n.early ? (
                <p className="h-nr-also">
                  {past
                    ? t("The stay ended before Eight Sleep finished this night’s result, so the sleep time may be too low.")
                    : t("This may still change until Eight Sleep sends the night’s result, usually within an hour of getting up.")}
                </p>
              ) : null}
            </Card>
          ) : null}
          {n.findings.length ? (
            <Card title={t("What stood out")}>
              <Findings key={n.day} list={n.findings} zone={zone} />
            </Card>
          ) : null}
        </div>
        <div className="h-nr-c">
          {n.vitals.length ? (
            <Card title={t("Heart and breathing")} about="Eight Sleep">
              <ul className="h-nr-m">
                {n.vitals.map((v) => (
                  <VitalRow key={v.key} v={v} plain={n.brief} />
                ))}
              </ul>
              <p className="h-nr-also">
                {young
                  ? together(
                      t("Measured from whoever slept in this bed. Not a diagnosis."),
                      t("Your usual is still taking shape: it settles after 14 nights."),
                    )
                  : t("Measured from whoever slept in this bed. Not a diagnosis.")}
              </p>
            </Card>
          ) : null}
          {n.air.length ? (
            <Card
              title={
                n.kind === "stay"
                  ? t("The room in this time")
                  : sleep && (n.kind === "nap" || !n.brief)
                    ? t("The room while you slept")
                    : t("The room overnight")
              }
            >
              <ul className="h-nr-m">
                {n.air.map((a) => (
                  <AirRow key={a.code} a={a} hush={thin} />
                ))}
              </ul>
              {thin ? <p className="h-nr-also">{t("Too little data to judge yet. It takes at least 2 hours.")}</p> : null}
              {sleep || view.report.unsure || n.kind === "stay" ? null : (
                <p className="h-nr-also">
                  {past
                    ? t("There’s no sleep record for this night, so this covers 22:00–07:00.")
                    : t(
                        "There’s no sleep record for this night, so this covers 22:00–07:00. Turn on the Eight Sleep to see your sleep here too.",
                      )}
                </p>
              )}
            </Card>
          ) : null}
        </div>
      </div>
      <NightTimeline
        key={n.day}
        deps={deps}
        room={stay.room}
        window={n.window}
        stages={n.stages}
        marks={marksOf(n)}
        side={view.report.side}
        heard={stay.winTo ?? null}
        zone={zone}
        fresh={n}
        title={n.kind === "night" ? t("The whole night") : t("The whole time")}
      />
      <div className="h-nr-ask">
        <Button variant="secondary" disabled={!online} onClick={ask}>
          <MessageCircle aria-hidden="true" />
          {t("Ask the Health Assistant about this")}
        </Button>
        <small>
          {online
            ? t("Puts the numbers shown here in a new chat. They go to the AI service once you send it.")
            : t("Needs an internet connection.")}
        </small>
      </div>
    </section>
  );
}

export function StaySummary({ report, nights, ms }: { report: RoomReport; nights: number; ms: number }) {
  const full = report.nights.filter((n) => n.kind === "night");
  const rated = full.filter((n) => !n.brief);
  const slept = rated.flatMap((n) => (n.sleep?.asleepMs != null ? [{ day: n.day, ms: n.sleep.asleepMs }] : []));
  const eff = rated.flatMap((n) => (n.sleep?.efficiency != null ? [n.sleep.efficiency] : []));
  const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;
  const best = slept.reduce<(typeof slept)[number] | null>((a, b) => (a && a.ms >= b.ms ? a : b), null);
  const noted = notedOf(report);
  return (
    <Card title={t("Your stay at a glance")}>
      <div className="h-slp-key">
        {nights ? (
          <Stat label={t("Nights")}>{num(nights)}</Stat>
        ) : (
          <Stat label={t("Time in the room")}>
            <Duration ms={ms} />
          </Stat>
        )}
        {slept.length ? (
          <Stat label={t("Average asleep")}>
            <Duration ms={mean(slept.map((s) => s.ms))} />
          </Stat>
        ) : null}
        {eff.length ? (
          <Stat label={t("Efficiency")}>
            {num(Math.round(mean(eff)))}
            <small>%</small>
          </Stat>
        ) : null}
        {best && slept.length > 1 ? (
          <Stat label={t("Longest sleep, {day}", { day: dayText(best.day) })}>
            <Duration ms={best.ms} />
          </Stat>
        ) : null}
        {full.length ? (
          <Stat label={t("Nights with something to note")}>{t("{n, number} of {all, number}", { n: noted, all: full.length })}</Stat>
        ) : null}
      </div>
      {report.more ? <p className="h-nr-also">{t("Sleep and notes cover the last {n, number} nights.", { n: full.length })}</p> : null}
    </Card>
  );
}
