import { hostsEvent } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Switch } from "@pol/ui-kit/switch";
import type {} from "@pol-market/events";
import type { ReactNode } from "react";
import { Mark, Open, reviews, standingOf, standingParts, statusOf, useRun } from "./common.tsx";
import type { SolaFace, SolaProps } from "./face.ts";
import "./sola.css";

/** What 活动's 宣发与分享 sheet hands Social Layer's row in its `events.promote` place. */
export type PromoteProps = EntryProps<"events.promote", SolaFace, never, "sola">;

/** The event's line on Social Layer in its host's 宣发与分享 sheet: the switch, where it stands and why, and a retry for reviewers. */
export function EventPromote({ sub, surface, role, useLayer, useNow, useCity, pick, retry, toast, t }: PromoteProps): ReactNode {
  const e = useLayer((l) => l.events.get(sub));
  const me = useLayer((l) => l.me);
  const served = useLayer((l) => l.served);
  const reviewer = useLayer((l) => reviews(l, l.events.get(sub)?.polis));
  const b = useLayer((l) => standingParts.bind(l, sub));
  const st = useLayer((l) => standingParts.status(l, sub));
  const rule = useLayer((l) => standingParts.rule(l, sub));
  const p = useLayer((l) => standingParts.picks(l, sub));
  const now = useNow((n) => n);
  const closed = useCity((c) => c.closed !== undefined);
  const [run, busy] = useRun(toast);
  if (surface !== "prepare" || !e || me === "" || e.src || e.scope !== "public" || !b || !(served || st !== null)) return null;
  const mine = me === e.host;
  if (!mine && !reviewer && !hostsEvent(role)) return null;
  if (st?.broken && !reviewer) return null;
  const s = standingOf({ bind: b, status: st, rule, picks: p }, e, t);
  if (!s) return null;
  const off = rule.policy === "off";
  const again = async (): Promise<void> => {
    await retry(e);
    toast(t("Resubmitted"));
  };
  const note = st?.broken ? t("Disconnected") : s.why ? s.why : s.sent && s.at ? fmt.ago(s.at, now) : "";
  return (
    <div className="sl-out sl-promote">
      <div className="sl-row sl-who">
        <Mark size={28} />
        <span className="sl-name">
          <b>Social Layer</b>
          <span>{b.group.nickname}</span>
        </span>
        {mine ? (
          <Switch
            className="sl-switch"
            aria-label={t("Also post to Social Layer")}
            checked={p.host !== false}
            disabled={busy || closed || off}
            onCheckedChange={(on) => void run(() => pick(e, on))()}
          />
        ) : null}
      </div>
      <p className="sl-state">
        <span className={`sl-tag ${s.cls}`}>{s.label}</span>
        {note ? (
          <span className="sl-small" dir="auto">
            {note}
          </span>
        ) : null}
        {mine && p.pending ? <span className="sl-small sl-unsent">{t("Not synced yet")}</span> : null}
      </p>
      {mine && b.account ? <p className="sl-small sl-as">{t("Posted as {account}", { account: b.account.name })}</p> : null}
      {s.url || s.key === "failed" ? (
        <p className="sl-acts">
          {s.url ? (
            <a className="link" href={s.url} target="_blank" rel="noopener">
              {t("View This Event on Social Layer")}
              <Open />
            </a>
          ) : null}
          {s.key === "failed" && reviewer && !closed ? (
            <button type="button" className="link" disabled={busy} onClick={run(again)}>
              {t("Retry Now")}
            </button>
          ) : null}
          {s.key === "failed" && !reviewer ? <span className="sl-small">{t("A curator or coordinator will send it again.")}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

/** The public page's foot: only the link to the event on Social Layer, once it is there. */
export function EventOut({ sub, useLayer, t }: SolaProps): ReactNode {
  const url = useLayer((l) => {
    const s = statusOf(l, l.events.get(sub), t);
    return s?.sent && s.url ? s.url : "";
  });
  if (url === "") return null;
  return (
    <span className="m">
      <a className="link sl-also" href={url} target="_blank" rel="noopener">
        <Mark size={14} />
        {t("Also on Social Layer")}
        <Open />
      </a>
    </span>
  );
}
