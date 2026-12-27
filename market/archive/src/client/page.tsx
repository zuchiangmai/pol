import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { Menu } from "@pol/ui-kit/menu";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { zoneSuffix } from "@pol/ui-kit/zone-picker";
import { Ellipsis } from "lucide-react";
import { Fragment, type MouseEvent, type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Archive, type Block, type Chan, isCommunityCollection } from "../model.ts";
import { type AddApi, AddSheet } from "./add.tsx";
import { designOf } from "./ai.ts";
import { BlockPage, type MinutesOk } from "./block.tsx";
import { GuestSheet } from "./guest-sheet.tsx";
import { articlePreview } from "./home.tsx";
import { BlockLayer } from "./layer.tsx";
import { autoFact, autoLine } from "./lib/auto.ts";
import { withCityName } from "./lib/city-name.ts";
import { hourOf, mdLabel, wall, weekday, zoneOk } from "./lib/ev.ts";
import { addFiles, addPaste, type IntakeItem } from "./lib/intake.ts";
import { canSelect } from "./lib/pick.ts";
import {
  blockCodesOf,
  chanCodesOf,
  chanHref,
  chanHrefById,
  eventHrefOf,
  personHrefOf,
  resolveArchivePerson,
  resolveBlockId,
  resolveChanId,
  useEventMaterials,
} from "./lib/routes.ts";
import { spaceOf } from "./lib/shelf.ts";
import { viewOnly } from "./lib/shut.ts";
import { countsOf, shownOf, viewOf, wallOf } from "./lib/wall.ts";
import { openInZuPost, useZuPostExtension } from "./lib/zupost.ts";
import { Editable, Kv, Meta, PlusIcon } from "./parts.tsx";
import { SelectBar, SelectButton, useSelecting } from "./select.tsx";
import { named } from "./sharer.tsx";
import { type Ask, type SheetAsk, Sheets } from "./sheets.tsx";
import { SetPart, SpacePage, SpaceSwitch, type SpaceTabs, whoAdds } from "./space.tsx";
import type { ArchiveFace, ArchiveProps, Dropped, Names, T } from "./store.ts";
import { deckSlidesOf, deckTakesOf, readSlideFile } from "./take-pick.tsx";
import { tidyOptions } from "./tidy.tsx";
import { Looks, Wall } from "./wall.tsx";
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
  const thisCity = t("This city", {
    $ctx: "Stand-in for the city name before it has loaded",
  });
  const w = useMemo(() => {
    const named = withCityName(read, shellName, thisCity);
    return closed ? viewOnly(named) : named;
  }, [read, closed, shellName, thisCity]);
  const pref = usePref((p) => p);
  const names = useNames((n) => n);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const title = useApps((apps) => apps.find((a) => a.name === "archive")?.title ?? "archive");
  const parts = (sub || "").split("/");
  const rawInChan = parts[0] === "c" && parts[2] === "b" && (parts[1] ?? "") !== "" ? (parts[1] ?? "") : "";
  const inChan = rawInChan ? resolveChanId(w, rawInChan, chanCodes) : "";
  const kind = rawInChan ? "b" : (parts[0] ?? "");
  const blockCodes = useMemo(() => (kind === "b" ? blockCodesOf(w) : undefined), [kind, w]);
  const rawTarget = rawInChan ? (parts[3] ?? "") : (parts[1] ?? "");
  const id =
    kind === "c" || kind === "e"
      ? resolveChanId(w, rawTarget, chanCodes)
      : kind === "b"
        ? resolveBlockId(w, rawTarget, blockCodes)
        : kind === "u"
          ? resolveArchivePerson(w, names, rawTarget)
          : rawTarget;
  const [edition, showEdition] = useState<{ id: string; key: string }>();
  const reading = kind === "b" ? w.blocks.get(id) : undefined;
  const preview = reading?.may.see ? articlePreview(reading, w.here?.id, edition?.id === id ? edition.key : undefined) : undefined;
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
      const wallAt = chanHrefById(w, inChan, chanCodes);
      const came = props.came();
      if (came === wallAt || came === `/archive/c/${inChan}`) props.back();
      else props.replace(wallAt);
      return;
    }
    const first = kind === "b" ? w.blocks.get(id)?.in[0]?.chan : "";
    const fallback = inChan ? chanHrefById(w, inChan, chanCodes) : first ? chanHrefById(w, first, chanCodes) : "/archive";
    const came = props.came();
    if (came && !came.startsWith(`/archive/${sub}/`) && came !== `/archive/${sub}`) {
      props.back();
      return;
    }
    props.replace(fallback);
  };
  const backRef = useRef(back);
  backRef.current = back;

  const [adding, setAdding] = useState<{
    readonly dest: string;
    readonly n: number;
    readonly guest?: true;
    readonly initial?: IntakeItem[];
  } | null>(null);
  useLayoutEffect(() => {
    void base;
    if (frame.current) frame.current.scrollTop = 0;
    setAdding(null);
  }, [base]);
  const [sheet, setSheet] = useState<SheetAsk | null>(null);
  const over = useRef(false);
  over.current = !!adding || !!sheet;
  const ask: Ask = (s) => setSheet(s);

  const rootRef = useRef(root);
  rootRef.current = root;
  const [picking, setPicking] = useState(false);
  const pickingRef = useRef(picking);
  pickingRef.current = picking;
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
        if (rootRef.current || pickingRef.current) return;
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

  const minutesOk: MinutesOk = (chanId) => {
    const d = designOf(w, chanId, t);
    return d.on || d.off !== null;
  };
  const c = w.here;
  const mine = kind === "u" && w.me !== "" && id === w.me;
  const byEvent = kind === "e";
  const target = under === "c" || byEvent ? w.chans.get(underId) : undefined;
  const chan = byEvent && target?.kind !== "event" ? undefined : target;
  const space = root ? spaceOf(pref, w.me, c) : byEvent ? "city" : mine ? "me" : null;
  const pickSpace = (to: "me" | "city"): void => {
    void props.setPref("space", to).catch(() => undefined);
    if (!root && to !== space) go("/archive");
  };
  const tabs: SpaceTabs | null = c && w.me !== "" && space ? { on: space, city: c.name, label: title, pick: pickSpace } : null;
  const blockNow = kind !== "b" || measured !== null;
  const who = under === "u" ? id : space === "me" ? w.me : null;
  const materials = useEventMaterials(w, props, chanCodes);
  const pickEvent = (to: string): void => {
    const e = to ? w.chans.get(to) : undefined;
    if (e) materials.open(e);
    else if (byEvent) go("/archive");
  };
  const openCreator = (did: string | undefined, label: string): void => {
    if (!did) {
      actions.setQuery(label);
      go("/archive");
      return;
    }
    actions.setQuery("");
    actions.setLook({ view: "blocks", kind: "all" });
    go(personHrefOf(w, names, did));
  };
  const coldSyncing = !w.read;
  const page =
    byEvent && !chan ? (
      <div className="ar-space">
        {coldSyncing || w.syncing ? (
          <SectionSkeleton variant="cards" rows={4} label={title} />
        ) : (
          <p className="ar-none">{t("Event or collection not found")}</p>
        )}
      </div>
    ) : under === "c" ? (
      coldSyncing ? (
        <div className="ar-space">
          <SectionSkeleton variant="cards" rows={4} label={title} />
        </div>
      ) : (
        <Channel
          key={`c/${underId}`}
          w={w}
          id={underId}
          openCreator={openCreator}
          names={names}
          ask={ask}
          setPicking={setPicking}
          minutesOk={minutesOk}
          closed={closed}
          face={props}
          useStore={useStore}
          actions={actions}
          wide={wide}
          useFile={useFile}
          t={t}
        />
      )
    ) : under === "b" ? (
      coldSyncing || !blockNow ? (
        <div className="ar-space">
          <SectionSkeleton variant="reader" label={title} />
        </div>
      ) : (
        <BlockPage
          key={JSON.stringify([w.here?.id, w.me, rawInChan, rawTarget])}
          slug={rawInChan ? "" : rawTarget}
          w={w}
          id={id}
          inChan={inChan}
          layered={false}
          preview={preview}
          showEdition={showEdition}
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
      )
    ) : (
      <SpacePage
        key={under === "u" ? `u/${id}` : "home"}
        w={w}
        loading={coldSyncing}
        who={who}
        openCreator={openCreator}
        tabs={wide ? null : tabs}
        event={byEvent ? id : ""}
        pickEvent={pickEvent}
        canNew={!coldSyncing && !closed && !!w.me && (who !== null ? who === w.me : !c || c.steward)}
        onNew={() => ask({ kind: "channel", owner: who === null && c ? c.id : w.me })}
        loadTapes={props.loadTapes}
        loadArticles={props.loadArticles}
        loadReports={props.loadReports}
        useStore={useStore}
        actions={actions}
        ask={ask}
        setPicking={setPicking}
        keys={props.keys}
        wide={wide}
        names={names}
        useFile={useFile}
        t={t}
      />
    );
  const openEvent = byEvent && w.read && !w.closed && !chan?.pending && chan?.ev?.review === "ok" && chan.ev.state !== "cancelled";
  const addHere = chan?.may.add && (!byEvent || openEvent) ? chan.id : undefined;
  const guest = openEvent && !addHere && chan?.ev?.guestUpload ? props.submitGuestItem : undefined;
  const destination = addHere ?? (guest ? chan?.id : undefined);
  const canAddSome = !byEvent && w.dests.some((d) => d.open);
  const add =
    under !== "b" && (under !== "u" || mine) && (destination || canAddSome)
      ? () => setAdding((was) => ({ dest: destination ?? "", n: (was?.n ?? 0) + 1, ...(guest ? { guest: true } : {}) }))
      : null;
  const addLabel = byEvent ? t("Upload Materials") : t("Add Items");
  const addButton = add ? (
    <button type="button" className="ar-add-b" data-add={destination ?? ""} onClick={add}>
      <PlusIcon />
      <span>{addLabel}</span>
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
    () =>
      drops({
        want: () => dropTo.current !== "" && !over.current,
        over: setHint,
        take: (got) => takeRef.current(got),
      }),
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
  const barTabs = wide && tabs ? <SpaceSwitch tabs={tabs} t={t} /> : null;
  const barActs =
    (root ? wide : true) && (barTabs || addButton) ? (
      <>
        {barTabs}
        {addButton}
      </>
    ) : null;
  const subTitle = root
    ? undefined
    : under === "c" || byEvent
      ? chan?.title || undefined
      : under === "u"
        ? names.of(id) || undefined
        : under === "b" && !w.blocks.get(id)?.publication
          ? preview?.title || reading?.title || undefined
          : undefined;
  const plain = (
    <PageBar
      title={subTitle ?? title}
      picture={null}
      back={{
        label: root ? t("Home") : t("Back", { $ctx: "Button: go back to the previous page" }),
        go: root ? () => go("/") : back,
      }}
      {...(barActs ? { actions: barActs } : {})}
    />
  );
  const cityBar = renderFactorySlot(
    "city.bar",
    {
      title,
      ...(subTitle ? { subTitle } : {}),
      picture: { app: { icon: "p-shelves", color: "clay" } },
      ...(root ? {} : { goBack: back }),
      ...(barActs ? { actions: barActs } : {}),
    },
    { fallback: plain },
  );
  const cityLine = renderFactorySlot("city.line", {});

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
      ...(props.addDeck ? { addDeck: props.addDeck } : {}),
      ...(props.createReplay ? { createReplay: props.createReplay } : {}),
      ...(props.composeArticle ? { composeArticle: props.composeArticle } : {}),
      takes: (chanId) => deckTakesOf(w, chanId, t),
      slides: (chanId) => deckSlidesOf(w, chanId),
      readSlide: (sl) => readSlideFile(sl, props.readBytes),
      firstPage: props.firstPage,
      ...(props.loadTapes ? { loadTapes: () => props.loadTapes?.() ?? Promise.resolve() } : {}),
      ...(props.transcribeTake ? { transcribeTake: props.transcribeTake } : {}),
      fileUrl: props.fileUrl,
      me: w.me,
      people: (chanId) => {
        const x = w.chans.get(chanId);
        return named([...new Set([w.me, ...(x && x.city !== "" ? w.residents : [])].filter((p) => p !== ""))], w.me, names);
      },
      preview: props.preview,
      unpreview: props.unpreview,
    }),
    [
      w,
      names,
      props.card,
      props.add,
      props.addDeck,
      props.createReplay,
      props.composeArticle,
      props.readBytes,
      props.firstPage,
      props.loadTapes,
      props.transcribeTake,
      props.fileUrl,
      props.preview,
      props.unpreview,
      t,
    ],
  );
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
        preview={preview}
        showEdition={showEdition}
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
        <div className={add && !picking ? "ar has-fab" : "ar"}>
          {page}
          {add && !picking ? (
            <div className="ar-fab">
              <button type="button" className="btn primary" data-add={destination ?? ""} onClick={add}>
                <PlusIcon />
                {addLabel}
              </button>
            </div>
          ) : null}
        </div>
        {adding?.guest && guest && chan && adding.dest === chan.id ? (
          <GuestSheet
            key={chan.ref}
            event={chan.ref}
            title={chan.title}
            submit={guest}
            preview={props.preview}
            unpreview={props.unpreview}
            onClose={() => setAdding(null)}
            onAdded={(n) => {
              setAdding(null);
              toast(t("Sent {n}. They’ll be public once the host approves them.", { n }));
            }}
            t={t}
          />
        ) : adding && !adding.guest && !closed && (!byEvent || adding.dest === addHere) ? (
          <AddSheet
            key={adding.n}
            locked={byEvent}
            api={addApi}
            dest={adding.dest}
            {...(adding.initial ? { initial: adding.initial } : {})}
            onClose={() => setAdding(null)}
            onSee={(to, href) => {
              setAdding(null);
              if (href) go(href);
              else if (!byEvent) go(chanHrefById(w, to, chanCodes));
            }}
            tidy={tidyOptions(w, pref, props.setPref)}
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
          <span>{t("Drop files here, or paste links and text")}</span>
        </div>
      ) : null}
      {layer}
    </>
  );
}

const setsOf = (w: Archive): Chan[] => [...w.chans.values()].filter((x) => x.kind === "set" && x.may.add);

function Channel({
  w,
  openCreator,
  names,
  id,
  ask,
  setPicking,
  minutesOk,
  closed,
  face,
  useStore,
  actions,
  wide,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly id: string;
  readonly names: Names;
  readonly openCreator: (did: string | undefined, label: string) => void;
  readonly ask: Ask;
  readonly setPicking: (on: boolean) => void;
  readonly minutesOk: MinutesOk;
  readonly closed: boolean;
  readonly face: Pick<ArchiveFace, "edit" | "setStatus" | "keys" | "reorder" | "loadArticles"> & Pick<ArchiveProps, "toast">;
  readonly useStore: ArchiveProps["useStore"];
  readonly actions: ArchiveProps["actions"];
  readonly wide: boolean;
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const chosen = useStore((s) => s.chanViews[id] ?? "all");
  const c = w.chans.get(id);
  const cells = useMemo(() => (c ? wallOf(w, c) : []), [w, c]);
  const counts = countsOf(cells);
  const view = viewOf(chosen, counts);
  const shown = useMemo(() => shownOf(cells, view), [cells, view]);
  const order = useMemo(() => shown.map((x) => x.b.id), [shown]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const select = useSelecting(order, wide, setPicking, face.keys);
  const hasZuPost = useZuPostExtension();
  if (!c) return <p className="ar-none">{ID.test(id) ? t("Loading…") : t("Event or collection not found")}</p>;
  const e = c.kind === "event" ? c.ev : undefined;
  const own = !!c.may.drop;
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
  const sortIn = async (block: string, before: string | null): Promise<void> => {
    try {
      await face.reorder(c.id, block, before);
    } catch (x) {
      face.toast(said(x), true);
    }
  };
  const inSets = c.in.map((x) => w.chans.get(x.chan)).filter((s): s is Chan => !!s);
  const sel = select.sel;
  const can = canSelect({ cells: cells.length, add, dests: w.dests.length });
  const hidden = cells.filter((x) => x.b.state === "hide").length;
  const who = whoAdds(c, t);
  const whose = e ? (w.cities.get(c.city)?.name ?? "") : "";
  const title = mine ? (
    <Editable
      as="span"
      className="ar-title-in"
      data-edit="title"
      value={c.title}
      onSave={save("title")}
      ph={t("Collection name")}
      max={80}
      t={t}
    />
  ) : (
    c.title || t("No name")
  );
  const at = e ? wall(e.start, e.tz) : null;
  const when = e && at ? `${mdLabel(at)} ${weekday(at.wd)} ${hourOf(at)}${zoneOk(e.tz) ? zoneSuffix(e.tz, e.start) : ""}` : "";
  const hiddenN = hidden ? (
    <span key="hid" className="ar-hid-n">
      {t("{n} hidden", { n: hidden })}
    </span>
  ) : null;
  const meta = (
    <Meta items={e ? [when, e.place || null, hiddenN] : [t("Collection", { $ctx: "Kind: this one is a collection" }), who, hiddenN]} />
  );
  const facts: (readonly [string, ReactNode] | null)[] = e
    ? [[t("Time"), when], e.place ? [t("Location"), e.place] : null]
    : [
        [t("Who can add"), who],
        [t("Items"), t("{n, plural, one {# item} other {# items}}", { n: cells.length })],
      ];
  if (c.auto) facts.push([t("Auto-collects"), <Meta key="auto" items={autoFact(c.auto, t)} />]);
  if (hidden) facts.push([t("Hidden"), fmt.number(hidden)]);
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
      ph={t("Describe this collection")}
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
              <a className="btn" href={eventHrefOf(w, e)}>
                {t("Event page")}
              </a>
            ) : null}
            {e && hasZuPost ? (
              <button type="button" className="btn" onClick={() => openInZuPost({ eventId: c.ref })}>
                {t("Open in ZuPost")}
              </button>
            ) : null}
            {c.kind === "channel" && mine ? (
              // biome-ignore lint/a11y/useButtonType: V0.2's markup, kept: no form around it, so a button with no type does nothing more
              <button className="btn" onClick={run(() => face.setStatus(c.id, c.status === "open" ? "closed" : "open"))}>
                {c.status !== "open" ? t("Let Anyone Add") : isCommunityCollection(c) ? t("Coordinators only") : t("Only Let Me Add")}
              </button>
            ) : null}
            {c.may.auto && !closed ? (
              <button type="button" className="btn" onClick={() => ask({ kind: "auto", chan: c.id })}>
                {t("Auto-Collect…", {
                  $ctx: "Button: choose the events and tags a collection collects from by itself",
                })}
              </button>
            ) : null}
            {c.kind !== "set" && setsOf(w).length ? (
              // biome-ignore lint/a11y/useButtonType: V0.2's markup, kept (see above)
              <button className="btn" onClick={() => ask({ kind: "connect", target: c.id })}>
                {t("Add to a Collection")}
              </button>
            ) : null}
            {can ? <SelectButton s={select} t={t} /> : null}
            {c.may.drop && !closed ? (
              <Menu
                trigger={
                  <button type="button" className="btn ar-bmore" aria-label={t("More")}>
                    <Ellipsis />
                  </button>
                }
                items={[
                  {
                    label: t("Delete…"),
                    danger: true,
                    onSelect: () => ask({ kind: "dropChan", chan: c.id }),
                  },
                ]}
              />
            ) : null}
            {closed && (own || w.here?.member) ? (
              <p className="ar-none-s ar-shut">{t("This city has closed. You can no longer add or change anything here.")}</p>
            ) : null}
          </div>
        </div>
        <div className="ar-wh-meta">
          <div className="ar-wh-line">{meta}</div>
          {c.auto ? (
            <div className="ar-wh-line ar-wh-auto">
              <Meta items={autoLine(c.auto, t)} />
            </div>
          ) : null}
          {inSets.length ? (
            <div className="ar-wh-line">
              {t("Included in")}{" "}
              {inSets.map((s, i) => (
                <Fragment key={s.id}>
                  {i
                    ? t(", ", {
                        $ctx: "Separator between several names in a list",
                      })
                    : ""}
                  <a href={chanHref(w, s, chanCodes)}>{s.title}</a>
                </Fragment>
              ))}
            </div>
          ) : null}
        </div>
        <div className="ar-wh-cols">
          <div className="ar-wh-col info">
            <h3 className="ar-wh-l">{t("Details")}</h3>
            {about}
            <Kv rows={facts} />
          </div>
          {inSets.length ? (
            <div className="ar-wh-col in">
              <h3 className="ar-wh-l">{t("Included in")}</h3>
              <ul className="ar-wh-in">
                {inSets.map((s) => (
                  <li key={s.id}>
                    <a href={chanHref(w, s, chanCodes)}>{s.title}</a>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          {cells.length ? (
            <div className="ar-wh-col view">
              <h3 className="ar-wh-l">{t("Show")}</h3>
              <Looks total={cells.length} counts={counts} on={view} look={(v) => actions.setChanView(id, v)} t={t} />
            </div>
          ) : null}
        </div>
      </header>
      <Wall
        w={w}
        names={names}
        cells={shown}
        openCreator={openCreator}
        c={c}
        tapes={w.tapes}
        reports={w.reports}
        loadArticles={face.loadArticles}
        pick={sel ? select.pick : undefined}
        begin={!sel && can ? select.begin : undefined}
        sel={sel}
        useFile={useFile}
        sort={c.may.order && !closed && !sel && view === "all" && cells.length > 1 ? sortIn : undefined}
        t={t}
      />
      <SetPart w={w} c={c} wide={wide} loadArticles={face.loadArticles} useFile={useFile} t={t} />
      {has ? null : <p className="ar-none">{e ? t("Nothing in this event yet") : t("Nothing in this collection yet")}</p>}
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
              {t("Make a Poster")}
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
              {t("Write a Summary")}
            </Button>
          ) : null}
        </SelectBar>
      ) : null}
    </>
  );
}
