// 工坊's page (apps/web/design/kiln-ui.html): browse, one page per app, 已装,
// the city switcher, and the page of each part that came with pol. Its 安装
// buttons, on a card in the list and on an app's page, install the app at once,
// with no card to agree on first (0150); what the app asks for is listed on its
// page. An installed app whose newer version asks for more than the person
// agreed to says so on its page and in 已装, and is updated only when the
// person agrees there (0108, 0142). Each page is at an address of its own
// (address.ts): which one is drawn follows the layout's.
//
// Over every page of it, the city's bar (ui-city's factory city.bar: the way
// back, the workshop's picture, and at its end the word that says how the way
// to the city stands) and the city's line under it (city.line), as on
// every page of the shell; the workshop says its name under the bar.
//
// Every component here is given props and nothing else: the workshop's three
// sources as hooks (useCities, useMarket, useDevice) and where the page is
// (useAt), the model's actions, the ways to move, `t` for the workshop's own
// words and `say` for the domains of V0.2's sentences.
//
// The words of `t`: pol-workshop.

import type { AppStatus, Shipped } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Icon, Sigil } from "@pol/ui-kit/figures";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { Popover, PopoverContent, PopoverTrigger } from "@pol/ui-kit/popover";
import { type ReactNode, useState } from "react";
import { POL } from "../model.ts";
import { addressOf, inWorkshop, pageOf, placeOf } from "./address.ts";
import {
  AppIcon,
  Crumb,
  Err,
  type Parts,
  useClosed,
  useLabel,
  useMayUse,
  useMissing,
  useWorkshopOf,
  type WorkshopProps,
} from "./parts.tsx";
import { Rows, Services, UpdateCard, usesAny } from "./rows.tsx";
import { ago, partSummary, pluginName, serviceTitle, spaced, summaryOf, titleOf } from "./words.tsx";
import "@pol/ui-kit/kiln.css";
import "./workshop.css";

export type { WorkshopFace, WorkshopProps } from "./parts.tsx";

export function WorkshopPage({
  useAt,
  useCity,
  useCities,
  useMarket,
  useDevice,
  say,
  t,
  move,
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
  // What the person searched for stays while they move between the workshop's pages.
  const [search, setSearch] = useState("");
  const parts: Parts = { useCity, useCities, useMarket, useDevice, say, t, move, back, visit, install, uninstall, setEnabled, update };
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
        // Each address is drawn afresh: arriving at another closes what was open on the page before.
        <At key={path} path={path} search={search} setSearch={setSearch} {...parts} />
      ) : (
        <p className="empty">{t("这台设备还不属于哪座城。")}</p>
      )}
    </div>
  );
}

function At({
  path,
  search,
  setSearch,
  ...parts
}: Parts & { readonly path: string; readonly search: string; readonly setSearch: (text: string) => void }): ReactNode {
  const { useMarket, useDevice } = parts;
  const listings = useMarket((m) => m.listings);
  const shipped = useDevice((d) => d.shipped);
  const error = useMarket((m) => m.error);
  const place = placeOf(path);
  switch (place.kind) {
    case "app": {
      const l = listings.find((x) => x.id === place.id);
      return l ? <AppPage l={l} {...parts} /> : <Nowhere {...parts} />;
    }
    case "named": {
      const l = listings.find((x) => x.publisher === POL && x.name === place.name);
      return l ? <AppPage l={l} {...parts} /> : <Nowhere {...parts} />;
    }
    case "shipped": {
      const p = shipped.find((x) => x.id === place.id);
      return p ? <PartPage p={p} {...parts} /> : <Nowhere {...parts} />;
    }
    case "none":
      return <Nowhere {...parts} />;
  }
  return (
    <div className="app">
      <Bar {...parts} />
      <Visiting {...parts} />
      <Toolbar tab={place.kind} search={search} setSearch={setSearch} {...parts} />
      <Err text={error} />
      {place.kind === "browse" ? <Unreachable {...parts} /> : null}
      {place.kind === "browse" ? <Browse search={search} {...parts} /> : <Installed {...parts} />}
    </div>
  );
}

// ---- the list and 已装 ----

/** The line over the list and 已装, under the city's bar: 工坊, the city switcher, and 发布应用 for a resident. */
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
        {publishes ? (
          <a className="btn" href="/push">
            <Icon name="i-plus" />
            {tKiln("发布应用", { $note: "把自己做的应用发到本城的工坊" })}
          </a>
        ) : null}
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

/** The two tabs, 浏览 and 已装, each at its own address. 已装 counts the rows its list shows (mayUse), not the apps for the city's offices it hides. */
function Toolbar({
  tab,
  search,
  setSearch,
  useMarket,
  useDevice,
  t,
}: Parts & { readonly tab: "browse" | "installed"; readonly search: string; readonly setSearch: (text: string) => void }): ReactNode {
  const apps = useDevice((d) => d.apps);
  const mayUse = useMayUse(useMarket);
  const installed = apps.filter(mayUse).length;
  return (
    <div className="toolbar">
      <div className="seg">
        <a href={addressOf("")} aria-current={tab === "browse" ? "page" : undefined}>
          <span className={tab === "browse" ? "on" : ""}>{t("浏览")}</span>
        </a>
        <a href={addressOf("installed")} aria-current={tab === "installed" ? "page" : undefined}>
          <span className={tab === "installed" ? "on" : ""}>
            {`${t("已装")} `}
            <span className="num">{installed}</span>
          </span>
        </a>
      </div>
      {tab === "browse" ? (
        <label className="search">
          <Icon name="i-search" />
          <input placeholder={t("搜索应用或作者")} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
      ) : null}
    </div>
  );
}

/** The apps that came with pol could not be had: the list holds what the city's residents published, as this device keeps it. */
function Unreachable({ useMarket, say }: Parts): ReactNode {
  const unreachable = useMarket((m) => m.unreachable);
  const tSaid = say("pol-said");
  return unreachable ? <Err text={tSaid("无法连接到本城。这一步需要联网。")} /> : null;
}

function Browse({ search, ...parts }: Parts & { readonly search: string }): ReactNode {
  const { useMarket, say } = parts;
  const all = useMarket((m) => m.listings);
  const loading = useMarket((m) => m.loading);
  const names = useMarket((m) => m.names);
  const mayUse = useMayUse(useMarket);
  const tKiln = say("kiln");
  const q = search.trim().toLowerCase();
  // Every app in one list, with no categories to pick from (负责人 2026-11-20); found by what the person reads
  // and by what the publisher wrote. A listing still carries its category, which nothing here shows.
  const shown = all.filter(
    (l) =>
      mayUse(l) &&
      (!q ||
        `${titleOf(say, l)} ${summaryOf(say, l)} ${l.title} ${l.summary} ${names.get(l.publisher) ?? ""} ${l.publisher}`
          .toLowerCase()
          .includes(q)),
  );
  return shown.length === 0 ? (
    <p className="empty">{loading ? "…" : all.length === 0 ? tKiln("暂无应用") : tKiln("未找到")}</p>
  ) : (
    <div className="grid">
      {shown.map((l) => (
        <Card key={`${l.id} ${l.cid}`} l={l} {...parts} />
      ))}
    </div>
  );
}

function Card({ l, useMarket, useDevice, say, t, install }: Parts & { readonly l: Listing }): ReactNode {
  const installed = useDevice((d) => d.apps.some((a) => a.id === l.id));
  const byDefault = useMarket((m) => m.defaults.has(l.id));
  const name = useMarket((m) => m.names.get(l.publisher) ?? "");
  const services = useMissing(useMarket, useDevice)(l);
  const tKiln = say("kiln");
  return (
    <article className="card">
      <AppIcon app={l} />
      <h4>
        {/* The whole card leads to the app's page (workshop.css): the link's box covers it, the button stands above. */}
        <a href={addressOf(pageOf(l))}>{titleOf(say, l)}</a>
      </h4>
      {/* A resident's app says who published it, by the name on their card, and when; one that came with pol has
          neither (its page says how it came). With no name, only when: never a piece of a DID. */}
      {l.publisher !== POL ? <span className="by">{name ? `${name} · ${ago(say, l.at)}` : ago(say, l.at)}</span> : null}
      <p>{summaryOf(say, l)}</p>
      <div className="foot">
        {byDefault ? (
          <span className="mark default">{t("本城默认")}</span>
        ) : services.length > 0 ? (
          <span className="mark block">
            <Icon name="i-alert" />
            {t("本城未加载{services}", { services: fmt.list(services.map((s) => serviceTitle(say, s))) })}
          </span>
        ) : (
          <span />
        )}
        {installed ? (
          <button type="button" className="btn ghost">
            <Icon name="i-check" />
            {tKiln("已安装", { $ctx: "标记：现在装的是这一版" })}
          </button>
        ) : services.length > 0 ? (
          <button type="button" className="btn" disabled>
            {t("无法安装")}
          </button>
        ) : (
          <button type="button" className="btn accent" onClick={() => void install(l.id)}>
            {tKiln("安装", { $ctx: "按钮：装上这个应用" })}
          </button>
        )}
      </div>
    </article>
  );
}

function Installed(parts: Parts): ReactNode {
  const { useMarket, useDevice, useCities, say, t } = parts;
  const all = useDevice((d) => d.apps);
  const shipped = useDevice((d) => d.shipped);
  const market = useMarket((m) => m);
  const shown = useCities((c) => c.shown);
  const mayUse = useMayUse(useMarket);
  const apps = all.filter(mayUse);
  // Grouped by what the city installs for everyone now, as 浏览 marks it: an app the city stopped installing for
  // everyone is the person's own from then on. One from a city whose workshop is not the one read here keeps how it came.
  const isDefault = (a: AppStatus): boolean => (market.read && a.city === shown ? market.defaults.has(a.id) : a.byDefault);
  const byDefault = apps.filter(isDefault);
  const own = apps.filter((a) => !isDefault(a));
  // Newer versions that ask for more: said here, agreed to on the app's page; nothing opens by itself (0142).
  const waiting = apps.filter((a) => a.waiting !== undefined);
  return (
    <>
      {waiting.length > 0 ? (
        <div className="attention">
          {waiting.map((a) => (
            <div key={a.id} className="att">
              <AppIcon app={a} size="sm" />
              <div>
                <b>{titleOf(say, a)}</b>
                <div className="sub">
                  <span className="tag orange">{t("新版本")}</span>
                  {t("{version} 多要了授权，等你同意", { version: a.waiting?.version ?? "" })}
                </div>
              </div>
              <button type="button" className="btn" onClick={() => parts.move(pageOf(a))}>
                {say("os")("查看")}
              </button>
            </div>
          ))}
        </div>
      ) : null}
      <div className="groups">
        {byDefault.length > 0 ? (
          <div className="group">
            <h5>{t("本城默认")}</h5>
            {byDefault.map((a) => (
              <Row key={a.id} a={a} {...parts} />
            ))}
          </div>
        ) : null}
        <div className="group">
          <h5>{t("自行安装")}</h5>
          {own.length > 0 ? own.map((a) => <Row key={a.id} a={a} {...parts} />) : <p className="empty">{t("还没有。")}</p>}
        </div>
        {/* What came with pol: kernel services and boot-group apps. Shown, not switched or removed; the row's ID is code. */}
        {shipped.length > 0 ? (
          <div className="group">
            <h5>{say("kernel")("系统")}</h5>
            {shipped.map((p) => (
              <PartRow key={p.id} p={p} {...parts} />
            ))}
          </div>
        ) : null}
      </div>
    </>
  );
}

function Row({ a, useMarket, useCities, say, t, setEnabled }: Parts & { readonly a: AppStatus }): ReactNode {
  const home = useCities((c) => c.home);
  const down = useMarket((m) => a.city === home && m.takenDown.has(a.id));
  const workshopOf = useWorkshopOf(useCities, t);
  const tKiln = say("kiln");
  const problem = a.error ?? (down ? tKiln("已在本城下架") : undefined);
  return (
    <div className="item">
      <AppIcon app={a} size="sm" />
      <a href={addressOf(pageOf(a))}>
        <b>{titleOf(say, a)}</b>
        {problem ? <Err text={problem} /> : <div className="sub">{`${a.version} · ${workshopOf(a.city)}`}</div>}
      </a>
      {down ? (
        <span className="switch off locked" title={tKiln("已在本城下架")} />
      ) : (
        <button
          type="button"
          className={a.enabled ? "switch" : "switch off"}
          role="switch"
          aria-checked={a.enabled}
          title={a.enabled ? t("停用") : t("启用")}
          onClick={() => void setEnabled(a.id, !a.enabled)}
        />
      )}
    </div>
  );
}

function PartRow({ p, say, t }: Parts & { readonly p: Shipped }): ReactNode {
  return (
    <div className="item">
      <AppIcon app={{ icon: "keys" in p.grants ? "i-key" : "a-sheet", color: "blue" }} size="sm" />
      <a href={addressOf(`installed/${p.id}`)}>
        <b>{pluginName(say, p)}</b>
        {p.running ? (
          <div className="sub">
            {p.version ? `${p.version} · ` : null}
            <code>{p.id}</code>
          </div>
        ) : (
          <Err text={t("没有运行")} />
        )}
      </a>
    </div>
  );
}

// ---- an app's page, a part's page, no page ----

function AppPage({ l, ...parts }: Parts & { readonly l: Listing }): ReactNode {
  const { useCity, useMarket, useDevice, useCities, say, t, back, install, uninstall } = parts;
  const installed = useDevice((d) => d.apps.find((a) => a.id === l.id));
  const listings = useMarket((m) => m.listings);
  const coordinator = useMarket((m) => m.coordinator);
  const error = useMarket((m) => m.error);
  const name = useMarket((m) => m.names.get(l.publisher) ?? "");
  const shown = useCities((c) => c.shown);
  // A closed city (zumind 0184) is not managed any more: no way to 大使馆's switches. Installing, opening and removing
  // the app stay: they change this device and the person's own sealed record (me/box), nothing of the city's.
  const closed = useClosed(useCity, shown);
  const label = useLabel(useCities);
  const workshopOf = useWorkshopOf(useCities, t);
  const missing = useMissing(useMarket, useDevice)(l);
  const tKiln = say("kiln");
  const versions = listings.filter((x) => x.id === l.id);
  const updated = ago(say, l.at);
  const shippedApp = l.publisher === POL;
  // 服务 only when the app uses something: no heading over nothing.
  const services = usesAny(l) ? (
    <div>
      <h5>{t("服务")}</h5>
      <Services l={l} {...parts} />
    </div>
  ) : null;
  // Who published it, by name, under 作者; an app that came with pol has no person behind it, and its 来源 says 内置应用.
  const author = shippedApp ? null : (
    <div>
      <h5>{tKiln("作者")}</h5>
      <div className="maker">
        <span className="avatar">
          <Sigil value={l.publisher} size={40} />
        </span>
        <div>
          <b>{name}</b>
          <div>
            <span className="ok">{spaced(say("os")("{city}居民", { city: label(shown) }))}</span>
          </div>
        </div>
      </div>
    </div>
  );
  return (
    <div className="app">
      {/* Back to the list the page was opened from, the list or 已装, as it was left. */}
      <Crumb to={tKiln("工坊")} onClick={() => back(["", "installed"])} />
      <div className="hero">
        <AppIcon app={l} size="xl" />
        <div className="name">
          <h3>{titleOf(say, l)}</h3>
          <div className="tagline">{summaryOf(say, l)}</div>
        </div>
        <div className="acts">
          {/* Whether the city installs it for everyone, or has taken it down, a coordinator turns in 大使馆's 本城的应用. */}
          {coordinator && !closed ? (
            <a className="btn ghost more" href={`/embassy/${shown}/apps`}>
              {t("在大使馆管理")}
            </a>
          ) : null}
          {/* An installed app's main button opens it (the layout follows the link without loading the page again). */}
          {installed ? (
            <a className="btn accent lg" href={`/app/${l.id}`}>
              {tKiln("打开", { $ctx: "按钮：打开这个应用" })}
            </a>
          ) : null}
          {installed ? (
            <button type="button" className="btn ghost lg" onClick={() => void uninstall(l.id)}>
              {tKiln("卸载")}
            </button>
          ) : (
            <button type="button" className="btn accent lg" disabled={missing.length > 0} onClick={() => void install(l.id)}>
              {tKiln("安装", { $ctx: "按钮：装上这个应用" })}
            </button>
          )}
        </div>
      </div>
      {installed?.waiting ? <UpdateCard l={l} waiting={installed.waiting} {...parts} /> : null}
      {coordinator && closed ? <p className="muted">{t("这座城已关闭，不能再更改本城的应用。")}</p> : null}
      <Err text={error} />
      {/* Each fact once: who published the app is in the 作者 block below; an app that came with pol has no time of
          its own, so no 更新, and its 来源 is 内置应用. No ID: it is code, and the page's address carries it. */}
      <div className="facts">
        <Fact k={tKiln("版本")} v={l.version} />
        {updated !== "" ? <Fact k={t("更新")} v={updated} /> : null}
        <Fact
          k={tKiln("来源", { $ctx: "应用页：这个应用由哪座城托管，或是内置应用" })}
          v={shippedApp ? tKiln("内置应用") : workshopOf(shown)}
        />
      </div>
      <div className="cols">
        {/* No 介绍 here: a listing says what the app does in its summary alone, which the tagline above says already.
            历史版本 only when there is more than one: a single version is the 版本 above. Without it, 服务 takes the
            wide column and 作者 stays at the side. */}
        <div className="main">
          {versions.length > 1 ? (
            <div>
              <h5>{tKiln("历史版本")}</h5>
              <div className="versions">
                {versions.map((x) => (
                  <div key={x.cid} className="ver">
                    <b>{x.version}</b>
                    <span>{x.notes}</span>
                    <span>{ago(say, x.at)}</span>
                  </div>
                ))}
              </div>
            </div>
          ) : (
            services
          )}
        </div>
        <div className="side">
          {versions.length > 1 ? services : null}
          {author}
        </div>
      </div>
    </div>
  );
}

function Fact({ k, v }: { readonly k: string; readonly v: string }): ReactNode {
  return (
    <div className="fact">
      <span className="k">{k}</span>
      <span className="v">{v}</span>
    </div>
  );
}

/** The page of one plugin that came with pol: what it is, what it uses and may sign. To read only. */
function PartPage({ p, say, t, back }: Parts & { readonly p: Shipped }): ReactNode {
  const types = (p.grants as { keys?: { types?: readonly string[] } }).keys?.types ?? [];
  const tKiln = say("kiln");
  return (
    <div className="app">
      <Crumb to={t("已装")} onClick={() => back(["installed"])} />
      <div className="hero">
        <AppIcon app={{ icon: types.length > 0 ? "i-key" : "a-sheet", color: "blue" }} size="xl" />
        <div className="name">
          <h3>{pluginName(say, p)}</h3>
          <div className="tagline">{partSummary(say, p)}</div>
        </div>
        <div className="acts">
          {p.home !== undefined ? (
            <a className="btn accent" href={p.home}>
              {tKiln("打开", { $ctx: "按钮：打开这个应用" })}
            </a>
          ) : null}
        </div>
      </div>
      <Rows
        rows={[
          ["a-sheet", tKiln("版本"), p.version, t("随 pol 发布")],
          ["a-sheet", t("包"), p.name, p.id],
          ["a-sheet", say("events")("状态"), p.running ? say("kernel")("运行中") : t("没有运行"), ""],
          ...p.uses.map((svc) => ["i-spark", t("用到"), svc, ""] as const),
          ...types.map((type) => ["i-key", t("签"), type, t("以你的身份")] as const),
        ]}
      />
    </div>
  );
}

/** An address in the workshop that leads to no page here (V0.2's link to an app pol does not have, an app taken down): said so once the market is read. */
function Nowhere({ useMarket, say, back }: Parts): ReactNode {
  const read = useMarket((m) => m.read);
  const error = useMarket((m) => m.error);
  const tKiln = say("kiln");
  return (
    <div className="app">
      <Crumb to={tKiln("工坊")} onClick={() => back(["", "installed"])} />
      <Err text={error} />
      <p className="empty">{read ? tKiln("工坊中没有此应用") : "…"}</p>
    </div>
  );
}
