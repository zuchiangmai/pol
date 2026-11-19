/* 活动公开页（/events/<一场>，spec #350 的 A3）：所有人看的。封面、标题、时间地点、报名那一块、关于、议程、主办与讲者、留下的（素材、回声）、
   底下一行城、出现在哪里、同时发布于。主办在报名那一块看到「你是主办」、审核到哪了（同管理页顶上的状态，已结束的只写在标题上头）和去管理页的入口；新建、复制活动发布后落在这一页。
   报名那一块底下是现场的去处（Doors）：当天所有人一格「进入现场」（/live/<一场>，主办也是这一格，#460 起没有主持台），能录的人「录制」；
   结束以后「留下的」最上面是现场回看（events.live，现场应用画）。签到仍由主办做（#372），进现场不替人签到。
   报名没通过的人看到「未通过」和主办写的原因（people 的 why），可以再次报名。
   从外面收进来的一场（src）和本城自己建的一样在城里报名、拿门票、签到（负责人 2026-11-13，#456：报名不留在 Social Layer）；
   主办一栏写那边的主办，页面底下一行留着去那边这一场的链接；能审的人代管，报名那一块底下多一行去管理和签到（Steward） */
import { Fragment, type ReactNode } from "react";
import { domain } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { cityMark, sigil } from "../../v02/lib/ui.js";
import { phase, SCOPES, stamped } from "./lib/ev.js";
import { mayRecord } from "./lib/tape.js";
import { StatusBadge } from "./manage/ui.tsx";
import { Agenda, Box, CAL, DOOR, FaceIcon, faceKey, faceName, facesOf, kickerOf, Medal, Old, Poster, REC, reviewOf, Tile, WhenWhere } from "./parts.tsx";
import type { PageProps, Person } from "./types.ts";

const t = domain("events");

export function PublicPage(props: PageProps) {
  const { os, api, e, m, now, run, renderSlot, owner } = props;
  const p = phase(e, now),
    city = api.cityOf(e);
  const kicker = kickerOf(p, m, e);
  const long = [...e.title].length > 16 ? "long" : undefined;
  /* 主办与讲者：主办名单上的每一位（lib/ev.js 的 hostLists，同首页抽屉），再是议程上指了身份或写了名字的人（去重） */
  const hosts: string[] = e.hosts?.length ? e.hosts : [e.host];
  const seen = new Set<string>(hosts);
  const speakers: { by?: string; who: string; title: string }[] = [];
  for (const x of e.agenda) {
    const k = x.by || (x.who ? "n:" + x.who : "");
    if (!k || seen.has(k)) continue;
    seen.add(k);
    speakers.push({ by: x.by, who: x.who, title: x.title });
  }
  // Each place in a wrapper with its own key: a list of children needs keys (React warned on every page).
  const after = renderSlot
    ? (["events.live", "events.materials", "events.echo"] as const).map((place) => {
        const shown = renderSlot(place, owner);
        return shown ? <Fragment key={place}>{shown}</Fragment> : null;
      })
    : [];
  return (
    <div className="ev-pub">
      <div className="ev-cover">
        <Poster e={e} kind="big" os={os} cover={api.coverOf(e)} />
      </div>
      {kicker ? <p className={"ev-kicker " + p}>{kicker}</p> : null}
      <h1 className="ev-title" data-len={long}>
        {e.title || t("未命名")}
      </h1>
      <WhenWhere os={os} e={e} />
      {/* 收进来的一场和本城自己建的一样在城里报名、拿门票、当天进现场（#456）；能审的人代管，多一行去管理和签到 */}
      <Join {...props} />
      {props.role === "steward" ? <Steward e={e} m={m} /> : null}
      <Doors {...props} />
      {e.about ? (
        <>
          <h4 className="ev-sec">{t("关于")}</h4>
          <div className="ev-about">{e.about}</div>
        </>
      ) : null}
      {e.agenda.length ? <Agenda os={os} api={api} e={e} host={false} run={run} /> : null}
      <h4 className="ev-sec">{t("主办与讲者")}</h4>
      <div className="ev-people">
        {e.src
          ? /* 收进来的一场：那边的主办，对上了本城居民的是城里的身份；没对上的写那边的名字和头像，点了去他在那边的个人页（#456） */
            facesOf(api, e).map((f) => (
              <div key={faceKey(f)} className="ev-who">
                <FaceIcon f={f} size={28} ph />
                {"who" in f || !f.url ? (
                  <span>{faceName(os, f)}</span>
                ) : (
                  <a className="link" href={f.url} target="_blank" rel="noopener">
                    {f.name}
                  </a>
                )}
                <span className="ev-tag">{t("主办", { $ctx: "小标记：我在这一场的角色" })}</span>
              </div>
            ))
          : hosts.map((h) => (
              <div key={h} className="ev-who">
                <Raw html={sigil(h, 28)} />
                <span>{os.name(h)}</span>
                <span className="ev-tag">{t("主办", { $ctx: "小标记：我在这一场的角色" })}</span>
              </div>
            ))}
        {speakers.map((x) => (
          <div key={x.by || x.who} className="ev-who">
            {x.by ? <Raw html={sigil(os.who(x.by), 28)} /> : <span className="ev-who-ph" aria-hidden="true" />}
            <span>{x.by ? os.name(x.by, x.who) : x.who}</span>
            <span className="ev-tag">{t("讲者")}</span>
            <span className="m">{x.title}</span>
          </div>
        ))}
      </div>
      {after.some(Boolean) ? <div className="ev-after">{after}</div> : null}
      <div className="ev-foot">
        {city ? (
          <a className="ev-foot-c" href={"/passport/" + city.id}>
            <Raw html={cityMark(city, 18)} />
            <span>{city.name}</span>
          </a>
        ) : null}
        <span className="m">{SCOPES()[e.scope as keyof ReturnType<typeof SCOPES>]}</span>
        {e.src ? (
          <span className="m">
            {e.src.url ? (
              <a className="link" href={e.src.url} target="_blank" rel="noopener">
                {e.src.from} · {e.src.group}
              </a>
            ) : (
              e.src.from + " · " + e.src.group
            )}
          </span>
        ) : null}
        {renderSlot ? renderSlot("events.out", owner) : null}
        {renderSlot && city ? renderSlot("events.curate", owner) : null}
      </div>
    </div>
  );
}

/* 什么时候在公开页上看得到「进入现场」。m 是此刻（lib/ev.js 的 moment：before、day、after、cancelled，day 是开始前 2 小时到结束），
   status 是我在名单上走到哪一步（checked、going、pending、rejected，不在名单上是空的），mod 是主办或主办挑的主持。
   现场本身谁都进得去（不看名单），这里只管活动页上摆不摆这一格：当天谁都摆（临时到场的人也从这里进），主办、主持和来的人是同一格；
   只有报名没通过的人不摆（主办说了不让来，活动页不再请他进去）；会前没有东西可看，结束以后由现场回看那一格接着 */
function liveDoor(m: string, status: string, mod: boolean): boolean {
  return m === "day" && (mod || status !== "rejected");
}

/* 报名那一块底下，现场的去处：当天照 liveDoor 一格进入现场；记录员和住在这一场所属那座城里的人（#440，lib/tape.js 的 mayRecord）
   什么时候都能去录制（会前试录也行，见 tape 的 recordable）。一格都没有就不画 */
function Doors({ api, e, m, role }: PageProps) {
  const status = (e.people.get(api.me) as Person | undefined)?.status || "";
  const mod = role === "host" || role === "steward" || role === "mod";
  const tiles = [
    liveDoor(m, status, mod) ? <Tile key="live" kind="stage" icon={DOOR} name={t("进入现场")} href={"/live/" + e.id} /> : null,
    (role === "crew" || (role !== "host" && mayRecord(e, api.cityOf(e), api.me))) && m !== "cancelled" ? (
      <Tile key="rec" kind="rec" icon={REC} name={t("录制")} href={"/tape/" + e.id} />
    ) : null,
  ].filter(Boolean);
  return tiles.length ? <div className="ev-tiles">{tiles}</div> : null;
}

/* 报名那一块：会前、当天都是报名（签到由主办做，#372）；之后盖了章的出示。主办看到「你是主办」、审核到哪了和去管理页。
   #370 照 spec 换成随我的状态换样子的报名卡。首页右边的抽屉（drawer.tsx）给来的人摆的也是这一块 */
export function Join({ api, e, m, now, run, role }: PageProps) {
  /* pol: an event the city keeps from V0.2 (e.archived) is read-only until its host upgrades: V0.2's count, one line why,
     and the way to where it came from when it was taken in from elsewhere */
  if (e.archived)
    return (
      <Box head={e.going.size ? t("已报名 {n} 人", { n: e.going.size }) : t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" })} right={<Old />}>
        <p className="m">
          {t("这场活动来自旧版，主办还没有升级，暂时不能在这里报名或管理。")}
          {e.src?.url ? (
            <>
              {" "}
              <a className="link" href={e.src.url} target="_blank" rel="noopener">
                {t("去来源页面", { $ctx: "链接：去这一场原来所在的平台" })}
              </a>
            </>
          ) : null}
        </p>
      </Box>
    );
  if (m === "cancelled") return null; // 标题上头已经写着「已取消」，不再摆一块说同一件事
  if (role === "host") {
    /* pol: a rejected or withdrawn event says the reviewer's reason to its hosts here too, not only in the list and 管理 */
    const r = reviewOf(e);
    return (
      /* 已结束的同上，标题上头写着，那一格不再写 */
      <Box head={t("你是主办")} right={m === "after" ? null : <StatusBadge e={e} m={m} />}>
        {e.why && (r === "no" || r === "off") ? (
          <p className="ev-no-said">
            <span className="m">{r === "off" ? t("撤回原因") : t("驳回原因")}</span>
            <span dir="auto">{e.why}</span>
          </p>
        ) : null}
        <a className="btn primary wide" href={"/events/" + e.id + "/manage"}>
          {t("管理", { $ctx: "链接：去这一场的管理页" })}
        </a>
      </Box>
    );
  }
  if (m === "after")
    return stamped(e, api.me) ? (
      <Box head={t("到场")}>
        <div className="ev-line">
          <Medal api={api} e={e} />
          <span className="ev-tag ok">{t("已盖章")}</span>
        </div>
        <button type="button" className="btn primary wide" onClick={run(() => api.stampCode(e))}>
          {t("出示此章")}
        </button>
      </Box>
    ) : null;
  /* 我走到哪一步，折叠（lib/ev.js 的 people）算好的：checked、going、pending、rejected，没关系的不在名单里 */
  const mine = e.people.get(api.me) as Person | undefined,
    status = mine?.status || "";
  const n = e.going.size;
  /* 计划人数只作参考：写出来让人自己判断，不写已满、剩几个 */
  const head =
    e.plan != null
      ? t("已报名 {n} · 计划 {m} 人", { n, m: e.plan })
      : n
        ? t("已报名 {n} 人", { n })
        : t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" });
  const leave = (
    <button type="button" className="link" onClick={run(() => api.leave(e))}>
      {t("取消报名")}
    </button>
  );
  /* 活动开始了：报名按钮换成灰着的「已截止」（开始以后自己签的报名不算，lib/ev.js 的 roster）；临时来的由主办直接加、加入并签到。
     pol: no grey line under the button (V0.2's 「发送至本场活动」 told where the signed record went, which says nothing to the person) */
  const shut = now >= e.start;
  const join = (name: string) =>
    shut ? (
      <button type="button" className="btn primary wide" disabled>
        {t("已截止", { $ctx: "按钮：活动开始了，不能再报名" })}
      </button>
    ) : (
      <button type="button" className="btn primary wide" onClick={run(() => api.join(e))}>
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
          {e.going.has(api.me) ? leave : null}
        </div>
        <a className="btn primary wide" href={"/events/" + e.id + "/ticket"}>
          {t("门票", { $ctx: "链接：去看自己这一场的门票（二维码）" })}
        </a>
        <button type="button" className="btn wide ev-ic" onClick={() => api.ics(e)}>
          <Raw html={CAL} />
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
            <span className="m">{t("主办说明", { $ctx: "报名没通过时，主办写给我的原因" })}</span>
            <span dir="auto">{mine.why}</span>
          </p>
        ) : null}
        {join(t("再次报名", { $ctx: "按钮：报名没通过，再报一次（回到待审批）" }))}
      </>
    );
  else body = join(e.approve ? t("申请报名", { $ctx: "按钮：报名需要主办审批的一场" }) : t("报名", { $ctx: "按钮：报名这一场" }));
  return <Box head={head}>{body}</Box>;
}

/* 收进来的一场归城管，能审的人代管（lib/ev.js 的 partOf 是 steward，#456）：他照来的人报名、拿门票，这一行带他去管理页和签到页 */
export function Steward({ e, m }: Pick<PageProps, "e" | "m">) {
  return (
    <p className="ev-steward">
      <span className="m">{t("本场由本城代管")}</span>
      <a className="link" href={"/events/" + e.id + "/manage"}>
        {t("管理", { $ctx: "链接：去这一场的管理页" })}
      </a>
      {m === "cancelled" ? null : (
        <a className="link" href={"/events/" + e.id + "/checkin"}>
          {t("签到", { $ctx: "链接：去这一场的签到页（主办扫门票）" })}
        </a>
      )}
    </p>
  );
}
