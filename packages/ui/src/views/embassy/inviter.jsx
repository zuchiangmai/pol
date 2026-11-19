/* 邀请人那一份：住在城里、被任命为邀请人、不是协调者的人，大使馆里只看到自己的——开邀请链接、自己开的还能不能用、撤回自己开的、
   凭自己的邀请进来的人；再加一页城规。别的（申请、居民名单、授权、议事）都不给（lib/polis.js 的 inviteAt：邀请人只能开邀请、撤回自己开的）。 */
import { useMemo, useState } from "react";
import { fmt } from "../../v02/lib/i18n.js";
import { Unsent } from "../../v02/unsent.tsx";
import { lineage, branchSize, linkLive } from "./model.js";
import { t, when, daysSince, Ico, Face, Head, Card } from "./parts.jsx";

export function InviterHome({ os, api, c, run }) {
  const me = api.me, now = Date.now();
  const [old, setOld] = useState(false);
  const tree = useMemo(() => lineage(c), [c]);
  const kids = (tree.kids.get(me) || []).filter((p) => p.via.kind === "link" || p.via.kind === "visa");
  const mine = c.invites.filter((i) => i.by === me && !i.name).sort((a, b) => b.at - a.at);
  const live = mine.filter((i) => linkLive(i, now)), done = mine.filter((i) => !linkLive(i, now));
  const since = (c.inviterLog.get(me) || []).filter((x) => x.on).pop();
  const further = kids.reduce((s, p) => s + branchSize(tree, p.id), 0);
  const row = (inv) => {
    const on = linkLive(inv, now);
    return <li key={inv.id} className={on ? "" : "done"}><span className="em-ico"><Ico name="link" size={19} /></span>
      {/* pol: one invitation admits one person: each row is when it was opened and how it stands */}
      <span className="grow"><b>{t("{date} 创建", { date: when(inv.at) })}</b><span className="m">{api.terms(inv)} <Unsent pending={inv.pending} /></span></span>
      {on ? <><button type="button" className="em-b sm" onClick={run(() => api.showInvite(c, inv))}>{t("链接", { $ctx: "按钮：再看这张邀请的链接" })}</button>
        <button type="button" className="em-b sm ghost" onClick={run(() => api.revoke(c, inv))}>{t("撤回", { $ctx: "按钮：撤回这张邀请" })}</button></> : null}</li>;
  };
  return (
    <>
      <Head title={t("邀请")} sub={since ? t("邀请人 · {date}起", { date: when(since.at) }) : t("邀请人")}>
        <button type="button" className="em-b primary" onClick={() => api.inviteLink(c)}><Ico name="plus" size={18} />{t("新建邀请链接")}</button>
      </Head>
      {/* pol: a link still open is one nobody has used, so no count of uses; a count of none is not said under a number */}
      <div className="em-stats">
        <div className="em-card em-stat"><span>{t("经你入城")}</span><b>{fmt.number(kids.length)}</b><i>{further ? t("连同他们再请来的 {n} 位", { n: further }) : ""}</i></div>
        <div className="em-card em-stat"><span>{t("有效链接")}</span><b>{live.length}</b><i /></div>
      </div>
      <div className="em-stack">
      <Card title={t("你开的链接")}>{live.length ? <ul className="em-rows">{live.map(row)}</ul> : <p className="em-quiet">{t("暂无有效的邀请链接")}</p>}
        {done.length ? <button type="button" className="em-fold" aria-expanded={old} onClick={() => setOld(!old)}>{t("已使用或撤回 {n} 个", { n: done.length })}<Ico name="down" size={16} /></button> : null}
        {old && done.length ? <ul className="em-rows">{done.map(row)}</ul> : null}</Card>
      <Card title={t("经你入城")}>{kids.length ? <ul className="em-rows">{kids.map((p) => (
        <li key={p.id}><Face id={p.id} size={32} /><span className="grow"><b>{os.name(p.id)}</b><span className="m">{daysSince(p.at, now) ? t("{date} · {n} 天", { date: when(p.at), n: daysSince(p.at, now) }) : t("今天")}</span></span>
          {branchSize(tree, p.id) ? <span className="em-tag">{"+" + branchSize(tree, p.id)}</span> : null}</li>))}</ul>
        : <p className="em-quiet">{t("暂无经你入城的居民")}</p>}</Card>
      </div>
    </>
  );
}
