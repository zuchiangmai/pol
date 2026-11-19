/* 签到页（/events/<一场>/checkin，spec #350 的 B7，只给主办）：手机、平板上用，什么时候都能签（负责人 2026-11-06）。一场一两百人也要用得顺（负责人 2026-11-09）：
   最上面是搜名字和 未签到 / 已签到 / 全部（各带人数，parts.tsx 的 Count），手动签不用先翻过取景框；取景框能收起，收起就关相机，收不收起记在本机（api.pref 的 cam）。
   取景框连着扫来的人的门票（lib/ui.js 的 lens，同一张码会连着认出好几回，认过的不再管），扫到就显示名字和头像：
   已报名的直接签，待审批的给「通过并签到」，没报名的给「加入并签到」（直接加的人满了 GUESTS_MAX 就写明，不给），过期（截图）、别场、对不上的、手机时间不准的写原因；
   本机还没有这个人的记录、门票签名验得过的，照样给这几样，签成手动（核不了钥匙是不是他的，折叠里也核不了）；
   扫到以后等主办点了才签、门票已过一分钟的，写明原因，手动签到要另点一下；
   下面是名单：按名字或账号开头搜，手动签到、撤销（先问一句，行会挪动，点错一下不该就撤）。同名的在名字后面跟账号前 8 位。
   没带门票、名单上也搜不到的：从直接加人那张纸的同一群人（api.walkIns）里列对得上的，按名字排、最多 WALK_MAX 个，各一个「加入并签到」。
   签到同时签徽章凭证（index.js 的 checkIn）。服务器拒收的签到（签到不对时钟，拒收很少见）在顶上写明，那几个人可以重新签。
   取消了的只写活动已取消；数字都取自活动折叠的 people */
import { useEffect, useRef, useState } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { lens, sigil } from "../../v02/lib/ui.js";
import { AlertDialog } from "../../v02/ui/alert-dialog";
import { GUESTS_MAX } from "./lib/ev.js";
import { Box, Count } from "./parts.tsx";
import type { PageProps } from "./types.ts";

const t = domain("events");

type How = { ticket?: unknown; ok?: boolean; add?: boolean };
/* 扫到一张码的结果：谁、好坏（ok 签上了、bad 没签、ask 等主办点一下）、写什么、要点的那个按钮 */
type Got = { who: string; tone: "ok" | "bad" | "ask"; msg: string; act?: [string, How] };
type Person = { who: string; status: string; signup: string; kind: string };

/* 门票不算的原因（app-kit/ticket.ts 的 TicketWhy；别城的门票也是别场活动的。unknown 是 V0.2 的：本机还没有这个人的记录，pol 不会给） */
const WHY = (): Record<string, string> => ({
  bad: t("这不是门票，或者门票被改过"),
  city: t("这是别场活动的门票"),
  event: t("这是别场活动的门票"),
  who: t("门票与出示的人不符"),
  key: t("门票与出示的人不符"),
  unknown: t("本机暂无此人的记录，门票签名有效。签到记为手动"),
  old: t("门票已过期，可能是截图。请对方打开门票现场出示；仍然无效时请对方校准手机时间"),
  early: t("对方手机的时间比本机快，请对方校准手机时间后再出示"),
});
const FILTERS = (): [string, string][] => [
  ["todo", t("未签到")],
  ["done", t("已签到", { $ctx: "签到页的筛选：已经签了到的人" })],
  ["all", t("全部")],
];
/* 名单上搜不到时列几个现场加入的候选 */
const WALK_MAX = 30;

/* 签到不限时段，取消了的不开 */
export function CheckinPage(props: PageProps) {
  if (props.m !== "cancelled") return <Door {...props} />;
  return (
    <Box head={t("签到", { $ctx: "标题：签到页" })}>
      <p className="ev-door-why">{t("活动已取消")}</p>
    </Box>
  );
}

function Door({ os, api, e, run }: PageProps) {
  const [q, setQ] = useState("");
  const [f, setF] = useState("todo");
  const [got, setGot] = useState<Got | null>(null);
  /* 取景框开着没有（本机记着）；要撤销签到的那个人（先问一句） */
  const [cam, setCam] = useState(api.pref.cam !== "off");
  const [undo, setUndo] = useState("");
  const box = useRef<HTMLDivElement>(null);
  /* 认过的码不再管；处理着一张时别的先不管 */
  const seen = useRef(new Set<string>()),
    busy = useRef(false);
  const sign = async (who: string, how: How): Promise<Got> => {
    try {
      await api.checkIn(e, who, how);
      return { who, tone: "ok", msg: how.ok ? t("已通过并签到") : how.add ? t("已加入并签到") : t("已签到", { $ctx: "签到页：刚给这个人签了到" }) };
    } catch (x) {
      /* 门票等得过了一分钟（index.js 的 checkIn 不附过期的门票）：写明，手动签到由主办另点 */
      if ((x as { stale?: boolean }).stale) {
        const { ticket: _, ...manual } = how;
        return { who, tone: "ask", msg: (x as Error).message, act: [t("手动签到"), manual] };
      }
      return { who, tone: "bad", msg: (x as Error).message };
    }
  };
  const judge = async (code: string): Promise<Got> => {
    const r = await api.readTicket(e, code);
    if (r.why && r.why !== "unknown") return { who: r.who, tone: "bad", msg: WHY()[r.why] || WHY().bad };
    const how: How = r.why === "unknown" ? {} : { ticket: r.ticket },
      note = r.why === "unknown" ? `${WHY().unknown} · ` : "";
    const p: Person | undefined = e.people.get(r.who);
    if (p?.status === "checked") return { who: r.who, tone: "ok", msg: t("此人已签到") };
    if (p?.status === "going") return sign(r.who, how);
    if (p?.status === "pending") return { who: r.who, tone: "ask", msg: note + t("待审批"), act: [t("通过并签到"), { ...how, ok: true }] };
    if (p?.status === "rejected") return { who: r.who, tone: "bad", msg: t("未通过审批，不能签到") };
    if (!e.guests.includes(r.who) && e.guests.length >= GUESTS_MAX)
      return { who: r.who, tone: "bad", msg: t("没有报名。直接加的人已满 {n} 个，不能再加入并签到", { n: GUESTS_MAX }) };
    return { who: r.who, tone: "ask", msg: note + t("没有报名"), act: [t("加入并签到"), { ...how, add: true }] };
  };
  const hit = useRef<(code: string) => void>(() => {});
  hit.current = async (code) => {
    if (busy.current || seen.current.has(code)) return;
    busy.current = true;
    seen.current.add(code);
    try {
      setGot(await judge(code));
    } finally {
      busy.current = false;
    }
  };
  useEffect(() => (cam && box.current ? lens(box.current, (code: string) => hit.current(code)) : undefined), [cam]);
  const fold = () => {
    api.setPref("cam", cam ? "off" : "on");
    setCam(!cam);
  };

  const all: Person[] = [...e.people.values()];
  const n: Record<string, number> = {
    todo: all.filter((p) => p.status === "going").length,
    done: all.filter((p) => p.status === "checked").length,
    all: all.length,
  };
  const total = all.filter((p) => p.status === "checked" || p.signup === "going").length;
  const no = api.refused(e);
  const k = q.trim().toLowerCase();
  const matches = (who: string) => !k || os.name(who).toLowerCase().includes(k) || who.startsWith(k);
  const byName = (a: string, b: string) => os.name(a).localeCompare(os.name(b));
  const list = all
    .filter((p) => (f === "todo" ? p.status === "going" : f === "done" ? p.status === "checked" : true))
    .filter((p) => matches(p.who))
    .sort((a, b) => byName(a.who, b.who));
  /* 名单上谁都对不上：现场加入的候选；直接加的人满了就不列 */
  const none = !!k && !all.some((p) => matches(p.who)),
    full = e.guests.length >= GUESTS_MAX;
  const walk = none && !full ? api.walkIns(e).filter(matches).sort(byName).slice(0, WALK_MAX) : [];
  /* 列出来的人里同名的，名字后面跟账号前 8 位 */
  const twins = new Map<string, number>();
  for (const who of [...list.map((p) => p.who), ...walk]) twins.set(os.name(who), (twins.get(os.name(who)) || 0) + 1);
  const named = (who: string) => (
    <span className="grow">
      {os.name(who)}
      {(twins.get(os.name(who)) || 0) > 1 ? <span className="ev-door-id">{who.slice(0, 8)}</span> : null}
    </span>
  );
  return (
    <section className="ev-door">
      <h1 className="ev-title">{e.title || t("未命名")}</h1>
      <div className="ev-door-top">
        <p className="ev-door-n">{t("{n} / {m} 已签到", { n: n.done, m: total })}</p>
        <button type="button" className="btn" aria-expanded={cam} onClick={fold}>
          {cam ? t("收起取景框") : t("展开取景框")}
        </button>
      </div>
      {no.size ? <p className="ev-door-why bad">{t("{n} 条签到被服务器拒收，请重新签到", { n: no.size })}</p> : null}
      <input className="field" type="search" value={q} onChange={(x) => setQ(x.target.value)} placeholder={t("搜名字")} aria-label={t("搜名字")} />
      <div className="ev-door-f">
        {FILTERS().map(([key, name]) => (
          <button key={key} type="button" className={"chip" + (f === key ? " solid" : "")} aria-pressed={f === key} onClick={() => setF(key)}>
            {name} <Count n={n[key]} />
          </button>
        ))}
      </div>
      {cam ? <div className="ev-door-cam" ref={box} /> : null}
      {got ? (
        <div className={"ev-door-got " + got.tone} role="status">
          {got.who ? <Raw html={sigil(got.who, 40)} /> : null}
          <div className="grow">
            {got.who ? <b>{os.name(got.who)}</b> : null}
            <p>{got.msg}</p>
          </div>
          {got.act ? (
            <button type="button" className="btn primary" onClick={async () => got.act && setGot(await sign(got.who, got.act[1]))}>
              {got.act[0]}
            </button>
          ) : null}
        </div>
      ) : cam ? (
        <p className="meta">{t("请来宾打开门票，对准取景框")}</p>
      ) : null}
      <ul className="plain ev-door-list">
        {list.map((p) => (
          <li key={p.who} className="ev-who">
            <Raw html={sigil(p.who, 28)} />
            {named(p.who)}
            {p.status === "checked" ? (
              <span className="ev-tag ok">{p.kind === "scan" ? t("扫码", { $ctx: "签到方式" }) : t("手动", { $ctx: "签到方式" })}</span>
            ) : null}
            {no.has(p.who) ? <span className="ev-tag bad">{t("服务器拒收")}</span> : null}
            {p.status === "checked" ? (
              <>
                {no.has(p.who) ? (
                  <button type="button" className="btn" onClick={run(() => api.checkIn(e, p.who, {}))}>
                    {t("重新签到")}
                  </button>
                ) : null}
                <button type="button" className="link" onClick={() => setUndo(p.who)}>
                  {t("撤销", { $ctx: "按钮：撤销这个人的签到" })}
                </button>
              </>
            ) : p.status === "going" ? (
              <button type="button" className="btn primary" onClick={run(() => api.checkIn(e, p.who, {}))}>
                {t("签到", { $ctx: "按钮：给这个人手动签到" })}
              </button>
            ) : p.status === "pending" ? (
              <button type="button" className="btn" onClick={run(() => api.checkIn(e, p.who, { ok: true }))}>
                {t("通过并签到")}
              </button>
            ) : (
              <span className="ev-tag bad">{t("未通过", { $ctx: "签到页：这个人没通过审批" })}</span>
            )}
          </li>
        ))}
      </ul>
      {list.length ? null : !none ? (
        <p className="meta">{k ? t("没有找到") : t("没有人")}</p>
      ) : full ? (
        <p className="meta">{t("没有报名。直接加的人已满 {n} 个，不能再加入并签到", { n: GUESTS_MAX })}</p>
      ) : walk.length ? (
        <>
          <p className="meta">{t("名单上未找到，可现场加入")}</p>
          <ul className="plain ev-door-list">
            {walk.map((who) => (
              <li key={who} className="ev-who">
                <Raw html={sigil(who, 28)} />
                {named(who)}
                <button type="button" className="btn primary" onClick={async () => setGot(await sign(who, { add: true }))}>
                  {t("加入并签到")}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="meta">{t("未找到此人，可请对方出示门票")}</p>
      )}
      <AlertDialog
        open={!!undo}
        onOpenChange={(open) => open || setUndo("")}
        title={t("撤销「{name}」的签到？", { name: undo ? os.name(undo) : "" })}
        cancelLabel={t("取消")}
        actionLabel={t("撤销签到")}
        onAction={run(() => api.undoCheck(e, undo))}
      />
    </section>
  );
}
