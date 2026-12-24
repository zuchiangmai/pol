import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { InkCircle } from "../ink/ink-circle.tsx";
import { nightMark } from "../ink/night.ts";
import { useCalm } from "../ink/still.ts";
import type { RoomNight } from "../lib/health/score/room/report.ts";
import { warmBells } from "./bells.ts";
import { Bloom, justArrived } from "./bloom.tsx";
import { greetingOf, type Morning, morningOf, paceOf } from "./greeting-when.ts";
import type { ReportView } from "./night-report.tsx";
import type { RoomStay } from "./room-flow.ts";

const t = domain("health");

function Card({ title, top, children }: { title: string; top?: ReactNode; children?: ReactNode }) {
  const id = useId();
  return (
    <section className="h-sec h-greet" aria-labelledby={id}>
      {top}
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}

const LEAVE_MS = 1600;

export function Arrive({ stay }: { stay: RoomStay }) {
  const [phase, setPhase] = useState<"here" | "leaving" | "gone">(() => (justArrived(stay.stay, Date.now()) ? "here" : "gone"));
  const calm = useCalm();
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (phase !== "leaving") return;
    const card = box.current;
    if (card && !calm)
      card.animate?.([{ height: `${card.offsetHeight}px` }, { height: "0px", marginBottom: "-16px" }], {
        duration: LEAVE_MS,
        easing: "cubic-bezier(.4, 0, .2, 1)",
        fill: "forwards",
      });
    const timer = setTimeout(() => setPhase("gone"), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [phase, calm]);
  if (phase === "gone") return null;
  return (
    <div ref={box} className="h-arrive" data-out={phase === "leaving" ? "" : undefined}>
      <Card title={t("You’re here. Sit for a while. There’s no rush.")} top={<Bloom done={() => setPhase("leaving")} />}></Card>
    </div>
  );
}

const breathText = (pace: number, still: boolean): string =>
  still
    ? t("You took about {n} breaths a minute last night.", { n: Math.round(pace) })
    : t("You took about {n} breaths a minute last night. The circle moves at that pace.", { n: Math.round(pace) });

function morningText(state: Morning, breath: string | null): [line: string, more: string | null] {
  switch (state) {
    case "side":
      return [t("Someone slept on each side of the bed. Choose yours below."), null];
    case "wait":
      return [t("Last night’s report isn’t here yet."), t("No need to wait for it. Have some water first.")];
    case "note":
      return [t("Some of your body data was different from your usual last night. Please look below first."), null];
    case "early":
      return [t("Last night’s data is still coming in and may change."), breath];
    case "air":
      return [t("Something in the room needs attention. It’s written below."), breath];
    case "calm":
      return [breath ?? t("Last night’s report is ready."), t("Notice how your body feels today, then look at the numbers.")];
  }
}

function MorningCard({ state, night }: { state: Morning; night: RoomNight | undefined }) {
  const calm = useCalm();
  const drawn = state === "side" || state === "wait" ? undefined : night;
  const pace = drawn ? paceOf(drawn) : null;
  const [moving, setMoving] = useState(!calm && state !== "note");
  const mark = useMemo(() => (drawn ? nightMark(drawn.stages, drawn.window, `${drawn.day} ${drawn.stages.length}`) : null), [drawn]);
  const [line, more] = morningText(state, pace === null ? null : breathText(pace, calm && !moving));
  const circle =
    drawn && mark && pace !== null ? (
      <>
        <InkCircle
          id={drawn.day}
          size={200}
          mark={mark}
          wash={state === "early"}
          line={0}
          breath={moving ? pace : null}
          onRested={() => setMoving(false)}
        />
        <button type="button" className="h-ink-b" onClick={() => setMoving((m) => !m)}>
          {moving ? t("Stop") : t("Play last night’s breathing pace")}
        </button>
      </>
    ) : null;
  return (
    <Card title={t("Good morning.")} top={circle}>
      <p>{line}</p>
      {more ? <p className="h-greet-m">{more}</p> : null}
    </Card>
  );
}

function NightCard({ late, breathe }: { late: boolean; breathe: () => void }) {
  useEffect(warmBells, []);
  return (
    <Card title={late ? t("It’s fine to still be awake.") : t("That’s enough for today.")}>
      <p>{t("For a quiet moment, breathe slowly with the light for three minutes.")}</p>
      <Button variant="secondary" onClick={breathe}>
        {t("Start")}
      </Button>
    </Card>
  );
}

export function Greeting({
  stay,
  view,
  night,
  asks,
  now,
  minute,
  breathe,
}: {
  stay: RoomStay;
  view: ReportView;
  night: RoomNight | undefined;
  asks: boolean;
  now: number;
  minute: number;
  breathe: () => void;
}) {
  const kind = greetingOf({ from: stay.from, now, minute });
  if (kind === "evening" || kind === "late") return <NightCard late={kind === "late"} breathe={breathe} />;
  if (kind !== "morning" || !view.report || view.failed) return null;
  const state = morningOf(night, view.report.unsure && asks, now);
  return <MorningCard key={`${state} ${night?.day}`} state={state} night={night} />;
}
