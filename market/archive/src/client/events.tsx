import { fmt } from "@pol/ui/helpers";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@pol/ui-kit/select";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import {
  AlignLeft,
  ArrowDownUp,
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  FileText,
  Film,
  Image,
  LayoutGrid,
  Link2,
  List,
  type LucideIcon,
  MapPin,
  Mic,
  NotebookText,
  UserRound,
} from "lucide-react";
import { type ReactNode, useDeferredValue, useMemo, useRef } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { ArchiveProps, Names, T } from "./face.ts";
import { KindIcon, kindsName } from "./home.tsx";
import { hourOf, mdLabel, wall, weekday, ymdLabel, zoneOk } from "./lib/ev.ts";
import { type EvRow, type EvSort, type EvWhen, eventRows, pageOf, pagerOf, pickEvents, whenCounts } from "./lib/evlist.ts";
import { linkParts } from "./lib/link.ts";
import { chanHref } from "./lib/routes.ts";
import { cityRows, restCount } from "./lib/shelf.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import { countsOf, kindOf, roleOf, type WallCell } from "./lib/wall.ts";
import { when as addedAt } from "./lib/when.ts";
import { docLabel } from "./sections.tsx";
import { Face } from "./wall.tsx";

type UseFile = ArchiveProps["useFile"];
type Wall = ReturnType<typeof wall>;
const FIND = "events";
const cellOf = (b: Block, c: Chan): WallCell => ({ b, role: roleOf(b, c), kind: kindOf(b), wide: false });

function Thumb({
  b,
  c,
  w,
  useFile,
  t,
}: {
  readonly b: Block;
  readonly c: Chan;
  readonly w: Archive;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const kind = kindOf(b);
  if (kind === "image" || kind === "video" || (kind === "file" && b.pic))
    return <Face cell={cellOf(b, c)} c={c} tapes={w.tapes} reports={w.reports} useFile={useFile} t={t} />;
  const note =
    kind === "audio"
      ? lengthOf(b.dur || 0)
      : kind === "link"
        ? b.site || linkParts(b).host
        : kind === "file"
          ? docLabel(b) || t("文件")
          : "";
  return (
    <span className="ar-evp-ic">
      <KindIcon k={kind === "minutes" ? "report" : kind} />
      {note ? <small>{note}</small> : null}
    </span>
  );
}

const KIND_ICONS: Readonly<Record<string, LucideIcon>> = {
  image: Image,
  video: Film,
  file: FileText,
  link: Link2,
  audio: Mic,
  text: AlignLeft,
  minutes: NotebookText,
};

function Kinds({ items, t }: { readonly items: readonly Block[]; readonly t: T }): ReactNode {
  const counts = countsOf(items.map((b): WallCell => ({ b, role: "plain", kind: kindOf(b), wide: false })));
  return (
    <span className="ar-evp-kinds">
      {counts.map((x) => {
        const Icon = KIND_ICONS[x.kind] ?? AlignLeft;
        return (
          <span key={x.kind} className={`k-${x.kind}`} title={kindsName(x.kind, t)}>
            <Icon aria-hidden="true" />
            <span className="ar-evp-kn">{kindsName(x.kind, t)}</span>
            {fmt.number(x.n)}
          </span>
        );
      })}
    </span>
  );
}

function State({ r, now, t }: { readonly r: EvRow; readonly now: number; readonly t: T }): ReactNode {
  const e = r.ev;
  if (e.state === "cancelled") return <span className="ar-evp-st off">{t("已取消")}</span>;
  if (e.start <= now && now <= Math.max(e.end, e.start)) return <span className="ar-evp-st on">{t("进行中")}</span>;
  return null;
}

const dayOf = (day: Wall, now: number): string => (day.y === new Date(now).getFullYear() ? mdLabel(day) : ymdLabel(day));

const timeOf = (e: EvRow["ev"]): string => {
  const at = wall(e.start, e.tz);
  return `${hourOf(at)}${zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""}`;
};
const dateOf = (e: EvRow["ev"], now: number): string => {
  const at = wall(e.start, e.tz);
  return `${dayOf(at, now)} ${weekday(at.wd)}`;
};

function Facts({ r, now, names }: { readonly r: EvRow; readonly now: number; readonly names: Names }): ReactNode {
  const e = r.ev;
  return (
    <span className="ar-evp-facts">
      <span className="ar-evp-f">
        <CalendarDays aria-hidden="true" />
        {`${dateOf(e, now)} ${timeOf(e)}`}
      </span>
      {e.place ? (
        <span className="ar-evp-f">
          <MapPin aria-hidden="true" />
          {e.place}
        </span>
      ) : null}
      {e.host ? (
        <span className="ar-evp-f">
          <UserRound aria-hidden="true" />
          {names.of(e.host)}
        </span>
      ) : null}
    </span>
  );
}

function EvLine({
  r,
  wide,
  now,
  names,
  w,
  useFile,
  t,
}: {
  readonly r: EvRow;
  readonly wide: boolean;
  readonly now: number;
  readonly names: Names;
  readonly w: Archive;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const e = r.ev;
  const first = r.items[0];
  const thumb = first ? (
    <span className={`ar-evp-th k-${kindOf(first)}`} aria-hidden="true">
      <Thumb b={first} c={r.chan} w={w} useFile={useFile} t={t} />
    </span>
  ) : null;
  const title = (
    <span className="ar-evp-tl">
      <b className="ar-evp-t">{r.chan.title || t("未命名")}</b>
      <State r={r} now={now} t={t} />
    </span>
  );
  if (!wide)
    return (
      <a className="ar-evp-li" href={chanHref(w, r.chan)} data-chan={r.chan.id}>
        {thumb}
        <span className="ar-evp-main">
          {title}
          <span className="ar-evp-sub">
            <CalendarDays aria-hidden="true" />
            <span className="tx">{[`${dateOf(e, now)} ${timeOf(e)}`, e.place].filter(Boolean).join(" · ")}</span>
          </span>
          <span className="ar-evp-foot">
            <Kinds items={r.items} t={t} />
          </span>
        </span>
      </a>
    );
  return (
    <a className="ar-evp-li" href={chanHref(w, r.chan)} data-chan={r.chan.id}>
      <span className="ar-evp-name">
        {thumb}
        {title}
      </span>
      <span className="ar-evp-when">
        <b>{dateOf(e, now)}</b>
        <small>{timeOf(e)}</small>
      </span>
      <span className={e.place ? "ar-evp-c" : "ar-evp-c none"}>{e.place || "—"}</span>
      <span className="ar-evp-c">{e.host ? names.of(e.host) : "—"}</span>
      <Kinds items={r.items} t={t} />
      <span className="ar-evp-c at">{addedAt(r.at, now)}</span>
    </a>
  );
}

function Pager({
  page,
  pages,
  go,
  t,
}: {
  readonly page: number;
  readonly pages: number;
  readonly go: (page: number) => void;
  readonly t: T;
}): ReactNode {
  if (pages < 2) return null;
  return (
    <nav className="ar-evp-pager" aria-label={t("翻页")}>
      <button type="button" disabled={page === 0} aria-label={t("上一页")} onClick={() => go(page - 1)}>
        <ChevronLeft aria-hidden="true" />
      </button>
      {pagerOf(page, pages).map((p) =>
        typeof p === "string" ? (
          <span key={p} className="gap" aria-hidden="true">
            …
          </span>
        ) : (
          <button
            type="button"
            key={p}
            className={p === page ? "on" : ""}
            aria-current={p === page ? "page" : undefined}
            onClick={() => go(p)}
          >
            {fmt.number(p + 1)}
          </button>
        ),
      )}
      <button type="button" disabled={page === pages - 1} aria-label={t("下一页")} onClick={() => go(page + 1)}>
        <ChevronRight aria-hidden="true" />
      </button>
    </nav>
  );
}

function EvCard({
  r,
  now,
  names,
  w,
  useFile,
  t,
}: {
  readonly r: EvRow;
  readonly now: number;
  readonly names: Names;
  readonly w: Archive;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const cover = r.items.slice(0, 4);
  const more = r.items.length - cover.length;
  return (
    <a className="ar-evp-card" href={chanHref(w, r.chan)} data-chan={r.chan.id}>
      <span className={`ar-evp-cover n${cover.length}`} aria-hidden="true">
        {cover.map((b, i) => (
          <span key={b.id} className={`ar-evp-cc k-${kindOf(b)}`}>
            <Thumb b={b} c={r.chan} w={w} useFile={useFile} t={t} />
            {more && i === cover.length - 1 ? <span className="ar-evp-more">+{fmt.number(more)}</span> : null}
          </span>
        ))}
      </span>
      <span className="ar-evp-cap">
        <span className="ar-evp-tl">
          <b className="ar-evp-t">{r.chan.title || t("未命名")}</b>
          <State r={r} now={now} t={t} />
        </span>
        <Facts r={r} now={now} names={names} />
        <Kinds items={r.items} t={t} />
      </span>
    </a>
  );
}

/** The archive's events page: every event of the city with material, to find one by time, a search or its material, and open it. */
export function EventsPage({
  w,
  wide,
  useStore,
  actions,
  names,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly wide: boolean;
  readonly useStore: ArchiveProps["useStore"];
  readonly actions: ArchiveProps["actions"];
  readonly names: Names;
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const find = useStore((s) => s.finds[FIND] ?? "");
  const whenOn = useStore((s) => s.evWhen);
  const sort = useStore((s) => s.evSort);
  const asked = useStore((s) => s.evPage);
  const top = useRef<HTMLDivElement | null>(null);
  const picked = useStore((s) => s.layout);
  const grid = (picked || (wide ? "grid" : "list")) === "grid";
  const q = useDeferredValue(find.trim());
  const hereId = w.here?.id ?? "";
  const member = !!w.here?.member;
  const now = Date.now();
  const rows = useMemo(() => {
    const here = hereId ? { id: hereId, member } : null;
    return eventRows(cityRows(w, { here, me: w.me }));
  }, [w, hereId, member]);
  const rest = useMemo(() => restCount(w, { here: hereId ? { id: hereId, member } : null, now: Date.now() }), [w, hereId, member]);
  const counts = whenCounts(rows, now);
  const shown = useMemo(
    () => pickEvents(rows, { when: whenOn, q, sort, now: Date.now(), hostName: (did) => names.of(did) }),
    [rows, whenOn, q, sort, names],
  );
  const whens: readonly (readonly [EvWhen, string])[] = [
    ["all", t("全部")],
    ["open", t("未结束")],
    ["past", t("已结束")],
  ];
  const sorts: readonly (readonly [EvSort, string])[] = [
    ["start", t("活动时间从新到旧")],
    ["first", t("活动时间从旧到新")],
    ["added", t("最近添加资料")],
    ["most", t("资料最多")],
  ];
  const toSort = (v: string): EvSort => sorts.find(([k]) => k === v)?.[0] ?? "start";
  const at = pageOf(shown.length, asked);
  const onPage = shown.slice(at.from, at.to);
  const turn = (page: number): void => {
    actions.setEvPage(page);
    top.current?.scrollIntoView({ block: "nearest" });
  };
  return (
    <div className="ar-space ar-evp" ref={top}>
      <header className="ar-sp-head flat">
        <h2>{t("全部活动")}</h2>
      </header>
      <div className="ar-tb">
        <span className="ar-tb-n">{q ? t("找到 {n} 场", { n: shown.length }) : t("{n} 场", { n: rows.length })}</span>
        {rows.length ? (
          // biome-ignore lint/a11y/useSemanticElements: a set of choices, as items.tsx's kinds; a fieldset would bring its own frame
          <div className="ar-tb-kinds" role="group" aria-label={t("时间")}>
            {whens.map(([k, label]) => (
              <button
                type="button"
                key={k}
                className={k === whenOn ? "on" : ""}
                aria-pressed={k === whenOn}
                onClick={() => actions.setEvWhen(k)}
              >
                <span>{label}</span>
                <span className="n">{fmt.number(counts[k])}</span>
              </button>
            ))}
          </div>
        ) : null}
        <span className="grow" />
        <label className="ar-tb-find">
          <KindIcon k="search" />
          <input
            type="search"
            value={find}
            placeholder={t("搜索活动名、地点、主办、标签")}
            aria-label={t("搜索活动名、地点、主办、标签")}
            onChange={(e) => {
              actions.setFind(FIND, e.target.value);
              actions.setEvPage(0);
            }}
          />
        </label>
        <Select value={sort} onValueChange={(v) => actions.setEvSort(toSort(v))}>
          <SelectTrigger className="ar-tb-sort" aria-label={t("排序")}>
            <ArrowDownUp aria-hidden="true" />
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {sorts.map(([k, label]) => (
              <SelectItem key={k} value={k}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {/* biome-ignore lint/a11y/useSemanticElements: a segmented control, as parts.tsx's Seg */}
        <div className="ar-tb-lay" role="group" aria-label={t("视图")}>
          <button
            type="button"
            className={grid ? "on" : ""}
            aria-pressed={grid}
            aria-label={t("网格")}
            title={t("网格")}
            onClick={() => actions.setLayout("grid")}
          >
            <LayoutGrid aria-hidden="true" />
          </button>
          <button
            type="button"
            className={grid ? "" : "on"}
            aria-pressed={!grid}
            aria-label={t("列表", { $ctx: "切换：活动一场一行，带日期、时间地点和资料" })}
            title={t("列表", { $ctx: "切换：活动一场一行，带日期、时间地点和资料" })}
            onClick={() => actions.setLayout("list")}
          >
            <List aria-hidden="true" />
          </button>
        </div>
      </div>
      {shown.length ? (
        grid ? (
          <div className="ar-evp-grid">
            {onPage.map((r) => (
              <EvCard key={r.chan.id} r={r} now={now} names={names} w={w} useFile={useFile} t={t} />
            ))}
          </div>
        ) : (
          <div className={`ar-evp-list${wide ? " wide" : ""}`}>
            {wide ? (
              <div className="ar-evp-lh" aria-hidden="true">
                <span>{t("活动")}</span>
                <span>{t("时间")}</span>
                <span>{t("地点")}</span>
                <span>{t("主办")}</span>
                <span>{t("资料")}</span>
                <span>{t("最近更新")}</span>
              </div>
            ) : null}
            {onPage.map((r) => (
              <EvLine key={r.chan.id} r={r} wide={wide} now={now} names={names} w={w} useFile={useFile} t={t} />
            ))}
          </div>
        )
      ) : (
        <p className="ar-none">
          {q ? t("没有找到「{q}」", { q }) : rows.length ? t("这一段时间没有带资料的活动") : t("还没有带资料的活动")}
        </p>
      )}
      {at.pages > 1 ? (
        <div className="ar-evp-foot-bar">
          <span className="ar-evp-range">{t("第 {from}–{to} 场，共 {n} 场", { from: at.from + 1, to: at.to, n: shown.length })}</span>
          <Pager page={at.page} pages={at.pages} go={turn} t={t} />
        </div>
      ) : null}
      {rest ? <p className="ar-rest">{t("另有 {n} 场活动暂无资料", { n: rest })}</p> : null}
    </div>
  );
}
