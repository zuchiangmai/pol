import { CAPABILITY_IDS, type CapabilityId } from "@pol/app-kit";
import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { Ban, CopyPlus, Flag, PenLine, Play, RotateCcw, Trash2 } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ActionOutcome, CheckinMode, Ev, EventSlotOwner, SaveRulesInput } from "../../model.ts";
import { eventPhase, eventRole, slotOwnerOf } from "../../select.ts";
import { CapabilityList } from "../capabilities.tsx";
import type { PageProps } from "../event.tsx";
import { HostList } from "../hosts.tsx";
import { CAPABILITY_META, capabilityOn, capabilityStatuses, installAddress } from "../jit.ts";
import { errorText, evSlug, type Kit } from "../kit.ts";
import { clock, dayLabel, over, wall } from "../lib/ev.ts";
import { Options, type Opts } from "../options.tsx";
import type { Run } from "../parts.tsx";
import { SeasonPick } from "../season.tsx";
import { manageHome, Panel, Row } from "./ui.tsx";

const WAIT = 800;

type Shown = { readonly at: string; readonly by: Readonly<Partial<Record<CapabilityId, boolean>>> };

type Patch = { -readonly [K in keyof SaveRulesInput["patch"]]: SaveRulesInput["patch"][K] };

const said = (k: Kit, out: ActionOutcome): boolean => {
  if (!out.ok) k.toast(errorText(out.error), true);
  return out.ok;
};

/** The settings tab: the rules, the capabilities switched on for this event, its collaborators, copying and its lifecycle. */
export function Settings(props: PageProps): ReactNode {
  const { k, e, m } = props;
  const { t } = k;
  const rows = m !== "after" || removable(e);
  return (
    <section className="ev-settings-tab">
      <Panel title={t("Sign-up rules")}>
        <Rules {...props} />
      </Panel>
      <Panel title={t("Features for this event")}>
        <Capabilities {...props} />
      </Panel>
      <Panel title={t("Collaborators")}>
        <HostList {...props} />
        <Row
          icon={<PenLine aria-hidden />}
          title={t("Recorders")}
          {...(e.crew.length ? { sub: t("Recorders: {n}", { n: e.crew.length }) } : {})}
          onClick={() => k.open({ kind: "people", e, key: "crew" })}
        />
      </Panel>
      <SeasonPick {...props} />
      <Panel>
        <CopyEvent {...props} />
      </Panel>
      {rows ? (
        <Panel>
          <States {...props} />
          <Remove {...props} />
        </Panel>
      ) : null}
    </section>
  );
}

function useSaveRules(k: Kit, e: Ev, run: Run): (patch: Patch, refused?: () => void) => void {
  const now = useRef({ k, e, run });
  now.current = { k, e, run };
  return useMemo(
    () =>
      (patch: Patch, refused?: () => void): void => {
        const { k, e, run } = now.current;
        void run(async () => {
          if (!said(k, await k.a.saveRules({ key: { city: e.polis, event: e.id }, patch }))) refused?.();
        })();
      },
    [],
  );
}

function Rules({ k, e, run }: PageProps): ReactNode {
  const [v, setV] = useState<Opts>({ plan: e.plan, approve: e.approve });
  useEffect(() => setV({ plan: e.plan, approve: e.approve }), [e.plan, e.approve]);
  const saveRules = useSaveRules(k, e, run);
  const pending = useRef<number | null | undefined>(undefined);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flush = (): void => {
    clearTimeout(timer.current);
    const plan = pending.current;
    pending.current = undefined;
    if (plan !== undefined) saveRules({ plan });
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => () => flushRef.current(), []);
  const save = (next: Opts): void => {
    setV(next);
    if (next.approve !== v.approve) saveRules({ approve: next.approve });
    if (next.plan === v.plan) return;
    pending.current = next.plan;
    clearTimeout(timer.current);
    if ((next.plan === null) !== (v.plan === null)) flush();
    else timer.current = setTimeout(flush, WAIT);
  };
  return (
    <>
      <Unsent pending={e.pending} />
      <Options t={k.t} value={v} onChange={save} />
    </>
  );
}

function Capabilities({ k, e, now, run }: PageProps): ReactNode {
  const { t } = k;
  const saveRules = useSaveRules(k, e, run);
  const truth = CAPABILITY_IDS.map((id) => capabilityOn(e, id)).join();
  const [guess, setGuess] = useState<Shown>({ at: truth, by: {} });
  const shown = guess.at === truth ? guess.by : {};
  const [picked, setPicked] = useState<{ readonly at: CheckinMode; readonly mode: CheckinMode } | undefined>(undefined);
  const checkin = picked?.at === e.checkin ? picked.mode : undefined;
  const on = (id: CapabilityId): boolean => shown[id] ?? capabilityOn(e, id);
  const rows = capabilityStatuses(k.apps, on);
  const here = `/events/${evSlug(k, e)}/manage/settings` as const;
  const owner = useMemo<EventSlotOwner>(
    () => slotOwnerOf(e, "settings", eventRole(e, k.me, k.city), eventPhase(e, now), here),
    [e, k.me, k.city, now, here],
  );
  const show = (id: CapabilityId, value: boolean | undefined): void =>
    setGuess((was) => {
      const next: Partial<Record<CapabilityId, boolean>> = was.at === truth ? { ...was.by } : {};
      if (value === undefined) delete next[id];
      else next[id] = value;
      return { at: truth, by: next };
    });
  const flip = (id: CapabilityId, enabled: boolean): void => {
    show(id, enabled);
    saveRules({ live: enabled }, () => show(id, undefined));
  };
  return (
    <CapabilityList
      t={t}
      rows={rows}
      checkin={checkin ?? e.checkin}
      onCheckin={(mode) => {
        setPicked({ at: e.checkin, mode });
        saveRules({ checkin: mode }, () => setPicked(undefined));
      }}
      onSwitch={flip}
      onInstall={(id) => k.go(installAddress(CAPABILITY_META[id].app, here))}
      toolbox={k.renderSlot("events.toolbox", owner)}
      unsent={(id) => !!e.capabilities[id].pending}
    />
  );
}

function useBusy(run: Run): readonly [boolean, (fn: () => Promise<unknown>) => () => void] {
  const [busy, setBusy] = useState(false);
  const go = (fn: () => Promise<unknown>): (() => void) =>
    run(async () => {
      setBusy(true);
      try {
        await fn();
      } finally {
        setBusy(false);
      }
    });
  return [busy, go] as const;
}

function CopyEvent({ k, e }: PageProps): ReactNode {
  const { t } = k;
  return (
    <Row
      icon={<CopyPlus aria-hidden />}
      title={t("Copy Event")}
      sub={t("Copies the agenda, other hosts, cover, planned size, approval setting and tags, but not the guest list.")}
      onClick={() => k.go(`/events/new/copy/${evSlug(k, e)}`)}
    />
  );
}

export function Restore({ k, e, now, run }: PageProps): ReactNode {
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (over(e, now))
    return <Row icon={<RotateCcw aria-hidden />} title={t("Event Closed")} sub={t("This event has ended and can’t be restored.")} />;
  return (
    <Row
      icon={<RotateCcw aria-hidden />}
      title={t("Event Closed")}
      sub={t("You can restore it before it ends.")}
      action={
        <Button variant="primary" disabled={busy} onClick={go(() => k.a.state(e, "upcoming"))}>
          {busy ? t("Restoring…", { $ctx: "Button: unavailable while this event is being restored" }) : t("Restore Event")}
        </Button>
      }
    />
  );
}

/** Before the day, the host may open it now: the event turns live at once and keeps its end. */
export function StartEarly({ k, e, m, run }: PageProps): ReactNode {
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (m !== "before") return null;
  const title = e.title || t("No name");
  const at = wall(e.start, e.tz);
  return (
    <Row
      icon={<Play aria-hidden />}
      title={t("Start early")}
      sub={t("Scheduled for {time}. Once started, check-in and live tools are available right away.", {
        time: `${dayLabel(at)} ${clock(at)}${zoneSuffix(e.tz, e.start)}`,
      })}
      action={
        <AlertDialog
          tone="warm"
          trigger={
            <Button variant="primary" disabled={busy}>
              {busy ? t("Starting…", { $ctx: "Button: unavailable while this event is being started early" }) : t("Start early")}
            </Button>
          }
          title={t("Start “{title}” now?", { title })}
          description={t("The event goes live right away. Its end time stays the same.")}
          cancelLabel={t("Back")}
          actionLabel={t("Start event")}
          className="ev-sheet"
          onAction={go(async () => {
            await k.a.state(e, "live");
            k.go(manageHome(k, e));
          })}
        />
      }
    />
  );
}

/** On the day, the host may close it now: sign-up and check-in stop and the manage page turns to the recap. */
export function EndEvent({ k, e, m, run }: PageProps): ReactNode {
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (m !== "day") return null;
  const title = e.title || t("No name");
  return (
    <Row
      icon={<Flag aria-hidden />}
      title={t("End event")}
      sub={t("Sign-up and check-in close, and the manage page turns to the recap.")}
      action={
        <AlertDialog
          tone="warm"
          trigger={
            <Button disabled={busy}>
              {busy ? t("Ending…", { $ctx: "Button: unavailable while this event is being ended" }) : t("End event")}
            </Button>
          }
          title={t("End “{title}”?", { title })}
          description={t("After it ends, no one can sign up or check in.")}
          cancelLabel={t("Back")}
          actionLabel={t("End event and view recap")}
          className="ev-sheet"
          onAction={go(async () => {
            await k.a.state(e, "ended");
            k.go(manageHome(k, e));
          })}
        />
      }
    />
  );
}

export function States(props: PageProps): ReactNode {
  const { k, e, m, run } = props;
  const { t } = k;
  const [busy, go] = useBusy(run);
  if (m === "cancelled") return <Restore {...props} />;
  if (m === "after") return null;
  const title = e.title || t("No name");
  return (
    <Row
      icon={<Ban aria-hidden />}
      tone="danger"
      title={t("Close Event")}
      sub={t("Stops sign-ups and removes the event from the calendar. You can reopen it before it ends.")}
      action={
        <AlertDialog
          tone="warm"
          trigger={
            <Button variant="danger" disabled={busy}>
              {busy ? t("Closing…") : t("Close Event")}
            </Button>
          }
          title={t("Close “{title}”?", { title })}
          cancelLabel={t("Back")}
          actionLabel={t("Close Event")}
          danger
          className="ev-sheet"
          onAction={go(() => k.a.state(e, "cancelled"))}
        />
      }
    />
  );
}

export const removable = (e: Ev): boolean => !e.everListed && ![...e.people.values()].some((p) => p.status !== "rejected");

export function Remove({ k, e, run }: PageProps): ReactNode {
  const { t } = k;
  if (!removable(e)) return null;
  const title = e.title || t("No name");
  return (
    <Row
      icon={<Trash2 aria-hidden />}
      tone="danger"
      title={t("Delete Event")}
      sub={t("This can’t be undone.")}
      action={
        <AlertDialog
          tone="warm"
          trigger={<Button variant="danger">{t("Delete", { $ctx: "Button: delete this event; can't be undone" })}</Button>}
          title={t("Delete “{title}”?", { title })}
          description={t("This can’t be undone.")}
          cancelLabel={t("Cancel")}
          actionLabel={t("Delete", { $ctx: "Button: delete this event; can't be undone" })}
          danger
          className="ev-sheet"
          onAction={run(async () => {
            await k.a.state(e, "removed");
            k.go("/events");
          })}
        />
      }
    />
  );
}
