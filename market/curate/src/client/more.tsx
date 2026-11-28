/* 地点和记录两区。
   地点：常用地点写着用过几次；主办们写过、还不是常用地点的列出来，一键加进来。每个地点都能去地图上找（sheets.tsx 的地图那张纸）。
   记录：凭策展的权限签过的，按类别筛；只有一类时不摆筛选，条数写在标题旁（每个数只说一次） */

import { fmt } from "@pol/ui/helpers";
import { type ReactNode, useMemo } from "react";
import { type CurateLog, PLACE_MAX } from "../model.ts";
import { Ico, MAP, Mark } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { clock, mapLinks, placeCounts, placeKey, wall } from "./lib/ev.ts";
import { Find, Head } from "./parts.tsx";

/* ---------- 地点 ---------- */
export function Places({ k }: { readonly k: Kit }): ReactNode {
  const { t, c, evs } = k;
  const text = k.useStore((s) => s.placeDraft);
  const setText = k.ui.setPlaceDraft;
  const counts = useMemo(() => placeCounts(evs), [evs]);
  const used = (p: string): number => counts.find((x) => x.key === placeKey(p))?.n || 0;
  const more = counts.filter((x) => !c.places.some((p) => placeKey(p) === x.key)).slice(0, 8);
  const add = k.run(async () => {
    const v = text.trim();
    if (!v) return;
    await k.a.addPlace(v);
    setText("");
  });
  const map = (p: string): ReactNode =>
    mapLinks(p).length ? (
      <button type="button" className="cu-b sm ghost" onClick={() => k.open({ kind: "map", place: p })}>
        {MAP}
        {t("地图")}
      </button>
    ) : null;
  return (
    <>
      <Head title={t("地点", { $ctx: "策展的一区：这座城的常用地点" })} sub={t("新建活动时可从中选择")} />
      <div className="cu-card cu-flush">
        {c.places.length ? (
          <ul className="cu-rows cu-pad">
            {c.places.map((p) => (
              <li key={p}>
                <span className="cu-ico">
                  <Ico name="pin" size={19} />
                </span>
                <span className="grow" dir="auto">
                  <b>{p}</b>
                  <span className="m">{used(p) ? t("已使用 {n} 次", { n: used(p) }) : t("尚未使用")}</span>
                </span>
                {k.renderSlot(
                  "curate.place",
                  k.owner(`place:${c.id}:${p}`, () => ({ sub: p, city: c.id })),
                )}
                {map(p)}
                {k.closed ? null : (
                  <button
                    type="button"
                    className="cu-b sm ghost"
                    aria-label={t("移除「{place}」", { place: p })}
                    onClick={k.run(() => k.a.removePlace(p))}
                  >
                    <Ico name="x" size={16} />
                  </button>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="cu-empty">{t("暂无常用地点")}</p>
        )}
        {/* A closed city (zumind 0184): its places are listed, and none is added or removed */}
        {k.closed ? null : (
          <form
            className="cu-bar cu-add"
            onSubmit={(ev) => {
              ev.preventDefault();
              void add();
            }}
          >
            <input
              className="field grow"
              value={text}
              maxLength={PLACE_MAX}
              placeholder={t("添加地点")}
              aria-label={t("添加地点")}
              onChange={(ev) => setText(ev.target.value)}
            />
            <button type="submit" className="cu-b sm primary" disabled={!text.trim()}>
              <Ico name="plus" size={16} />
              {t("添加", { $ctx: "按钮：加一个常用地点" })}
            </button>
          </form>
        )}
      </div>
      {more.length ? (
        <div className="cu-card">
          <h3>{t("发起人填写过的地点")}</h3>
          <ul className="cu-rows">
            {more.map((x) => (
              <li key={x.key}>
                <span className="grow" dir="auto">
                  <b>{x.name}</b>
                  <span className="m">{t("已填写 {n} 次", { n: x.n })}</span>
                </span>
                {map(x.name)}
                {k.closed ? null : (
                  <button type="button" className="cu-b sm" onClick={k.run(() => k.a.addPlace(x.name))}>
                    <Ico name="plus" size={15} />
                    {t("添加")}
                  </button>
                )}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </>
  );
}

/* ---------- 记录 ---------- */
const DAY = 86_400_000;
type Kind = CurateLog["kind"];
export function Log({ k, log }: { readonly k: Kit; readonly log: readonly CurateLog[] }): ReactNode {
  const { t, now } = k;
  const f = k.useStore((s) => s.logFilter);
  const setF = k.ui.setLogFilter;
  const q = k.useStore((s) => s.logQuery);
  const setQ = k.ui.setLogQuery;
  const KINDS: Readonly<Record<Kind, string>> = {
    review: t("审核", { $ctx: "记录的类别：通过、驳回、撤回活动" }),
    place: t("地点", { $ctx: "记录的类别：常用地点" }),
    trash: t("删除与恢复"),
  };
  const text = (x: CurateLog): string =>
    x.kind === "review"
      ? x.ok
        ? t("通过「{title}」", { title: x.title })
        : x.off
          ? x.why
            ? t("撤回「{title}」：{why}", { title: x.title, why: x.why })
            : t("撤回「{title}」", { title: x.title })
          : x.why
            ? t("驳回「{title}」：{why}", { title: x.title, why: x.why })
            : t("驳回「{title}」", { title: x.title })
      : x.kind === "place"
        ? t("修改常用地点，现有 {n} 个", { n: x.n })
        : x.on
          ? t("删除「{title}」", { title: x.title })
          : t("恢复「{title}」", { title: x.title });
  const needle = q.trim().toLowerCase();
  const found = needle ? log.filter((x) => k.nameOf(x.by).toLowerCase().includes(needle) || text(x).toLowerCase().includes(needle)) : log;
  const kinds = (Object.entries(KINDS) as [Kind, string][])
    .map(([key, label]) => [key, label, found.filter((x) => x.kind === key).length] as const)
    .filter(([, , n]) => n);
  /* pol: each number once. With one kind there is nothing to pick between: no chips, the count by the title, no kind on each row */
  const many = kinds.length > 1;
  const shown = found.filter((x) => !many || f === "all" || x.kind === f);
  const chips = [["all", t("全部"), found.length] as const, ...kinds];
  const today = wall(now, "").key;
  const yesterday = wall(now - DAY, "").key;
  const rows: ReactNode[] = [];
  let lastDay = "";
  for (const x of shown) {
    const w = wall(x.at, "");
    const d = w.key === today ? t("今天") : w.key === yesterday ? t("昨天") : fmt.date(x.at);
    if (d !== lastDay) {
      rows.push(
        <li key={`d:${w.key}`} className="cu-logday">
          {d}
        </li>,
      );
      lastDay = d;
    }
    rows.push(
      <li key={x.id}>
        <span className="cu-logtime">{clock(w)}</span>
        <Mark id={x.by} size={28} />
        <span className="grow">
          <b>{k.nameOf(x.by)}</b>
          <span className="m cu-wrap" dir="auto">
            {text(x)}
          </span>
        </span>
        {many && f === "all" ? <i className="cu-tag">{KINDS[x.kind]}</i> : null}
        <span className="cu-ok" role="img" title={t("签名已验证")} aria-label={t("签名已验证")}>
          <Ico name="check" size={16} />
        </span>
      </li>,
    );
  }
  return (
    <>
      <Head
        title={t("记录", { $ctx: "策展的一区：凭策展的权限签过的记录" })}
        sub={many || !found.length ? null : t("{n} 条", { n: found.length })}
      >
        {log.length ? <Find t={t} q={q} setQ={setQ} label={t("搜索记录")} /> : null}
      </Head>
      {many ? (
        <div className="cu-chips">
          {chips.map(([key, label, n]) => (
            <button
              key={key}
              type="button"
              className={`cu-chip${f === key ? " on" : ""}`}
              aria-pressed={f === key}
              onClick={() => setF(key)}
            >
              {label}
              <i>{fmt.number(n)}</i>
            </button>
          ))}
        </div>
      ) : null}
      {shown.length ? (
        <div className="cu-card cu-flush">
          <ul className="cu-rows cu-pad cu-log">{rows}</ul>
        </div>
      ) : (
        <p className="cu-empty">{needle ? t("未找到相关的记录") : t("暂无记录")}</p>
      )}
    </>
  );
}
