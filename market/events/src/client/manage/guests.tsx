import { isStandIn } from "@pol/app-kit";
import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { Input } from "@pol/ui-kit/input";
import { Menu } from "@pol/ui-kit/menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { Sheet } from "@pol/ui-kit/sheet";
import { Textarea } from "@pol/ui-kit/textarea";
import { Unsent } from "@pol/ui-kit/unsent";
import { offsetText } from "@pol/ui-kit/zone-picker";
import { ChevronDown, Download, Search, UserPlus, X } from "lucide-react";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { type BatchGuestsOutcome, type Ev, type GuestsInput, type Person, WHY_MAX } from "../../model.ts";
import { eventKeyOf } from "../../select.ts";
import type { PageProps } from "../event.tsx";
import { errorText, evSlug, isAccountHost, type Kit, type T } from "../kit.ts";
import { clock, localTz, mdLabel, wall, wallFmt } from "../lib/ev.ts";
import { SHORT_ID, sourceOf, twins } from "../lib/people.ts";
import { Count, Mark, tone } from "../parts.tsx";
import { exportGuests, KIND } from "./csv.ts";
import { GuestMark, manageHome, Panel, snapOfKit, type Undone, undone } from "./ui.tsx";

type Filter = { readonly k: string; readonly name: string; readonly has: (p: Person) => boolean; readonly sub?: boolean };
const FILTERS = (t: T): Filter[] => [
  { k: "", name: t("全部"), has: () => true },
  { k: "pending", name: t("待审批"), has: (p) => p.status === "pending" },
  { k: "rejected", name: t("未通过", { $ctx: "名单：主办没通过这个人的报名" }), has: (p) => p.status === "rejected" },
  { k: "passed", name: t("已通过", { $ctx: "名单筛选：报名通过了的人" }), has: (p) => p.status === "going" || p.status === "checked" },
  { k: "going", name: t("未签到"), has: (p) => p.status === "going", sub: true },
  { k: "checked", name: t("已签到"), has: (p) => p.status === "checked", sub: true },
];
const PAGE = 20;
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
const undoneHead = (t: T, left: readonly Undone[]): string => {
  const again = left.filter((x) => x.retryable).length;
  if (again === left.length) return t("{n} 人未完成，仍为选中，可再试一次", { n: left.length });
  if (again === 0) return t("{n} 人未完成", { n: left.length });
  return t("{n} 人未完成，其中 {m} 人仍为选中，可再试一次", { n: left.length, m: again });
};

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
});
const SOURCE = (t: T): Record<string, string> => ({
  self: t("自己报名", { $ctx: "名单上的小标记：本人报的名" }),
  host: t("发起人添加"),
  door: t("现场加入", { $ctx: "名单上的小标记：没报名，在签到页加入并签到" }),
});
const when = (e: Ev, ts: number, now: number): string => {
  const w = wall(ts, e.tz);
  const day = w.y === wall(now, e.tz).y ? mdLabel(w) : wallFmt(w, { year: "numeric", month: "short", day: "numeric" });
  return `${day} ${clock(w)}`;
};
const BY_HOST = new Set(["add", "drop", "ok", "no", "check", "uncheck"]);

export function Guests({ k, e, run, part = "" }: PageProps & { readonly part?: string }): ReactNode {
  const { t } = k;
  const filters = FILTERS(t);
  const status = STATE(t);
  const next = NEXT(t);
  const on = filters.some((f) => f.k === part) ? part : "";
  const go = (key: string): void => k.go(`/events/${evSlug(k, e)}/manage/guests${key ? `/${key}` : ""}`);
  const [sel, setSel] = useState<Set<string>>(() => new Set());
  const [open, setOpen] = useState("");
  const [no, setNo] = useState<string[]>([]);
  const [left, setLeft] = useState<readonly Undone[]>([]);
  const all = useMemo(() => [...e.people.values()], [e.people]);
  const tally = useMemo(() => new Map(FILTERS(t).map((f) => [f.k, all.filter(f.has).length])), [all, t]);
  const [q, setQ] = useState("");
  const want = q.trim().toLowerCase();
  const { nameOf } = k;
  const people = useMemo(() => {
    const keep = (FILTERS(t).find((f) => f.k === on) ?? FILTERS(t)[0])?.has ?? (() => true);
    return all.filter((p) => keep(p) && (!want || nameOf(p.who).toLowerCase().includes(want) || p.who.startsWith(want)));
  }, [all, on, want, nameOf, t]);
  const [page0, setPage] = useState(0);
  useEffect(() => {
    void on;
    setSel(new Set());
    setLeft([]);
    setPage(0);
  }, [on]);
  const pages = Math.max(1, Math.ceil(people.length / PAGE)),
    page = Math.min(page0, pages - 1),
    shown = people.slice(page * PAGE, (page + 1) * PAGE);
  const same = useMemo(
    () =>
      twins(
        people.map((p) => p.who),
        (who) => nameOf(who),
      ),
    [people, nameOf],
  );
  const picked = useMemo(() => people.filter((p) => sel.has(p.who)), [people, sel]);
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
  const of = (...st: string[]): string[] => picked.filter((p) => st.includes(p.status)).map((p) => p.who);
  const toOk = of("pending", "rejected"),
    toNo = of("pending", "going"),
    toCheck = of("going"),
    toUncheck = of("checked");
  const held = on === "checked" ? 0 : toUncheck.length;
  const key = eventKeyOf(e);
  const settle = (out: BatchGuestsOutcome): void => {
    const still = undone(k, out);
    setLeft(out.items.length > 1 ? still : []);
    setSel(new Set(still.filter((x) => x.retryable).map((x) => x.who)));
  };
  const bulk = (fn: (input: GuestsInput) => Promise<BatchGuestsOutcome>, whos: readonly string[]): (() => void) =>
    run(async () => settle(await fn({ key, whos })));
  const reject = (why: string): void =>
    run(async () => {
      settle(await k.a.decide({ key, whos: no, decision: "decline", reason: why, uncheck: true }));
      setNo([]);
    })();
  const act = (p: Person, what: string): void =>
    what === "no"
      ? setNo([p.who])
      : run(async () => {
          if (what === "ok") undone(k, await k.a.decide({ key, whos: [p.who], decision: "approve" }));
          else if (what === "check") await k.a.checkIn(e, p.who, {});
          else await k.a.uncheck(e, p.who);
        })();
  const one = e.people.get(open);
  const csv = (): void => {
    const out = exportGuests(t, snapOfKit(k), key, k.nameOf);
    if (!out.ok) {
      k.toast(errorText(out.error), true);
      return;
    }
    const dump = k.a.save(out.data.name, out.data.text, "text/csv");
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
          {filters.map(({ k: key, name, sub }) => {
            const n = tally.get(key) ?? 0;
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
      {left.length ? (
        <div className="ev-undone" role="status">
          <p className="ev-undone-h">{undoneHead(t, left)}</p>
          <ul className="plain">
            {left.map((x) => (
              <li key={x.who}>
                <span className="ev-name">{k.nameOf(x.who)}</span>
                <span className="m">{x.why}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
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
                    <span className="ev-roster-name">
                      <button type="button" className="ev-who ev-who-b" onClick={() => setOpen(p.who)}>
                        <Mark who={p.who} size={28} />
                        <span className="ev-name">{k.nameOf(p.who)}</span>
                        {same.has(p.who) ? <span className="mono ev-id">{p.who.slice(0, SHORT_ID)}</span> : null}
                        <Unsent pending={!!p.pending} />
                      </button>
                      <GuestMark k={k} e={e} who={p.who} at="row" from={`${manageHome(k, e)}/guests`} className="ev-roster-x" />
                    </span>
                    <Menu
                      tone="warm"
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
                      className="ev-sheet"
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
            <Button variant="primary" onClick={bulk((input) => k.a.decide({ ...input, decision: "approve" }), toOk)}>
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
      tone="warm"
      open
      onOpenChange={(on) => (on ? null : close())}
      title={title}
      closeLabel={t("关闭")}
      className="ev-sheet"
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
      {isAccountHost(p.who) && !isStandIn(p.who) ? k.renderSlot("events.person", { did: p.who, variant: "host" }) : null}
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
      <GuestMark k={k} e={e} who={p.who} at="detail" from={`${manageHome(k, e)}/guests`} />
      <Select value="" onValueChange={act}>
        <SelectTrigger className="ev-guest-st" aria-label={t("状态")}>
          <SelectValue placeholder={state[p.status]} />
        </SelectTrigger>
        <SelectContent tone="warm" align="start" className="ev-sheet">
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
