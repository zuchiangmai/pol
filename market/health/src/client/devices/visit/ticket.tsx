import { domain, fmt } from "@pol/locale/words";
import type { ReactNode } from "react";
import type { Kind } from "../../board/check-ins.tsx";
import { CHECKPOINT } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import { entryOf, useStampBook } from "./book.ts";

const t = domain("health");

export const Plate = ({ kind }: { kind: Kind }) => (
  <span className="h-plate" role="img" aria-label={t("Checkpoint {n, number}", { n: CHECKPOINT[kind] })}>
    {CHECKPOINT[kind]}
  </span>
);

export const dayWord = (day: string): string =>
  fmt.dateTime(new Date(`${day}T12:00`), { month: "short", day: "numeric", weekday: "short" });

export function Ticket({ kind, nth, day, children, foot }: { kind: Kind; nth: number; day: string; children: ReactNode; foot: ReactNode }) {
  return (
    <section className="h-tk">
      <div className="h-tk-a">
        <header className="h-tk-h">
          <Plate kind={kind} />
          <h2>
            {t("Visit {n, number}", { n: nth })}
            <small>{dayWord(day)}</small>
          </h2>
        </header>
        {children}
      </div>
      <div className="h-tk-z">{foot}</div>
    </section>
  );
}

export function Need({ icon, title, note }: { icon: ReactNode; title: ReactNode; note?: ReactNode }) {
  return (
    <li className="h-need">
      <span className="h-ico" aria-hidden="true">
        {icon}
      </span>
      <span>
        <b>{title}</b>
        {note ? <small>{note}</small> : null}
      </span>
    </li>
  );
}

const PHOTO: Record<Kind, Parameters<typeof DevicePhoto>[0]["kind"]> = { seca: "seca", dynamo: "dynamo", fd: "forcedecks", bike: "bike" };

export function Prepare({ kind, now, needs, mark }: { kind: Kind; now: number; needs: ReactNode; mark?: "power" | undefined }) {
  const { day, nth } = entryOf(useStampBook(), kind, now, now);
  return (
    <Ticket kind={kind} nth={nth} day={day} foot={<ul className="h-needs">{needs}</ul>}>
      <DevicePhoto kind={PHOTO[kind]} mark={mark} />
    </Ticket>
  );
}
