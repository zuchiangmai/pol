// The embassy of an inviter who lives in the city and is not a coordinator: their own invitations only (opening one,
// whether theirs still let someone in, withdrawing theirs), the people who came in by them, and 城规. Nothing else
// (joins, the residents, offices, proposals): an inviter opens invitations and withdraws their own, and that is all.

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
        {/* pol: one invitation admits one person: each row is when it was opened and how it stands */}
        <span className="grow">
          <b>{t("{date} 创建", { date: when(inv.at) })}</b>
          <span className="m">
            {terms(t, inv)} <Unsent pending={inv.pending} />
          </span>
        </span>
        {on ? (
          <>
            <button type="button" className="em-b sm" onClick={run(() => showInvite(desk, inv))}>
              {t("链接", { $ctx: "按钮：再看这张邀请的链接" })}
            </button>
            {closed ? null : (
              <button type="button" className="em-b sm ghost" onClick={run(() => props.revoke(inv))}>
                {t("撤回", { $ctx: "按钮：撤回这张邀请" })}
              </button>
            )}
          </>
        ) : null}
      </li>
    );
  };
  return (
    <>
      <Head title={t("邀请")} sub={since ? t("邀请人 · {date}起", { date: when(since.at) }) : t("邀请人")}>
        {/* A closed city (zumind 0184) takes no one in: no new invitation, none withdrawn */}
        {closed ? null : (
          <button type="button" className="em-b primary" onClick={() => void openInvite(desk, opening)}>
            <Ico name="plus" size={18} />
            {t("新建邀请链接")}
          </button>
        )}
      </Head>
      {/* pol: a link still open is one nobody has used, so no count of uses; a count of none is not said under a number */}
      <div className="em-stats">
        <div className="em-card em-stat">
          <span>{t("经你入城")}</span>
          <b>{fmt.number(kids.length)}</b>
          <i>{further ? t("连同他们再请来的 {n} 位", { n: further }) : ""}</i>
        </div>
        <div className="em-card em-stat">
          <span>{t("有效链接")}</span>
          <b>{live.length}</b>
          <i />
        </div>
      </div>
      <div className="em-stack">
        <Card title={t("你开的链接")}>
          {live.length ? <ul className="em-rows">{live.map(row)}</ul> : <p className="em-quiet">{t("暂无有效的邀请链接")}</p>}
          {done.length ? (
            <>
              <h4 className="em-sec-h">{t("已使用或撤回 {n} 个", { n: done.length })}</h4>
              <ul className="em-rows">{done.map(row)}</ul>
            </>
          ) : null}
        </Card>
        <Card title={t("经你入城")}>
          {kids.length ? (
            <ul className="em-rows">
              {kids.map((p) => (
                <li key={p.id}>
                  <Face id={p.id} size={32} />
                  <span className="grow">
                    <b>{names.of(p.id)}</b>
                    <span className="m">
                      {daysSince(p.at, now) ? t("{date} · {n} 天", { date: when(p.at), n: daysSince(p.at, now) }) : t("今天")}
                    </span>
                  </span>
                  {branchSize(tree, p.id) ? <span className="em-tag">{`+${branchSize(tree, p.id)}`}</span> : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="em-quiet">{t("暂无经你入城的居民")}</p>
          )}
        </Card>
      </div>
    </>
  );
}
