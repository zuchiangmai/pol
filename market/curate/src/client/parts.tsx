import { type ContactAnswer, type FormReviewStatus, latestHostApplyOf, resolveEventInitiators } from "@pol/app-kit";
import type { ReactNode } from "react";
import type { CurateEvent } from "../model.ts";
import { Ico } from "./icons.tsx";
import { handleOf, type Kit, type T } from "./kit.ts";
import { clock, dayLabel, over, phase, wall, wallFmt } from "./lib/ev.ts";

export function contactLine(val: unknown): { readonly label: string; readonly copyValue: string } {
  if (typeof val !== "object" || val === null) return { label: "", copyValue: "" };
  const item = val as Partial<ContactAnswer>;
  if (!item.value) return { label: "", copyValue: "" };
  return { label: item.channel ? `${item.channel} · ${item.value}` : item.value, copyValue: item.value };
}

export function reviewStatusBadge(t: T, status: FormReviewStatus): { text: string; cls: string } {
  if (status === "ok") return { text: t("Approved"), cls: "ok" };
  if (status === "no") return { text: t("Declined", { $ctx: "Event review status: kept out of the city calendar" }), cls: "no" };
  return { text: t("Pending", { $ctx: "Status: awaiting review" }), cls: "wait" };
}

export const titleOf = (t: T, e: CurateEvent): string => e.title || t("No name");
export const hostName = (k: Kit, e: CurateEvent): string => {
  const filteredHosts = e.hosts.filter((h) => h !== k.c.id);
  const initiators = resolveEventInitiators({ host: e.host, hosts: filteredHosts, src: e.src }, { did: k.c.id, label: k.c.name });
  const first = initiators[0];
  if (!first) return "";
  if (first.kind === "account") {
    const handle = handleOf(k, first.did);
    return handle ? `${k.nameOf(first.did)} @${handle}` : k.nameOf(first.did);
  }
  return first.name;
};
export const startOf = (e: CurateEvent): string => {
  const w = wall(e.start, e.tz);
  return `${dayLabel(w)} ${clock(w)}`;
};

export function DateTile({ e }: { readonly e: CurateEvent }): ReactNode {
  const w = wall(e.start, e.tz);
  return (
    <span className="cu-date" aria-hidden="true">
      <small>{wallFmt(w, { month: "short" })}</small>
      <strong>{w.d}</strong>
    </span>
  );
}

export function Head({
  title,
  sub,
  children,
}: {
  readonly title: string;
  readonly sub?: string | null;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="cu-head">
      <h2>{title}</h2>
      {sub ? <span className="cu-sub">{sub}</span> : null}
      <span className="grow" />
      {children}
    </header>
  );
}

export function Find({
  t,
  q,
  setQ,
  label,
}: {
  readonly t: T;
  readonly q: string;
  readonly setQ: (q: string) => void;
  readonly label?: string;
}): ReactNode {
  const ph = label ?? t("Search events");
  return (
    <label className="cu-find">
      <Ico name="search" size={17} />
      <input className="field" type="search" value={q} placeholder={ph} aria-label={ph} onChange={(ev) => setQ(ev.target.value)} />
    </label>
  );
}

export interface Step {
  readonly key: string;
  readonly main?: boolean;
  readonly danger?: boolean;
  readonly icon?: boolean;
  readonly label: string;
  readonly run: (list: readonly CurateEvent[]) => Promise<unknown>;
}

export const ORDER = ["pass", "back", "repass", "relist", "off", "restore", "trash"];
export function trashStep(k: Kit): Step {
  const { t } = k;
  return {
    key: "trash",
    danger: true,
    label: t("Delete", { $ctx: 'Button: delete this event so no app shows it any more; can be restored under "Deleted"' }),
    run: (list) => new Promise<boolean>((done) => k.open({ kind: "trash", list, done })),
  };
}
export function stepsOf(k: Kit, e: CurateEvent, note = ""): Step[] {
  const { t } = k;
  if (k.closed) return [];
  if (e.trash)
    return [
      {
        key: "restore",
        main: true,
        label: t("Restore", { $ctx: "Button: put a deleted event back where it was" }),
        run: async (l) => {
          for (const x of l) await k.a.bin(x, false);
        },
      },
    ];
  if (e.archived) return [];
  const cleanNote = note.trim();
  const pass = (l: readonly CurateEvent[]): Promise<boolean> => (cleanNote === "" ? k.a.pass(l) : k.a.pass(l, cleanNote));
  const back = (l: readonly CurateEvent[]): Promise<boolean> =>
    new Promise((done) => k.open({ kind: "back", list: l, ...(cleanNote === "" ? {} : { note: cleanNote }), done }));
  if (e.review === "wait")
    return [
      { key: "pass", main: true, icon: true, label: t("Approve", { $ctx: "Button: let this event into the city calendar" }), run: pass },
      { key: "back", label: t("Decline", { $ctx: "Button: keep this event out of the city calendar" }), run: back },
    ];
  if (e.review === "ok") return [{ key: "off", label: t("Close Event"), run: back }];
  if (e.review === "no")
    return [
      e.everListed
        ? {
            key: "relist",
            main: true,
            icon: true,
            label: t("Republish", { $ctx: "Button: put a withdrawn event back in the city calendar" }),
            run: pass,
          }
        : {
            key: "repass",
            main: true,
            icon: true,
            label: t("Approve", { $ctx: "Button: change a declined event to approved and put it in the city calendar" }),
            run: pass,
          },
    ];
  return [];
}

export function stateOf(t: T, e: CurateEvent): readonly [string, string] {
  if (e.trash) return ["dim", t("Deleted", { $ctx: "Event status: deleted by curation, no longer shown in any app" })];
  return e.review === "wait"
    ? ["wait", t("Pending review", { $ctx: "Event review status: submitted to the city, not yet reviewed" })]
    : e.review === "ok"
      ? ["pass", t("Published", { $ctx: "Event review status: in the city calendar" })]
      : e.review === "no"
        ? e.everListed
          ? ["off", t("Closed")]
          : ["no", t("Declined", { $ctx: "Event review status: kept out of the city calendar" })]
        : ["dim", ""];
}
export function Tags({
  k,
  e,
  review = false,
  ended = true,
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly review?: boolean;
  readonly ended?: boolean;
}): ReactNode {
  const { t } = k;
  const p = phase(e, k.now);
  const st = e.review ? stateOf(t, { ...e, trash: null }) : null;
  const vetting = k.forms.vetting ?? k.forms.applications;
  const newHost =
    e.review === "wait" && !e.src && !e.archived && !k.c.members.has(e.host) && latestHostApplyOf(vetting, e.host, e.id)?.status !== "ok";
  return (
    <>
      {newHost ? <i className="cu-tag on">{t("New Host")}</i> : null}
      {review && st ? <i className={`cu-tag cu-st ${st[0]}`}>{st[1]}</i> : null}
      {p === "cancelled" ? (
        <i className="cu-tag">{t("Canceled", { $ctx: "Event status" })}</i>
      ) : over(e, k.now) ? (
        ended ? (
          <i className="cu-tag">{t("Ended", { $ctx: "Event status: finished" })}</i>
        ) : null
      ) : null}
    </>
  );
}
