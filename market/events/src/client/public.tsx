import { isStandIn } from "@pol/app-kit";
import { type InternalRoute, withFrom } from "@pol/contract/routes";
import { shortName } from "@pol/ui";
import { Sigil } from "@pol/ui-kit/figures";
import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, type RefObject, useMemo, useRef } from "react";
import { type Ev, type PublicEventView, publicEventOf, slotOwnerOf } from "../model.ts";
import type { PageProps } from "./event.tsx";
import { CAL, DOOR, Raw } from "./icons.tsx";
import { cityOf, coverOf, handleOf, isAccountHost, type Kit, type T } from "./kit.ts";
import { ics, phase, SCOPES, unheld } from "./lib/ev.ts";
import { StatusBadge } from "./manage/ui.tsx";
import { Agenda, Box, FaceIcon, faceKey, faceName, facesOf, kickerOf, Mark, Poster, reviewOf, Unheld, WhenWhere } from "./parts.tsx";

type Flow = "events.live" | "events.recap" | "events.materials";

export function PublicPage(props: PageProps): ReactNode {
  const { k, e, m, now, run, owner } = props;
  const { t } = k;
  const view = publicEventOf({ world: k.world, me: k.me, city: k.city }, { city: e.polis, event: e.id }, now);
  const role = view?.role ?? "visitor";
  const at = view?.phase ?? "before";
  const slotOwner = useMemo(() => slotOwnerOf(e, "public", role, at, `/events/${e.id}`), [e, role, at]);
  const wall = useRef<HTMLDivElement>(null);
  if (!view) return null;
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
  const flow = (names: readonly Flow[]): ReactNode => {
    const shown = names.filter((name) =>
      name === "events.live"
        ? view.capabilities.includes("live")
        : name === "events.materials"
          ? view.capabilities.includes("archive")
          : true,
    );
    if (!shown.length) return null;
    return (
      <div className="ev-after">
        {shown.map((name) =>
          name === "events.materials" ? (
            <div key={name} id="ev-materials" className="ev-materials" ref={wall}>
              {k.renderSlot(name, owner)}
            </div>
          ) : name === "events.recap" ? (
            <div key={name} className="ev-recap">
              {k.renderSlot(name, slotOwner)}
            </div>
          ) : (
            <div key={name} className="ev-live-slot">
              {k.renderSlot(name, owner)}
            </div>
          ),
        )}
      </div>
    );
  };
  const top =
    view.phase === "after"
      ? flow(["events.live", "events.recap", "events.materials"])
      : view.phase === "day"
        ? flow(["events.materials"])
        : null;
  const bottom = view.phase === "before" ? flow(["events.live", "events.materials"]) : view.phase === "day" ? flow(["events.live"]) : null;
  const strip = (): ReactNode => k.renderSlot("events.strip", slotOwner);
  const hosting = view.role === "host" || view.role === "steward";
  return (
    <div className="ev-pub">
      <RoleBanner
        view={view}
        own={view.access.canEdit || view.role === "crew" ? <BannerMe k={k} e={e} m={m} view={view} wall={wall} /> : undefined}
        slot={() => k.renderSlot("events.banner", slotOwner)}
      />
      <div className="ev-cover">
        <Poster k={k} e={e} kind="big" cover={coverOf(e)} />
      </div>
      {kicker ? <p className={`ev-kicker ${p}`}>{kicker}</p> : null}
      <h1 className="ev-title" data-len={long}>
        {e.title || t("未命名")}
      </h1>
      <WhenWhere k={k} e={e} />
      {nh ? <Unheld t={t} /> : null}
      <ActionCard
        t={t}
        view={view}
        signedIn={k.me !== ""}
        closed={k.closed !== undefined}
        acts={{
          join: run(() => k.a.join(e)),
          leave: run(() => k.a.leave(e)),
          calendar: () => saveIcs(k, e),
          scan: () => k.open({ kind: "scan" }),
        }}
        strip={strip}
        badge={() => k.renderSlot("events.poap", owner)}
      />
      {hosting && (view.phase === "day" || view.phase === "after") && k.closed === undefined ? (
        <Strip t={t} view={view} slot={strip} />
      ) : null}
      {top}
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
      {bottom}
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

interface CardActs {
  readonly join: () => void;
  readonly leave: () => void;
  readonly calendar: () => void;
  readonly scan: () => void;
}

interface ActionCardProps {
  readonly t: T;
  readonly view: PublicEventView;
  readonly signedIn: boolean;
  readonly closed: boolean;
  readonly acts: CardActs;
  readonly strip: () => ReactNode;
  readonly badge: () => ReactNode;
}

function countOf(t: T, view: PublicEventView): string {
  const n = view.event.going;
  return view.event.plan != null
    ? t("已报名 {n} · 计划 {m} 人", { n, m: view.event.plan })
    : n
      ? t("已报名 {n} 人", { n })
      : t("报名", { $ctx: "标题：报名这一块，还没人报名的时候" });
}

function Card({ at, head, children }: { readonly at: string; readonly head: ReactNode; readonly children: ReactNode }): ReactNode {
  return (
    <section className="ev-box ev-act" data-phase={at}>
      <h4>
        <span>{head}</span>
      </h4>
      <div className="in">{children}</div>
    </section>
  );
}

function Strip({ t, view, slot }: { readonly t: T; readonly view: PublicEventView; readonly slot: () => ReactNode }): ReactNode {
  const live = view.phase === "day" && view.capabilities.includes("live") && view.mySignup !== "rejected";
  return (
    <div className="ev-strip">
      {live ? (
        <a className="ev-pill" href={`/live/${view.event.key.event}`}>
          <Raw>{DOOR}</Raw>
          <span>{t("进入现场")}</span>
        </a>
      ) : null}
      {slot()}
    </div>
  );
}

export function ActionCard({ t, view, signedIn, closed, acts, strip, badge }: ActionCardProps): ReactNode {
  const { role, phase: at, event } = view;
  if (role === "host" || role === "steward") return null;
  const from: InternalRoute = `/events/${event.key.event}`;
  const checked = view.myCheckedIn === true;
  const going = checked || view.mySignup === "going";
  const signed = going || view.mySignup === "pending";
  const sync = <Unsent pending={view.mySync === "pending"} />;
  const here = <span className="ev-tag ok">{t("已签到", { $ctx: "小标记：主办给我签了到" })}</span>;
  const badgeOn = checked && view.capabilities.includes("poap");
  if (at === "cancelled")
    return (
      <Card at={at} head={t("活动已取消")}>
        {signed ? (
          <p className="ev-shut">
            <b>{t("你报名了这场活动。")}</b>
          </p>
        ) : null}
      </Card>
    );
  if (at === "after") {
    if (!checked) return null;
    return (
      <Card at={at} head={t("到场")}>
        <div className="ev-line">
          {here}
          {sync}
        </div>
        {badgeOn ? badge() : null}
        <Strip t={t} view={view} slot={strip} />
      </Card>
    );
  }
  if (closed)
    return (
      <Card at={at} head={countOf(t, view)}>
        <p className="ev-shut">
          {signed ? <b>{t("你报名了这场活动。")}</b> : null}
          <span>{t("这座城已关闭，不能再报名或取消。")}</span>
        </p>
      </Card>
    );
  const leave = (
    <button type="button" className="link" onClick={acts.leave}>
      {t("取消报名")}
    </button>
  );
  const join = (name: string): ReactNode => (
    <button type="button" className="btn primary wide" onClick={acts.join}>
      {name}
    </button>
  );
  let body: ReactNode;
  if (going)
    body = (
      <>
        <div className="ev-line">
          {checked ? here : <span className="ev-tag ok">{t("已报名")}</span>}
          {sync}
          <span className="grow" />
          {checked ? null : leave}
        </div>
        {at === "day" && !checked ? (
          event.checkin === "host" ? (
            <a className="btn primary wide" href={`${from}/ticket`}>
              {t("门票", { $ctx: "链接：去看自己这一场的门票（二维码）" })}
            </a>
          ) : event.checkin === "self" ? (
            <button type="button" className="btn primary wide" onClick={acts.scan}>
              {t("扫码签到", { $ctx: "按钮：来宾扫现场二维码自助签到" })}
            </button>
          ) : null
        ) : null}
        {badgeOn ? badge() : null}
        {at === "before" ? (
          <button type="button" className="btn wide ev-ic" onClick={acts.calendar}>
            <Raw>{CAL}</Raw>
            {t("添加到日历")}
          </button>
        ) : null}
      </>
    );
  else if (view.mySignup === "pending")
    body = (
      <div className="ev-line">
        <span className="ev-tag wait">{t("等待审批", { $ctx: "小标记：我申请了报名，主办还没通过" })}</span>
        {sync}
        <span className="grow" />
        {leave}
      </div>
    );
  else if (view.mySignup === "rejected")
    body = (
      <>
        <div className="ev-line">
          <span className="ev-tag bad">{t("未通过", { $ctx: "小标记：主办没有通过我的报名" })}</span>
          {sync}
        </div>
        {view.myDecline ? (
          <p className="ev-no-said">
            <span className="m">{t("发起人说明")}</span>
            <span dir="auto">{view.myDecline}</span>
          </p>
        ) : null}
        {join(t("再次报名", { $ctx: "按钮：报名没通过，再报一次（回到待审批）" }))}
      </>
    );
  else if (signedIn && event.scope === "polis" && role === "visitor")
    body = (
      <p className="ev-handoff">
        <span className="m">{t("仅本城居民可报名")}</span>
        <a className="link" href={withFrom("/passport", from)}>
          {t("申请加入本城")}
        </a>
      </p>
    );
  else
    body = (
      <>
        {join(event.approve ? t("申请报名", { $ctx: "按钮：报名需要主办审批的一场" }) : t("报名", { $ctx: "按钮：报名这一场" }))}
        {signedIn ? null : (
          <p className="ev-handoff">
            <a className="link" href={withFrom("/receive", from)}>
              {t("登录后报名")}
            </a>
          </p>
        )}
      </>
    );
  return (
    <Card at={at} head={countOf(t, view)}>
      {body}
      {at === "day" ? <Strip t={t} view={view} slot={strip} /> : null}
    </Card>
  );
}

interface RoleBannerProps {
  readonly view: PublicEventView;
  readonly own?: ReactNode;
  readonly slot: () => ReactNode;
}

export function RoleBanner({ view, own, slot }: RoleBannerProps): ReactNode {
  if (view.role === "attendee" || view.role === "visitor") return null;
  return (
    <div className="ev-banner" data-role={view.role}>
      {own ? <div className="ev-banner-me">{own}</div> : null}
      {slot()}
    </div>
  );
}

function BannerMe({
  k,
  e,
  m,
  view,
  wall,
}: {
  readonly k: Kit;
  readonly e: Ev;
  readonly m: string;
  readonly view: PublicEventView;
  readonly wall: RefObject<HTMLDivElement | null>;
}): ReactNode {
  const { t } = k;
  const shut = k.closed !== undefined;
  if (view.role === "crew")
    return (
      <>
        <span className="ev-banner-who">{t("你是本场记录员")}</span>
        <span className="grow" />
        {view.capabilities.includes("archive") && view.phase !== "cancelled" && !shut ? (
          <button type="button" className="btn sm" onClick={() => wall.current?.scrollIntoView({ behavior: "smooth", block: "start" })}>
            {t("传资料")}
          </button>
        ) : null}
      </>
    );
  return (
    <>
      <span className="ev-banner-who">{view.role === "host" ? t("你是发起人") : t("你是共同主办")}</span>
      {view.phase === "after" ? null : <StatusBadge t={t} e={e} m={m} />}
      <span className="grow" />
      {shut ? (
        <span className="m">{t("这座城已关闭，不能再管理这场活动。")}</span>
      ) : (
        <>
          {view.phase !== "day" ? null : e.checkin === "host" ? (
            <a className="btn sm" href={`/events/${e.id}/checkin`}>
              {t("签到", { $ctx: "链接：去这一场的签到页（主办扫门票）" })}
            </a>
          ) : e.checkin === "self" ? (
            <button type="button" className="btn sm" onClick={() => k.open({ kind: "checkin-qr", e })}>
              {t("现场签到码")}
            </button>
          ) : null}
          <a className="btn sm primary" href={`/events/${e.id}/manage`}>
            {t("管理", { $ctx: "链接：去这一场的管理页" })}
          </a>
        </>
      )}
      <Why t={t} e={e} />
    </>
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
  if (role === "host") {
    return (
      <Box head={t("你是发起人")} right={m === "after" ? null : <StatusBadge t={t} e={e} m={m} />}>
        <Why t={t} e={e} />
        <a className="btn primary wide" href={`/events/${e.id}/manage`}>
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
  const dump = k.a.save(name, ics(e, k.a.publicUrl(`/events/${e.id}`), k.now), "text/calendar");
  if (dump) k.open({ kind: "dump", dump });
}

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
