/* 活动应用首页（/events，spec #350 的 A1、A2；负责人 2026-11-09 照 Luma 改）。两个标签，社区日历在前、打开先看它
   （负责人 2026-11-19：「社区日历，显示在你的活动前面」；以前你的活动在前、有身份的人先看你的活动；这台设备记着选了哪个）：
   - 你的活动：你办的和你报名的一条时间线，即将 · 往期，全部 · 主办的 · 报名的；下面一排状态，各带人数（灰的，没有的不列，全部和选着的那个一直在）：
     主办的 全部 · 待审核 · 已发布 · 已驳回 · 已撤回 · 已取消 · 已结束（manage/ui.tsx 的 statusOf，同管理页顶上那个状态），
     报名的 全部 · 待审批 · 已通过 · 未通过 · 已签到（折叠的名单），全部两排都列。和搜索一起用。
     你办的卡写这一场的状态（驳回、撤回一行写原因，长了省略，全文在管理页）、有人待审批时带红的人数，卡底「管理 · 签到 · 复制」（pol: no 签到 on a rejected one），
     你报名的卡写你的状态和「门票」。游客没有这一页，只看日历。
     往期按月分组（月份带年），月里照旧按天。顶上一个搜索框：标题、地点、主办的名字里有这几个字的（lib/ev.js 的 findEvents），即将和往期一起找。
     顶上「审核结果」：城里审过你办的、这台设备上还没看过的（lib/ev.js 的 unseenReviews，看过的记在 index.js 的 reviewSeen），一场一行，
     左边一条状态的颜色，点了去那一场的管理页（原因全文和复制活动都在那里）、算看过；你的报名通过了、没通过的也列在这里（unseenDecisions，看过的记在 joinSeen），点了去活动页。
     没看过的卡上挂「新」，报名没通过的卡再一行「未通过：原因」。打开那一场从哪进的都算看过。
   - 日历：现在这座城的日历（还没有城的看手上公开的）。顶上城名、城的一句介绍、「时间按 GMT+07:00 显示」（城没有自己的时区，取这些场次用得最多的那个，calendar.ts 的 zoneOf；
     卡上的时间只在这一场的时区和它不一样时才跟 (GMT…)；这台设备的时区就是城的时区时，这一行不写）；一排工具：搜索、即将 · 往期、列表 · 紧凑（紧凑一场一行、没有封面，这台设备记着，pref.view）；
     再一排标签（用得多的前 10 个，其余在「更多」里）；即将的按今天 / 这周分组，再往后按月；往期按月（带年）再按天。
     没过审、不进日历的不列（index.js 的 ofCity），取消了的不列。卡上写怎么参加（直接报名、需审批、计划人数），你报了名的写你的状态（pol: no 「你办的」 on a host's card, whose 「… 主办」 line names them）。
   两个标签顶上都有一条：你办的场次有人待审批（同桌面图标上的红数），一场写「「标题」有 m 人等你审批」直接去那一场名单的待审批，几场写「n 场活动有 m 人等你审批」、下面一场一个链接。
   宽屏上点卡不离开列表，右边拉出抽屉（drawer.tsx，地址 /events/peek/<一场>，上一场、下一场照这一栏看得到的顺序）；窄屏还是去活动页。
   小标记的颜色都照 parts.tsx 的 tone。你的状态都取折叠的名单（lib/ev.js 的 people），本人签的旧签到（ev/here）不算。分组、时区在 calendar.ts */
import { Search } from "lucide-react";
import { type MouseEvent, type ReactNode, useState } from "react";
import type { ViewOs as OsHandle } from "../../os.ts";
import { domain, fmt } from "../../v02/lib/i18n.js";
import { Raw } from "../../v02/lib/live.jsx";
import { sigil } from "../../v02/lib/ui.js";
import { Input } from "../../v02/ui/input";
import { ianaOf, offsetText, zoneSuffix } from "../../v02/ui/zone-picker";
import { groupOf, zoneOf } from "./calendar.ts";
import { Drawer, PEEK, wide } from "./drawer.tsx";
import {
  clock,
  dayLabel,
  decisionOf,
  findEvents,
  HOUR,
  localTz,
  mdLabel,
  moment,
  monthLabel,
  namedHost,
  over,
  phase,
  tagCounts,
  tally,
  unseenDecisions,
  unseenReviews,
  wall,
  weekday,
  weekStart,
} from "./lib/ev.js";
import { statusOf } from "./manage/ui.tsx";
import { Count, FaceIcon, faceKey, faceName, facesOf, LISTED, NEXT, Old, PIN, Poster, REVIEW, rejected, reviewOf, STATUS, tone } from "./parts.tsx";
import type { Ev, EventsApi, PageProps } from "./types.ts";

const t = domain("events");

interface HomeProps {
  os: OsHandle;
  api: EventsApi;
  w: Map<string, Ev>;
  /* 正打开着的那一场：宽屏上左边这张卡亮着 */
  looking: string;
  /* 右边抽屉里开着的那一场（/events/peek/<一场>），没开是空的 */
  peek?: string;
  run?: PageProps["run"];
  renderSlot?: PageProps["renderSlot"];
}
interface ListProps extends HomeProps {
  now: number;
  tz: string;
  pref: Record<string, string>;
  setPref: (k: string, v: string) => void;
  open: (id: string) => (x: MouseEvent) => void;
}

const plain: PageProps["run"] = (fn) => () => void fn();

export function Home(props: HomeProps) {
  const { os, api, w, peek = "" } = props;
  const [pref, setPrefState] = useState(api.pref);
  const setPref = (k: string, v: string) => {
    api.setPref(k, v);
    setPrefState({ ...api.pref });
  };
  /* pol: no identity on this device is V0.2's guest (os.account.guest()) */
  const guest = !api.me,
    tab = guest || pref.tab !== "mine" ? "cal" : "mine";
  /* 点卡：宽屏上开抽屉（抽屉开着时换一场不多留一条后退），窄屏、按着修饰键、中键照链接去活动页 */
  const open = (id: string) => (x: MouseEvent) => {
    if (!wide() || x.button !== 0 || x.metaKey || x.ctrlKey || x.shiftKey || x.altKey) return;
    x.preventDefault();
    os.go("events/" + PEEK + "/" + id, { replace: !!peek });
  };
  const list = { ...props, run: props.run || plain, now: Date.now(), tz: localTz(), pref, setPref, open };
  return (
    <div className="ev-list">
      {guest ? null : <Due api={api} w={w} now={list.now} />}
      {guest ? null : (
        <div className="ev-tabs" role="tablist">
          {[
            ["cal", t("社区日历", { $ctx: "标签：现在这座城的活动日历，排在你的活动前面" })],
            ["mine", t("你的活动", { $ctx: "标签：你办的和你报名的活动" })],
          ].map(([k, n]) => (
            <button key={k} type="button" role="tab" className={tab === k ? "on" : ""} aria-selected={tab === k} onClick={() => setPref("tab", k)}>
              {n}
            </button>
          ))}
        </div>
      )}
      {tab === "mine" ? <Mine {...list} /> : <Calendar {...list} />}
    </div>
  );
}

/* 你办的（收进来的那几场不算，能审的人都算主办）、你报名的（名单上有你：待审批、已通过、未通过、已签到） */
/* 我办的：收进来的一场只认主办名单上写着的人（lib/ev.js 的 namedHost）——能审的人代管着几百场，不能都算成他办的 */
const hosting = (e: Ev, me: string) => namedHost(e, me);
/* 日历顶上先摆几个标签 */
const TAGS_SHOWN = 10;
const joined = (e: Ev, me: string) => e.people.has(me);
/* 你在名单上的状态，和「报名的」那一排的字一样（已报名的写已通过：不用审批的报了名也是通过） */
const MINE = (): Record<string, string> => ({ ...STATUS(), going: t("已通过") });
/* 你的活动那一排状态：主办的照管理页顶上的状态（statusOf），报名的照名单 */
const HOSTED = (): [string, string][] => [
  ["wait", REVIEW().wait],
  ["on", LISTED()],
  ["no", REVIEW().no],
  ["off", REVIEW().off],
  ["cancelled", t("已取消")],
  ["ended", t("已结束")],
];
const GOING = (): [string, string][] => ["pending", "going", "rejected", "checked"].map((k) => [k, MINE()[k]]);
const stateOf = (e: Ev, me: string, now: number) => (hosting(e, me) ? statusOf(e, moment(e, now))[0] : e.people.get(me)?.status || "");

/* 顶上一条：你办的、还没结束也没取消的场次里有人等你审批（数法同 index.js 的 recount，桌面图标上的红数） */
function Due({ api, w, now }: { api: EventsApi; w: Map<string, Ev>; now: number }) {
  const list = [...w.values()]
    .filter((e) => hosting(e, api.me) && !over(e, now) && phase(e, now) !== "cancelled")
    .map((e) => ({ e, n: tally(e).pending as number }))
    .filter((x) => x.n > 0)
    .sort((a, b) => a.e.start - b.e.start);
  if (!list.length) return null;
  const m = list.reduce((s, x) => s + x.n, 0);
  const go = (e: Ev) => "/events/" + e.id + "/manage/guests/pending";
  if (list.length === 1) {
    const text = t("「{title}」有 {m} 人等你审批", { title: list[0].e.title || t("未命名"), m });
    return (
      <a className="ev-due" href={go(list[0].e)}>
        <b>{text}</b>
        <Raw html={NEXT} />
      </a>
    );
  }
  const text = t("{n} 场活动有 {m} 人等你审批", { n: list.length, m });
  return (
    <section className="ev-due" aria-label={text}>
      <b>{text}</b>
      <ul className="plain">
        {list.map(({ e, n }) => (
          <li key={e.id}>
            <a href={go(e)}>
              <span>{e.title || t("未命名")}</span>
              <Count n={n} due />
            </a>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* 即将 · 往期 */
function When({ past, set }: { past: boolean; set: (k: string) => void }) {
  return (
    <div className="ev-seg">
      {[
        ["up", t("即将")],
        ["past", t("往期", { $ctx: "切换：已经结束的活动" })],
      ].map(([k, n]) => (
        <button key={k} type="button" className={(past ? "past" : "up") === k ? "on" : ""} aria-pressed={(past ? "past" : "up") === k} onClick={() => set(k)}>
          {n}
        </button>
      ))}
    </div>
  );
}

function Find({ q, setQ }: { q: string; setQ: (q: string) => void }) {
  return (
    <div className="ev-find">
      <Search aria-hidden />
      <Input type="search" value={q} placeholder={t("搜索活动")} aria-label={t("搜索活动")} onChange={(x) => setQ(x.target.value)} />
    </div>
  );
}

/* 右边的抽屉：开着的那一场，上一场、下一场照 ids */
const peekOf = ({ os, api, w, peek, run, renderSlot }: ListProps, ids: string[]) =>
  peek ? <Drawer os={os} api={api} e={w.get(peek)} id={peek} ids={ids} run={run || plain} renderSlot={renderSlot} /> : null;

function Mine(props: ListProps) {
  const { os, api, w, now, tz, pref, setPref } = props;
  const me = api.me,
    past = pref.when === "past";
  const chips = [
    ["all", t("全部")],
    ["mine", t("主办的")],
    ["going", t("报名的", { $ctx: "筛选：你报名了的活动" })],
  ];
  const f = chips.some(([k]) => k === pref.f) ? pref.f : "all";
  /* 搜的时候即将和往期一起找：即将的在前，往期的跟在后面 */
  const [q, setQ] = useState("");
  /* 状态那一排选着哪个（"" 是全部）；换了全部 · 主办的 · 报名的就回到全部 */
  const [st, setSt] = useState({ f, k: "" });
  const sk = st.f === f ? st.k : "";
  const finding = q.trim() !== "";
  const all: Ev[] = findEvents(
    [...w.values()].filter((e) => (f === "mine" ? hosting(e, me) : f === "going" ? !hosting(e, me) && joined(e, me) : hosting(e, me) || joined(e, me))),
    q,
    os.name,
  ).filter((e: Ev) => finding || past === over(e, now));
  const n = new Map<string, number>();
  for (const e of all) n.set(stateOf(e, me, now), (n.get(stateOf(e, me, now)) || 0) + 1);
  const states = [...(f === "going" ? [] : HOSTED()), ...(f === "mine" ? [] : GOING())].filter(([k]) => n.get(k) || k === sk);
  const list = sk ? all.filter((e) => stateOf(e, me, now) === sk) : all;
  const up = list.filter((e) => !over(e, now)).sort((a, b) => a.start - b.start),
    old = list.filter((e) => over(e, now)).sort((a, b) => b.start - a.start);
  /* 顶上一栏：审过你办的（主办）和你的报名审过了（报名的人），新的在前 */
  const reviews = unseenReviews(w, me, api.reviewSeen()),
    decided = unseenDecisions(w, me, api.joinSeen());
  const notes = [
    ...reviews.map((e: Ev) => ({ e, at: e.reviewAt as number, join: false })),
    ...decided.map((e: Ev) => ({ e, at: decisionOf(e, me)?.at ?? 0, join: true })),
  ].sort((a, b) => b.at - a.at);
  const fresh = new Set(notes.map((x) => x.e.id));
  const card = (e: Ev, date = false) => <Card key={e.id} {...props} e={e} fresh={fresh.has(e.id)} date={date} />;
  return (
    <>
      {notes.length ? <Reviews os={os} api={api} items={notes} /> : null}
      <Find q={q} setQ={setQ} />
      <div className="ev-bar">
        {finding ? null : <When past={past} set={(k) => setPref("when", k)} />}
        <select className={"ev-f" + (f === "all" ? "" : " on")} value={f} aria-label={t("筛选活动")} onChange={(x) => setPref("f", x.target.value)}>
          {chips.map(([k, n]) => (
            <option key={k} value={k}>
              {n}
            </option>
          ))}
        </select>
      </div>
      {all.length ? (
        <fieldset className="ev-bar ev-chips ev-st" aria-label={t("按状态筛选")}>
          {[["", t("全部")] as [string, string], ...states].map(([k, name]) => (
            <button key={k} type="button" className={"chip" + (sk === k ? " on" : "")} aria-pressed={sk === k} onClick={() => setSt({ f, k })}>
              {name} <Count n={k ? n.get(k) || 0 : all.length} />
            </button>
          ))}
        </fieldset>
      ) : null}
      {up.length ? <Timeline items={up} tz={tz} now={now} card={card} /> : null}
      {old.length ? <Timeline items={old} tz={tz} now={now} card={card} months /> : null}
      {up.length || old.length ? null : <p className="empty">{finding || sk ? t("未找到相关的活动") : past ? t("暂无往期活动") : t("暂无即将举行的活动")}</p>}
      {peekOf(
        props,
        [...up, ...old].map((e) => e.id),
      )}
    </>
  );
}

/* 一场的报名结果那一行：已通过，或者未通过（带原因） */
const decisionText = (d: { ok: boolean; why: string }) => (d.ok ? t("已通过") : d.why ? t("未通过：{why}", { why: d.why }) : STATUS().rejected);

/* 审核结果：一场一行，左边一条状态的颜色，小封面、加粗的标题，一行写通过了还是驳回、撤回了（带原因，长了省略）。
   报名的人那几行（join）写报名通过了没有，点了去活动页 */
function Reviews({ os, api, items }: { os: HomeProps["os"]; api: EventsApi; items: { e: Ev; join: boolean }[] }) {
  const head = t("审核结果", { $ctx: "首页顶上一栏：城里审过你办的活动，结果你还没看过" });
  return (
    <section className="ev-notes" aria-label={head}>
      <h2>{head}</h2>
      {items.map(({ e, join }) => {
        const r = reviewOf(e),
          d = join ? decisionOf(e, api.me) : null;
        const ok = d ? d.ok : r === "ok";
        // pol: an approved event is 已发布, the word its hosts and 策展 see on it; 已通过 is a sign-up's
        const said = d
          ? decisionText(d)
          : r === "ok"
            ? LISTED()
            : e.why
              ? r === "off"
                ? t("已撤回：{why}", { why: e.why })
                : t("已驳回：{why}", { why: e.why })
              : REVIEW()[r];
        return (
          <a
            key={e.id}
            className={"ev-note " + tone(d ? (d.ok ? "going" : "rejected") : r === "ok" ? "on" : r)}
            href={"/events/" + e.id + (join ? "" : "/manage")}
            onClick={() => api.seeReview(e.id)}
          >
            <Poster e={e} kind="thumb" os={os} cover={api.coverOf(e)} />
            <span className="ev-note-b">
              <strong>{e.title || t("未命名")}</strong>
              <span className={"ev-note-r" + (ok ? " ok" : " bad")}>{said}</span>
            </span>
          </a>
        );
      })}
    </section>
  );
}

function Calendar(props: ListProps) {
  const { api, w, now, tz, pref, setPref } = props;
  const c = api.here();
  /* 取消了的不列（主办和报了名的人在你的活动里还看得到，标着已取消） */
  const city = [...w.values()].filter((e) => (c ? api.ofCity(e, c) : api.shown(e)) && e.state !== "cancelled");
  const zone = zoneOf(city, tz);
  const [q, setQ] = useState(""),
    [past, setPast] = useState(false);
  const finding = q.trim() !== "",
    compact = pref.view === "compact";
  /* 搜的时候即将和往期一起找；即将的从早到晚，往期的从近到远 */
  const found: Ev[] = findEvents(city, q, props.os.name).filter((e: Ev) => finding || past === over(e, now));
  const opts = tagCounts(found);
  const [tag, setTag] = useState(""),
    [more, setMore] = useState(false);
  const on = opts.find((x: string) => x.toLowerCase() === tag.toLowerCase()) || "",
    has = (e: Ev) => e.tags.some((x: string) => x.toLowerCase() === on.toLowerCase());
  /* 标签多了只摆用得多的前几个，其余点「更多」才摆；选着的那个一直在 */
  const chips = more ? opts : [...opts.slice(0, TAGS_SHOWN), ...(opts.indexOf(on) >= TAGS_SHOWN ? [on] : [])];
  const list = on ? found.filter(has) : found,
    ws = weekStart();
  const up = list.filter((e) => !over(e, now)).sort((a, b) => a.start - b.start),
    old = list.filter((e) => over(e, now)).sort((a, b) => b.start - a.start);
  const card = (e: Ev, date = false) => <Card key={e.id} {...props} e={e} cal zone={zone} compact={compact} date={date} />;
  const GROUPS: [string, string][] = [
    ["today", t("今天")],
    ["week", t("这周", { $ctx: "日历的一组：今天以后、这一周里的活动" })],
  ];
  const out: ReactNode[] = [];
  for (const [k, n] of GROUPS) {
    const items = up.filter((e) => groupOf(e.start, now, zone, ws) === k);
    if (!items.length) continue;
    out.push(
      <div key={k} className={"ev-day" + (k === "today" ? " now" : "")}>
        <b>{n}</b>
      </div>,
      ...items.map((e) => card(e, k !== "today")),
    );
  }
  /* 这周以后的按月分组，一个月一组（月份带年，同往期的月份） */
  let month = "";
  for (const e of up.filter((x) => groupOf(x.start, now, zone, ws) === "later")) {
    const m = wall(e.start, zone);
    if (m.key.slice(0, 7) !== month) {
      month = m.key.slice(0, 7);
      out.push(
        <div key={"m" + month} className="ev-day">
          <b>{monthLabel(m)}</b>
        </div>,
      );
    }
    out.push(card(e, true));
  }
  const VIEWS: [string, string][] = [
    ["list", t("列表", { $ctx: "切换：日历一场一张卡，带封面" })],
    ["compact", t("紧凑", { $ctx: "切换：日历一场一行，没有封面" })],
  ];
  return (
    <>
      <header className="ev-calh">
        {c ? <h2>{c.name}</h2> : null}
        {c?.about ? (
          <p className="ev-calh-a" dir="auto">
            {c.about}
          </p>
        ) : null}
        {/* pol: said only where it tells something: for a person whose own clock is the city's, the times are their times */}
        {offsetText(ianaOf(zone), now) === offsetText(ianaOf(tz), now) ? null : (
          <p className="ev-calh-z">{t("时间按 {zone} 显示", { zone: offsetText(ianaOf(zone), now) })}</p>
        )}
      </header>
      <Find q={q} setQ={setQ} />
      <div className="ev-bar">
        {finding ? <span /> : <When past={past} set={(k) => setPast(k === "past")} />}
        <div className="ev-seg">
          {VIEWS.map(([k, n]) => (
            <button
              key={k}
              type="button"
              className={(compact ? "compact" : "list") === k ? "on" : ""}
              aria-pressed={(compact ? "compact" : "list") === k}
              onClick={() => setPref("view", k)}
            >
              {n}
            </button>
          ))}
        </div>
      </div>
      {opts.length ? (
        <fieldset className="ev-bar ev-chips" aria-label={t("按标签筛选")}>
          {["", ...chips].map((x) => (
            <button key={x} type="button" className={"chip" + (on === x ? " on" : "")} aria-pressed={on === x} onClick={() => setTag(x)}>
              {x || t("全部")}
            </button>
          ))}
          {more || opts.length <= TAGS_SHOWN ? null : (
            <button type="button" className="chip" aria-expanded={false} onClick={() => setMore(true)}>
              {t("更多", { $ctx: "按钮：摆出其余的标签" })}
            </button>
          )}
        </fieldset>
      ) : null}
      {out.length ? <div className={"ev-tl" + (compact ? " compact" : "")}>{out}</div> : null}
      {old.length ? <Timeline items={old} tz={zone} now={now} card={card} months compact={compact} /> : null}
      {out.length || old.length ? null : <p className="empty">{finding ? t("未找到相关的活动") : past ? t("暂无往期活动") : t("暂无即将举行的活动")}</p>}
      {peekOf(
        props,
        [...up, ...old].map((e) => e.id),
      )}
    </>
  );
}

function Card({
  os,
  api,
  e,
  now,
  looking,
  open,
  cal = false,
  date = false,
  fresh = false,
  zone = "",
  compact = false,
}: ListProps & {
  e: Ev;
  cal?: boolean;
  date?: boolean;
  /* 审核结果、报名结果还没看过：挂「新」 */
  fresh?: boolean;
  /* 城的日历照哪个时区写：这一场的时区和它不一样才在时间后面跟 (GMT…)；你的活动里比的是这台设备的时区 */
  zone?: string;
  /* 紧凑：一场一行，没有封面 */
  compact?: boolean;
}) {
  const me = api.me,
    w = wall(e.start, e.tz),
    p = phase(e, now),
    host = hosting(e, me),
    status = e.people.get(me)?.status || "";
  const go = "/events/" + e.id;
  const off = offsetText(ianaOf(e.tz), e.start);
  const suffix = zone ? (off === offsetText(ianaOf(zone), e.start) ? "" : ` (${off})`) : zoneSuffix(e.tz, e.start);
  /* 你办的这一场到哪了（同管理页顶上的状态）：只在你的活动里给主办看；撤回了的报了名的人也看得到 */
  const r = reviewOf(e);
  const [sk, sname] = !cal && host ? statusOf(e, moment(e, now)) : ["", ""];
  /* 驳回、撤回的原因：主办看驳回、撤回的，报了名的人看撤回的 */
  const why = !cal && e.why && ((host && (sk === "no" || sk === "off")) || (!host && status && r === "off")) ? r : "";
  /* 报名没通过、还没看过：一行写未通过和原因（通过了的看状态的小标记就够了） */
  const d = fresh && !cal ? decisionOf(e, me) : null,
    said = d && !d.ok && d.why ? d : null;
  /* 等着我审批的人：只在你的活动里给主办看 */
  const pending = !cal && host ? tally(e).pending : 0;
  /* 怎么参加：只在日历上写。收进来的一场和本城自己建的一样在城里报名（#456） */
  const how = !cal
    ? ""
    : [
        e.approve ? t("需审批", { $ctx: "日历卡：报名要主办通过" }) : t("直接报名", { $ctx: "日历卡：报了名就算数，不用审批" }),
        ...(e.plan != null ? [t("计划 {n} 人", { n: e.plan })] : []),
      ].join(" · ");
  const tags = [
    e.archived && <Old key="o" />,
    fresh && (
      <span key="n" className="ev-tag new">
        {t("新", { $ctx: "小标记：城里审过这一场，结果你还没看过" })}
      </span>
    ),
    p === "live" && (
      <span key="l" className="ev-tag live">
        {t("进行中")}
      </span>
    ),
    sk && (
      <span key="s" className={"ev-tag " + tone(sk)}>
        {sname}
      </span>
    ),
    !host && p === "cancelled" && (
      <span key="c" className="ev-tag dim">
        {t("已取消")}
      </span>
    ),
    !cal && !host && status && r === "off" && (
      <span key="r" className="ev-tag pulled">
        {REVIEW().off}
      </span>
    ),
    /* pol: no 「你办的」 on a host's card: the line 「… 主办」 names them already */
    !host && status && (
      <span key="m" className={"ev-tag " + tone(status)}>
        {MINE()[status]}
      </span>
    ),
    pending > 0 && (
      <span key="p" className="ev-tag wait">
        {t("待审批")} <Count n={pending} due />
      </span>
    ),
  ].filter(Boolean);
  /* 卡底只摆用得上的（同公开页、抽屉）：取消了的没有签到（pol: nor a rejected one）；门票只给已签到的、还没结束的已通过的，取消了的不给 */
  const ticket = !e.archived && p !== "cancelled" && (status === "checked" || (status === "going" && !over(e, now)));
  const acts = cal
    ? null
    : host
      ? [
          [go + "/manage", t("管理", { $ctx: "链接：去这一场的管理页" })],
          ...(p === "cancelled" || rejected(e) ? [] : [[go + "/checkin", t("签到", { $ctx: "链接：去这一场的签到页（主办扫门票）" })]]),
          ["/events/new/copy/" + e.id, t("复制活动")],
        ]
      : ticket
        ? [[go + "/ticket", t("门票", { $ctx: "链接：去看自己这一场的门票（二维码）" })]]
        : null;
  const time = (date ? dayLabel(w) + " " + clock(w) : clock(w)) + suffix;
  /* 主办名单上的每一位（同首页抽屉）：卡上一行写不下就换行，不截掉 */
  const hosts: string[] = e.hosts?.length ? e.hosts : [e.host];
  /* 收进来的一场写那边的主办（对上了本城居民的是城里的身份），不写来源（#456） */
  const faces = e.src ? facesOf(api, e) : [];
  const by = t("{name} 主办", { name: fmt.list(e.src ? faces.map((f) => faceName(os, f)) : hosts.map((h) => os.name(h))) });
  const cls = "ev-card" + (compact ? " compact" : "") + (p === "cancelled" ? " off" : "") + (e.id === looking ? " on" : "");
  if (compact)
    return (
      <div className="ev-item">
        <a className={cls} href={go} onClick={open(e.id)}>
          <span className="ev-card-t">{time}</span>
          <strong>{e.title || t("未命名")}</strong>
          <span className="ev-card-m">{by}</span>
          {e.place ? (
            <span className="ev-card-m">
              <Raw html={PIN} />
              {e.place}
            </span>
          ) : null}
          {tags.length ? <span className="ev-tags">{tags}</span> : null}
        </a>
      </div>
    );
  return (
    <div className="ev-item">
      <a className={cls} href={go} onClick={open(e.id)}>
        <span className="ev-card-b">
          <span className="ev-card-t">{time}</span>
          <strong>{e.title || t("未命名")}</strong>
          <span className="ev-card-m ev-card-hosts">
            {e.src ? faces.map((f) => <FaceIcon key={faceKey(f)} f={f} size={18} />) : hosts.map((h) => <Raw key={h} html={sigil(h, 18)} />)}
            {by}
          </span>
          {e.place ? (
            <span className="ev-card-m">
              <Raw html={PIN} />
              {e.place}
            </span>
          ) : null}
          {how ? <span className="ev-card-m ev-how">{how}</span> : null}
          {tags.length ? <span className="ev-tags">{tags}</span> : null}
          {why ? (
            <span className="ev-card-m ev-why" title={e.why}>
              {why === "off" ? t("撤回原因：{why}", { why: e.why }) : t("驳回原因：{why}", { why: e.why })}
            </span>
          ) : null}
          {said ? (
            <span className="ev-card-m ev-why" title={said.why || undefined}>
              {decisionText(said)}
            </span>
          ) : null}
        </span>
        <Poster e={e} kind="thumb" os={os} cover={api.coverOf(e)} />
      </a>
      {acts ? (
        <nav className="ev-acts">
          {acts.map(([href, n]) => (
            <a key={href} href={href}>
              {n}
            </a>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

function Timeline({
  items,
  tz,
  now,
  card,
  months = false,
  compact = false,
}: {
  items: Ev[];
  /* 按哪个时区分日子：你的活动是这台设备的，城的日历是 zoneOf 那个 */
  tz: string;
  now: number;
  card: (e: Ev) => ReactNode;
  /* 往期的：每个月前面一个带年的月份 */
  months?: boolean;
  compact?: boolean;
}) {
  /* 明天：今天的日子加一天（按日历算，不是现在加 24 小时，夏令时那天不会跳过一天） */
  const today = wall(now, tz).key,
    tomorrow = new Date(Date.parse(today + "T12:00Z") + 24 * HOUR).toISOString().slice(0, 10);
  const out = [];
  let last = "";
  for (const e of items) {
    const w = wall(e.start, tz);
    if (months && w.key.slice(0, 7) !== last.slice(0, 7))
      out.push(
        <h3 key={"m" + w.key.slice(0, 7)} className="ev-month">
          {monthLabel(w)}
        </h3>,
      );
    if (w.key !== last) {
      /* 今天、明天后面跟完整的日子；别的天是日子后面跟星期 */
      const rel = w.key === today ? t("今天") : w.key === tomorrow ? t("明天") : "";
      out.push(
        <div key={"d" + w.key} className={"ev-day" + (w.key === today ? " now" : "")}>
          <b>{rel || mdLabel(w)}</b>
          <span>{rel ? dayLabel(w) : weekday(w.wd)}</span>
        </div>,
      );
      last = w.key;
    }
    out.push(card(e));
  }
  return <div className={"ev-tl" + (compact ? " compact" : "")}>{out}</div>;
}
