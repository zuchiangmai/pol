import { isStandIn } from "@pol/app-kit";
import { shortName } from "@pol/ui";
import { Sigil } from "@pol/ui-kit/figures";
import { Link2 } from "lucide-react";
import { Fragment, type ReactNode } from "react";
import type { Ev } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { CAL, DOOR, Raw } from "./icons.tsx";
import { cityOf, coverOf, evSlug, handleOf, isAccountHost, type T } from "./kit.ts";
import { ics, phase, SCOPES, unheld } from "./lib/ev.ts";
import { StatusBadge } from "./manage/ui.tsx";
import { Agenda, Box, FaceIcon, faceKey, faceName, facesOf, kickerOf, Mark, Poster, reviewOf, Tile, Unheld, WhenWhere } from "./parts.tsx";

export function PublicPage(props: PageProps): ReactNode {
  const { k, e, m, now, run, owner } = props;
  const { t } = k;
  const p = phase(e, now);
  const city = cityOf(k, e);
  const nh = unheld(e, k.closed);
  const kicker = nh ? "" : kickerOf(t, p, m, e);
  const long = [...e.title].length > 16 ? "long" : undefined;
  const hosts = e.hosts.length ? e.hosts : [e.host];
  const seen = new Set<string>(hosts);
  const speakers: { by?: string; who: string; title: string }[] = [];
  for (const x of e.agenda) {
    const key = x.by || (x.who ? `n:${x.who}` : "");
    if (!key || seen.has(key)) continue;
    seen.add(key);
    speakers.push({ ...(x.by ? { by: x.by } : {}), who: x.who, title: x.title });
  }
  const placesOf = (names: readonly ("events.live" | "events.materials" | "events.poap")[]): (ReactNode | null)[] =>
    names.map((place) => {
      if (place === "events.live" && !e.live) return null;
      const shown = k.renderSlot(place, owner);
      return shown ? <Fragment key={place}>{shown}</Fragment> : null;
    });
  const topAfter =
    m === "after"
      ? placesOf(["events.live", "events.poap", "events.materials"])
      : m === "day"
        ? placesOf(["events.poap", "events.materials"])
        : [];
  const bottomAfter =
    m === "after" ? [] : m === "day" ? placesOf(["events.live"]) : placesOf(["events.live", "events.poap", "events.materials"]);
  const showPastFeedbackBar = props.role === "host" && m === "after" && !e.archived && k.closed === undefined;
  const copyFeedbackLink = run(async () => {
    const url = k.a.publicUrl(`/events/${evSlug(k, e)}/feedback`);
    if (await k.a.copyText(url)) k.toast(t("已复制"));
    else k.toast(t("复制失败"), true);
  });
  return (
    <div className="ev-pub">
      {showPastFeedbackBar ? (
        <div className="ev-past-feedback-bar">
          <span className="ev-past-feedback-txt">{t("活动已结束")}</span>
          <button type="button" className="ev-past-feedback-btn" onClick={copyFeedbackLink}>
            <Link2 aria-hidden />
            <span>{t("复制反馈链接")}</span>
          </button>
        </div>
      ) : null}
      <div className="ev-cover">
        <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      </div>
      {kicker ? <p className={`ev-kicker ${p}`}>{kicker}</p> : null}
      <h2 className="ev-title" data-len={long}>
        {e.title || t("未命名")}
      </h2>
      <WhenWhere k={k} e={e} />
      {nh ? <Unheld t={t} /> : null}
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
                const fallback = (
                  <a className="ev-who ev-who-link" href={addr}>
                    <Mark who={h} size={28} />
                    <span>{k.nameOf(h)}</span>
                    <span className="ev-handle">@{handle ?? shortName(h)}</span>
                  </a>
                );
                return <Fragment key={h}>{k.renderSlot("events.person", { did: h, variant: "host" }, { fallback }) ?? fallback}</Fragment>;
              }
              return (
                <div key={h} className="ev-who">
                  <Mark who={h} size={28} />
                  <span>{k.nameOf(h)}</span>
                </div>
              );
            })}
        {speakers.map((x) => {
          const fallback = (
            <div className="ev-who">
              {x.by ? <Mark who={x.by} size={28} /> : <span className="ev-who-ph" aria-hidden="true" />}
              <span>{x.by ? k.nameOf(x.by, x.who) : x.who}</span>
              <span className="m">{x.title}</span>
            </div>
          );
          if (x.by && isAccountHost(x.by) && !isStandIn(x.by)) {
            return (
              <Fragment key={x.by}>
                {k.renderSlot(
                  "events.person",
                  { did: x.by, variant: "speaker", ...(x.title ? { subtitle: x.title } : {}) },
                  { fallback },
                ) ?? fallback}
              </Fragment>
            );
          }
          return <Fragment key={x.by || x.who}>{fallback}</Fragment>;
        })}
      </div>
      {bottomAfter.some(Boolean) ? <div className="ev-after">{bottomAfter}</div> : null}
      <div className="ev-foot">
        {city ? (
          <a className="ev-foot-c" href="/passport">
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

function liveDoor(e: Ev, m: string, status: string, mod: boolean): boolean {
  return !!e.live && m === "day" && (mod || status !== "rejected");
}

function Doors({ k, e, m, role }: PageProps): ReactNode {
  const { t } = k;
  const status = e.people.get(k.me)?.status || "";
  const mod = role === "host" || role === "steward" || role === "mod";
  if (!liveDoor(e, m, status, mod) || unheld(e, k.closed)) return null;
  return (
    <div className="ev-tiles">
      <Tile kind="stage" icon={DOOR} name={t("进入现场")} href={`/live/${evSlug(k, e)}`} />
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

function headOf(t: T, e: Ev): string {
  const n = e.going.size;
  return e.plan != null
    ? t("已报名 {n} · 计划 {m} 人", { n, m: e.plan })
    : n
      ? t("已报名 {n} 人", { n })
      : t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" });
}

export function Join({ k, e, m, run, role }: PageProps): ReactNode {
  const { t } = k;
  if (m === "cancelled") return null;
  if (k.closed !== undefined && (role === "host" || m !== "after" || unheld(e, k.closed))) return <Closed k={k} e={e} m={m} role={role} />;
  const slug = evSlug(k, e);
  if (role === "host") {
    return (
      <Box head={t("你是发起人")} right={m === "after" ? null : <StatusBadge t={t} e={e} m={m} />}>
        <Why t={t} e={e} />
        <a className="btn primary wide" href={`/events/${slug}/manage`}>
          {t("管理", { $ctx: "链接：去这一场的管理页" })}
        </a>
      </Box>
    );
  }
  if (m === "after")
    return e.here.has(k.me) ? (
      <Box head={t("到场")}>
        <div className="ev-line">
          <span className="ev-tag ok">{t("已签到", { $ctx: "小标记：主办给我签了到" })}</span>
        </div>
      </Box>
    ) : null;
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
          <a className="btn primary wide" href={`/events/${slug}/ticket`}>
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

function saveIcs(k: PageProps["k"], e: Ev): void {
  const name = `${(e.title || k.t("本场活动"))
    .replace(/[\\/:*?"<>|]+/g, " ")
    .trim()
    .slice(0, 60)}.ics`;
  const dump = k.a.save(name, ics(e, k.a.publicUrl(`/events/${evSlug(k, e)}`), k.now), "text/calendar");
  if (dump) k.open({ kind: "dump", dump });
}

export function Steward({ k, e, m }: Pick<PageProps, "k" | "e" | "m">): ReactNode {
  const { t } = k;
  const slug = evSlug(k, e);
  return (
    <p className="ev-steward">
      <span className="m">{t("本场由本城代管")}</span>
      {k.closed !== undefined ? null : (
        <a className="link" href={`/events/${slug}/manage`}>
          {t("管理", { $ctx: "链接：去这一场的管理页" })}
        </a>
      )}
      {m === "cancelled" || k.closed !== undefined ? null : e.checkin === "host" ? (
        <a className="link" href={`/events/${slug}/checkin`}>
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
