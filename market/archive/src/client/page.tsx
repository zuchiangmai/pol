/* 档案馆的页面。记录变了、换了城，只重画变了的那几块；添加框里写了一半的字、评论、搜索框里的字、正在改的标题都留着。
   The home is a space page (space.tsx) with two tabs, the city and 「我的」, the city's unless 「我的」 was chosen last on
   this device (the pref `space`); a person's page is a space page too, the person's own with the tabs. On a wide screen
   the tabs and 添加素材 are at the top bar's right, before the shell's own (the owner's polish round, 2026-11-26).
   一场活动、一个专题是同一种页面（这里的 Channel 画页头，wall.tsx 画一面墙）。一件素材（block.tsx）照旧。
   A block opened inside an event or a topic is, on a wide screen, a layer over that page (layer.tsx): the page stays
   drawn underneath, inert, where it was scrolled to.
   样子照这座城别的应用：同一条顶栏、同一套按钮和分段、同一种卡片。
   Every component here is given props and nothing else: the archive, how the person looks and what people are called
   as hooks (useArchive, usePref, useNames), the standard kit (useApps, useFile, go, toast), the actions, and `t` for
   档案馆's words. The six sheets (sheets.tsx) and the add sheet are opened and closed by this page's state. */

import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Chevron } from "@pol/ui-kit/chevron";
import { PageBar } from "@pol/ui-kit/page-bar";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { Fragment, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { cityFor, designOf } from "./ai.ts";
import { BlockPage, type MinutesOk, named, sharerName } from "./block.tsx";
import type { ArchiveFace, ArchiveProps, Dropped, Names, T } from "./face.ts";
import { BlockLayer } from "./layer.tsx";
import { withCityName } from "./lib/city-name.ts";
import { hourOf, mdLabel, wall, weekday, zoneOk } from "./lib/ev.ts";
import { addFiles, addPaste, type IntakeItem } from "./lib/intake.ts";
import { canSelect } from "./lib/pick.ts";
import { spaceOf } from "./lib/shelf.ts";
import { viewOnly } from "./lib/shut.ts";
import { countsOf, shownOf, viewOf, type WallView, wallOf } from "./lib/wall.ts";
import { CityMark, Editable, Kv, Meta, PlusIcon } from "./parts.tsx";
import { SelectBar, SelectButton, useSelecting } from "./select.tsx";
import { type Ask, type SheetAsk, Sheets } from "./sheets.tsx";
import { SetPart, type SpaceLook, SpacePage, SpaceSwitch, type SpaceTabs } from "./space.tsx";
import { type TidyApi, TidyFooter } from "./tidy.tsx";
import { Looks, Wall } from "./wall.tsx";
import "@pol/ui-kit/kiln.css";
import "./archive.css";

const ID = /^[0-9a-f]{64}$/;
/** Where archive.css's wide rules begin (@container app, min-width 700px), in the frame's width. */
const WIDE = 700;
const said = (x: unknown): string => (x instanceof Error ? x.message : String(x));

export function ArchivePage(props: ArchiveProps): ReactNode {
  const { useArchive, usePref, useNames, useApps, useCity, useFile, renderFactorySlot, go, toast, sub, t } = props;
  const read = useArchive((a) => a);
  // A closed city (zumind 0184) can be viewed and not changed: the archive as it holds it, with nothing to add or change.
  const closed = useCity((c) => c.closed !== undefined);
  // The city's name as the shell read it from the city's signed card; the object layer may still hold a stand-in.
  const shellName = useCity((c) => c.name);
  const thisCity = t("本城", { $ctx: "城的名字还没读到时，代替城名" });
  const w = useMemo(() => {
    const named = withCityName(read, shellName, thisCity);
    return closed ? viewOnly(named) : named;
  }, [read, closed, shellName, thisCity]);
  const pref = usePref((p) => p);
  const names = useNames((n) => n);
  // The app's name as the city calls it, as on its tile.
  const title = useApps((apps) => apps.find((a) => a.name === "archive")?.title ?? "archive");
  const parts = (sub || "").split("/");
  /* 像 Are.na：从一场活动、一个专题里点开一件素材，是在那一页里看它 */
  const inChan = parts[0] === "c" && parts[2] === "b" && ID.test(parts[1] ?? "") ? (parts[1] ?? "") : "";
  const kind = inChan ? "b" : (parts[0] ?? "");
  const id = inChan ? (parts[3] ?? "") : (parts[1] ?? "");
  /* 最上一层是首页：左上角回桌面。再往里一层（一场、一件、一个人），左上角是返回 */
  const root = !kind;
  const frame = useRef<HTMLDivElement | null>(null);
  /* How wide the frame is, against archive.css's breakpoint (@container app at 700px): on a wide one a block opened
     inside an event or a topic is a layer over that page (layer.tsx), which stays drawn, and stays where it was
     scrolled to, underneath; on a narrow one it is a page of its own. Null until the frame has been measured (before
     the page is first painted): a block is drawn once that is known, so that it is not drawn first as a page and then
     again in the layer */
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
  /* The page the frame draws: under a layer, the event or topic it was opened over */
  const under = layered ? "c" : kind;
  const underId = layered ? inChan : id;
  /* 换了一页：从顶上看起（回到原来滚到的地方是外壳的事）。A layer opened over a page, or closed, leaves it as it was */
  const base = layered ? `c/${inChan}` : sub;
  useLayoutEffect(() => {
    void base;
    if (frame.current) frame.current.scrollTop = 0;
  }, [base]);
  /* The cell a layer was opened from takes focus back when it closes. The shell gives focus to the page once a move
     has drawn (ui-layout frame.tsx Arrival), after this effect: the cell takes it again after the shell, in a task of
     its own */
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

  /* 返回：点进来的，退一步回到原处（滚到的地方还在）；直接打开的（分享来的链接），换成上一级（同一条历史）。
     A layer closes to the page it is over: one step back when it was opened from there, else that page in its place.
     Its steps (上一件, 下一件) replace each other in history (block.tsx), so that after any number of them it closes to
     the page once, and going back from the page does not open a block again */
  const back = (): void => {
    if (layered) {
      const wallAt = `/archive/c/${inChan}`;
      if (props.came() === wallAt) props.back();
      else props.replace(wallAt);
      return;
    }
    if (props.came()) {
      props.back();
      return;
    }
    const first = kind === "b" ? w.blocks.get(id)?.in[0]?.chan : "";
    props.replace(inChan ? `/archive/c/${inChan}` : first ? `/archive/c/${first}` : "/archive");
  };
  const backRef = useRef(back);
  backRef.current = back;

  /* 开着的纸：添加素材（托盘在纸里），或者六张纸里的一张 */
  /* The add sheet opened by a drop or a paste starts with what was dropped or pasted in its tray (initial) */
  const [adding, setAdding] = useState<{ readonly dest: string; readonly n: number; readonly initial?: IntakeItem[] } | null>(null);
  const [sheet, setSheet] = useState<SheetAsk | null>(null);
  const over = useRef(false);
  over.current = !!adding || !!sheet;
  const ask: Ask = (s) => setSheet(s);

  /* Esc：在输入框里不交给桌面（不然一按就回了桌面，写了一半的字也没了）：搜索框里有字照常清空，别的停下不写；
     里面一层退一步，像 Are.na 关掉一件素材；最上一层才交给桌面回桌面。纸开着时由纸自己管 */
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
  /* 点的正是刚才来的那一页（素材页上那个频道、频道页上的作者）：当成返回，回到原处，历史也不越叠越长 */
  const toFrom = (e: MouseEvent<HTMLDivElement>): void => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    const from = props.came();
    if (a && !a.getAttribute("target") && from && a.getAttribute("href") === from) {
      e.preventDefault();
      props.back();
    }
  };

  /* 「选择」的时候底边是选择那一条，「添加素材」那个粘在底边的键让开 */
  const [picking, setPicking] = useState(false);
  const minutesOk: MinutesOk = (chanId) => {
    const d = designOf(w, chanId, t);
    return d.on || d.off !== null;
  };
  /* 每一页按地址起 key：换到别的活动、专题、素材，整页重来，不把上一页正在改的字段带过去 */
  const c = w.here;
  const onNew = (): void => ask({ kind: "channel" });
  /* A space page's view (专题 or 素材, and 查看 on its wall), kept while the archive is open: back from a block, the
     space shows what it showed */
  const [look, setLook] = useState<SpaceLook>({ view: "chans", kind: "all" });
  /* The person's own page is 「我的」; the home shows the space remembered on this device */
  const mine = kind === "u" && w.me !== "" && id === w.me;
  const space = root ? spaceOf(pref, w.me, c) : mine ? "me" : null;
  const pickSpace = (to: "me" | "city"): void => {
    void props.setPref("space", to).catch(() => undefined);
    if (!root && to !== space) go("/archive");
  };
  const tabs: SpaceTabs | null = c && w.me !== "" && space ? { on: space, city: c.name, label: title, pick: pickSpace } : null;
  /* A block is drawn once it is known whether in a layer or on a page of its own (measured) */
  const blockNow = kind !== "b" || measured !== null;
  /* Whose space is drawn: a person's, or the city's (null) */
  const who = under === "u" ? id : space === "me" ? w.me : null;
  const coldSyncing = !w.read || (w.syncing === true && w.chans.size === 0 && w.blocks.size === 0 && w.tapes.size === 0);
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
      wide={wide}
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
  ) : (
    <SpacePage
      key={under === "u" ? `u/${id}` : "home"}
      w={w}
      who={who}
      tabs={wide ? null : tabs}
      canNew={!closed && (who !== null ? who === w.me : !c || !!c.member)}
      onNew={onNew}
      typed={props.typed}
      loadTapes={props.loadTapes}
      look={look}
      setLook={setLook}
      ask={ask}
      setPicking={setPicking}
      wide={wide}
      names={names}
      useFile={useFile}
      t={t}
    />
  );
  /* 「添加素材」（#489 的那张纸）：首页、活动页、专题页上都有，能往某处添加的人才有；
     在一场、一个专题里点的，去处就是这里（能往这里添加的话）。电脑上在顶栏右边，手机上粘在底边。一件素材的页上没有。
     Not on someone else's page either; the person's own page is 「我的」, and has it as the home does */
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
  /* On a wide screen, files dropped anywhere on an event's or a topic's page, links and words dropped on it, and what is
     pasted on it outside a field, open 添加素材 with this page as the place and them in its tray (the design draft's
     ②, decided 2026-11-26), for someone who may add here; not under a block's layer, nor while a sheet is open (the add
     sheet takes what is dropped and pasted on it itself). While such a drag is over the page, an outline round it and
     one line. The plugin hears the page (drops); the tray's items are made as the sheet makes its own, named apart */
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
  /* The pictures' previews made for a tray the sheet opened with are let go once that sheet is closed, as the sheet lets
     go of those it made itself */
  const unpreview = useRef(props.unpreview);
  unpreview.current = props.unpreview;
  useEffect(() => {
    const made = adding?.initial?.flatMap((i) => (i.src ? [i.src] : [])) ?? [];
    return () => {
      for (const u of made) unpreview.current(u);
    };
  }, [adding]);
  /* On a wide screen the space's 「〈城名〉 | 我的」 at the bar's right, before 添加素材 */
  const barTabs = wide && tabs ? <SpaceSwitch tabs={tabs} t={t} /> : null;
  /* The home's bar is the city's (ui-city's city.bar: the app switcher, the city's mark at its end), what the archive
     does most at its right on a wide screen: the tabs and 添加素材. On a phone 添加素材 is at the bottom */
  const homeActs =
    wide && (barTabs || addButton) ? (
      <>
        {barTabs}
        {addButton}
      </>
    ) : null;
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
  /* 顶栏和别的应用一样：左上角、应用名、在哪座城，右边是这里最常做的事。应用名不是链接：点标题不会把人送回首页 */
  /* 顶栏放不下（窄屏、长的语言）时，「添加素材」只留加号：量实际宽度，不按语言猜 */
  const bar = useRef<HTMLElement | null>(null);
  const hasAdd = !!add;
  const hasTabs = !!barTabs;
  useLayoutEffect(() => {
    void c?.id;
    void c?.name;
    void root;
    void hasAdd;
    void hasTabs;
    const b = bar.current;
    if (!b) return undefined;
    /* 先让每一样都按本来的宽度排（measure），放不下才收起「添加素材」的字；应用名和城名宁可不截断 */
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
  }, [c?.id, c?.name, root, hasAdd, hasTabs]);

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
  /* A click on a link of the page: the cell a layer is about to open from, and toFrom */
  const onFrame = (e: MouseEvent<HTMLDivElement>): void => {
    const a = e.target instanceof Element ? e.target.closest("a[href]") : null;
    if (a instanceof HTMLElement) opener.current = a;
    toFrom(e);
  };
  const layerChan = layered ? w.chans.get(inChan) : undefined;
  const layer = layerChan ? (
    <BlockLayer w={w} chan={layerChan} id={id} close={back} replace={props.replace} onClick={toFrom} t={t}>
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
  /* Under a layer the page is inert: nothing in it is reached, by pointer, keys or a screen reader, until it closes */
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
            {barTabs}
            {addButton}
          </header>
        )}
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

/* 仅协调者可添加的专题里能放整场活动、整个专题：手上有这样的专题时，页上多一个「收入专题」 */
const setsOf = (w: Archive): Chan[] => [...w.chans.values()].filter((x) => x.kind === "set" && x.may.add);

/* An event and a topic are one kind of page (decided 2026-11-26, after Are.na). Its head, on a wide screen: a title line
   「city or owner / title」 with what can be done here on the right, and under it three columns: 信息 (the description,
   then the facts), 收入于 (the topics it is collected in) and 查看 (everything or one kind, with counts; the page's own
   state, not kept). On a phone the same stacked: the title, the line of facts, the description, the buttons, 查看 as a
   row of chips. Then one wall (wall.tsx), a set's 「活动和专题」 after it, the empty state, and while 选择 is on the bar
   at the bottom (select.tsx: 添加到…, 制作海报, 生成纪要). A topic's owner edits its title and description in place. */
function Channel({
  w,
  id,
  names,
  ask,
  setPicking,
  minutesOk,
  closed,
  face,
  wide,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly id: string;
  readonly names: Names;
  readonly ask: Ask;
  readonly setPicking: (on: boolean) => void;
  readonly minutesOk: MinutesOk;
  /** The city has closed: its owner no longer edits a topic, and the page says why nothing here changes. */
  readonly closed: boolean;
  readonly face: Pick<ArchiveFace, "edit" | "setStatus"> & Pick<ArchiveProps, "toast">;
  /** The frame is wide (archive.css's breakpoint): a set's rows show five cells, else four; a Shift-click selects a range. */
  readonly wide: boolean;
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  /* 查看: what the wall shows */
  const [chosen, setChosen] = useState<WallView>("all");
  const c = w.chans.get(id);
  const cells = useMemo(() => (c ? wallOf(w, c) : []), [w, c]);
  const counts = countsOf(cells);
  const view = viewOf(chosen, counts);
  const shown = useMemo(() => shownOf(cells, view), [cells, view]);
  /* 选择: the materials chosen to add elsewhere or to make a poster or minutes of, in the wall's order */
  const order = useMemo(() => shown.map((x) => x.b.id), [shown]);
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
  /* Before the title on a wide screen: the event's city, the topic's owner */
  const whose = e ? (w.cities.get(c.city)?.name ?? "") : owner;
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
  /* 活动：日子、周几、时刻（活动所在地的）、地点. The time is in the event's zone, followed by (GMT…) when the device's
     differs, as 活动 writes it; the day leads, the page having no date tile any more */
  const at = e ? wall(e.start, e.tz) : null;
  const when = e && at ? `${mdLabel(at)} ${weekday(at.wd)} ${hourOf(at)}${zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""}` : "";
  const hiddenN = hidden ? (
    <span key="hid" className="ar-hid-n">
      {t("已隐藏 {n}", { n: hidden })}
    </span>
  ) : null;
  /* The line of facts under the title on a phone */
  const meta = <Meta items={e ? [when, e.place || null, hiddenN] : [t("专题", { $ctx: "种类：这一个是专题" }), who, owner, hiddenN]} />;
  /* The same facts in 信息 on a wide screen */
  const facts: (readonly [string, ReactNode] | null)[] = e
    ? [[t("时间"), when], e.place ? [t("地点"), e.place] : null]
    : [
        [t("谁能添加"), who],
        [t("创建者"), owner],
        [t("素材"), t("{n} 件", { n: cells.length })],
      ];
  if (hidden) facts.push([t("已隐藏"), fmt.number(hidden)]);
  /* The description: an event's as its host wrote it (its whole text is on 活动页面), a topic's as today, its owner edits it */
  const about = e ? (
    c.about ? (
      <p className="ar-about ev">{c.about}</p>
    ) : null
  ) : mine ? (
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
  return (
    <>
      <header className="ar-wh">
        <div className="ar-wh-top">
          <h2 className="ar-title">
            {whose ? (
              <span className="ar-wh-own">
                {whose}
                <span className="ar-wh-sl" aria-hidden="true">
                  /
                </span>
              </span>
            ) : null}
            {title}
          </h2>
          <div className="ar-wh-act">
            {e ? (
              <a className="btn" href={`/events/${c.id}`}>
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
            {canSelect({ cells: cells.length, add, dests: w.dests.length }) ? <SelectButton s={select} t={t} /> : null}
            {closed && (own || w.here?.member) ? <p className="ar-none-s ar-shut">{t("这座城已关闭，不能再添加或更改内容。")}</p> : null}
          </div>
        </div>
        <div className="ar-wh-meta">
          <div className="ar-wh-line">{meta}</div>
          {inSets.length ? (
            <div className="ar-wh-line">
              {t("收入于")}{" "}
              {inSets.map((s, i) => (
                <Fragment key={s.id}>
                  {i ? t("、", { $ctx: "并列的几个名字之间的分隔号" }) : ""}
                  <a href={`/archive/c/${s.id}`}>{s.title}</a>
                </Fragment>
              ))}
            </div>
          ) : null}
        </div>
        <div className="ar-wh-cols">
          <div className="ar-wh-col info">
            <h3 className="ar-wh-l">{t("信息")}</h3>
            {about}
            <Kv rows={facts} />
          </div>
          {inSets.length ? (
            <div className="ar-wh-col in">
              <h3 className="ar-wh-l">{t("收入于")}</h3>
              <ul className="ar-wh-in">
                {inSets.map((s) => (
                  <li key={s.id}>
                    <a href={`/archive/c/${s.id}`}>{s.title}</a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {cells.length ? (
            <div className="ar-wh-col view">
              <h3 className="ar-wh-l">{t("查看")}</h3>
              <Looks total={cells.length} counts={counts} on={view} look={setChosen} t={t} />
            </div>
          ) : null}
        </div>
      </header>
      <Wall cells={shown} c={c} tapes={w.tapes} pick={sel ? select.pick : undefined} sel={sel} names={names} useFile={useFile} t={t} />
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
