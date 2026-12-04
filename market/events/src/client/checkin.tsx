import { AlertDialog } from "@pol/ui-kit/alert-dialog";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { type CheckHow, GUESTS_MAX, type Person } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { evSlug, type T, walkIns } from "./kit.ts";
import { Box, Count, Mark } from "./parts.tsx";

type How = CheckHow;
type Got = { readonly who: string; readonly tone: "ok" | "bad" | "ask"; readonly msg: string; readonly act?: readonly [string, How] };

const WHY = (t: T): Readonly<Record<string, string>> => ({
  bad: t("这不是门票，或者门票被改过"),
  city: t("这是别场活动的门票"),
  event: t("这是别场活动的门票"),
  who: t("门票与出示的人不符"),
  key: t("门票与出示的人不符"),
  unknown: t("本机暂无此人的记录，门票签名有效。签到记为手动"),
  old: t("门票已过期，可能是截图。请对方打开门票现场出示；仍然无效时请对方校准手机时间"),
  early: t("对方手机的时间比本机快，请对方校准手机时间后再出示"),
});
const FILTERS = (t: T): [string, string][] => [
  ["todo", t("未签到")],
  ["done", t("已签到", { $ctx: "Check-in page filter: people who have checked in" })],
  ["all", t("全部")],
];
const WALK_MAX = 30;

export function CheckinPage(props: PageProps): ReactNode {
  const { t } = props.k;
  if (props.m !== "cancelled") return <Door {...props} />;
  return (
    <Box head={t("签到", { $ctx: "Title: check-in page" })}>
      <p className="ev-door-why">{t("活动已取消")}</p>
    </Box>
  );
}

function Door({ k, e, run }: PageProps): ReactNode {
  const { t } = k;
  const [q, setQ] = useState("");
  const [f, setF] = useState("todo");
  const [got, setGot] = useState<Got | null>(null);
  const [cam, setCam] = useState(k.pref.cam !== "off");
  const [undo, setUndo] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const seen = useRef(new Set<string>()),
    busy = useRef(false);
  const sign = async (who: string, how: How): Promise<Got> => {
    try {
      await k.a.checkIn(e, who, how);
      return {
        who,
        tone: "ok",
        msg: how.ok
          ? t("已通过并签到")
          : how.add
            ? t("已加入并签到")
            : t("已签到", { $ctx: "Check-in page: this person was just checked in" }),
      };
    } catch (x) {
      if ((x as { stale?: boolean }).stale) {
        const { ticket: _, ...manual } = how;
        return { who, tone: "ask", msg: (x as Error).message, act: [t("手动签到"), manual] };
      }
      return { who, tone: "bad", msg: (x as Error).message };
    }
  };
  const judge = async (code: string): Promise<Got> => {
    const r = await k.a.readTicket(e, code);
    if (r.why && r.why !== "unknown") return { who: r.who, tone: "bad", msg: WHY(t)[r.why] || WHY(t).bad || "" };
    const how: How = r.why === "unknown" ? {} : { ticket: r.ticket },
      note = r.why === "unknown" ? `${WHY(t).unknown} · ` : "";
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
  useEffect(() => (cam && box.current ? k.a.lens(box.current, (code: string) => void hit.current(code)) : undefined), [cam, k.a.lens]);
  const fold = () => {
    void k.a.setPref("cam", cam ? "off" : "on").catch(() => undefined);
    setCam(!cam);
  };

  const all: Person[] = [...e.people.values()];
  const n: Record<string, number> = {
    todo: all.filter((p) => p.status === "going").length,
    done: all.filter((p) => p.status === "checked").length,
    all: all.length,
  };
  const total = all.filter((p) => p.status === "checked" || p.signup === "going").length;
  const want = q.trim().toLowerCase();
  const matches = (who: string): boolean => !want || k.nameOf(who).toLowerCase().includes(want) || who.startsWith(want);
  const byName = (a: string, b: string): number => k.nameOf(a).localeCompare(k.nameOf(b));
  const list = all
    .filter((p) => (f === "todo" ? p.status === "going" : f === "done" ? p.status === "checked" : true))
    .filter((p) => matches(p.who))
    .sort((a, b) => byName(a.who, b.who));
  const none = !!want && !all.some((p) => matches(p.who)),
    full = e.guests.length >= GUESTS_MAX;
  const walk = none && !full ? walkIns(k, e).filter(matches).sort(byName).slice(0, WALK_MAX) : [];
  const twins = new Map<string, number>();
  for (const who of [...list.map((p) => p.who), ...walk]) twins.set(k.nameOf(who), (twins.get(k.nameOf(who)) || 0) + 1);
  const named = (who: string): ReactNode => (
    <span className="grow">
      {k.nameOf(who)}
      {(twins.get(k.nameOf(who)) || 0) > 1 ? <span className="ev-door-id">{who.slice(0, 8)}</span> : null}
    </span>
  );
  return (
    <section className="ev-door">
      <h2 className="ev-title">{e.title || t("未命名")}</h2>
      <div className="ev-door-top">
        <p className="ev-door-n">{t("{n} / {m} 已签到", { n: n.done, m: total })}</p>
        <button type="button" className="btn" aria-expanded={cam} onClick={fold}>
          {cam ? t("收起取景框") : t("展开取景框")}
        </button>
      </div>
      <input
        className="field"
        type="search"
        value={q}
        onChange={(x) => setQ(x.target.value)}
        placeholder={t("搜名字")}
        aria-label={t("搜名字")}
      />
      <div className="ev-door-f">
        {FILTERS(t).map(([key, name]) => (
          <button key={key} type="button" className={`chip${f === key ? " solid" : ""}`} aria-pressed={f === key} onClick={() => setF(key)}>
            {name} <Count n={n[key] ?? 0} />
          </button>
        ))}
      </div>
      {cam ? <div className="ev-door-cam" ref={box} /> : null}
      {got ? (
        <div className={`ev-door-got ${got.tone}`} role="status">
          {got.who ? <Mark who={got.who} size={40} /> : null}
          <div className="grow">
            {got.who ? <b>{k.nameOf(got.who)}</b> : null}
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
            <Mark who={p.who} size={28} />
            {named(p.who)}
            {p.status === "checked" ? (
              <span className="ev-tag ok">
                {p.kind === "scan" ? t("扫码", { $ctx: "Check-in method" }) : t("手动", { $ctx: "Check-in method" })}
              </span>
            ) : null}
            {p.status === "checked" ? (
              <button type="button" className="link" onClick={() => setUndo(p.who)}>
                {t("撤销", { $ctx: "Button: undo this person's check-in" })}
              </button>
            ) : p.status === "going" ? (
              <button type="button" className="btn primary" onClick={run(() => k.a.checkIn(e, p.who, {}))}>
                {t("签到", { $ctx: "Button: check this person in manually" })}
              </button>
            ) : p.status === "pending" ? (
              <button type="button" className="btn" onClick={run(() => k.a.checkIn(e, p.who, { ok: true }))}>
                {t("通过并签到")}
              </button>
            ) : (
              <span className="ev-tag bad">{t("未通过", { $ctx: "Check-in page: this person was not approved" })}</span>
            )}
          </li>
        ))}
      </ul>
      {list.length ? null : !none ? (
        <p className="meta">{want ? t("没有找到") : t("没有人")}</p>
      ) : full ? (
        <p className="meta">{t("没有报名。直接加的人已满 {n} 个，不能再加入并签到", { n: GUESTS_MAX })}</p>
      ) : walk.length ? (
        <>
          <p className="meta">{t("名单上未找到，可现场加入")}</p>
          <ul className="plain ev-door-list">
            {walk.map((who) => (
              <li key={who} className="ev-who">
                <Mark who={who} size={28} />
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
        tone="warm"
        open={!!undo}
        onOpenChange={(open) => open || setUndo("")}
        title={t("撤销「{name}」的签到？", { name: undo ? k.nameOf(undo) : "" })}
        cancelLabel={t("取消")}
        actionLabel={t("撤销签到")}
        className="ev-sheet"
        onAction={run(() => k.a.undoCheck(e, undo))}
      />
    </section>
  );
}

/** Attendee self check-in screen opened by scanning the event's venue QR code. */
export function SelfCheckinPage({ k, e, m, run }: PageProps): ReactNode {
  const { t } = k;
  const code = k.a.query("k");
  const p = e.people.get(k.me);
  const checked = p?.status === "checked";
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const valid = e.checkin === "self" && e.checkinCode !== "" && code.trim() === e.checkinCode;
  const disabled = m === "cancelled" || m === "after" || !valid || busy;
  const doCheck = run(async () => {
    setBusy(true);
    setErr("");
    try {
      await k.a.selfCheckIn(e, code);
      k.toast(t("已签到", { $ctx: "Check-in page: this person was just checked in" }));
    } catch (x) {
      setErr((x as Error).message);
    } finally {
      setBusy(false);
    }
  });
  return (
    <section className="ev-door ev-self-checkin">
      <h2 className="ev-title">{e.title || t("未命名")}</h2>
      <Box head={t("现场自助签到")}>
        {checked ? (
          <>
            <div className="ev-line">
              <span className="ev-tag ok">{t("已签到", { $ctx: "Small badge: the host checked me in" })}</span>
            </div>
            <a className="btn primary wide" href={`/events/${evSlug(k, e)}`}>
              {t("返回活动页")}
            </a>
          </>
        ) : m === "cancelled" ? (
          <p className="ev-door-why">{t("活动已取消")}</p>
        ) : m === "after" ? (
          <p className="ev-door-why">{t("活动已结束")}</p>
        ) : e.checkin !== "self" ? (
          <p className="ev-door-why">{t("本场未开启自助签到")}</p>
        ) : !valid ? (
          <p className="ev-door-why">{t("签到二维码无效")}</p>
        ) : (
          <>
            <p className="meta">{t("确认后即完成本场签到，无需发起人确认。")}</p>
            {err ? (
              <p className="say bad" role="alert">
                {err}
              </p>
            ) : null}
            <button type="button" className="btn primary wide" disabled={disabled} onClick={() => void doCheck()}>
              {busy ? t("正在签到…") : t("确认签到")}
            </button>
          </>
        )}
      </Box>
    </section>
  );
}
