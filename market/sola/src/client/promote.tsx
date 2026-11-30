import { fmt } from "@pol/ui/helpers";
import { Switch } from "@pol/ui-kit/switch";
import type { ReactNode } from "react";
import type { SolaEvent, SolaLayer } from "../model.ts";
import { bindOf, Mark, Open, picksOf, reviews, ruleOf, statusAt, statusOf, useRun } from "./common.tsx";
import type { SolaProps } from "./face.ts";
import "./sola.css";

/** What 活动's 宣发与分享 sheet hands its `events.promote` place, as far as Social Layer reads it. */
export interface PromoteOwner {
  readonly surface?: string;
  readonly role?: string;
}

const HOSTS: ReadonlySet<string> = new Set(["host", "steward"]);

const enabled = (l: SolaLayer, e: SolaEvent): boolean => bindOf(l, e.polis) !== null && (l.served || statusAt(l, e.polis) !== null);

/** The event's line on Social Layer in its host's 宣发与分享 sheet: the switch, where it stands and why, and a retry for reviewers. */
export function EventPromote({
  sub,
  surface,
  role,
  useLayer,
  useNow,
  useCity,
  pick,
  retry,
  toast,
  t,
}: SolaProps & PromoteOwner): ReactNode {
  const l = useLayer((x) => x);
  const now = useNow((n) => n);
  const closed = useCity((c) => c.closed !== undefined);
  const [run, busy] = useRun(toast);
  const e = l.events.get(sub);
  if (surface !== "prepare" || !e || l.me === "" || e.src || e.scope !== "public" || !enabled(l, e)) return null;
  const mine = l.me === e.host;
  const reviewer = reviews(l, e.polis);
  if (!mine && !reviewer && !HOSTS.has(role ?? "")) return null;
  const st = statusAt(l, e.polis);
  if (st?.broken && !reviewer) return null;
  const b = bindOf(l, e.polis);
  const s = statusOf(l, e, t);
  if (!b || !s) return null;
  const p = picksOf(l, e);
  const off = ruleOf(l, e.polis).policy === "off";
  const again = async (): Promise<void> => {
    await retry(e);
    toast(t("已重新提交"));
  };
  const note = st?.broken ? t("连接已断开") : s.why ? s.why : s.sent && s.at ? fmt.ago(s.at, now) : "";
  return (
    <div className="sl-out sl-promote">
      <div className="ev-who sl-row">
        <Mark size={28} />
        <span className="sl-name">
          <b>Social Layer</b>
          <span>{b.group.nickname}</span>
        </span>
        {mine ? (
          <Switch
            className="sl-switch"
            aria-label={t("同时发送至 Social Layer")}
            checked={p.host !== false}
            disabled={busy || closed || off}
            onCheckedChange={(on) => void run(() => pick(e, on))()}
          />
        ) : null}
      </div>
      <p className="sl-state">
        <span className={`ev-tag ${s.cls}`}>{s.label}</span>
        {note ? (
          <span className="ev-small" dir="auto">
            {note}
          </span>
        ) : null}
        {mine && p.pending ? <span className="ev-small sl-unsent">{t("待同步")}</span> : null}
      </p>
      {mine && b.account ? <p className="ev-small sl-as">{t("以 {account} 的名义发送", { account: b.account.name })}</p> : null}
      {s.url || s.key === "failed" ? (
        <p className="sl-acts">
          {s.url ? (
            <a className="link" href={s.url} target="_blank" rel="noopener">
              {t("在 Social Layer 上查看本场活动")}
              <Open />
            </a>
          ) : null}
          {s.key === "failed" && reviewer && !closed ? (
            <button type="button" className="link" disabled={busy} onClick={run(again)}>
              {t("立即重试")}
            </button>
          ) : null}
          {s.key === "failed" && !reviewer ? <span className="ev-small">{t("策展人或协调者会重新发送")}</span> : null}
        </p>
      ) : null}
    </div>
  );
}

/** The public page's foot: only the link to the event on Social Layer, once it is there. */
export function EventOut({ sub, useLayer, t }: SolaProps): ReactNode {
  const l = useLayer((x) => x);
  const e = l.events.get(sub);
  const s = statusOf(l, e, t);
  if (!s?.sent || !s.url) return null;
  return (
    <span className="m">
      <a className="link sl-also" href={s.url} target="_blank" rel="noopener">
        <Mark size={14} />
        {t("同时发布于 Social Layer")}
        <Open />
      </a>
    </span>
  );
}
