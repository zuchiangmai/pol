import { domain } from "@pol/locale/words";
import { CircleHelp } from "lucide-react";
import { type ReactNode, useId, useState } from "react";
import type { Kind } from "./registry.tsx";
import { entryOf, useStampBook } from "./visit/book.ts";
import { Stamp } from "./visit/stamp.tsx";
import { dayWord } from "./visit/ticket.tsx";

const t = domain("health");

export function CardHead({ title, abbr, about }: { title: string; abbr?: string | undefined; about?: readonly string[] | undefined }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <>
      <header className="h-sec-h">
        <span className="h-sec-t">
          <h2>{title}</h2>
          {about ? (
            <button
              type="button"
              className="h-sec-why"
              aria-label={t("What is {name}?", { name: title })}
              aria-expanded={open}
              aria-controls={id}
              onClick={() => setOpen(!open)}
            >
              <CircleHelp aria-hidden="true" />
            </button>
          ) : null}
        </span>
        {abbr ? <span className="h-sec-ab">{abbr}</span> : null}
      </header>
      {about ? (
        <div id={id} className="h-sec-about" hidden={!open}>
          {about.map((x) => (
            <p key={x}>{x}</p>
          ))}
        </div>
      ) : null}
    </>
  );
}

export function VisitStamp({ kind, at }: { kind: Kind; at: number }) {
  const visit = entryOf(useStampBook(), kind, at, Date.now());
  return visit.done ? (
    <span className="h-res-stamp">
      <Stamp kind={kind} day={visit.day} />
      <span className="visually-hidden">
        {t("Checked in", { $ctx: "body check-in" })} {dayWord(visit.day)}
      </span>
    </span>
  ) : null;
}

export function ResultCard({
  kind,
  at,
  title,
  abbr,
  about,
  value,
  unit,
  label,
  children,
}: {
  kind: Kind;
  at: number;
  title: string;
  abbr?: string;
  about?: readonly string[];
  value: string | null;
  unit?: string;
  label?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <section className="h-sec" aria-label={title}>
      <CardHead title={title} abbr={abbr} about={about} />
      <div className="h-sec-vrow">
        <div className="h-res-v">
          {value === null ? null : (
            <p className="h-sec-v">
              <b>{value}</b>
              {unit ? <small>{unit === "°" ? unit : ` ${unit}`}</small> : null}
            </p>
          )}
          {label ? <p className="h-res-l">{label}</p> : null}
        </div>
        <VisitStamp kind={kind} at={at} />
      </div>
      {children}
    </section>
  );
}
