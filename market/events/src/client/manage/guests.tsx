/* 管理 · 名单（spec #350 的 B4）：这一场的完整名单。每个人一行，状态、签到方式、时间线都取自活动折叠的 people（lib/ev.js），页面不自己数。
   顶上直接加人（主办把有身份的人加进报名，ev/edit 的 guests，算已报名）、导出 CSV（csv.ts）；
   一个人只在一种状态里：待审批、未通过、已通过（又分未签到、已签到）。筛选一排，各带人数，零也写（灰的）：
   全部 ｜ 待审批 · 未通过 · 已通过（未签到 · 已签到，紧跟在已通过后面，小一号）。全部 = 待审批 + 未通过 + 已通过，已通过 = 未签到 + 已签到。
   选着哪一格写在地址里：/manage/guests/<键>（pending、rejected、passed、going、checked，全部不写），概览的「待审批 N」直接链到 pending。
   只有待审批的数是红的（等着主办办，零个不红），别的数是灰的（parts.tsx 的 Count）。六格一直都列，从没开过审批的场次待审批、未通过是零。
   名单是一张表，每一行同一套列，上下对齐（负责人 2026-11-09）：勾选 ｜ 头像、名字（重名的后面带灰的身份号前 8 位）｜ 状态 ｜ 一个时刻
   （已签到的写签到时刻，别的写报名时刻，按这一场的时区；不是今年的才写年份），状态本身是下拉。窄屏时刻折到名字底下。
   签到方式、怎么进的名单（自己报名、主办添加、现场加入，lib/people.ts 的 sourceOf）不在行上，在侧栏名字底下。
   这一场的时区和看的人差得不一样时，名单上面一行「时间按活动时区 GMT±hh:mm 显示」，时刻后面不再带时差。
   点状态打开的菜单和侧栏的下拉一样，只列走得到的：待审批 通过、不通过；未通过 通过；未签到 签到、不通过；
   已签到 撤销签到、不通过（先撤销签到再不通过，两条都留在时间线上）。两处走同一个 act。不通过先弹一张纸，可写原因（选填，最多 200 字，对方看得到）。
   每一格都能勾，勾了的人翻页还在，换筛选、改搜索就清掉；表头的勾选管这一页，整页勾满了、这一格还有别的人，底栏给「选中这一格全部 N 人」。
   勾了人屏幕底部浮出一条批量栏（部件库的 BulkBar），每一步写着勾了的人里有几个办得了、只办那几个，一个都没有的不列：
   通过（待审批、未通过的）· 不通过（待审批、未签到的；已签到的不碰，写明要先撤销签到）· 签到（未签到的，手动，和签到页一样）· 撤销签到（已签到的）。
   一人一条记录，签完一起发一次（模型的 decide、checkInMany、uncheckMany）。批量栏出来时名单底下留出它的高度，盖不住最后一行。
   点一个人的名字打开侧栏：他的每一件事按时刻排（people 的 log：报名、再次报名、取消、通过、不通过和原因、签到和撤销、纪念章），
   左边一栏是什么、谁做的、怎么签的，右边一栏是时刻（同名单一样写）；下面一个状态的下拉。
   名单上面一个搜索框：名字里有这几个字或身份号开头对得上的，只在选着的那一格里找。名单每页 20 人，多了底下翻页。
   顶上一排按钮、名单一张卡（ui.tsx 的 Panel），按钮都是 部件库的 Button，下拉是 部件库的 Select，点状态打开的是 部件库的 Menu */
import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Menu } from "@pol/ui-kit/menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { offsetText } from "@pol/ui-kit/zone-picker";
import { ChevronDown, Download, Search, UserPlus, X } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import { type Ev, type Person, WHY_MAX } from "../../model.ts";
import type { PageProps } from "../event.tsx";
import type { Kit, T } from "../kit.ts";
import { clock, localTz, mdLabel, wall, wallFmt } from "../lib/ev.ts";
import { SHORT_ID, sourceOf, twins } from "../lib/people.ts";
import { Count, Mark, tone } from "../parts.tsx";
import { guestsCsv, KIND } from "./csv.ts";
import { Panel } from "./ui.tsx";

/* 筛选一排：键、字、哪些人算、是不是已通过底下的一档（小一号）。一个人只在一种状态里，所以数加得起来 */
type Filter = { readonly k: string; readonly name: string; readonly has: (p: Person) => boolean; readonly sub?: boolean };
/* 六格一直都列（负责人 2026-11-09）：从没开过审批的场次报了名就是已通过，待审批、未通过就是零 */
const FILTERS = (t: T): Filter[] => [
  { k: "", name: t("全部"), has: () => true },
  { k: "pending", name: t("待审批"), has: (p) => p.status === "pending" },
  { k: "rejected", name: t("未通过", { $ctx: "名单：主办没通过这个人的报名" }), has: (p) => p.status === "rejected" },
  { k: "passed", name: t("已通过", { $ctx: "名单筛选：报名通过了的人" }), has: (p) => p.status === "going" || p.status === "checked" },
  { k: "going", name: t("未签到"), has: (p) => p.status === "going", sub: true },
  { k: "checked", name: t("已签到"), has: (p) => p.status === "checked", sub: true },
];
/* 名单一页几个人：多了分页，页面不一直往下长 */
const PAGE = 20;
/* 一个人现在的状态，和筛选的字一样（名单每一行的小标记、侧栏的下拉都写它） */
const STATE = (t: T): Record<string, string> => ({
  pending: t("待审批"),
  rejected: t("未通过", { $ctx: "名单：主办没通过这个人的报名" }),
  going: t("未签到"),
  checked: t("已签到"),
});
const OK = (t: T) => t("通过", { $ctx: "按钮：通过报名" });
const NO = (t: T) => t("不通过", { $ctx: "按钮：不通过报名" });
const CHECK = (t: T) => t("签到", { $ctx: "按钮：给这个人手动签到" });
const UNCHECK = (t: T) => t("撤销签到");
/* 侧栏下拉、一行的状态菜单：现在这个状态走得到的几步（键、字） */
const NEXT = (t: T): Record<string, [string, string][]> => ({
  pending: [
    ["ok", OK(t)],
    ["no", NO(t)],
  ],
  rejected: [["ok", OK(t)]],
  going: [
    ["check", CHECK(t)],
    ["no", NO(t)],
  ],
  checked: [
    ["uncheck", UNCHECK(t)],
    ["no", NO(t)],
  ],
});
/* 时间线上一件事的字（lib/ev.js 的 people 的 log 的 k） */
const LOG = (t: T): Record<string, string> => ({
  join: t("报名", { $ctx: "来宾详情：报名的时刻" }),
  rejoin: t("再次报名", { $ctx: "来宾详情：取消或没通过以后又报了一次名" }),
  leave: t("取消报名", { $ctx: "来宾详情：本人取消了报名" }),
  add: t("加入名单", { $ctx: "来宾详情：主办把这个人直接加进报名的名单" }),
  drop: t("移出名单", { $ctx: "来宾详情：主办把直接加的人移出了名单" }),
  ok: t("通过", { $ctx: "来宾详情：主办通过报名的时刻" }),
  no: t("不通过", { $ctx: "来宾详情：主办不通过报名的时刻" }),
  check: t("签到", { $ctx: "来宾详情：签到的时刻" }),
  uncheck: t("撤销签到", { $ctx: "来宾详情：主办撤销了这个人的签到" }),
  badge: t("纪念章"),
});
/* 侧栏名字底下写这个人怎么进的名单（lib/people.ts 的 sourceOf） */
const SOURCE = (t: T): Record<string, string> => ({
  self: t("自己报名", { $ctx: "名单上的小标记：本人报的名" }),
  host: t("主办添加", { $ctx: "名单上的小标记：主办直接把这个人加进名单" }),
  door: t("现场加入", { $ctx: "名单上的小标记：没报名，在签到页加入并签到" }),
});
/* 名单一行、侧栏时间线上的时刻：几月几日几点，按这一场的时区；不是今年（按这一场的时区）的才带年份。时差不写在这里，写在名单上面那一行 */
const when = (e: Ev, ts: number, now: number): string => {
  const w = wall(ts, e.tz);
  const day = w.y === wall(now, e.tz).y ? mdLabel(w) : wallFmt(w, { year: "numeric", month: "short", day: "numeric" });
  return `${day} ${clock(w)}`;
};
/* 主办做的事后面写是谁做的；本人报名、取消、纪念章不写 */
const BY_HOST = new Set(["add", "drop", "ok", "no", "check", "uncheck"]);

export function Guests({ k, e, run, part = "" }: PageProps & { readonly part?: string }): ReactNode {
  const { t } = k;
  const filters = FILTERS(t);
  const status = STATE(t);
  const next = NEXT(t);
  /* 选着的那一格取自地址的最后一段，点筛选换地址；认不得的当全部 */
  const on = filters.some((f) => f.k === part) ? part : "";
  const go = (key: string): void => k.go(`/events/${e.id}/manage/guests${key ? `/${key}` : ""}`);
  /* 勾了的人：翻页留着；换筛选、改搜索就清掉，免得批量办了看不见的人 */
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  /* 侧栏里看的那个人 */
  const [open, setOpen] = useState("");
  /* 要不通过的人：有人就弹出写原因的纸 */
  const [no, setNo] = useState<string[]>([]);
  const all = [...e.people.values()];
  const keep = (filters.find((f) => f.k === on) ?? filters[0])?.has ?? (() => true);
  /* 搜人：名字里有这几个字（不分大小写），或者身份号以它开头；只在这一格里找 */
  const [q, setQ] = useState("");
  const want = q.trim().toLowerCase();
  const people = all.filter(keep).filter((p) => !want || k.nameOf(p.who).toLowerCase().includes(want) || p.who.startsWith(want));
  /* 这一格里的第几页；换格子回到第一页，人少了（办完一批）就停在最后一页 */
  const [page0, setPage] = useState(0);
  useEffect(() => {
    void on;
    setSel(new Set());
    setPage(0);
  }, [on]);
  const pages = Math.max(1, Math.ceil(people.length / PAGE)),
    page = Math.min(page0, pages - 1),
    shown = people.slice(page * PAGE, (page + 1) * PAGE);
  const same = twins(
    people.map((p) => p.who),
    (who) => k.nameOf(who),
  );
  /* 勾了的人（只算这一格里列着的）；表头的勾选管这一页 */
  const picked = people.filter((p) => sel.has(p.who));
  const pageOn = shown.length > 0 && shown.every((p) => sel.has(p.who));
  const pageSome = !pageOn && shown.some((p) => sel.has(p.who));
  const flip = (whos: readonly string[], add: boolean): void =>
    setSel((s) => {
      const n = new Set(s);
      for (const who of whos) {
        if (add) n.add(who);
        else n.delete(who);
      }
      return n;
    });
  /* 底栏的每一步只办勾了的人里办得了的那几个，各写人数，一个都没有的不列。不通过不碰已签到的：要先撤销签到 */
  const of = (...st: string[]): string[] => picked.filter((p) => st.includes(p.status)).map((p) => p.who);
  const toOk = of("pending", "rejected"),
    toNo = of("pending", "going"),
    toCheck = of("going"),
    toUncheck = of("checked");
  const held = on === "checked" ? 0 : toUncheck.length;
  const bulk = (fn: (e: Ev, whos: readonly string[]) => Promise<unknown>, whos: readonly string[]): (() => void) =>
    run(async () => {
      await fn(e, whos);
      setSel(new Set());
    });
  /* 已签到的人不通过（只会是侧栏、一行的状态菜单里一个人）：先撤销签到（ev/check 的 undo）再不通过，两条记录 */
  const reject = (why: string): void =>
    run(async () => {
      const checked = no.filter((who) => e.people.get(who)?.status === "checked");
      if (checked.length) await k.a.uncheckMany(e, checked);
      await k.a.decide(e, no, false, why);
      setSel(new Set());
      setNo([]);
    })();
  /* 一个人改状态：侧栏的下拉和名单一行的状态菜单走这一条；不通过先弹写原因的纸 */
  const act = (p: Person, key: string): void =>
    key === "no"
      ? setNo([p.who])
      : run(() => (key === "ok" ? k.a.decide(e, [p.who], true) : key === "check" ? k.a.checkIn(e, p.who, {}) : k.a.uncheck(e, p.who)))();
  const one = e.people.get(open);
  const csv = (): void => {
    const title = (e.title || t("未命名"))
      .replace(/[\\/:*?"<>|]+/g, " ")
      .trim()
      .slice(0, 60);
    const dump = k.a.save(`${t("{title} 名单", { title })}.csv`, guestsCsv(t, e, k.nameOf), "text/csv");
    if (dump) k.open({ kind: "dump", dump });
  };
  return (
    <section className={`ev-guests${picked.length ? " picking" : ""}`}>
      <div className="ev-mbar">
        <Button onClick={() => k.open({ kind: "people", e, key: "guests" })}>
          <UserPlus aria-hidden />
          {t("直接加人")}
        </Button>
        <Button onClick={run(csv)}>
          <Download aria-hidden />
          {t("导出 CSV")}
        </Button>
      </div>
      <div className="ev-filters">
        <fieldset className="ev-seg" aria-label={t("按状态筛选", { $ctx: "名单上的一排筛选" })}>
          {filters.map(({ k: key, name, has, sub }) => {
            const n = all.filter(has).length;
            return (
              <Fragment key={key}>
                <button
                  type="button"
                  className={(key === on ? "on" : "") + (sub ? " sub" : "")}
                  aria-pressed={key === on}
                  onClick={() => go(key)}
                >
                  {name} <Count n={n} due={key === "pending" && n > 0} />
                </button>
                {key === "" ? <span className="ev-seg-bar" aria-hidden /> : null}
              </Fragment>
            );
          })}
        </fieldset>
      </div>
      <Panel className="ev-roster">
        <div className="ev-search">
          <Search aria-hidden />
          <Input
            type="search"
            value={q}
            placeholder={t("搜索名字或身份号")}
            aria-label={t("搜索名字或身份号")}
            onChange={(x) => {
              setQ(x.target.value);
              setPage(0);
              setSel(new Set());
            }}
          />
        </div>
        {offsetText(e.tz) === offsetText(localTz()) ? null : (
          <p className="ev-tz-note">{t("时间按活动时区 {off} 显示", { off: offsetText(e.tz) })}</p>
        )}
        {!people.length ? (
          <p className="ev-panel-empty">{e.people.size ? t("暂无符合的人") : t("暂无报名")}</p>
        ) : (
          <div className="ev-roster-table">
            <div className="ev-roster-th">
              <input
                type="checkbox"
                checked={pageOn}
                ref={(x) => {
                  if (x) x.indeterminate = pageSome;
                }}
                aria-label={t("选中本页")}
                onChange={() =>
                  flip(
                    shown.map((p) => p.who),
                    !pageOn,
                  )
                }
              />
              <span>{t("名字", { $ctx: "名单表头" })}</span>
              <span className="ev-roster-thx">{t("状态")}</span>
              <span className="ev-roster-thx">{t("时间", { $ctx: "名单表头：已签到的是签到时间，其余是报名时间" })}</span>
            </div>
            <ul className="plain ev-roster-rows">
              {shown.map((p) => {
                const ts = (p.status === "checked" ? p.checkAt : null) ?? p.joinAt;
                return (
                  <li key={p.who} className="ev-roster-row" data-testid="guest">
                    <input
                      type="checkbox"
                      checked={sel.has(p.who)}
                      aria-label={k.nameOf(p.who)}
                      onChange={() => flip([p.who], !sel.has(p.who))}
                    />
                    <button type="button" className="ev-who ev-who-b" onClick={() => setOpen(p.who)}>
                      <Mark who={p.who} size={28} />
                      <span className="ev-name">{k.nameOf(p.who)}</span>
                      {same.has(p.who) ? <span className="mono ev-id">{p.who.slice(0, SHORT_ID)}</span> : null}
                    </button>
                    {/* 状态本身就是下拉（像 Linear、Notion 的状态格）：点开只列走得到的几步 */}
                    <Menu
                      trigger={
                        <button
                          type="button"
                          className={`ev-tag ev-pill ${tone(p.status === "going" ? "unchecked" : p.status)}`}
                          aria-label={t("{name}：{state}，点开修改状态", { name: k.nameOf(p.who), state: status[p.status] })}
                        >
                          {status[p.status]}
                          <ChevronDown aria-hidden />
                        </button>
                      }
                      items={(next[p.status] ?? []).map(([key, label]) => ({ label, danger: key === "no", onSelect: () => act(p, key) }))}
                    />
                    <span className="m ev-at">{ts !== null ? when(e, ts, k.now) : ""}</span>
                  </li>
                );
              })}
            </ul>
          </div>
        )}
        {pages > 1 ? (
          <nav className="ev-pager" aria-label={t("名单分页")}>
            <Button disabled={page === 0} onClick={() => setPage(page - 1)}>
              {t("上一页")}
            </Button>
            <span className="meta">{t("第 {p} / {n} 页", { p: page + 1, n: pages })}</span>
            <Button disabled={page >= pages - 1} onClick={() => setPage(page + 1)}>
              {t("下一页")}
            </Button>
          </nav>
        ) : null}
      </Panel>
      {picked.length ? (
        <BulkBar
          label={t("已选 {n} 人", { n: picked.length })}
          clearLabel={t("取消选择")}
          onClear={() => setSel(new Set())}
          extra={
            pages < 2 ? null : picked.length === people.length ? (
              t("已选中这一格全部 {n} 人", { n: people.length })
            ) : pageOn ? (
              <Button variant="ghost" onClick={() => setSel(new Set(people.map((p) => p.who)))}>
                {t("选中这一格全部 {n} 人", { n: people.length })}
              </Button>
            ) : null
          }
        >
          {toOk.length ? (
            <Button variant="primary" onClick={bulk((x, whos) => k.a.decide(x, whos, true), toOk)}>
              {t("通过（{n}）", { n: toOk.length, $ctx: "批量按钮：通过勾了的人里待审批、未通过的几个" })}
            </Button>
          ) : null}
          {toNo.length ? (
            <Button onClick={() => setNo(toNo)}>
              {t("不通过（{n}）", { n: toNo.length, $ctx: "批量按钮：不通过勾了的人里待审批、未签到的几个" })}
            </Button>
          ) : null}
          {toCheck.length ? (
            <Button variant="primary" onClick={bulk(k.a.checkInMany, toCheck)}>
              {t("签到（{n}）", { n: toCheck.length, $ctx: "批量按钮：给勾了的人里未签到的几个手动签到" })}
            </Button>
          ) : null}
          {toUncheck.length ? (
            <Button onClick={bulk(k.a.uncheckMany, toUncheck)}>{t("撤销签到（{n}）", { n: toUncheck.length })}</Button>
          ) : null}
          {held ? <span className="ev-bulk-note">{t("已签到的 {n} 人需先撤销签到", { n: held })}</span> : null}
        </BulkBar>
      ) : null}
      {one ? <Guest k={k} e={e} p={one} close={() => setOpen("")} act={(key) => act(one, key)} /> : null}
      {no.length ? <NoSheet k={k} whos={no} close={() => setNo([])} go={reject} /> : null}
    </section>
  );
}

/* 不通过前问一句：可写原因（选填，框不变大小，最多 200 字，数着），写了的对方看得到 */
function NoSheet({
  k,
  whos,
  close,
  go,
}: {
  readonly k: Kit;
  readonly whos: readonly string[];
  readonly close: () => void;
  readonly go: (why: string) => void;
}): ReactNode {
  const { t } = k;
  const [why, setWhy] = useState("");
  const title = whos.length === 1 ? t("不通过「{name}」？", { name: k.nameOf(whos[0] ?? "") }) : t("不通过 {n} 人？", { n: whos.length });
  return (
    <Sheet
      open
      onOpenChange={(on) => (on ? null : close())}
      title={title}
      closeLabel={t("关闭")}
      actions={
        <>
          <Button variant="ghost" onClick={close}>
            {t("取消")}
          </Button>
          <Button variant="danger" onClick={() => go(why)}>
            {NO(t)}
          </Button>
        </>
      }
    >
      <Textarea
        className="ev-no-why"
        label={t("原因（选填）", { $ctx: "不通过报名时写给对方的原因" })}
        maxLength={WHY_MAX}
        rows={4}
        value={why}
        onChange={(x) => setWhy(x.target.value)}
      />
      <p className="ev-no-hint">
        <span>{t("对方会看到", { $ctx: "不通过的原因会给报名的人看" })}</span>
        <span className="m">{`${why.length}/${WHY_MAX}`}</span>
      </p>
    </Sheet>
  );
}

/* 一个人的侧栏：名字底下一行怎么进的名单、怎么签的到；时间线一行一件事，左边什么、谁做的、怎么签的（不通过的原因在底下），右边时刻；
   下面一个状态的下拉，只列走得到的几步，选了交给名单的 act（和一行的状态菜单同一条） */
function Guest({
  k,
  e,
  p,
  close,
  act,
}: {
  readonly k: Kit;
  readonly e: Ev;
  readonly p: Person;
  readonly close: () => void;
  readonly act: (key: string) => void;
}): ReactNode {
  const { t } = k;
  const words = LOG(t);
  const kind = KIND(t);
  const from = sourceOf(p.log);
  const name = k.nameOf(p.who);
  const state = STATE(t);
  const how = [from ? SOURCE(t)[from] : "", p.kind ? kind[p.kind] : ""].filter(Boolean);
  return (
    <aside className="ev-guest" aria-label={name}>
      <div className="row ev-who">
        <Mark who={p.who} size={40} />
        <h3>{name}</h3>
        <Button variant="ghost" className="ev-guest-x" aria-label={t("关闭")} onClick={close}>
          <X aria-hidden />
        </Button>
      </div>
      {how.length ? <p className="m ev-guest-how">{how.join(" · ")}</p> : null}
      <ul className="plain ev-guest-log">
        {p.log.map((x) => (
          <li key={`${x.at}:${x.k}:${x.by}`}>
            <span className="ev-guest-what">
              <b>{words[x.k]}</b>
              {BY_HOST.has(x.k) ? ` · ${k.nameOf(x.by)}` : null}
              {x.how ? ` · ${kind[x.how]}` : null}
            </span>
            <span className="m ev-guest-at">{when(e, x.at, k.now)}</span>
            {x.why ? (
              <span className="ev-guest-why" dir="auto">
                {x.why}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <Select value="" onValueChange={act}>
        <SelectTrigger className="ev-guest-st" aria-label={t("状态")}>
          <SelectValue placeholder={state[p.status]} />
        </SelectTrigger>
        <SelectContent align="start">
          {(NEXT(t)[p.status] ?? []).map(([key, label]) => (
            <SelectItem key={key} value={key}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </aside>
  );
}
