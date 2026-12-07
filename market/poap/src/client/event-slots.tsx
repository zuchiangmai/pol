import type { ActionOutcome } from "@pol/app-kit";
import type { EntryProps, Source } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { Medal } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { PoapClaimOutput, PoapGrantOutput, PoapRevokeOutput } from "../commands.ts";
import type { PoapSnap } from "../model.ts";
import { type EventBadge, eventBadgeOf, holderOf, runsEvent } from "./event.ts";
import "./poap.css";

export interface PoapEventFace {
  readonly hooks: { readonly poap: Source<PoapSnap> };
  readonly claim: (dropId: string, secret?: string) => Promise<ActionOutcome<PoapClaimOutput>>;
  readonly grant: (dropId: string, who: string, note?: string) => Promise<ActionOutcome<PoapGrantOutput>>;
  readonly revoke: (dropId: string, who: string) => Promise<ActionOutcome<PoapRevokeOutput>>;
}

type StripProps = EntryProps<"events.strip", PoapEventFace, never, "poap">;
type GuestProps = EntryProps<"events.guest", PoapEventFace, never, "poap">;
type T = StripProps["t"];

function useBack(open: boolean): RefObject<HTMLButtonElement | null> {
  const opener = useRef<HTMLButtonElement | null>(null);
  const [was, setWas] = useState(open);
  useEffect(() => {
    if (was && !open) opener.current?.focus();
    setWas(open);
  }, [open, was]);
  return opener;
}

async function said<T>(
  run: () => Promise<ActionOutcome<T>>,
  toast: StripProps["toast"],
  done?: string,
  shouldToast: (data: T) => boolean = () => true,
): Promise<boolean> {
  const res = await run();
  if (res.ok) {
    if (done && shouldToast(res.data)) toast(done);
    return true;
  }
  toast(res.error.messageKey, true);
  return false;
}

function HostCode({ badge, t }: { readonly badge: EventBadge; readonly t: T }): ReactNode {
  const [open, setOpen] = useState(false);
  const opener = useBack(open);
  return (
    <>
      <button ref={opener} type="button" className="poap-chip poap-code-open" onClick={() => setOpen(true)}>
        <Medal aria-hidden />
        {badge.code ? t("Keepsake code") : t("POAP")}
        <span className="m">{badge.count}</span>
      </button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={badge.title}
        closeLabel={t("Close")}
        className="poap-sheet poap-code-sheet"
        tone="warm"
      >
        {badge.code ? (
          <>
            <p className="poap-meta">{t("Claim code")}</p>
            <p className="poap-code">{badge.code}</p>
          </>
        ) : null}
        <p className="poap-meta">
          {badge.active ? t("{n} claimed", { n: badge.count }) : `${t("{n} claimed", { n: badge.count })} · ${t("Claiming paused")}`}
        </p>
      </Sheet>
    </>
  );
}

function CodeClaim({ badge, claim, toast, t }: { readonly badge: EventBadge } & Pick<StripProps, "claim" | "toast" | "t">): ReactNode {
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const opener = useBack(open);
  const send = async (): Promise<void> => {
    setBusy(true);
    const ok = await said(
      () => claim(badge.dropId, code),
      toast,
      t("POAP claimed"),
      (data) => data.claimed,
    );
    setBusy(false);
    if (ok) {
      setCode("");
      setOpen(false);
    }
  };
  return (
    <>
      <Button ref={opener} variant="primary" onClick={() => setOpen(true)}>
        {t("POAP Claim")}
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={badge.title}
        description={t("Enter the code announced at the event")}
        closeLabel={t("Close")}
        className="poap-sheet poap-claim-sheet"
        tone="warm"
        actions={
          <Button variant="primary" disabled={busy || code.trim() === ""} onClick={() => void send()}>
            {t("Claim")}
          </Button>
        }
      >
        <Input aria-label={t("Enter venue secret")} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      </Sheet>
    </>
  );
}

function AttendeeClaim({ badge, claim, toast, t }: { readonly badge: EventBadge } & Pick<StripProps, "claim" | "toast" | "t">): ReactNode {
  const [busy, setBusy] = useState(false);
  if (badge.claimed) {
    return (
      <span className="poap-chip poap-held">
        <Medal aria-hidden />
        {t("Keepsake claimed")}
        <Unsent pending={badge.pending} />
      </span>
    );
  }
  if (!badge.eligible) return null;
  if (badge.mode === "secret") return <CodeClaim badge={badge} claim={claim} toast={toast} t={t} />;
  if (badge.mode !== "checkin") return null;
  const send = async (): Promise<void> => {
    setBusy(true);
    await said(
      () => claim(badge.dropId, ""),
      toast,
      t("POAP claimed"),
      (data) => data.claimed,
    );
    setBusy(false);
  };
  return (
    <Button variant="primary" disabled={busy} onClick={() => void send()}>
      {t("POAP Claim")}
    </Button>
  );
}

export function PoapStrip({ sub, role, phase, surface, usePoap, claim, toast, t }: StripProps): ReactNode {
  const badge = usePoap((s) => eventBadgeOf(s, sub));
  if (!badge) return null;
  if (surface === "live") {
    if (!runsEvent({ role }) || !badge.canManage || (phase !== "before" && phase !== "day")) return null;
    return <HostCode badge={badge} t={t} />;
  }
  if (surface !== "public" || runsEvent({ role }) || (phase !== "day" && phase !== "after")) return null;
  return <AttendeeClaim badge={badge} claim={claim} toast={toast} t={t} />;
}

function GuestMark({ sub, who, usePoap, t }: Pick<GuestProps, "sub" | "who" | "usePoap" | "t">): ReactNode {
  const mark = usePoap((s) => s.marks.get(`${sub}\u0000${who}`));
  if (!mark) return null;
  return (
    <span className="poap-pill ok poap-mark">
      <Medal aria-hidden />
      {t("Has badge")}
      <Unsent pending={mark === "pending"} />
    </span>
  );
}

export function PoapGuest(props: GuestProps): ReactNode {
  if ((props.at ?? "detail") !== "detail") return <GuestMark sub={props.sub} who={props.who} usePoap={props.usePoap} t={props.t} />;
  return <GuestDetail {...props} />;
}

function GuestDetail({ sub, who, usePoap, grant, revoke, toast, t }: GuestProps): ReactNode {
  const held = usePoap((s) => holderOf(s, sub, who));
  const [busy, setBusy] = useState(false);
  if (!held) return null;
  const run = async <T,>(go: () => Promise<ActionOutcome<T>>, done: string): Promise<void> => {
    setBusy(true);
    await said(go, toast, done);
    setBusy(false);
  };
  return (
    <div className="poap-guest">
      <span className={held.holds ? "poap-pill ok" : "poap-pill"}>
        <Medal aria-hidden />
        {held.holds ? t("Keepsake claimed") : t("No keepsake yet")}
      </span>
      <Unsent pending={held.pending} />
      {held.holds ? (
        <Button variant="ghost" disabled={busy} onClick={() => void run(() => revoke(held.badge.dropId, who), t("Keepsake revoked"))}>
          {t("Revoke keepsake")}
        </Button>
      ) : who.startsWith("did:") && held.badge.active ? (
        <Button variant="ghost" disabled={busy} onClick={() => void run(() => grant(held.badge.dropId, who), t("Keepsake granted"))}>
          {t("Grant keepsake")}
        </Button>
      ) : null}
    </div>
  );
}
