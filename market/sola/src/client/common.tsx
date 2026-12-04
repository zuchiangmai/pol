import { SLOT_TAKEN } from "@pol/app-kit";
import { type ReactNode, useState } from "react";
import type { SolaBind, SolaEvent, SolaLayer, SolaPicks, SolaRule, SolaStatus } from "../model.ts";
import type { T } from "./face.ts";

/** Social Layer's mark: a dark square, its colour the text's (no logo of theirs). */
export function Mark({ size = 20 }: { readonly size?: number }): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <svg viewBox="0 0 20 20" width={size} height={size} aria-hidden="true" style={{ flex: "none" }}>
        <rect x="1" y="1" width="18" height="18" rx="4.5" fill="currentColor" />
        <path d="M5 8.5 10 6l5 2.5-5 2.5z" style={{ fill: "var(--sl-in, #fff)" }} />
        <path d="M5 11.5l5 2.5 5-2.5" fill="none" style={{ stroke: "var(--sl-in, #fff)" }} strokeWidth="1.4" strokeLinejoin="round" />
      </svg>
    </span>
  );
}

/** The arrow of a link that leaves for Social Layer. */
export function Open(): ReactNode {
  return (
    <span style={{ display: "contents" }}>
      <svg
        viewBox="0 0 24 24"
        width="16"
        height="16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M7 17 17 7M9 7h8v8" />
      </svg>
    </span>
  );
}

const NO_RULE: SolaRule = { rec: "", policy: "auto", kind: "other", venues: {}, names: {} };
const NO_PICKS: SolaPicks = { host: null, city: null, venue: null, kind: null, pending: false };

/** Whether the layer was read for the city `cid`. */
export const here = (l: SolaLayer, cid: string | undefined): boolean => cid !== undefined && l.city !== null && l.city.id === cid;
export const bindOf = (l: SolaLayer, cid: string | undefined): SolaBind | null => (here(l, cid) ? l.bind : null);
export const ruleOf = (l: SolaLayer, cid: string | undefined): SolaRule => (here(l, cid) ? l.rule : NO_RULE);
export const statusAt = (l: SolaLayer, cid: string | undefined): SolaStatus | null => (here(l, cid) ? l.status : null);
export const picksOf = (l: SolaLayer, e: SolaEvent): SolaPicks => l.picks.get(e.id) ?? NO_PICKS;
/** Whether the person may review in `cid`: a coordinator or a curator. */
export const reviews = (l: SolaLayer, cid: string | undefined): boolean => here(l, cid) && l.reviewer;
/** Whether the person is a coordinator of `cid`. */
export const manages = (l: SolaLayer, cid: string | undefined): boolean => here(l, cid) && l.coordinator;
function httpsOnly(url: string | undefined): string {
  if (!url) return "";
  try {
    return new URL(url).protocol === "https:" ? url : "";
  } catch {
    return "";
  }
}

function blockedBy(e: SolaEvent, t: T): readonly string[] {
  const out: string[] = [];
  if (e.review === "no") out.push(t("The event was not approved."));
  else if (e.review !== "ok") out.push(t("Waiting for the event’s review."));
  if (e.space && e.space.standing === "no")
    out.push(
      e.space.lost || e.space.why
        ? t("{space} declined the booking: {why}", { space: e.space.name, why: e.space.lost ? t(SLOT_TAKEN) : e.space.why })
        : t("{space} declined the booking.", { space: e.space.name }),
    );
  else if (e.space && e.space.standing === "wait") out.push(t("Waiting for {space} to approve the booking.", { space: e.space.name }));
  return out;
}

/** Where an event stands on Social Layer, as a tag says it. */
export interface Standing {
  readonly key: string;
  readonly label: string;
  readonly cls: string;
  readonly url?: string;
  readonly at?: number;
  readonly why?: string;
  readonly sent?: boolean;
}

/**
 * Where an event stands on Social Layer: what was sent says it; one not sent is worked out from the records
 * (waiting for review, the host or the city keeps it, queued). Null for one that does not go there at all.
 */
export function statusOf(l: SolaLayer, e: SolaEvent | undefined, t: T): Standing | null {
  return standingOf(
    { bind: bindOf(l, e?.polis), status: statusAt(l, e?.polis), rule: ruleOf(l, e?.polis), picks: e ? picksOf(l, e) : NO_PICKS },
    e,
    t,
  );
}

interface StandingParts {
  readonly bind: SolaBind | null;
  readonly status: SolaStatus | null;
  readonly rule: SolaRule;
  readonly picks: SolaPicks;
}

/** The parts statusOf reads for event `sub` in layer `l`, as selectors; each returns a reference the layer keeps while it does not change. */
export const standingParts = {
  bind: (l: SolaLayer, sub: string): SolaBind | null => bindOf(l, l.events.get(sub)?.polis),
  status: (l: SolaLayer, sub: string): SolaStatus | null => statusAt(l, l.events.get(sub)?.polis),
  rule: (l: SolaLayer, sub: string): SolaRule => ruleOf(l, l.events.get(sub)?.polis),
  picks: (l: SolaLayer, sub: string): SolaPicks => l.picks.get(sub) ?? NO_PICKS,
} as const;

/** statusOf over parts picked one by one (standingParts). */
export function standingOf(parts: StandingParts, e: SolaEvent | undefined, t: T): Standing | null {
  if (!e?.polis || e.src || e.scope !== "public" || !parts.bind) return null;
  const x = parts.status?.events[e.id];
  const r = parts.rule;
  const p = parts.picks;
  const LABEL: Readonly<Record<string, readonly [string, string]>> = {
    sent: [t("Sent"), "ok"],
    queued: [t("Queued"), "soft"],
    pending: [t("In review on Social Layer"), "warn"],
    unlisted: [t("Removed"), ""],
    cancelled: [t("Canceled on Social Layer"), ""],
    failed: [t("Couldn’t send."), "bad"],
  };
  const shown = x ? LABEL[x.state] : undefined;
  if (x && shown) {
    const why = x.why === "auth" ? t("Disconnected") : x.why === "later" ? t("Retrying soon") : x.said || t("Not accepted by Social Layer");
    return {
      key: x.state,
      label: shown[0],
      cls: shown[1],
      url: httpsOnly(x.url),
      at: x.at || 0,
      why: x.state === "failed" || x.why === "later" ? why : "",
      sent: x.state === "sent" || x.state === "pending",
    };
  }
  if (e.state === "cancelled") return null;
  if (p.host === false) return { key: "hostoff", label: t("Host opted out"), cls: "" };
  if (r.policy === "off" || !(p.city ?? r.policy === "auto"))
    return { key: "cityoff", label: t("Not posting", { $ctx: "Tag: this event isn't posted to Social Layer" }), cls: "" };
  const held = blockedBy(e, t);
  if (e.review !== "ok") return { key: "wait", label: t("Waiting for approval"), cls: "", why: held.join(" · ") };
  if (held.length) return { key: "space", label: t("Waiting for space approval"), cls: "warn", why: held.join(" · ") };
  return { key: "queued", label: t("Queued"), cls: "soft" };
}

/** A button's work: one at a time; what it throws is said at the foot of the page. */
export function useRun(
  toast: (text: string, bad?: boolean) => void,
): readonly [(fn: () => Promise<unknown>) => () => Promise<void>, boolean] {
  const [busy, setBusy] = useState(false);
  const run = (fn: () => Promise<unknown>) => async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (x) {
      toast(said(x), true);
    } finally {
      setBusy(false);
    }
  };
  return [run, busy] as const;
}

/** What an action threw, as the person reads it (the plugin said it in their words). */
export const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
