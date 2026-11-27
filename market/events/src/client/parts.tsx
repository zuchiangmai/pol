/* 活动各页共用的零件：海报、时间地点、议程、纪念章、方框、一格去处，还有几个状态的字。
   哪一页都可能用到的放这里；只有一页用的写在那一页里。每个零件只拿 props：这一场、此刻、kit（k，见 kit.ts） */
import { Button } from "@pol/ui-kit/button";
import { Sigil } from "@pol/ui-kit/figures";
import { TimePicker } from "@pol/ui-kit/time-picker";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { Link2 } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import type { Ev, EvAgendaPart, PictureRef } from "../model.ts";
import { Editable } from "./editable.tsx";
import { MAP, PIN, Raw } from "./icons.tsx";
import { cityOf, type Kit, type T } from "./kit.ts";
import {
  clock,
  dayLabel,
  gmt,
  HOUR,
  hm,
  hue,
  hueOf,
  localeNow,
  localTz,
  mapLinks,
  mdLabel,
  motifOf,
  nowIn,
  stamped,
  wall,
  wallFmt,
  zoned,
} from "./lib/ev.ts";
import { type HostFace, hostFaces } from "./lib/hosts.ts";
import { Keepsake } from "./medal.tsx";

/* 收进来的一场的主办（#456，lib/hosts.ts 的 hostFaces）：那边的账号对上了本城居民的是城里的身份，没对上的是那边的名字和头像。
   卡片、抽屉、公开页都从这里取，写法和本城自己建的一样，不写来源 */
export const facesOf = (e: Ev): HostFace[] => hostFaces(e);
export const faceName = (k: Kit, f: HostFace): string => ("who" in f ? k.nameOf(f.who) : f.name);
export const faceKey = (f: HostFace): string => ("who" in f ? f.who : `n:${f.name} ${f.url}`);
/* 一位主办的头像：城里的人是他的印记，那边的人是那边的头像（没有就不画，ph 是要不要留一个空圆占位） */
export function FaceIcon({ f, size, ph = false }: { readonly f: HostFace; readonly size: number; readonly ph?: boolean }): ReactNode {
  if ("who" in f)
    return (
      <Raw>
        <Sigil value={f.who} size={size} />
      </Raw>
    );
  if (f.image)
    return (
      <img
        className="ev-face"
        src={f.image}
        alt=""
        width={size}
        height={size}
        loading="lazy"
        referrerPolicy="no-referrer"
        draggable={false}
      />
    );
  return ph ? <span className="ev-who-ph" aria-hidden="true" /> : null;
}
export const Mark = ({ who, size }: { readonly who: string; readonly size: number }): ReactNode =>
  who.startsWith("did:") ? (
    <Raw>
      <Sigil value={who} size={size} />
    </Raw>
  ) : (
    <span
      className="ev-init"
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.48)), "--h": hue(who) } as CSSProperties}
      aria-hidden="true"
    >
      {Array.from(who.trim())[0] ?? "?"}
    </span>
  );

/* 属于一座城、不在城的日历上的：等策展人、被驳回了（没进过日历）、被撤回了（进过日历，又撤下来） */
export const REVIEW = (t: T): Readonly<Record<string, string>> => ({
  wait: t("待审核", { $ctx: "活动的状态：交给城里审了，还没通过" }),
  no: t("已驳回", { $ctx: "活动的状态：城里审过，没让它进城的日历" }),
  off: t("已撤回", { $ctx: "活动的状态：进过城的日历，又被城里撤下来" }),
});
/* pol: the one word for an event that is on the calendar (approved, or needing no review), for its hosts, in the list
   and in 策展 alike */
export const LISTED = (t: T): string => t("已发布", { $ctx: "活动的状态：进了日历、或者不用审，大家看得到" });
/* 审到哪了：wait、ok、no（驳回），进过日历又不通过的是 off（撤回；lib/ev.js 的 everListed） */
export const reviewOf = (e: Ev): string => (e.review === "no" && e.everListed ? "off" : e.review);
/* pol: a rejected event never reaches the calendar: its hosts are offered only to copy it into a new one to submit,
   or to delete or cancel it; no invite, share, check-in, live room or recording */
export const rejected = (e: Ev): boolean => reviewOf(e) === "no";
/* 一个人在名单上的状态：首页的卡、名单、导出的 CSV 都用这一份 */
export const STATUS = (t: T): Readonly<Record<string, string>> => ({
  checked: t("已签到"),
  going: t("已报名"),
  pending: t("待审批"),
  rejected: t("未通过", { $ctx: "名单：主办没通过这个人的报名" }),
});
/* 一种状态一种颜色，活动里哪里的小标记都照这一份（负责人 2026-11-09）：黄 待审核、待审批；绿 已发布、已通过、已签到；红 已驳回、未通过；
   橙 已撤回；实心蓝 进行中；灰 已取消、已结束、未签到。给回 events.css 里 .ev-tag、.ev-status 的颜色类；认不得的是空的（默认的浅底） */
const TONES: Readonly<Record<string, string>> = {
  wait: "wait",
  pending: "wait",
  on: "ok",
  going: "ok",
  checked: "ok",
  no: "bad",
  rejected: "bad",
  off: "pulled",
  live: "live",
  cancelled: "dim",
  ended: "dim",
  unchecked: "dim",
};
export const tone = (state: string): string => TONES[state] ?? "";
/* 一个数：等着看的人去做的（主办的待审批）是红的（due），别的都是灰的。颜色只给状态 */
export const Count = ({ n, due = false }: { readonly n: number; readonly due?: boolean }): ReactNode => (
  <span className={`ev-count-n${due ? " due" : ""}`}>{n}</span>
);
/* 到了时间主办还没按开始（due）：对来的人也写「进行中」，日历上的时间就是依据 */
const PHASE = (t: T): Readonly<Record<string, string>> => ({
  live: t("进行中"),
  due: t("进行中"),
  upcoming: "",
  past: t("已结束"),
  ended: t("已结束"),
  cancelled: t("已取消"),
});
/* 标题上头那一行：进行中、已结束、已取消，当天还没开始的写几点开始（照活动的时区写，和这台设备时差不一样的跟一个 (GMT…)） */
export const kickerOf = (t: T, p: string, m: string, e: Ev): string =>
  PHASE(t)[p] || (m === "day" ? t("{time} 开始", { time: clock(wall(e.start, e.tz)) + zoneSuffix(e.tz, e.start) }) : "");

/* 海报：挑了封面就是那张图，没挑就用主办选的底色（tint）、没选就用这一场指纹算出的颜色把标题排成一张（lib/ev.ts 的 hueOf），
   底下画主办选的花纹（motif，没选是圆环，画法在 events.css 的 .ev-poster[data-motif]）。
   pol: the cover is a file the city keeps (by its CID; useFile gives an address to show it by) or a picture's address
   on another platform; `src` is a picture picked on this page and not kept yet */
type PosterOf = Pick<Ev, "id" | "title" | "start" | "tz"> & { readonly tint?: string; readonly motif?: string };
export function Poster({
  k,
  e,
  kind,
  src = "",
  cover = null,
}: {
  readonly k: Kit;
  readonly e: PosterOf;
  readonly kind: string;
  readonly src?: string;
  readonly cover?: PictureRef | null;
}): ReactNode {
  if (!src && cover && "cid" in cover) return <KeptPoster k={k} e={e} kind={kind} cid={cover.cid} type={cover.type} />;
  return <Drawn k={k} e={e} kind={kind} shown={src || (cover && "url" in cover ? cover.url : "")} />;
}
/* 封面是城里存着的文件：拿到地址以前照样排成一张 */
function KeptPoster({
  k,
  e,
  kind,
  cid,
  type,
}: {
  readonly k: Kit;
  readonly e: PosterOf;
  readonly kind: string;
  readonly cid: string;
  readonly type: string;
}): ReactNode {
  const kept = k.useFile(cid, type);
  return <Drawn k={k} e={e} kind={kind} shown={kept ?? ""} />;
}
function Drawn({ k, e, kind, shown }: { readonly k: Kit; readonly e: PosterOf; readonly kind: string; readonly shown: string }): ReactNode {
  const { t } = k;
  if (shown)
    return (
      <span className={`ev-poster cover ${kind}`} aria-hidden="true">
        <img src={shown} alt="" draggable={false} referrerPolicy="no-referrer" />
      </span>
    );
  const w = wall(e.start, e.tz);
  /* 小方块里写最短的日子（9/28、28.09），大海报写全（9月28日周一） */
  const date = kind.includes("thumb") ? wallFmt(w, { month: "numeric", day: "numeric" }) : dayLabel(w);
  return (
    <span className={`ev-poster ${kind}`} data-motif={motifOf(e)} style={{ "--h": hueOf(e) } as CSSProperties} aria-hidden="true">
      <b>{e.title || t("未命名")}</b>
      <i>{date}</i>
    </span>
  );
}

/* 标题下面两行：什么时候、在哪里。时间照活动的时区写，和这台设备时差不一样的跟一个 (GMT…)，再写本地时间 */
export function WhenWhere({ k, e }: { readonly k: Kit; readonly e: Ev }): ReactNode {
  const { t } = k;
  const w0 = wall(e.start, e.tz);
  const w1 = e.end ? wall(e.end, e.tz) : null;
  const span = e.allDay
    ? t("全天") + (w1 && w1.key !== w0.key ? ` – ${dayLabel(w1)}` : "") + zoneSuffix(e.tz, e.start)
    : clock(w0) + (w1 ? ` – ${w1.key === w0.key ? "" : `${dayLabel(w1)} `}${clock(w1)}` : "") + zoneSuffix(e.tz, e.start);
  const here = localTz();
  const local = !e.allDay && gmt(e.start, here) !== gmt(e.start, e.tz) ? wall(e.start, here) : null;
  return (
    <>
      <div className="ev-row">
        <span className="ev-tile">
          <b>{wallFmt(w0, { month: "short" })}</b>
          <i>{w0.d}</i>
        </span>
        <span className="ev-row-t">
          <b>{dayLabel(w0)}</b>
          <span className="m">
            {span}
            {local
              ? ` · ${
                  local.key === w0.key
                    ? t("本地时间 {time}", { time: clock(local) })
                    : t("本地时间 {date} {time}", { date: mdLabel(local), time: clock(local) })
                }`
              : ""}
          </span>
        </span>
      </div>
      <div className="ev-row">
        <span className="ev-tile pin">
          <Raw>{PIN}</Raw>
        </span>
        <span className="ev-row-t">
          <b>{e.place}</b>
          {!e.place ? <span className="m">{t("地点待定")}</span> : null}
        </span>
        {mapLinks(e.place).length ? (
          <button type="button" className="ev-map" onClick={() => k.open({ kind: "map", place: e.place })}>
            <Raw>{MAP}</Raw>
            {t("地图")}
          </button>
        ) : null}
      </div>
      {e.link ? (
        <div className="ev-row">
          <span className="ev-tile pin">
            <Link2 aria-hidden />
          </span>
          <span className="ev-row-t">
            <a className="link" href={e.link} target="_blank" rel="noopener noreferrer">
              {e.link}
            </a>
            <span className="m">{t("会议链接")}</span>
          </span>
        </div>
      ) : null}
    </>
  );
}

/* 这一场的纪念章：签齐了章的人是彩色的，还没领到的是灰的；主办没挑图的是一方文字日戳（和护照上的一样）。主办去画、去换在编辑页 */
export function Medal({ k, e }: { readonly k: Kit; readonly e: Ev }): ReactNode {
  const { t } = k;
  const got = stamped(e, k.me);
  const c = cityOf(k, e);
  const w = wall(e.start, e.tz);
  return (
    <span className="ev-medal" role="img" aria-label={got ? t("纪念章，已获得") : t("纪念章，未获得")}>
      <Raw>
        <Keepsake
          frame={e.frame}
          src={e.medal}
          date={
            e.medal
              ? undefined
              : { place: c?.name || "", title: e.title || t("未命名活动"), date: w.key.replace(/-/g, "."), h: hue(c?.id || e.id) }
          }
          band={c?.name || ""}
          no={`${w.mo}.${w.d}`}
          off={!got}
          size="sm"
        />
      </Raw>
    </span>
  );
}

/* 谁讲：指了身份的画印纹和名字（认不出这个身份就用当时写下的名字），只写了名字的就是那几个字 */
function Speaker({
  k,
  x,
  host,
  onPick,
}: {
  readonly k: Kit;
  readonly x: EvAgendaPart;
  readonly host: boolean;
  readonly onPick: () => void;
}): ReactNode {
  const { t } = k;
  const face = x.by ? (
    <>
      <Mark who={x.by} size={16} />
      <span>{k.nameOf(x.by, x.who)}</span>
    </>
  ) : (
    x.who
  );
  if (host)
    return (
      <button type="button" className={`m${x.by ? " ev-ag-who" : face ? "" : " ph"}`} onClick={onPick}>
        {face || t("讲者")}
      </button>
    );
  return face ? <span className={`m${x.by ? " ev-ag-who" : ""}`}>{face}</span> : null;
}

/* 议程的一段。use 是 #460 以前每段选的互动方式：现场不再分互动，界面不读也不写它；旧记录里带着的照样读得进来，改这一段别的字时原样留着 */
type Seg = EvAgendaPart;
/* 议程的改动一条接一条签（一场一条队，队是这一块议程的）：每一下都照上一下签完以后的最新议程改（k.a.latest），按那一段原来的时刻认是哪一段。
   整张议程是后签的算数：标题刚提交就点另一段的删除，两下都照最新的改，标题不会被画面上那一刻的旧议程盖回去。
   fn 给回这一段的新样子；给回原样就不签，给 null 是删掉这一段 */
function changeSeg(k: Kit, queue: RefObject<Promise<unknown>>, e: Ev, i: number, at: number, fn: (x: Seg) => Seg | null): Promise<unknown> {
  const go = async (): Promise<void> => {
    const cur = k.a.latest(e.id) ?? e;
    const list = cur.agenda;
    const n = list[i]?.at === at ? i : list.findIndex((x) => x.at === at);
    const was = list[n];
    if (n < 0 || !was) return;
    const y = fn(was);
    if (y === was) return;
    await k.a.edit(cur, { agenda: y ? list.map((x, j) => (j === n ? y : x)) : list.filter((_, j) => j !== n) });
  };
  const next = queue.current.catch(() => {}).then(go);
  queue.current = next;
  return next;
}

/* 议程：一段一行，时刻、讲什么、谁讲。主办（编辑页）点字就改，时刻改完离开才存。进行中的时候，讲到的那一段挂「现在」 */
export function Agenda({ k, e, host, run }: { readonly k: Kit; readonly e: Ev; readonly host: boolean; readonly run: Run }): ReactNode {
  const { t } = k;
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const head = useRef<HTMLHeadingElement>(null);
  if (!host && !e.agenda.length) return null;
  const at = nowIn(e, k.now);
  const list = e.agenda;
  const change = (i: number, fn: (x: Seg) => Seg | null): Promise<unknown> => changeSeg(k, queue, e, i, list[i]?.at ?? Number.NaN, fn);
  /* 加一段：接在最后一段半小时后（没有就从开始算），加完滚到议程那里 */
  const add = async (): Promise<void> => {
    const last = e.agenda[e.agenda.length - 1];
    await k.a.edit(e, { agenda: [...e.agenda, { at: last ? last.at + HOUR / 2 : e.start, title: "", who: "" }] });
    setTimeout(() => head.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
  };
  const field = (i: number) => async (v: string) => {
    try {
      await change(i, (x) => (x.title === v ? x : { ...x, title: v }));
      return true;
    } catch (x) {
      return (x as Error).message;
    }
  };
  /* 改时刻（钟点框）：没改就不存；改了，落在离原来最近的那一天（23:30 改成 00:30 是第二天的，过夜的议程不会跳回前一天） */
  const time = (i: number) => (v: string) => {
    const x = list[i];
    if (!x || !v || v === hm(wall(x.at, e.tz))) return;
    const day = Date.parse(`${wall(x.at, e.tz).key}T00:00Z`);
    const ts = [-1, 0, 1]
      .map((n) => zoned(`${new Date(day + n * 24 * HOUR).toISOString().slice(0, 10)}T${v}`, e.tz))
      .filter(Number.isFinite)
      .sort((a, b) => Math.abs(a - x.at) - Math.abs(b - x.at))[0];
    if (ts !== undefined && Number.isFinite(ts) && ts !== x.at) run(() => change(i, (y) => ({ ...y, at: ts })))();
  };
  return (
    <>
      <h4 className="ev-sec" id="ev-agenda" ref={head}>
        <span>{t("议程")}</span>
        {host && list.length ? <span className="ev-n">{t("{n} 个环节", { n: list.length })}</span> : null}
      </h4>
      {list.length ? (
        <ol className="ev-ag">
          {list.map((x, i) => (
            <li key={`${x.at}:${x.title}:${x.by ?? ""}`} className={i === at ? "now" : ""}>
              {host ? (
                <TimePicker className="ev-ag-t" lang={localeNow()} value={hm(wall(x.at, e.tz))} aria-label={t("时间")} onChange={time(i)} />
              ) : (
                <span className="ev-ag-t">{clock(wall(x.at, e.tz))}</span>
              )}
              <div className="ev-ag-b">
                {host ? <Editable t={t} as="b" value={x.title} onSave={field(i)} ph={t("主题")} max={120} /> : <b>{x.title}</b>}
                <div className="ev-ag-m">
                  <Speaker k={k} x={x} host={host} onPick={() => k.open({ kind: "speaker", e, i })} />
                </div>
              </div>
              {i === at ? <span className="ev-now">{t("现在")}</span> : null}
              {host ? (
                <button type="button" className="ev-ag-x" aria-label={t("删除此环节")} onClick={run(() => change(i, () => null))}>
                  ×
                </button>
              ) : null}
            </li>
          ))}
        </ol>
      ) : null}
      {host ? (
        <button type="button" className="link ev-ag-add" onClick={run(add)}>
          {t("添加环节")}
        </button>
      ) : null}
    </>
  );
}

/* pol: an event its city closed before (lib/ev.ts unheld, zumind 0184): a pill under its place line, on its card and its page */
export const Unheld = ({ t }: { readonly t: T }): ReactNode => <span className="ev-unheld">{t("城已关闭，未举行")}</span>;

/* 包一下动作：出错弹一条提示 */
export type Run = (fn: () => unknown) => () => void;

/* 手上还没有这一场（活动页、复制页、首页的抽屉）：没删除的先写正在查找，等 LATE 还没到（链接贴错了、主办还没发出去）就写未找到；
   未找到的给一个回活动首页的按钮。wait 是 false 的（复制页：那条地址不订那一场，等也等不来）直接写未找到 */
const LATE = 15000;
export function Missing({ k, id, wait = true }: { readonly k: Kit; readonly id: string; readonly wait?: boolean }): ReactNode {
  const { t } = k;
  const [late, setLate] = useState(false);
  useEffect(() => {
    void id;
    setLate(false);
    const n = setTimeout(() => setLate(true), LATE);
    return () => clearTimeout(n);
  }, [id]);
  if (wait && !k.gone.has(id) && !late) return <p className="empty">{t("正在查找活动…")}</p>;
  return (
    <div className="empty">
      <p>{t("未找到活动")}</p>
      <Button onClick={() => k.go("/events")}>{t("返回活动")}</Button>
    </div>
  );
}

/* 方框：一条浅色的头，下面是内容 */
export function Box({
  head,
  right,
  children,
}: {
  readonly head: ReactNode;
  readonly right?: ReactNode;
  readonly children: ReactNode;
}): ReactNode {
  return (
    <section className="ev-box">
      <h4>
        <span>{head}</span>
        {right}
      </h4>
      <div className="in">{children}</div>
    </section>
  );
}

/* 一格一个去处（进入现场、录制）：给 href 是链接，给 onClick 是按钮 */
export function Tile({
  kind,
  icon,
  name,
  sub,
  href,
  onClick,
}: {
  readonly kind: string;
  readonly icon: ReactNode;
  readonly name: string;
  readonly sub?: string;
  readonly href?: string;
  readonly onClick?: () => void;
}): ReactNode {
  const inner = (
    <>
      <Raw>{icon}</Raw>
      <span className="ev-t2-b">
        <b>{name}</b>
        {sub ? <span>{sub}</span> : null}
      </span>
    </>
  );
  return href ? (
    <a className={`ev-t2 ${kind}`} href={href}>
      {inner}
    </a>
  ) : (
    <button type="button" className={`ev-t2 ${kind}`} onClick={onClick}>
      {inner}
    </button>
  );
}
