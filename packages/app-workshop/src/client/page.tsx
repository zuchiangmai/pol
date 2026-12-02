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
import { Err, type Parts, useClosed, useLabel, useMayUse, type WorkshopProps } from "./parts.tsx";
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
  visit,
  install,
  uninstall,
  setEnabled,
  update,
  renderFactorySlot,
  go,
  up,
}: WorkshopProps): ReactNode {
  const shown = useCities((c) => c.shown);
  const path = useAt((at) => inWorkshop(at.path) ?? "");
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
    visit,
    install,
    uninstall,
    setEnabled,
    update,
  };
  const title = say("kiln")("工坊");
  const place = placeOf(path);
  const isSubRoute = path !== "" && path !== "installed";
  const parentAddress =
    place.kind === "shipped"
      ? "/workshop/system"
      : place.kind === "system" || lastTab === "installed"
        ? "/workshop/installed"
        : "/workshop";
  const plain = (
    <PageBar
      title={title}
      picture={<Picture art="stoa" ground="kiln" title={title} />}
      named={false}
      back={
        isSubRoute
          ? { label: say("os")("返回"), go: () => (up ? up(parentAddress) : go(parentAddress)) }
          : { label: say("os")("返回桌面"), go: () => go("/") }
      }
    />
  );
  return (
    <div className="ws-page">
      {renderFactorySlot(
        "city.bar",
        {
          title,
          picture: { art: "stoa", ground: "kiln" },
          named: false,
          ...(isSubRoute
            ? {
                goBack: parentAddress,
                ...(place.kind === "shipped" ? {} : { subTitle: title, splitAt: 960 }),
              }
            : {}),
        },
        { fallback: plain },
      )}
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
      <main key={path} className="ws-detail">
        {detail}
      </main>
    </div>
  );
}

function Bar({ useCity, useCities, useMarket, t, say, visit }: Parts): ReactNode {
  const cities = useCities((c) => c);
  const closed = useClosed(useCity, cities.shown);
  const label = useLabel(useCities);
  const mayUse = useMayUse(useMarket);
  const [open, setOpen] = useState(false);
  const [address, setAddress] = useState("");
  const tKiln = say("kiln");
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

function Unreachable({ useMarket, say }: Parts): ReactNode {
  const unreachable = useMarket((m) => m.unreachable);
  const tSaid = say("pol-said");
  return unreachable ? <Err text={tSaid("无法连接到本城。这一步需要联网。")} /> : null;
}

function Nowhere({ useMarket, say }: Parts): ReactNode {
  const read = useMarket((m) => m.read);
  const error = useMarket((m) => m.error);
  const tKiln = say("kiln");
  return (
    <div className="ws-app">
      <Err text={error} />
      <p className="empty">{read ? tKiln("工坊中没有此应用") : "…"}</p>
    </div>
  );
}
