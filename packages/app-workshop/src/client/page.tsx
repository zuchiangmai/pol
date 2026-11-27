// 工坊's page: the list (浏览 and 已装, list.tsx), one page per app
// (app-page.tsx), the parts that came with pol (system.tsx), and the city
// switcher. Each page is at an address of its own (address.ts): which one is
// drawn follows the layout's.
//
// At the desktop's width (workshop.css) the list stands on the left and the page
// of the app selected in it on the right: the app at the address, or at the
// list's own address the first row's. There `/` goes to the search, ↑ and ↓ move
// from row to row, Enter installs or opens the app selected (the keys come from
// the interface plugin, index.ts). Below that width the list and an app's page
// are pages of their own, as on a phone.
//
// Over every page of it, the city's bar (ui-city's factory city.bar: the way
// back, the workshop's picture, and at its end the word that says how the way
// to the city stands) and the city's line under it (city.line), as on every
// page of the shell; the workshop says its name under the bar.
//
// Every component here is given props and nothing else: the workshop's three
// sources as hooks (useCities, useMarket, useDevice), where the page is (useAt)
// and the keys pressed (useKeys), the model's actions, the ways to move, `t` for
// the workshop's own words and `say` for the domains of V0.2's sentences.
//
// The words of `t`: pol-workshop.

import type { Listing } from "@pol/contract/market";
import { Icon } from "@pol/ui-kit/figures";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { POL } from "../model.ts";
import { inWorkshop, pageOf, placeOf } from "./address.ts";
import { AppPage } from "./app-page.tsx";
import { type Entry, List, ListHead, useEntries } from "./list.tsx";
import { Crumb, Err, type Parts, useClosed, useLabel, useMayUse, type WorkshopProps } from "./parts.tsx";
import { PartPage, SystemList } from "./system.tsx";
import { spaced } from "./words.tsx";
import "@pol/ui-kit/kiln.css";
import "./workshop.css";

export type { WorkshopFace, WorkshopProps } from "./parts.tsx";

type Tab = "browse" | "installed";

export function WorkshopPage({
  useAt,
  useCity,
  useCities,
  useMarket,
  useDevice,
  useKeys,
  say,
  t,
  move,
  select,
  back,
  visit,
  install,
  uninstall,
  setEnabled,
  update,
  renderFactorySlot,
  go,
}: WorkshopProps): ReactNode {
  const shown = useCities((c) => c.shown);
  const path = useAt((at) => inWorkshop(at.path) ?? "");
  // What the person searched for in each tab stays while they move between the workshop's pages; so does the tab an
  // app's page was opened from, which the list beside it shows at the desktop's width.
  const [search, setSearch] = useState<Readonly<Record<Tab, string>>>({ browse: "", installed: "" });
  const [lastTab, setLastTab] = useState<Tab>("browse");
  const parts: Parts = {
    useCity,
    useCities,
    useMarket,
    useDevice,
    say,
    t,
    go,
    move,
    select,
    back,
    visit,
    install,
    uninstall,
    setEnabled,
    update,
  };
  const title = say("kiln")("工坊");
  // With no city's row on the page, the bar of the parts library, with the way back to the desktop.
  const plain = (
    <PageBar
      title={title}
      picture={<Picture art="stoa" ground="kiln" title={title} />}
      named={false}
      back={{ label: say("os")("返回桌面"), go: () => go("/") }}
    />
  );
  return (
    <div className="ws-page">
      {renderFactorySlot("city.bar", { title, picture: { art: "stoa", ground: "kiln" }, named: false }, { fallback: plain })}
      {renderFactorySlot("city.line", {})}
      {shown ? (
        <Workshop
          path={path}
          lastTab={lastTab}
          setLastTab={setLastTab}
          search={search}
          setSearch={setSearch}
          useKeys={useKeys}
          {...parts}
        />
      ) : (
        <p className="empty">{t("这台设备还不属于哪座城。")}</p>
      )}
    </div>
  );
}

/** The tab a place of the workshop belongs to; an app's page belongs to none, and shows the one it was opened from. */
const tabOf = (kind: ReturnType<typeof placeOf>["kind"]): Tab | undefined =>
  kind === "browse" ? "browse" : kind === "installed" || kind === "system" || kind === "shipped" ? "installed" : undefined;

function Workshop({
  path,
  lastTab,
  setLastTab,
  search,
  setSearch,
  useKeys,
  ...parts
}: Parts & {
  readonly path: string;
  readonly lastTab: Tab;
  readonly setLastTab: (tab: Tab) => void;
  readonly search: Readonly<Record<Tab, string>>;
  readonly setSearch: (search: Readonly<Record<Tab, string>>) => void;
  readonly useKeys: WorkshopProps["useKeys"];
}): ReactNode {
  const { useMarket, useDevice, install, go, move, select } = parts;
  const listings = useMarket((m) => m.listings);
  const shipped = useDevice((d) => d.shipped);
  const error = useMarket((m) => m.error);
  const place = placeOf(path);
  const placed = tabOf(place.kind);
  const tab = placed ?? lastTab;
  useEffect(() => {
    if (placed !== undefined) setLastTab(placed);
  }, [placed, setLastTab]);
  const entries = useEntries(parts, tab, search[tab]);
  const listingOf = (id: string): Listing | undefined => listings.find((x) => x.id === id);

  // The page beside the list: the one at the address; at the list's own address, the first row's app.
  const listed = place.kind === "browse" || place.kind === "installed";
  const first = listed ? entries.all[0] : undefined;
  const shownApp =
    place.kind === "app"
      ? listingOf(place.id)
      : place.kind === "named"
        ? listings.find((x) => x.publisher === POL && x.name === place.name)
        : first
          ? listingOf(first.id)
          : undefined;
  const selected = shownApp ? pageOf(shownApp) : undefined;

  // The keys of the list at the desktop's width, each press once.
  const press = useKeys((k) => k);
  const handled = useRef(press.n);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectedRef = useRef<HTMLDivElement>(null);
  const keyed = useRef(false);
  useEffect(() => {
    if (press.n === handled.current) return;
    handled.current = press.n;
    const at = entries.all.findIndex((e) => e.path === selected);
    const current: Entry | undefined = entries.all[at];
    if (press.key === "search") searchRef.current?.focus();
    else if (press.key === "up" || press.key === "down") {
      const next = entries.all[at === -1 ? 0 : Math.max(0, Math.min(entries.all.length - 1, at + (press.key === "up" ? -1 : 1)))];
      // From the list's own address the first move is a step in history; between apps' pages, one page in place of another.
      if (next && (listed || next.path !== selected)) {
        keyed.current = true;
        (listed ? move : select)(next.path);
      }
    } else if (press.key === "enter" && current) {
      if (current.act === "install") void install(current.id);
      else if (current.act === "open") go(`/app/${current.id}`);
      else if (current.act === "view") move(current.path);
    }
  }, [press, entries, selected, listed, install, go, move, select]);
  // A row selected by ↑ or ↓ is kept in sight in the list; one clicked is in sight already, and the page opened at an
  // app's address is left where it is.
  useEffect(() => {
    if (selected === undefined || !keyed.current) return;
    keyed.current = false;
    selectedRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [selected]);

  const detail = ((): ReactNode => {
    switch (place.kind) {
      case "app":
      case "named":
        return shownApp ? <AppPage l={shownApp} {...parts} /> : <Nowhere {...parts} />;
      case "shipped": {
        const p = shipped.find((x) => x.id === place.id);
        return p ? <PartPage p={p} {...parts} /> : <Nowhere {...parts} />;
      }
      case "system":
        return <SystemList {...parts} />;
      case "none":
        return <Nowhere {...parts} />;
      default:
        return shownApp ? <AppPage l={shownApp} {...parts} /> : <Err text={error} />;
    }
  })();
  return (
    <div className={listed ? "app ws-split listed" : "app ws-split paged"}>
      <div className="ws-top">
        <Bar {...parts} />
        <Visiting {...parts} />
      </div>
      <aside className="ws-list">
        <ListHead
          tab={tab}
          search={search[tab]}
          setSearch={(text) => setSearch({ ...search, [tab]: text })}
          searchRef={searchRef}
          {...parts}
        />
        {error ? (
          <div className="ws-said">
            <Err text={error} />
          </div>
        ) : null}
        {tab === "browse" ? <Unreachable {...parts} /> : null}
        <List
          tab={tab}
          entries={entries}
          selected={selected}
          selectedRef={selectedRef}
          paged={!listed}
          searching={search[tab].trim() !== ""}
          {...parts}
        />
      </aside>
      {/* Each address is drawn afresh: arriving at another closes what was open on the page before. */}
      <main key={path} className="ws-detail">
        {detail}
      </main>
    </div>
  );
}

/** The line over the list, under the city's bar: 工坊, the city switcher, and 发布应用 for a resident. */
function Bar({ useCity, useCities, useMarket, t, say, visit }: Parts): ReactNode {
  const cities = useCities((c) => c);
  const closed = useClosed(useCity, cities.shown);
  const label = useLabel(useCities);
  const mayUse = useMayUse(useMarket);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const tKiln = say("kiln");
  // 发布应用 at the bar's end: 出品 has no tile on the desktop, and it publishes only a resident's apps, only to the
  // home city's workshop (zumind 0124), so it is offered there and to them; a closed city takes no new app (zumind 0184).
  const publishes = cities.shown === cities.home && mayUse({ for: ["resident"] }) && !closed;
  const to = (city: string): void => {
    setOpen(false);
    void visit(city);
  };
  return (
    <div className="bar">
      <h1 className="apptitle">{tKiln("工坊")}</h1>
      <div className="acts">
        {publishes ? (
          <a className="btn" href="/push">
            <Icon name="i-plus" />
            {tKiln("发布应用", { $note: "把自己做的应用发到本城的工坊" })}
          </a>
        ) : null}
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <button type="button" className="btn">
              <span className="crest" />
              {label(cities.shown)}
              <Icon name="i-down" />
            </button>
          </PopoverTrigger>
          <PopoverContent className="pop ws-pop" align="end">
            <div className="h">{tKiln("工坊")}</div>
            {cities.known.map((city) => (
              <button type="button" key={city} className={city === cities.shown ? "o on" : "o"} onClick={() => to(city)}>
                <span className="crest" />
                {label(city)}
                {city === cities.home ? <span className="end">{t("所在的城")}</span> : null}
                {city === cities.shown ? <Icon name="i-check" className="chk" /> : null}
              </button>
            ))}
            <hr />
            <div className="field">
              <input
                placeholder={t("输入城的地址")}
                aria-label={t("输入城的地址")}
                value={address}
                onChange={(e) => setAddress(e.target.value.trim())}
              />
            </div>
            <button
              type="button"
              className="btn"
              onClick={() => {
                if (!/^did:(zu|web):/.test(address)) return;
                setAddress("");
                to(address);
              }}
            >
              {t("前往")}
            </button>
          </PopoverContent>
        </Popover>
      </div>
    </div>
  );
}

function Visiting({ useCities, t, visit }: Parts): ReactNode {
  const cities = useCities((c) => c);
  const label = useLabel(useCities);
  if (cities.shown === cities.home || !cities.home) return null;
  return (
    <div className="visiting">
      <span>{spaced(t("正在浏览{city}的工坊", { city: label(cities.shown) }))}</span>
      <button type="button" className="btn ghost" onClick={() => void visit(cities.home)}>
        {spaced(t("返回{city}", { city: cities.label }))}
      </button>
    </div>
  );
}

/** The apps that came with pol could not be had: the list holds what the city's residents published, as this device keeps it. */
function Unreachable({ useMarket, say }: Parts): ReactNode {
  const unreachable = useMarket((m) => m.unreachable);
  const tSaid = say("pol-said");
  return unreachable ? <Err text={tSaid("无法连接到本城。这一步需要联网。")} /> : null;
}

/** An address in the workshop that leads to no page here (V0.2's link to an app pol does not have, an app taken down): said so once the market is read. */
function Nowhere({ useMarket, say, back }: Parts): ReactNode {
  const read = useMarket((m) => m.read);
  const error = useMarket((m) => m.error);
  const tKiln = say("kiln");
  return (
    <div className="ws-app">
      <Crumb to={tKiln("工坊")} onClick={() => back(["", "installed"])} />
      <Err text={error} />
      <p className="empty">{read ? tKiln("工坊中没有此应用") : "…"}</p>
    </div>
  );
}
