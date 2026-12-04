import { fmt } from "@pol/ui/helpers";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useMemo, useRef } from "react";
import type { EmbassyInvite } from "../model.ts";
import type { Desk } from "./face.ts";
import { branchSize, lineage } from "./lib/people.ts";
import { linkLive } from "./lib/polis.ts";
import { Card, daysSince, Face, Head, Ico, when } from "./parts.tsx";
import { openInvite, showInvite, terms } from "./sheets.tsx";

export function InviterHome({ desk }: { readonly desk: Desk }): ReactNode {
  const { c, t, names, me, run, props, closed } = desk;
  const now = Date.now();
  const opening = useRef(false);
  const tree = useMemo(() => lineage(c), [c]);
  const kids = (tree.kids.get(me) ?? []).filter((p) => p.via.kind === "link");
  const mine = c.invites.filter((i) => i.by === me).sort((a, b) => b.at - a.at);
  const live = mine.filter((i) => linkLive(i));
  const done = mine.filter((i) => !linkLive(i));
  const since = (c.inviterLog.get(me) ?? []).filter((x) => x.on).pop();
  const further = kids.reduce((s, p) => s + branchSize(tree, p.id), 0);
  const row = (inv: EmbassyInvite): ReactNode => {
    const on = linkLive(inv);
    return (
      <li key={inv.id} className={on ? "" : "done"}>
        <span className="em-ico">
          <Ico name="link" size={19} />
        </span>
        <span className="grow">
          <b>{t("Created {date}", { date: when(inv.at) })}</b>
          <span className="m">
            {terms(t, inv)} <Unsent pending={inv.pending} />
          </span>
        </span>
        {on ? (
          <>
            <button type="button" className="em-b sm" onClick={run(() => showInvite(desk, inv))}>
              {t("Link", { $ctx: "Button: view this invitation's link again" })}
            </button>
            {closed ? null : (
              <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(inv))}>
                {t("Revoke", { $ctx: "Button: withdraw this invitation" })}
              </button>
            )}
          </>
        ) : null}
      </li>
    );
  };
  return (
    <>
      <Head title={t("Invite")} sub={since ? t("Inviter · since {date}", { date: when(since.at) }) : t("Inviter")}>
        {closed ? null : (
          <button type="button" className="em-b primary" onClick={() => void openInvite(desk, opening)}>
            <Ico name="plus" size={18} />
            {t("New Invite Link")}
          </button>
        )}
      </Head>
      <div className="em-stats">
        <div className="em-card em-stat">
          <span>{t("Joined Through You")}</span>
          <b>{fmt.number(kids.length)}</b>
          <i>{further ? t("Plus {n} who joined through them", { n: further }) : ""}</i>
        </div>
        <div className="em-card em-stat">
          <span>{t("Active Links")}</span>
          <b>{live.length}</b>
          <i />
        </div>
      </div>
      <div className="em-stack">
        <Card title={t("Links")}>
          {live.length ? <ul className="em-rows">{live.map(row)}</ul> : <p className="em-quiet">{t("No active invite links")}</p>}
          {done.length ? (
            <>
              <h4 className="em-sec-h">{t("{n} used or revoked", { n: done.length })}</h4>
              <ul className="em-rows">{done.map(row)}</ul>
            </>
          ) : null}
        </Card>
        <Card title={t("Joined Through You")}>
          {kids.length ? (
            <ul className="em-rows">
              {kids.map((p) => (
                <li key={p.id}>
                  <Face id={p.id} size={32} />
                  <span className="grow">
                    <b>{names.of(p.id)}</b>
                    <span className="m">
                      {daysSince(p.at, now) ? t("{date} · {n} days", { date: when(p.at), n: daysSince(p.at, now) }) : t("Today")}
                    </span>
                  </span>
                  {branchSize(tree, p.id) ? <span className="em-tag">{`+${branchSize(tree, p.id)}`}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("No one has joined through you yet")}</p>
          )}
        </Card>
      </div>
    </>
  );
}
