import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { Deps } from "../../deps.ts";
import { Waiting } from "../../parts.tsx";
import { strike } from "../../room/bells.ts";
import { useCalm } from "../../still.ts";
import { DeviceIcon } from "../device-icon.tsx";
import { BodyFigure } from "./body-figure.tsx";
import { entryOf, useStampBook } from "./book.ts";
import { InkRing } from "./ink-ring.tsx";
import { type Outcome, outcomeOf, type Test } from "./outcome.ts";
import { PARTS } from "./ring.ts";
import { Stamp } from "./stamp.tsx";
import { dayWord, Ticket } from "./ticket.tsx";
import { visitDay } from "./visits.ts";

const t = domain("health");

const INK_MS = 2_000;
const SLOW_MS = 30_000;
const HOLD_MS = 10 * 60_000;

type FinishDeps = Pick<Deps, "db" | "shell" | "now">;

function inkText(o: Outcome): string | null {
  if (o.parts?.length === PARTS.length) return t("Torso, both arms and both legs were measured.");
  if (o.count) return t("{n, plural, one {# rep received} other {# reps received}}", { n: o.count });
  return null;
}

function Inking({ outcome }: { outcome: Outcome }) {
  const main = outcome.figures[0];
  const said = inkText(outcome);
  return (
    <div className="h-fin-ink">
      <InkRing arcs={outcome.arcs} inking>
        {outcome.parts ? (
          <BodyFigure parts={outcome.parts} />
        ) : main ? (
          <p className="h-ink-n">
            <small>{main.label}</small>
            <b>{main.value}</b>
            <small>{main.unit}</small>
          </p>
        ) : null}
      </InkRing>
      <h2>{t("Your result is in")}</h2>
      {said ? <p>{said}</p> : null}
    </div>
  );
}

const Figures = ({ outcome }: { outcome: Outcome }) => (
  <>
    <dl className="h-tk-n">
      {outcome.figures.map((f) => (
        <div key={f.label}>
          <dt>{f.label}</dt>
          <dd>
            {f.value}
            {f.unit ? <small>{f.unit}</small> : null}
          </dd>
        </div>
      ))}
    </dl>
    {outcome.note ? <p className="h-tk-w">{outcome.note}</p> : null}
  </>
);

function Stamping({ deps, outcome, again }: { deps: FinishDeps; outcome: Outcome; again: ReactNode }) {
  const book = useStampBook();
  const calm = useCalm();
  const now = deps.now();
  const { day, nth, done } = entryOf(book, outcome.kind, outcome.at, now);
  const known = book.stamped !== null;
  const [inking, setInking] = useState(!done && !calm && known);
  const [fresh, setFresh] = useState(false);
  const [said, setSaid] = useState("");
  const phase = inking ? "ink" : done || fresh ? "stamped" : "stamp";
  const press = useRef<HTMLButtonElement>(null);
  const report = useRef<HTMLDivElement>(null);
  const pressed = useRef(false);
  const waiting = phase !== "stamped";

  useEffect(() => void strike("short"), []);
  useEffect(() => {
    if (!inking) return;
    const timer = setTimeout(() => setInking(false), INK_MS);
    return () => clearTimeout(timer);
  }, [inking]);
  useEffect(() => {
    if (!waiting) return;
    const release = deps.db.pin();
    const timer = setTimeout(release, HOLD_MS);
    return () => {
      clearTimeout(timer);
      release();
    };
  }, [waiting, deps]);
  useEffect(() => {
    if (phase === "stamp") press.current?.focus({ preventScroll: true });
    if (phase === "stamped") report.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [phase]);

  const stamp = () => {
    if (pressed.current) return;
    pressed.current = true;
    book.keep(outcome.kind, outcome.at);
    navigator.vibrate?.(30);
    setFresh(true);
  };
  const result = [t("Result saved"), ...outcome.figures.map((f) => `${f.label} ${f.value} ${f.unit}`.trim())].join(". ");
  const news = inking ? "" : fresh ? t("Stamp {n}", { n: nth }) : result;
  useEffect(() => setSaid(news), [news]);
  const today = day === visitDay(now, now);
  return (
    <div className="h-fin" data-phase={phase}>
      <p className="visually-hidden" role="status">
        {said}
      </p>
      {phase === "ink" ? (
        <Inking outcome={outcome} />
      ) : (
        <>
          <Ticket kind={outcome.kind} nth={nth} day={day} foot={<Figures outcome={outcome} />}>
            <div className="h-slot" data-on={phase === "stamped" ? "" : undefined} data-fresh={fresh ? "" : undefined}>
              {phase === "stamped" ? (
                <Stamp kind={outcome.kind} day={day} />
              ) : (
                <span aria-hidden="true">
                  <DeviceIcon kind={outcome.kind} />
                  {dayWord(day)}
                </span>
              )}
            </div>
          </Ticket>
          {phase === "stamp" && known ? (
            <div className="h-press">
              <p>{today ? t("Your result is saved. Stamp today’s visit.") : t("Your result is saved. Stamp this visit.")}</p>
              <button ref={press} type="button" aria-label={t("Stamp", { $ctx: "press a stamp" })} onClick={stamp}>
                <DeviceIcon kind={outcome.kind} />
              </button>
            </div>
          ) : (
            <div className="h-fin-go" ref={report}>
              {phase === "stamped" ? <p>{fresh ? t("Stamp {n}", { n: nth }) : t("This visit is already stamped.")}</p> : null}
              <Button variant="primary" onClick={() => deps.shell.go(`health/${outcome.kind}`)}>
                {t("See report")}
              </Button>
              <Button variant="secondary" onClick={() => deps.shell.go("health")}>
                {t("Back to the Dashboard")}
              </Button>
              {again}
            </div>
          )}
        </>
      )}
    </div>
  );
}

export function Finish({ deps, test, again }: { deps: FinishDeps; test: Test; again?: ReactNode }) {
  const book = useStampBook();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), SLOW_MS);
    return () => clearTimeout(timer);
  }, []);
  const before = useRef(book.reviews);
  const seen = useRef<Outcome | null>(null);
  seen.current = outcomeOf(book.results, test) ?? seen.current;
  if (seen.current) return <Stamping deps={deps} outcome={seen.current} again={again} />;
  if (book.reviews > before.current)
    return (
      <div className="h-notice" role="status">
        <p className="h-notice-t">{t("This result needs your confirmation before it is saved.")}</p>
        <Button variant="primary" onClick={() => deps.shell.go("health/review")}>
          {t("Review")}
        </Button>
      </div>
    );
  const exits = (
    <>
      <Button variant="secondary" onClick={() => deps.shell.go(`health/${test.kind}`)}>
        {t("See report")}
      </Button>
      {again}
    </>
  );
  if (slow)
    return (
      <div className="h-notice" role="status">
        <p className="h-notice-t">{t("The result isn’t ready to show here. Open the report to check it.")}</p>
        {exits}
      </div>
    );
  return <Waiting title={t("Putting your data together…")}>{exits}</Waiting>;
}
