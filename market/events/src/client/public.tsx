/* 活动公开页（/events/<一场>，spec #350 的 A3）：所有人看的。封面、标题、时间地点、报名那一块、关于、议程、主办与讲者、留下的（现场回看、素材）、
   底下一行城、出现在哪里、同时发布于。主办在报名那一块看到「你是主办」、审核到哪了（同管理页顶上的状态，已结束的只写在标题上头）和去管理页的入口；新建、复制活动发布后落在这一页。
   报名那一块底下是现场入口（Doors）：当天所有人一格「进入现场」（/live/<一场>，主办也是这一格，#460 起没有主持台）；录制入口只放在管理后台，公开页不摆；
   结束以后「留下的」最上面是现场回看（events.live，现场应用画）。签到仍由主办做（#372），进现场不替人签到。
   报名没通过的人看到「未通过」和主办写的原因（people 的 why），可以再次报名。
   从外面收进来的一场（src）和本城自己建的一样在城里报名、拿门票、签到（负责人 2026-11-13，#456：报名不留在 Social Layer）；
   主办一栏写那边的主办，页面底下一行留着去那边这一场的链接；能审的人代管，报名那一块底下多一行去管理和签到（Steward） */
import { isStandIn } from "@pol/app-kit";
import { shortName } from "@pol/ui";
import { Sigil } from "@pol/ui-kit/figures";
import { Fragment, type ReactNode } from "react";
import type { Ev } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { CAL, DOOR, Raw } from "./icons.tsx";
import { cityOf, coverOf, handleOf, isAccountHost, type T } from "./kit.ts";
import { ics, phase, SCOPES, stamped, unheld } from "./lib/ev.ts";
import { StatusBadge } from "./manage/ui.tsx";
import {
  Agenda,
  Box,
  FaceIcon,
  faceKey,
  faceName,
  facesOf,
  kickerOf,
  Mark,
  Medal,
  Poster,
  reviewOf,
  Tile,
  Unheld,
  WhenWhere,
} from "./parts.tsx";

export function PublicPage(props: PageProps): ReactNode {
  const { k, e, m, now, run, owner } = props;
  const { t } = k;
  const p = phase(e, now);
  const city = cityOf(k, e);
  /* pol: one its city closed before is not held: the pill says so, not a kicker of the clock (进行中, 已结束) */
  const nh = unheld(e, k.closed);
  const kicker = nh ? "" : kickerOf(t, p, m, e);
  const long = [...e.title].length > 16 ? "long" : undefined;
  /* 主办与讲者：主办名单上的每一位（同首页抽屉），再是议程上指了身份或写了名字的人（去重） */
  const hosts = e.hosts.length ? e.hosts : [e.host];
  const seen = new Set<string>(hosts);
  const speakers: { by?: string; who: string; title: string }[] = [];
  for (const x of e.agenda) {
    const key = x.by || (x.who ? `n:${x.who}` : "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    speakers.push({ ...(x.by ? { by: x.by } : {}), who: x.who, title: x.title });
  }
  // Each place in a wrapper with its own key: a list of children needs keys (React warned on every page).
  const placesOf = (names: readonly ("events.live" | "events.materials")[]): (ReactNode | null)[] =>
    names.map((place) => {
      if (place === "events.live" && !e.live) return null;
      const shown = k.renderSlot(place, owner);
      return shown ? <Fragment key={place}>{shown}</Fragment> : null;
    });
  /* 活动中：把「素材」提上来紧跟现场入口，方便当场看讲义、传照片；
     活动后：把现场回看与素材整组提到介绍上面，打开先看沉淀下来的内容 */
  const topAfter = m === "after" ? placesOf(["events.live", "events.materials"]) : m === "day" ? placesOf(["events.materials"]) : [];
  const bottomAfter = m === "after" ? [] : m === "day" ? placesOf(["events.live"]) : placesOf(["events.live", "events.materials"]);
  return (
    <div className="ev-pub">
      <div className="ev-cover">
        <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      </div>
      {kicker ? <p className={`ev-kicker ${p}`}>{kicker}</p> : null}
      <h1 className="ev-title" data-len={long}>
        {e.title || t("未命名")}
      </h1>
      <WhenWhere k={k} e={e} />
      {nh ? <Unheld t={t} /> : null}
      {/* 收进来的一场和本城自己建的一样在城里报名、拿门票、当天进现场（#456）；能审的人代管，多一行去管理和签到 */}
      <Join {...props} />
      {props.role === "steward" ? <Steward k={k} e={e} m={m} /> : null}
      <Doors {...props} />
      {topAfter.some(Boolean) ? <div className="ev-after">{topAfter}</div> : null}
      {e.about ? (
        <>
          <h4 className="ev-sec">{t("关于")}</h4>
          <div className="ev-about">{e.about}</div>
        </>
      ) : null}
      {e.agenda.length ? <Agenda k={k} e={e} host={false} run={run} /> : null}
      <h4 className="ev-sec">{speakers.length ? t("发起人与讲者") : t("发起人")}</h4>
      <div className="ev-people">
        {e.src
          ? facesOf(e).map((f) => (
              <div key={faceKey(f)} className="ev-who">
                <FaceIcon f={f} size={28} ph />
                {"who" in f || !f.url ? (
                  <span>{faceName(k, f)}</span>
                ) : (
                  <a className="link" href={f.url} target="_blank" rel="noopener">
                    {f.name}
                  </a>
                )}
              </div>
            ))
          : hosts.map((h) => {
              if (isAccountHost(h) && !isStandIn(h)) {
                const handle = handleOf(k, h);
                const addr = handle ? `/@${handle}` : `/@${h}`;
                return (
                  <a key={h} className="ev-who ev-who-link" href={addr}>
                    <Mark who={h} size={28} />
                    <span>{k.nameOf(h)}</span>
                    <span className="ev-handle">@{handle ?? shortName(h)}</span>
                  </a>
                );
              }
              return (
                <div key={h} className="ev-who">
                  <Mark who={h} size={28} />
                  <span>{k.nameOf(h)}</span>
                </div>
              );
            })}
        {speakers.map((x) => (
          <div key={x.by || x.who} className="ev-who">
            {x.by ? <Mark who={x.by} size={28} /> : <span className="ev-who-ph" aria-hidden="true" />}
            <span>{x.by ? k.nameOf(x.by, x.who) : x.who}</span>
            <span className="m">{x.title}</span>
          </div>
        ))}
      </div>
      {bottomAfter.some(Boolean) ? <div className="ev-after">{bottomAfter}</div> : null}
      <div className="ev-foot">
        {city ? (
          <a className="ev-foot-c" href={`/passport/${city.id}`}>
            <Raw>
              <Sigil value={city.id} size={18} />
            </Raw>
            <span>{city.name}</span>
          </a>
        ) : null}
        <span className="m">{SCOPES(t)[e.scope]}</span>
        {e.src ? (
          <span className="m">
            {e.src.url ? (
              <a className="link" href={e.src.url} target="_blank" rel="noopener">
                {e.src.from} · {e.src.group}
              </a>
            ) : (
              `${e.src.from} · ${e.src.group}`
            )}
          </span>
        ) : null}
        {k.renderSlot("events.out", owner)}
        {city ? k.renderSlot("events.curate", owner) : null}
      </div>
    </div>
  );
}

/* 什么时候在公开页上看得到「进入现场」：仅当主办在活动设置里开启了现场功能，且在活动当天，主办、主持和来的人是同一格；
   只有报名没通过的人不摆；默认关闭现场功能，未开启时不显示 */
function liveDoor(e: Ev, m: string, status: string, mod: boolean): boolean {
  return !!e.live && m === "day" && (mod || status !== "rejected");
}

/* 报名那一块底下，现场入口：当天照 liveDoor 摆一格「进入现场」；录制入口只放在管理后台，公开页不显示 */
function Doors({ k, e, m, role }: PageProps): ReactNode {
  const { t } = k;
  const status = e.people.get(k.me)?.status || "";
  const mod = role === "host" || role === "steward" || role === "mod";
  if (!liveDoor(e, m, status, mod) || unheld(e, k.closed)) return null;
  return (
    <div className="ev-tiles">
      <Tile kind="stage" icon={DOOR} name={t("进入现场")} href={`/live/${e.id}`} />
    </div>
  );
}

function Why({ t, e }: { readonly t: T; readonly e: Ev }): ReactNode {
  const r = reviewOf(e);
  return e.why && (r === "no" || r === "off") ? (
    <p className="ev-no-said">
      <span className="m">{r === "off" ? t("关闭原因") : t("驳回原因")}</span>
      <span dir="auto">{e.why}</span>
    </p>
  ) : null;
}

/* 报名那一块的头：报了几个人。计划人数只作参考：写出来让人自己判断，不写已满、剩几个 */
function headOf(t: T, e: Ev): string {
  const n = e.going.size;
  return e.plan != null
    ? t("已报名 {n} · 计划 {m} 人", { n, m: e.plan })
    : n
      ? t("已报名 {n} 人", { n })
      : t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" });
}

/* 报名那一块：会前、当天都是报名（签到由主办做，#372）；之后盖了章的出示。主办看到「你是主办」、审核到哪了和去管理页。
   首页右边的抽屉（drawer.tsx）给来的人摆的也是这一块 */
export function Join({ k, e, m, run, role }: PageProps): ReactNode {
  const { t } = k;
  /* pol: an event the city keeps from V0.2 is signed up for like any other (zumind 0165); only its host's tools wait */
  if (m === "cancelled") return null; // 标题上头已经写着「已取消」，不再摆一块说同一件事
  if (k.closed !== undefined && (role === "host" || m !== "after" || unheld(e, k.closed))) return <Closed k={k} e={e} m={m} role={role} />;
  if (role === "host") {
    return (
      /* 已结束的同上，标题上头写着，那一格不再写 */
      <Box head={t("你是发起人")} right={m === "after" ? null : <StatusBadge t={t} e={e} m={m} />}>
        <Why t={t} e={e} />
        <a className="btn primary wide" href={`/events/${e.id}/manage`}>
          {t("管理", { $ctx: "链接：去这一场的管理页" })}
        </a>
      </Box>
    );
  }
  if (m === "after")
    return stamped(e, k.me) ? (
      <Box head={t("到场")}>
        <div className="ev-line">
          <Medal k={k} e={e} />
          <span className="ev-tag ok">{t("已盖章")}</span>
        </div>
        <button type="button" className="btn primary wide" onClick={run(() => k.a.badge(e))}>
          {t("出示此章")}
        </button>
      </Box>
    ) : null;
  /* 我走到哪一步，折叠算好的：checked、going、pending、rejected，没关系的不在名单里 */
  const mine = e.people.get(k.me);
  const status = mine?.status || "";
  const head = headOf(t, e);
  const leave = (
    <button type="button" className="link" onClick={run(() => k.a.leave(e))}>
      {t("取消报名")}
    </button>
  );
  const join = (name: string): ReactNode => (
    <button type="button" className="btn primary wide" onClick={run(() => k.a.join(e))}>
      {name}
    </button>
  );
  let body: ReactNode;
  if (status === "going" || status === "checked")
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag ok">{status === "checked" ? t("已签到", { $ctx: "小标记：主办给我签了到" }) : t("已报名")}</span>
          <span className="grow" />
          {e.going.has(k.me) ? leave : null}
        </div>
        {e.checkin === "host" ? (
          <a className="btn primary wide" href={`/events/${e.id}/ticket`}>
            {t("门票", { $ctx: "链接：去看自己这一场的门票（二维码）" })}
          </a>
        ) : e.checkin === "self" && status !== "checked" ? (
          <button type="button" className="btn primary wide" onClick={() => k.open({ kind: "scan" })}>
            {t("扫码签到", { $ctx: "按钮：来宾扫现场二维码自助签到" })}
          </button>
        ) : null}
        <button type="button" className="btn wide ev-ic" onClick={() => saveIcs(k, e)}>
          <Raw>{CAL}</Raw>
          {t("添加到日历")}
        </button>
      </>
    );
  else if (status === "pending")
    body = (
      <div className="ev-line">
        <span className="ev-tag wait">{t("等待审批", { $ctx: "小标记：我申请了报名，主办还没通过" })}</span>
        <span className="grow" />
        {leave}
      </div>
    );
  else if (status === "rejected")
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag bad">{t("未通过", { $ctx: "小标记：主办没有通过我的报名" })}</span>
        </div>
        {mine?.why ? (
          <p className="ev-no-said">
            <span className="m">{t("发起人说明")}</span>
            <span dir="auto">{mine.why}</span>
          </p>
        ) : null}
        {join(t("再次报名", { $ctx: "按钮：报名没通过，再报一次（回到待审批）" }))}
      </>
    );
  else body = join(e.approve ? t("申请报名", { $ctx: "按钮：报名需要主办审批的一场" }) : t("报名", { $ctx: "按钮：报名这一场" }));
  return <Box head={head}>{body}</Box>;
}

/* pol: the sign-up box in a closed city (zumind 0184): what stood there is gone, and a line says why. Hosts see their
   event's state with no way to 管理; the others see the count, that they signed up when they did, and no 报名 or 取消报名.
   A past event its city held looks as it was (the stamp shown, which writes nothing); one not held keeps this box */
function Closed({ k, e, m, role }: Pick<PageProps, "k" | "e" | "m" | "role">): ReactNode {
  const { t } = k;
  if (role === "host")
    return (
      <Box head={t("你是发起人")} right={m === "after" ? null : <StatusBadge t={t} e={e} m={m} />}>
        <Why t={t} e={e} />
        <p className="ev-shut">
          <span>{t("这座城已关闭，不能再管理这场活动。")}</span>
        </p>
      </Box>
    );
  const status = e.people.get(k.me)?.status || "";
  return (
    <Box head={headOf(t, e)}>
      <p className="ev-shut">
        {status && status !== "rejected" ? <b>{t("你报名了这场活动。")}</b> : null}
        <span>{t("这座城已关闭，不能再报名或取消。")}</span>
      </p>
    </Box>
  );
}

/* 加到日历：一个 .ics 文件，带着这一场的链接；页面不能下载时（嵌在别处）摆出来复制 */
function saveIcs(k: PageProps["k"], e: Ev): void {
  const name = `${(e.title || k.t("本场活动"))
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60)}.ics`;
  const dump = k.a.save(name, ics(e, k.a.publicUrl(`/events/${e.id}`), k.now), "text/calendar");
  if (dump) k.open({ kind: "dump", dump });
}

/* 收进来的一场归城管，能审的人代管（lib/ev.ts 的 partOf 是 steward，#456）：他照来的人报名、拿门票，这一行带他去管理页和签到页 */
export function Steward({ k, e, m }: Pick<PageProps, "k" | "e" | "m">): ReactNode {
  const { t } = k;
  return (
    <p className="ev-steward">
      <span className="m">{t("本场由本城代管")}</span>
      {k.closed !== undefined ? null : (
        <a className="link" href={`/events/${e.id}/manage`}>
          {t("管理", { $ctx: "链接：去这一场的管理页" })}
        </a>
      )}
      {m === "cancelled" || k.closed !== undefined ? null : e.checkin === "host" ? (
        <a className="link" href={`/events/${e.id}/checkin`}>
          {t("签到", { $ctx: "链接：去这一场的签到页（主办扫门票）" })}
        </a>
      ) : e.checkin === "self" ? (
        <button type="button" className="link" onClick={() => k.open({ kind: "checkin-qr", e })}>
          {t("现场签到码")}
        </button>
      ) : null}
    </p>
  );
}
