import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { ChevronLeft, ChevronRight, CircleAlert, CircleCheck, Flower2, HeartPulse, MessageCircle, Wind } from "lucide-react";
import { type ReactNode, type Ref, useEffect, useId, useRef, useState } from "react";
import { Stat } from "../board/sleep-page.tsx";
import { roomNightData } from "../chat/chat-room.ts";
import type { Deps } from "../deps.ts";
import { Fold } from "../fold.tsx";
import type { RoomReport } from "../lib/health/db/room-report.ts";
import { type AirNight, type Finding, isGood, type RoomNight, type Vital } from "../lib/health/score/room/report.ts";
import { metricName } from "../names.ts";
import { useOnce } from "../once.ts";
import { Duration } from "../value.tsx";
import { morningOf, paceOf } from "./greeting-when.ts";
import { mainNight, type Told } from "./night-heading.ts";
import { NightRhythm } from "./night-rhythm.tsx";
import { NightSky } from "./night-sky.tsx";
import { type Mark, NightTimeline } from "./night-timeline.tsx";
import { num, withUnit } from "./room-chart.tsx";
import type { RoomSpan, Side } from "./room-data.ts";
import { dayText, findingText, stageName, together, vitalName, vitalValue, zoneOfNight } from "./room-words.ts";

const t = domain("health");

const FIRST_FINDINGS = 3;
const USUAL_AFTER = 7;
const SETTLED_AFTER = 14;
const TICK_MS = 15 * 60_000;

export interface ReportView {
  report: RoomReport | null;
  failed: boolean;
  asking: boolean;
  unheard: boolean;
  older: (() => void) | null;
  retry: () => void;
}

export function useOnline(deps: Deps): boolean {
  const [online, setOnline] = useState(deps.online);
  useEffect(() => deps.onOnline(() => setOnline(deps.online())), [deps]);
  return online;
}

export function useRoomReport(deps: Deps, stay: RoomSpan | null, key: string, limit?: number): ReportView {
  const [got, setGot] = useState<{ id: string; asked: string; heard: number | null; report: RoomReport | null; failed: boolean } | null>(
    null,
  );
  const [again, setAgain] = useState(0);
  const [before, setBefore] = useState<{ id: string; day: string } | null>(null);
  const span = useRef(stay);
  span.current = stay;
  const id = stay ? `${stay.room} ${stay.from}` : "";
  const heard = stay?.winTo ?? null;
  const round = stay?.to ?? `${Math.floor((heard ?? 0) / TICK_MS)} ${Math.floor(Date.now() / (2 * TICK_MS))}`;
  const asked = `${round} ${key}`;
  const back = before?.id === id ? before.day : null;
  const once = useOnce(deps.db);
  useEffect(() => {
    const s = span.current;
    if (!s || !id) return;
    const read = once(`${id}|${asked}|${limit}|${back}|${again}`);
    if (!read) return;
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
      (report) => {
        if (!live) return;
        read();
        setGot({ id, asked, heard: s.winTo ?? null, report, failed: false });
      },
      () => live && setGot((g) => ({ id, asked, heard: s.winTo ?? null, report: g?.id === id ? g.report : null, failed: true })),
    );
    return () => {
      live = false;
    };
  }, [deps, id, asked, limit, back, again, once]);
  const here = got?.id === id ? got : null;
  const first = here?.report?.nights[0]?.day;
  return {
    report: here?.report ?? null,
    failed: here?.failed ?? false,
    asking: here?.asked !== asked,
    unheard: here?.heard === null && heard !== null,
    older: here?.report?.more && first ? () => setBefore({ id, day: first }) : null,
    retry: () => setAgain((n) => n + 1),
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

const toNote = (n: number): string => t("{n, plural, one {# thing to note} other {# things to note}}", { n });

function vitalsNote(n: RoomNight): string {
  const worse = n.vitals.filter((v) => v.worse).length;
  if (worse) return toNote(worse);
  const known = n.vitals.filter((v) => v.usual !== null);
  if (known.length) return known.some((v) => v.off) ? t("Nothing to flag") : t("As usual");
  const nights = Math.max(...n.vitals.map((v) => v.nights));
  return n.brief
    ? ""
    : t("{n, plural, one {Compared after # more night} other {Compared after # more nights}}", { n: USUAL_AFTER - nights });
}

function airNote(n: RoomNight): string {
  const off = n.findings.filter((f) => "code" in f).length;
  return off ? toNote(off) : n.air.some((a) => a.enough) ? t("Nothing to flag") : t("Not enough data to judge");
}

export function AskAssistant({ deps, label, text, stay = false }: { deps: Deps; label: string; text: () => string; stay?: boolean }) {
  const online = useOnline(deps);
  const ask = () => {
    deps.draft.put({ text: t("Explain this Sleep Room report."), data: { label, text: text() } });
    deps.shell.go("health/chat/new");
  };
  return (
    <div className="h-nr-ask">
      <Button variant="secondary" disabled={!online} onClick={ask}>
        <MessageCircle aria-hidden="true" />
        {stay ? t("Ask the Health Assistant about this stay") : t("Ask the Health Assistant about this")}
      </Button>
      <small>
        {!online
          ? t("Needs an internet connection.")
          : stay
            ? t("Puts the data from every night listed above in a new chat. It goes to the AI service once you send it.")
            : t("Puts the numbers shown here in a new chat. They go to the AI service once you send it.")}
      </small>
    </div>
  );
}

export function SideAsk({ setFirst }: { setFirst: (side: Side) => void }) {
  return (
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
  );
}

function SleepCard({ n, past }: { n: RoomNight; past: boolean }) {
  const { sleep } = n;
  if (!sleep) return null;
  return (
    <Card
      title={t("Sleep")}
      about={n.basis === "own" && n.source ? t("From {source}", { source: n.source }) : n.basis === "bed" ? "Eight Sleep" : undefined}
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
        <p className="h-nr-also">{t("Eight Sleep notices you leaving bed 10–30 minutes late, so efficiency can read a little low.")}</p>
      ) : null}
      {n.early ? (
        <p className="h-nr-also">
          {past
            ? t("The stay ended before Eight Sleep finished this night’s result, so the sleep time may be too low.")
            : t("This may still change until Eight Sleep sends the night’s result, usually within an hour of getting up.")}
        </p>
      ) : null}
    </Card>
  );
}

function Vitals({ n }: { n: RoomNight }) {
  const young = n.vitals.some((v) => v.usual !== null && v.nights < SETTLED_AFTER);
  const plain = t("Measured from whoever slept in this bed.");
  return (
    <Fold icon={<HeartPulse />} title={t("Heart and breathing")} sub={vitalsNote(n)} note="Eight Sleep">
      <ul className="h-nr-m">
        {n.vitals.map((v) => (
          <VitalRow key={v.key} v={v} plain={n.brief} />
        ))}
      </ul>
      <p className="h-nr-also">{young ? together(plain, t("Your usual is still taking shape: it settles after 14 nights.")) : plain}</p>
    </Fold>
  );
}

function Air({ n }: { n: RoomNight }) {
  const thin = n.air.every((a) => !a.enough);
  return (
    <Fold
      icon={<Wind />}
      title={
        n.kind === "stay"
          ? t("The room in this time")
          : n.sleep && (n.kind === "nap" || !n.brief)
            ? t("The room while you slept")
            : t("The room overnight")
      }
      sub={airNote(n)}
    >
      <ul className="h-nr-m">
        {n.air.map((a) => (
          <AirRow key={a.code} a={a} hush={thin} />
        ))}
      </ul>
      {thin ? <p className="h-nr-also">{t("Too little data to judge yet. It takes at least 2 hours.")}</p> : null}
    </Fold>
  );
}

export function NightView({
  deps,
  stay,
  report,
  n,
  told,
  top,
  children,
}: {
  deps: Deps;
  stay: RoomSpan;
  report: RoomReport;
  n: RoomNight;
  told: Told & { morning: boolean };
  top?: Ref<HTMLDivElement>;
  children?: ReactNode;
}) {
  const zone = zoneOfNight(n.window);
  const { past } = told;
  const pace = paceOf(n);
  const state = morningOf(n, false, told.now);
  const lead =
    n.kind === "night" && !n.sleep && !report.unsure
      ? past
        ? t("There’s no sleep record for this night, so this covers 22:00–07:00.")
        : t("There’s no sleep record for this night, so this covers 22:00–07:00. Turn on the Eight Sleep to see your sleep here too.")
      : n.findings.some((f) => f.id === "vitals")
        ? t("Some of your body data was different from your usual. Please look below first.")
        : told.morning && state === "calm" && !report.unsure
          ? t("Notice how your body feels today.")
          : null;
  return (
    <div className="h-nr" ref={top}>
      <NightSky n={n} told={told} asking={report.unsure}>
        {lead ? <p>{lead}</p> : null}
      </NightSky>
      {n.findings.length ? (
        <Card title={t("What stood out")}>
          <Findings list={n.findings} zone={zone} />
        </Card>
      ) : null}
      {n.vitals.length || n.air.length ? (
        <div className="h-folds">
          {n.vitals.length ? <Vitals n={n} /> : null}
          {n.air.length ? <Air n={n} /> : null}
          {pace !== null ? (
            <Fold icon={<Flower2 />} title={t("Breathing rhythm")} sub={vitalValue("breath", pace)} lazy>
              <NightRhythm pace={pace} />
            </Fold>
          ) : null}
        </div>
      ) : null}
      <Fold title={n.kind === "night" ? t("The whole night") : t("The whole time")} lazy>
        <SleepCard n={n} past={past} />
        <NightTimeline
          deps={deps}
          room={stay.room}
          window={n.window}
          stages={n.stages}
          marks={marksOf(n)}
          side={report.side}
          heard={stay.winTo ?? null}
          zone={zone}
          fresh={n}
          title={t("Moment by moment")}
        />
      </Fold>
      {children}
    </div>
  );
}

export function NightReport({
  deps,
  stay,
  name,
  view,
  now,
  morning,
}: {
  deps: Deps;
  stay: RoomSpan;
  name: string;
  view: ReportView;
  now: number;
  morning: boolean;
}) {
  const [picked, setPicked] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const nights = view.report?.nights ?? [];
  const last = mainNight(nights);
  const n = nights.find((x) => x.day === picked) ?? last;
  if (!n || !view.report) return null;
  const pick = (day: string) => {
    setPicked(day);
    top.current?.scrollIntoView?.({ block: "start" });
  };
  return (
    <>
      <NightView
        key={n.day}
        deps={deps}
        stay={stay}
        report={view.report}
        n={n}
        told={{ now, from: stay.from, past: false, morning: morning && n === last }}
        top={top}
      >
        <AskAssistant deps={deps} label={t("Sleep Room · {day}", { day: dayText(n.day) })} text={() => roomNightData(n, name)} />
      </NightView>
      {nights.length > 1 || view.older ? (
        <Fold title={t("Earlier nights")}>
          <Days nights={nights} day={n.day} pick={pick} older={view.older} />
        </Fold>
      ) : null}
    </>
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
    <Fold title={t("Your stay at a glance")} open>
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
    </Fold>
  );
}
