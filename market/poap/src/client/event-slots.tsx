import { recordSlug } from "@pol/app-kit";
import { withFrom } from "@pol/contract/routes";
import type { EntryProps, Source } from "@pol/ui";
import { Button, ButtonLink } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { Medal } from "lucide-react";
import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { PoapDropDraft, PoapMode, PoapModel, PoapSnap } from "../model.ts";
import { type EventBadge, type EventIssuing, eventBadgeOf, eventIssuingOf, holderOf, runsEvent } from "./event.ts";
import "./poap.css";

/** What poap's contributions on an event's pages are handed: what it read, and the ways to act. */
export interface PoapEventFace {
  readonly hooks: { readonly poap: Source<PoapSnap> };
  readonly claim: PoapModel["claim"];
  readonly createDrop: PoapModel["createDrop"];
  readonly updateDrop: PoapModel["updateDrop"];
  readonly grant: PoapModel["grant"];
  readonly revoke: PoapModel["revoke"];
}

type StripProps = EntryProps<"events.strip", PoapEventFace, never, "poap">;
type ToolboxProps = EntryProps<"events.toolbox", PoapEventFace, never, "poap">;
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

async function said(run: () => Promise<boolean | string>, toast: StripProps["toast"], done?: string): Promise<boolean> {
  try {
    const ok = await run();
    if (ok && done) toast(done);
    return Boolean(ok);
  } catch (err) {
    toast(err instanceof Error ? err.message : String(err), true);
    return false;
  }
}

function HostCode({ badge, t }: { readonly badge: EventBadge; readonly t: T }): ReactNode {
  const [open, setOpen] = useState(false);
  const opener = useBack(open);
  return (
    <>
      <button ref={opener} type="button" className="poap-chip poap-code-open" onClick={() => setOpen(true)}>
        <Medal aria-hidden />
        {badge.code ? t("纪念章口令") : t("纪念章")}
        <span className="m">{badge.count}</span>
      </button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={badge.title}
        closeLabel={t("关闭")}
        className="poap-sheet poap-code-sheet"
        tone="warm"
      >
        {badge.code ? (
          <>
            <p className="poap-meta">{t("领取口令")}</p>
            <p className="poap-code">{badge.code}</p>
          </>
        ) : null}
        <p className="poap-meta">
          {badge.active ? t("已领 {n} 枚", { n: badge.count }) : `${t("已领 {n} 枚", { n: badge.count })} · ${t("已暂停领取")}`}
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
    const ok = await said(() => claim(badge.dropId, code), toast, t("已领取纪念章"));
    setBusy(false);
    if (ok) {
      setCode("");
      setOpen(false);
    }
  };
  return (
    <>
      <Button ref={opener} variant="primary" onClick={() => setOpen(true)}>
        {t("领取纪念章")}
      </Button>
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={badge.title}
        description={t("输入现场公布的口令")}
        closeLabel={t("关闭")}
        className="poap-sheet poap-claim-sheet"
        tone="warm"
        actions={
          <Button variant="primary" disabled={busy || code.trim() === ""} onClick={() => void send()}>
            {t("领取")}
          </Button>
        }
      >
        <Input aria-label={t("输入现场口令")} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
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
        {t("已领纪念章")}
        <Unsent pending={badge.pending} />
      </span>
    );
  }
  if (!badge.eligible) return null;
  if (badge.mode === "secret") return <CodeClaim badge={badge} claim={claim} toast={toast} t={t} />;
  if (badge.mode !== "checkin") return null;
  const send = async (): Promise<void> => {
    setBusy(true);
    await said(() => claim(badge.dropId, ""), toast, t("已领取纪念章"));
    setBusy(false);
  };
  return (
    <Button variant="primary" disabled={busy} onClick={() => void send()}>
      {t("领取纪念章")}
    </Button>
  );
}

/**
 * The keepsake in the event's strip: on the day's live page, the code and the claimed count for those who run the event;
 * on the public page from the day on, the attendee's claim or the badge they hold. Nothing when POAP is off or unset.
 */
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

const MODES = (t: T): readonly (readonly [PoapMode, string])[] => [
  ["checkin", t("签到领取")],
  ["secret", t("口令领取")],
  ["manual", t("手动发放")],
];

function Issue({
  issuing,
  createDrop,
  toast,
  t,
}: { readonly issuing: EventIssuing } & Pick<ToolboxProps, "createDrop" | "toast" | "t">): ReactNode {
  const [mode, setMode] = useState<PoapMode>("checkin");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const start = async (): Promise<void> => {
    setBusy(true);
    const draft: PoapDropDraft = {
      title: issuing.event.title,
      event: issuing.event.id,
      frame: "stamp",
      mode,
      ...(mode === "secret" ? { secret: code.trim() } : {}),
      active: true,
    };
    await said(() => createDrop(draft), toast, t("已开始发放纪念章"));
    setBusy(false);
  };
  return (
    <>
      <fieldset className="poap-tb-modes">
        <legend className="poap-meta">{t("领取方式")}</legend>
        <div className="poap-tb-seg">
          {MODES(t).map(([id, label]) => (
            <button key={id} type="button" className={mode === id ? "on" : ""} aria-pressed={mode === id} onClick={() => setMode(id)}>
              {label}
            </button>
          ))}
        </div>
      </fieldset>
      {mode === "secret" ? (
        <Input aria-label={t("领取口令")} autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      ) : null}
      <Button variant="primary" disabled={busy || (mode === "secret" && code.trim() === "")} onClick={() => void start()}>
        {t("开始发放")}
      </Button>
    </>
  );
}

/**
 * The keepsake's issuing settings on the event's settings page, for those who may issue when POAP is on: how it is
 * claimed before it starts; the claimed count, pausing and the studio after.
 */
export function PoapToolbox({ sub, surface, from, usePoap, createDrop, updateDrop, toast, t }: ToolboxProps): ReactNode {
  const issuing = usePoap((s) => (surface === "settings" ? eventIssuingOf(s, sub) : undefined));
  const studio = usePoap((s) => {
    const it = surface === "settings" ? eventIssuingOf(s, sub)?.drop : undefined;
    return it
      ? recordSlug(
          it.id,
          it.title,
          s.drops.map((d) => d.id),
        )
      : "";
  });
  const [busy, setBusy] = useState(false);
  if (!issuing) return null;
  const { drop, author } = issuing;
  const flip = async (): Promise<void> => {
    if (!drop) return;
    setBusy(true);
    const draft: PoapDropDraft = {
      title: drop.title,
      ...(drop.about ? { about: drop.about } : {}),
      event: drop.event,
      frame: drop.frame,
      image: drop.image,
      mode: drop.mode,
      secret: drop.secret,
      active: !drop.active,
    };
    await said(() => updateDrop(drop.id, draft), toast);
    setBusy(false);
  };
  return (
    <section className="poap-tb" aria-label={t("纪念章发放")}>
      <h6 className="poap-tb-h">{t("纪念章发放")}</h6>
      {drop ? (
        <>
          <p className="poap-meta">
            {t("已领 {n} 枚", { n: drop.count })}
            {drop.active ? null : ` · ${t("已暂停领取")}`}
          </p>
          <div className="poap-actions">
            {author ? (
              <Button disabled={busy} onClick={() => void flip()}>
                {drop.active ? t("暂停领取") : t("恢复领取")}
              </Button>
            ) : null}
            <ButtonLink variant="ghost" href={withFrom(`/poap/studio/${studio}`, from)}>
              {t("在纪念章里编辑")}
            </ButtonLink>
          </div>
        </>
      ) : (
        <Issue issuing={issuing} createDrop={createDrop} toast={toast} t={t} />
      )}
    </section>
  );
}

function GuestMark({ sub, who, usePoap, t }: Pick<GuestProps, "sub" | "who" | "usePoap" | "t">): ReactNode {
  const mark = usePoap((s) => s.marks.get(`${sub}\u0000${who}`));
  if (!mark) return null;
  return (
    <span className="poap-pill ok poap-mark">
      <Medal aria-hidden />
      {t("已领章")}
      <Unsent pending={mark === "pending"} />
    </span>
  );
}

/**
 * Whether a guest holds the keepsake, for those who manage it: in the guest detail with revoking and granting; on a
 * roster row or a live feed line one read-only mark for a holder, and nothing for anyone else.
 */
export function PoapGuest(props: GuestProps): ReactNode {
  if ((props.at ?? "detail") !== "detail") return <GuestMark sub={props.sub} who={props.who} usePoap={props.usePoap} t={props.t} />;
  return <GuestDetail {...props} />;
}

function GuestDetail({ sub, who, usePoap, grant, revoke, toast, t }: GuestProps): ReactNode {
  const held = usePoap((s) => holderOf(s, sub, who));
  const [busy, setBusy] = useState(false);
  if (!held) return null;
  const run = async (go: () => Promise<boolean>, done: string): Promise<void> => {
    setBusy(true);
    await said(go, toast, done);
    setBusy(false);
  };
  return (
    <div className="poap-guest">
      <span className={held.holds ? "poap-pill ok" : "poap-pill"}>
        <Medal aria-hidden />
        {held.holds ? t("已领纪念章") : t("未领纪念章")}
      </span>
      <Unsent pending={held.pending} />
      {held.holds ? (
        <Button variant="ghost" disabled={busy} onClick={() => void run(() => revoke(held.badge.dropId, who), t("已撤销纪念章"))}>
          {t("撤销纪念章")}
        </Button>
      ) : who.startsWith("did:") && held.badge.active ? (
        <Button variant="ghost" disabled={busy} onClick={() => void run(() => grant(held.badge.dropId, who), t("已发放纪念章"))}>
          {t("发放纪念章")}
        </Button>
      ) : null}
    </div>
  );
}
