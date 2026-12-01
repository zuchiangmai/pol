import type { InternalRoute } from "@pol/contract/routes";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { PageBar } from "@pol/ui-kit/page-bar";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { CalendarDays, ExternalLink, MapPin } from "lucide-react";
import { Fragment, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { cityFor, designOf } from "./ai.ts";
import { BlockPage, type MinutesOk, named, sharerName } from "./block.tsx";
import { EventsPage } from "./events.tsx";
import type { ArchiveFace, ArchiveProps, Dropped, Names, T } from "./face.ts";
import { Items, useShelf } from "./items.tsx";
import { BlockLayer } from "./layer.tsx";
import { withCityName } from "./lib/city-name.ts";
import { hourOf, mdLabel, wall, weekday, zoneOk } from "./lib/ev.ts";
import { addFiles, addPaste, type IntakeItem } from "./lib/intake.ts";
import { canSelect } from "./lib/pick.ts";
import { spaceOf } from "./lib/shelf.ts";
import { viewOnly } from "./lib/shut.ts";
import { wallOf } from "./lib/wall.ts";
import { CityMark, Editable, Meta, PlusIcon } from "./parts.tsx";
import { SelectBar, SelectButton, useSelecting } from "./select.tsx";
import { type Ask, type SheetAsk, Sheets } from "./sheets.tsx";
import { Side } from "./side.tsx";
import { SetPart, SpacePage, type SpaceTabs } from "./space.tsx";
import { type TidyApi, TidyFooter } from "./tidy.tsx";
import "@pol/ui-kit/kiln.css";
import "./archive.css";

const ID = /^[0-9a-f]{64}$/;
const WIDE = 700;
const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

export function ArchivePage(props: ArchiveProps): ReactNode {
  const { useArchive, usePref, useNames, useApps, useCity, useFile, useStore, actions, renderFactorySlot, go, toast, sub, t } = props;
  const read = useArchive((a) => a);
  const closed = useCity((c) => c.closed !== undefined);
  const shellName = useCity((c) => c.name);
  const thisCity = t("本城", { $ctx: "城的名字还没读到时，代替城名" });
  const w = useMemo(() => {
    const named = withCityName(read, shellName, thisCity);
    return closed ? viewOnly(named) : named;
  }, [read, closed, shellName, thisCity]);
  const pref = usePref((p) => p);
  const names = useNames((n) => n);
  const title = useApps((apps) => apps.find((a) => a.name === "archive")?.title ?? "archive");
  const parts = (sub || "").split("/");
  const inChan = parts[0] === "c" && parts[2] === "b" && ID.test(parts[1] ?? "") ? (parts[1] ?? "") : "";
  const kind = inChan ? "b" : (parts[0] ?? "");
  const id = inChan ? (parts[3] ?? "") : (parts[1] ?? "");
  const root = !kind;
  const frame = useRef<HTMLDivElement | null>(null);
  const [measured, setMeasured] = useState<boolean | null>(null);
  useLayoutEffect(() => {
    const f = frame.current;
    if (!f) return undefined;
    const fit = (): void => setMeasured(f.clientWidth >= WIDE);
    fit();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(f);
    return () => ro.disconnect();
  }, []);
  const wide = measured === true;
  const layered = wide && inChan !== "" && w.chans.has(inChan);
  const under = layered ? "c" : kind;
  const underId = layered ? inChan : id;
  const base = layered ? `c/${inChan}` : sub;
  useLayoutEffect(() => {
    void base;
    if (frame.current) frame.current.scrollTop = 0;
  }, [base]);
  const opener = useRef<HTMLElement | null>(null);
  const layeredWas = useRef(layered);
  useEffect(() => {
    const was = layeredWas.current;
    layeredWas.current = layered;
    if (!was || layered) return undefined;
    const el = opener.current;
    const give = (): void => {
      if (el?.isConnected) el.focus({ preventScroll: true });
    };
    give();
    const timer = setTimeout(give, 0);
    return () => clearTimeout(timer);
  }, [layered]);

  const back = (): void => {
    if (layered) {
      const wallAt = `/archive/c/${inChan}`;
      if (props.came() === wallAt) props.back();
      else props.replace(wallAt);
      return;
    }
    const first = kind === "b" ? w.blocks.get(id)?.in[0]?.chan : "";
    const fallback: InternalRoute = inChan ? `/archive/c/${inChan}` : first ? `/archive/c/${first}` : "/archive";
    const to = props.backTo(fallback);
    const came = props.came();
    if (came && (came === to || to === fallback)) props.back();
    else props.replace(to);
  };
  const backRef = useRef(back);
  backRef.current = back;

  const [adding, setAdding] = useState<{ readonly dest: string; readonly n: number; readonly initial?: IntakeItem[] } | null>(null);
  const [sheet, setSheet] = useState<SheetAsk | null>(null);
  const over = useRef(false);
  over.current = !!adding || !!sheet;
  const ask: Ask = (s) => setSheet(s);

  const rootRef = useRef(root);
  rootRef.current = root;
  const { keys } = props;
  useEffect(
    () =>
      keys((e) => {
        if (e.key !== "Escape" || e.defaultPrevented || over.current) return;
        const target = e.target instanceof Element ? e.target : null;
        if (target?.closest(".ui-sheet")) return;
        const field = target?.closest("input, textarea, select, [contenteditable]");
        if (field) {
          e.stopPropagation();
          if (!(field instanceof HTMLInputElement && field.type === "search" && field.value) && field instanceof HTMLElement) field.blur();
          return;
        }
        if (rootRef.current) return;
        e.preventDefault();
        backRef.current();
      }),
    [keys],
  );
  const toFrom = (e: MouseEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    const from = props.came();
    if (a && !a.getAttribute("target") && from && a.getAttribute("href") === from) {
      e.preventDefault();
      props.back();
    }
  };

  const [picking, setPicking] = useState(false);
  const minutesOk: MinutesOk = (chanId) => {
    const d = designOf(w, chanId, t);
    return d.on || d.off !== null;
  };
  const c = w.here;
  const onNew = (): void => ask({ kind: "channel" });
  const mine = kind === "u" && w.me !== "" && id === w.me;
  const space = root ? spaceOf(pref, w.me, c) : mine ? "me" : null;
  const pickSpace = (to: "me" | "city"): void => {
    void props.setPref("space", to).catch(() => undefined);
    if (!root && to !== space) go("/archive");
  };
  const tabs: SpaceTabs | null = c && w.me !== "" && space ? { on: space, city: c.name, label: title, pick: pickSpace } : null;
  const blockNow = kind !== "b" || measured !== null;
  const who = under === "u" ? id : !wide && space === "me" ? w.me : null;
  const look = useStore((s) => s.look);
  const coldSyncing = !w.read;
  const page = coldSyncing ? (
    <PageSkeleton />
  ) : under === "c" ? (
    <Channel
      key={`c/${underId}`}
      w={w}
      id={underId}
      names={names}
      ask={ask}
      setPicking={setPicking}
      minutesOk={minutesOk}
      closed={closed}
      face={props}
      useStore={useStore}
      actions={actions}
      wide={wide}
      {...(props.loadTapes ? { loadTapes: props.loadTapes } : {})}
      useFile={useFile}
      t={t}
    />
  ) : under === "b" ? (
    blockNow ? (
      <BlockPage
        key={`b/${id}`}
        w={w}
        id={id}
        inChan={inChan}
        layered={false}
        names={names}
        back={back}
        ask={ask}
        minutesOk={minutesOk}
        closed={closed}
        face={props}
        toast={toast}
        useFile={useFile}
        t={t}
      />
    ) : null
  ) : under === "events" ? (
    <EventsPage key="events" w={w} wide={wide} useStore={useStore} actions={actions} names={names} useFile={useFile} t={t} />
  ) : (
    <SpacePage
      key={under === "u" ? `u/${id}` : "home"}
      w={w}
      who={who}
      tabs={wide ? null : tabs}
      canNew={!closed && (who !== null ? who === w.me : !c || !!c.member)}
      onNew={onNew}
      loadTapes={props.loadTapes}
      loadReports={props.loadReports}
      useStore={useStore}
      actions={actions}
      ask={ask}
      setPicking={setPicking}
      wide={wide}
      names={names}
      useFile={useFile}
      t={t}
    />
  );
  const chan = under === "c" ? w.chans.get(underId) : undefined;
  const addHere = chan?.may.add ? chan.id : undefined;
  const canAddSome = w.dests.some((d) => d.open);
  const add =
    under !== "b" && (under !== "u" || mine) && (addHere || canAddSome)
      ? () => setAdding((was) => ({ dest: addHere ?? "", n: (was?.n ?? 0) + 1 }))
      : null;
  const addButton = add ? (
    <button type="button" className="ar-add-b" data-add={addHere || ""} onClick={add}>
      <PlusIcon />
      <span>{t("添加素材")}</span>
    </button>
  ) : null;
  const dropHere = wide && !layered && addHere ? addHere : "";
  const dropTo = useRef(dropHere);
  dropTo.current = dropHere;
  const [hint, setHint] = useState(false);
  const dropSeq = useRef(0);
  const takeDropped = (got: Dropped): void => {
    const dest = dropTo.current;
    if (!dest || over.current) return;
    const newId = (): string => `d${dropSeq.current++}`;
    const initial = got.files.length ? addFiles([], got.files, newId, props.preview) : addPaste([], got.text, newId);
    if (initial.length) setAdding((was) => ({ dest, n: (was?.n ?? 0) + 1, initial }));
  };
  const takeRef = useRef(takeDropped);
  takeRef.current = takeDropped;
  const { drops } = props;
  useEffect(
    () => drops({ want: () => dropTo.current !== "" && !over.current, over: setHint, take: (got) => takeRef.current(got) }),
    [drops],
  );
  const unpreview = useRef(props.unpreview);
  unpreview.current = props.unpreview;
  useEffect(() => {
    const made = adding?.initial?.flatMap((i) => (i.src ? [i.src] : [])) ?? [];
    return () => {
      for (const u of made) unpreview.current(u);
    };
  }, [adding]);
  const homeActs = wide && addButton ? addButton : null;
  const plain = (
    <PageBar title={title} picture={null} back={{ label: t("返回桌面"), go: () => go("/") }} {...(homeActs ? { actions: homeActs } : {})} />
  );
  const cityBar = root
    ? renderFactorySlot(
        "city.bar",
        { title, picture: { app: { icon: "p-shelves", color: "clay" } }, ...(homeActs ? { actions: homeActs } : {}) },
        { fallback: plain },
      )
    : null;
  const cityLine = root ? renderFactorySlot("city.line", {}) : null;
  const bar = useRef<HTMLElement | null>(null);
  const hasAdd = !!add;
  useLayoutEffect(() => {
    void c?.id;
    void c?.name;
    void root;
    void hasAdd;
    const b = bar.current;
    if (!b) return undefined;
    const fit = (): void => {
      b.classList.remove("tight");
      b.classList.add("measure");
      const tight = b.scrollWidth > b.clientWidth + 1;
      b.classList.remove("measure");
      b.classList.toggle("tight", tight);
    };
    fit();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(fit);
    ro.observe(b);
    return () => ro.disconnect();
  }, [c?.id, c?.name, root, hasAdd]);

  const addApi: AddApi = useMemo(
    () => ({
      dests: (keep) => w.dests.filter((d) => d.open || d.id === keep),
      have: (chanId) => {
        const x = w.chans.get(chanId);
        if (!x) return [];
        return x.list
          .map((k) => (k.block !== undefined ? w.blocks.get(k.block) : undefined))
          .filter((b): b is Block => !!b && b.kind === "link" && b.may.see)
          .map((b) => b.url);
      },
      card: props.card,
      addItem: props.add,
      me: w.me,
      people: (chanId) => {
        const x = w.chans.get(chanId);
        return named([...new Set([w.me, ...(x && x.city !== "" ? w.residents : [])].filter((p) => p !== ""))], w.me, names);
      },
      sharerName: (s) => sharerName(s, names),
      preview: props.preview,
      unpreview: props.unpreview,
    }),
    [w, names, props.card, props.add, props.preview, props.unpreview],
  );
  const tidyApi: TidyApi = {
    on: pref.tidy !== false,
    setOn: (on) => void props.setPref("tidy", on).catch(() => undefined),
    able: (dest) => {
      const city = cityFor(w, dest);
      return city !== "" && w.residents.includes(w.me) && city === w.ai;
    },
    run: (dest, items, texts, ok) => props.tidy(cityFor(w, dest), items, texts, ok),
    firstPage: props.firstPage,
  };
  const onFrame = (e: MouseEvent<HTMLDivElement>): void => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (a instanceof HTMLElement) opener.current = a;
    toFrom(e);
  };
  const layerChan = layered ? w.chans.get(inChan) : undefined;
  const layerCells = useMemo(() => (layerChan ? wallOf(w, layerChan) : []), [w, layerChan]);
  const layerView = useStore((s) => s.chanViews[inChan] ?? "all");
  const layerShelf = useShelf({ w, cells: layerCells, shelf: `c/${inChan}`, chosen: layerView, wide, c: layerChan, names, useStore, t });
  const layerSeq = useMemo(() => layerShelf.shown.map((x) => x.b.id), [layerShelf.shown]);
  const layer = layerChan ? (
    <BlockLayer
      w={w}
      chan={layerChan}
      seq={layerSeq.includes(id) ? layerSeq : [id]}
      id={id}
      close={back}
      replace={props.replace}
      onClick={toFrom}
      t={t}
    >
      <BlockPage
        key={`b/${id}`}
        w={w}
        id={id}
        inChan={inChan}
        layered
        names={names}
        back={back}
        ask={ask}
        minutesOk={minutesOk}
        closed={closed}
        face={props}
        toast={toast}
        useFile={useFile}
        t={t}
      />
    </BlockLayer>
  ) : null;
  return (
    <>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents lint/a11y/noStaticElementInteractions: a click on a link inside the archive, heard on its way up */}
      <div className="frame ar-frame" ref={frame} onClick={onFrame} inert={layered}>
        {cityBar}
        {cityLine}
        {root ? null : (
          <header className="ar-bar" ref={bar}>
            <button type="button" className="home ghost" aria-label={t("返回", { $ctx: "按钮：回到上一页" })} onClick={back}>
              <Chevron />
            </button>
            <h1>{title}</h1>
            {c ? (
              <span className="ar-city">
                <CityMark c={c} size={18} />
                {c.name}
              </span>
            ) : null}
            <span className="grow" />
            {addButton}
          </header>
        )}
        {wide ? (
          <div className="ar-shell">
            <Side
              w={w}
              at={
                root
                  ? { to: look.loose ? "loose" : "all" }
                  : under === "u" || under === "c"
                    ? { to: under, id: underId }
                    : under === "events"
                      ? { to: "events" }
                      : { to: "" }
              }
              canNew={!closed && (!c || !!c.member)}
              onNew={onNew}
              actions={actions}
              t={t}
            />
            <div className="ar">{page}</div>
          </div>
        ) : (
          <div className={add && !picking ? "ar has-fab" : "ar"}>
            {page}
            {add && !picking ? (
              <div className="ar-fab">
                <button type="button" className="btn primary" data-add={addHere || ""} onClick={add}>
                  <PlusIcon />
                  {t("添加素材")}
                </button>
              </div>
            ) : null}
          </div>
        )}
        {adding && !closed ? (
          <AddSheet
            key={adding.n}
            api={addApi}
            dest={adding.dest}
            {...(adding.initial ? { initial: adding.initial } : {})}
            onClose={() => setAdding(null)}
            onSee={(to) => {
              setAdding(null);
              go(`/archive/c/${to}`);
            }}
            footer={(tray) => <TidyFooter api={tidyApi} {...tray} t={t} />}
            t={t}
          />
        ) : null}
        <Sheets
          open={closed ? null : sheet}
          w={w}
          names={names}
          face={props}
          close={() => setSheet(null)}
          go={go}
          toast={toast}
          useFile={useFile}
          t={t}
        />
      </div>
      {hint && dropHere && !adding && !sheet ? (
        <div className="ar-drop" aria-hidden="true">
          <span>{t("拖入文件，或粘贴网址和文字")}</span>
        </div>
      ) : null}
      {layer}
    </>
  );
}

const setsOf = (w: Archive): Chan[] => [...w.chans.values()].filter((x) => x.kind === "set" && x.may.add);

function Channel({
  w,
  id,
  names,
  ask,
  setPicking,
  minutesOk,
  closed,
  face,
  useStore,
  actions,
  wide,
  loadTapes,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly id: string;
  readonly names: Names;
  readonly ask: Ask;
  readonly setPicking: (on: boolean) => void;
  readonly minutesOk: MinutesOk;
  readonly closed: boolean;
  readonly face: Pick<ArchiveFace, "edit" | "setStatus"> & Pick<ArchiveProps, "toast">;
  readonly useStore: ArchiveProps["useStore"];
  readonly actions: ArchiveProps["actions"];
  readonly wide: boolean;
  readonly loadTapes?: ArchiveFace["loadTapes"];
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const chosen = useStore((s) => s.chanViews[id] ?? "all");
  const c = w.chans.get(id);
  const cells = useMemo(() => (c ? wallOf(w, c) : []), [w, c]);
  const shelf = useShelf({ w, cells, shelf: `c/${id}`, chosen, wide, c, names, useStore, t });
  const order = useMemo(() => shelf.shown.map((x) => x.b.id), [shelf.shown]);
  const select = useSelecting(order, wide, setPicking);
  if (!c) return <p className="ar-none">{ID.test(id) ? t("正在载入…") : t("活动或专题不存在")}</p>;
  const e = c.kind === "event" ? c.ev : undefined;
  const own = c.by === w.me && !e;
  const mine = own && !closed;
  const add = c.may.add;
  const save =
    (key: string) =>
    async (v: string): Promise<boolean | string> => {
      try {
        await face.edit("c", c.id, key, v);
        return true;
      } catch (x) {
        return said(x);
      }
    };
  const run = (fn: () => Promise<void>) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      face.toast(said(x), true);
    }
  };
  const inSets = c.in.map((x) => w.chans.get(x.chan)).filter((s): s is Chan => !!s);
  const sel = select.sel;
  const hidden = cells.filter((x) => x.b.state === "hide").length;
  const who = c.kind === "set" ? t("仅协调者可添加") : c.status === "open" ? t("所有人可添加") : t("仅创建者可添加");
  const owner = <a href={`/archive/u/${c.by}`}>{names.of(c.by)}</a>;
  const title = mine ? (
    <Editable
      as="span"
      className="ar-title-in"
      data-edit="title"
      value={c.title}
      onSave={save("title")}
      ph={t("专题名称")}
      max={80}
      t={t}
    />
  ) : (
    c.title || t("未命名")
  );
  const at = e ? wall(e.start, e.tz) : null;
  const when = e && at ? `${mdLabel(at)} ${weekday(at.wd)} ${hourOf(at)}${zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""}` : "";
  const hiddenN = hidden ? (
    <span key="hid" className="ar-hid-n">
      {t("已隐藏 {n}", { n: hidden })}
    </span>
  ) : null;
  const host = e?.host ? <span key="host">{t("主办 {name}", { name: names.of(e.host) })}</span> : null;
  const sets = inSets.length ? (
    <span key="sets" className="ar-wh-in">
      {t("收入于")}{" "}
      {inSets.map((s, i) => (
        <Fragment key={s.id}>
          {i ? t("、", { $ctx: "并列的几个名字之间的分隔号" }) : ""}
          <a href={`/archive/c/${s.id}`}>{s.title}</a>
        </Fragment>
      ))}
    </span>
  ) : null;
  const meta = (
    <Meta
      items={
        e
          ? [
              when ? (
                <span key="when" className="ar-wh-f">
                  <CalendarDays aria-hidden="true" />
                  {when}
                </span>
              ) : null,
              e.place ? (
                <span key="place" className="ar-wh-f">
                  <MapPin aria-hidden="true" />
                  {e.place}
                </span>
              ) : null,
              host,
              sets,
              hiddenN,
            ]
          : [t("专题", { $ctx: "种类：这一个是专题" }), who, owner, sets, hiddenN]
      }
    />
  );
  const about = e ? null : mine ? (
    <Editable
      as="p"
      className="ar-about"
      data-edit="about"
      value={c.about}
      onSave={save("about")}
      ph={t("专题简介")}
      max={400}
      multi
      t={t}
    />
  ) : c.about ? (
    <p className="ar-about">{c.about}</p>
  ) : null;
  const has = cells.length || c.list.some((x) => x.sub);
  const selectable = canSelect({ cells: cells.length, add, dests: w.dests.length });
  return (
    <>
      <header className="ar-wh">
        <nav className="ar-crumb" aria-label={t("位置")}>
          <a href="/archive">{t("档案馆")}</a>
          <Chevron />
          <span>{e ? t("活动") : t("专题", { $ctx: "种类：这一个是专题" })}</span>
        </nav>
        <div className="ar-wh-top">
          <h2 className="ar-title">{title}</h2>
          <div className="ar-wh-act">
            {e ? (
              <a className="btn" href={`/events/${c.id}`}>
                <ExternalLink aria-hidden="true" />
                {t("活动页面")}
              </a>
            ) : null}
            {c.kind === "channel" && mine ? (
              // biome-ignore lint/a11y/useButtonType: V0.2's markup, kept: no form around it, so a button with no type does nothing more
              <button className="btn" onClick={run(() => face.setStatus(c.id, c.status === "open" ? "closed" : "open"))}>
                {c.status === "open" ? t("改为仅本人可添加") : t("改为所有人可添加")}
              </button>
            ) : null}
            {c.kind !== "set" && setsOf(w).length ? (
              // biome-ignore lint/a11y/useButtonType: V0.2's markup, kept (see above)
              <button className="btn" onClick={() => ask({ kind: "connect", target: c.id })}>
                {t("收入专题")}
              </button>
            ) : null}
            {closed && (own || w.here?.member) ? <p className="ar-none-s ar-shut">{t("这座城已关闭，不能再添加或更改内容。")}</p> : null}
          </div>
        </div>
        <div className="ar-wh-line">{meta}</div>
        {about}
      </header>
      {cells.length ? (
        <Items
          shelf={shelf}
          w={w}
          c={c}
          wide={wide}
          from={!e}
          look={(v) => actions.setChanView(id, v)}
          pick={sel ? select.pick : undefined}
          sel={sel}
          tools={selectable ? <SelectButton s={select} t={t} /> : null}
          empty={t("当前筛选下暂无素材")}
          {...(loadTapes ? { loadTapes } : {})}
          actions={actions}
          names={names}
          useFile={useFile}
          t={t}
        />
      ) : null}
      <SetPart w={w} c={c} wide={wide} names={names} useFile={useFile} t={t} />
      {has ? null : <p className="ar-none">{e ? t("本场活动暂无内容") : t("此专题暂无内容")}</p>}
      {sel ? (
        <SelectBar
          n={sel.size}
          addTo={
            w.dests.length
              ? () => {
                  ask({ kind: "addTo", ids: [...sel] });
                  select.stop();
                }
              : null
          }
          stop={select.stop}
          t={t}
        >
          {add ? (
            <Button
              disabled={!sel.size}
              onClick={() => {
                ask({ kind: "poster", chan: c.id, ids: [...sel] });
                select.stop();
              }}
            >
              {t("制作海报")}
            </Button>
          ) : null}
          {add && minutesOk(c.id) ? (
            <Button
              disabled={!sel.size}
              onClick={() => {
                ask({ kind: "minutes", chan: c.id, ids: [...sel] });
                select.stop();
              }}
            >
              {t("生成纪要")}
            </Button>
          ) : null}
        </SelectBar>
      ) : null}
    </>
  );
}
