// The workshop's list: the search, the two tabs (浏览 and 已装, each at its own
// address), and their rows. 浏览 is one list in the categories' sections, in a
// fixed order, a section with no app not shown, and no buttons to filter by
// (zumind 0187); 已装 is one list with what is wrong said in the row itself
// (0127), and at its end the one line that leads to the parts that came with
// pol. Each row is an icon, a name, one line under it and one button.
//
// Which row is which is worked out once (useEntries), for the rows drawn and for
// the keys that move between them at the desktop's width (page.tsx).
//
// The words of `t`: pol-workshop.

import type { AppStatus } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import type { ReactNode, Ref } from "react";
import { addressOf, pageOf } from "./address.ts";
import { AppIcon, Err, type Parts, useByDefault, useDown, useMayUse, useMissing } from "./parts.tsx";
import { CATEGORY_ORDER, categoryOf, categoryTitle, serviceTitle, summaryOf, titleOf } from "./words.tsx";

/** What a row's button does: install the app, open it, see why it waits, nothing it can do here, or none at all. */
export type Act = "install" | "open" | "view" | "blocked" | "none";

/** One row of the list. */
export interface Entry {
  /** Its app's page, as address.ts's inWorkshop gives it. */
  readonly path: string;
  readonly id: string;
  readonly app: { readonly icon: string; readonly color: string };
  readonly name: string;
  /** The line under the name; `tone` says it in the warning or error colour. */
  readonly sub: string;
  readonly tone?: "warn" | "err";
  readonly act: Act;
}

/** The rows of 浏览 in their sections, or of 已装 in one, as the list draws them. */
export interface Entries {
  readonly sections: readonly { readonly title: string; readonly entries: readonly Entry[] }[];
  readonly all: readonly Entry[];
}

const flat = (sections: Entries["sections"]): Entries => ({ sections, all: sections.flatMap((s) => s.entries) });

/** The rows of the tab shown, found by `search`: 浏览's in its sections, 已装's in one with no title. */
export function useEntries(parts: Parts, tab: "browse" | "installed", search: string): Entries {
  const browse = useBrowseEntries(parts, tab === "browse" ? search : "");
  const installed = useInstalledEntries(parts, tab === "installed" ? search : "");
  return tab === "browse" ? browse : installed;
}

function useBrowseEntries({ useMarket, useDevice, say, t }: Parts, search: string): Entries {
  const all = useMarket((m) => m.listings);
  const names = useMarket((m) => m.names);
  const apps = useDevice((d) => d.apps);
  const mayUse = useMayUse(useMarket);
  const missingOf = useMissing(useMarket, useDevice);
  const q = search.trim().toLowerCase();
  // An app once, at its newest version (the listings come newest first); found by what the person reads and by what
  // the publisher wrote.
  const seen = new Set<string>();
  const listed = all.filter((l) => {
    if (seen.has(l.id) || !mayUse(l)) return false;
    seen.add(l.id);
    return (
      !q ||
      `${titleOf(say, l)} ${summaryOf(say, l)} ${l.title} ${l.summary} ${names.get(l.publisher) ?? ""} ${l.publisher}`
        .toLowerCase()
        .includes(q)
    );
  });
  const entry = (l: Listing): Entry => {
    const missing = missingOf(l);
    const installed = apps.some((a) => a.id === l.id);
    if (!installed && missing.length > 0) {
      return {
        path: pageOf(l),
        id: l.id,
        app: l,
        name: titleOf(say, l),
        sub: t("本城未加载{services}", { services: fmt.list(missing.map((s) => serviceTitle(say, s))) }),
        tone: "err",
        act: "blocked",
      };
    }
    return { path: pageOf(l), id: l.id, app: l, name: titleOf(say, l), sub: summaryOf(say, l), act: installed ? "open" : "install" };
  };
  return flat(
    CATEGORY_ORDER.map((category) => ({
      title: categoryTitle(say, category),
      entries: listed.filter((l) => categoryOf(l) === category).map(entry),
    })).filter((s) => s.entries.length > 0),
  );
}

function useInstalledEntries({ useMarket, useDevice, useCities, say, t }: Parts, search: string): Entries {
  const all = useDevice((d) => d.apps);
  const mayUse = useMayUse(useMarket);
  const byDefault = useByDefault(useMarket, useCities);
  const down = useDown(useMarket, useCities);
  const q = search.trim().toLowerCase();
  const tKiln = say("kiln");
  const entry = (a: AppStatus): Entry => {
    const base = { path: pageOf(a), id: a.id, app: a, name: titleOf(say, a) };
    // What is wrong first: the app not starting, the city having taken it down; then a newer version that waits.
    const problem = a.error ?? (down(a) ? tKiln("已在本城下架") : undefined);
    if (problem !== undefined) return { ...base, sub: problem, tone: "err", act: a.enabled ? "open" : "none" };
    if (a.waiting) {
      return { ...base, sub: t("新版本 {version} 多要了权限，等你同意", { version: a.waiting.version }), tone: "warn", act: "view" };
    }
    if (!a.enabled) return { ...base, sub: `${a.version} · ${t("已停用")}`, act: "none" };
    return { ...base, sub: `${a.version} · ${byDefault(a) ? t("本城默认") : t("自行安装")}`, act: "open" };
  };
  const shown = all.filter((a) => mayUse(a) && (!q || `${titleOf(say, a)} ${a.title}`.toLowerCase().includes(q)));
  return flat([{ title: "", entries: shown.map(entry) }]);
}

/** The search over the list and the two tabs under it. 已装 counts the rows its list shows, not the apps it hides. */
export function ListHead({
  tab,
  search,
  setSearch,
  searchRef,
  useMarket,
  useDevice,
  t,
}: Parts & {
  readonly tab: "browse" | "installed";
  readonly search: string;
  readonly setSearch: (text: string) => void;
  readonly searchRef: Ref<HTMLInputElement>;
}): ReactNode {
  const apps = useDevice((d) => d.apps);
  const mayUse = useMayUse(useMarket);
  const installed = apps.filter(mayUse).length;
  const placeholder = tab === "browse" ? t("搜索应用或作者") : t("搜索已安装的应用");
  return (
    <div className="ws-head">
      {/* 已装 is searched at the desktop's width only, where its list stands beside the page (workshop.css). */}
      <label className={tab === "browse" ? "search" : "search wide-only"}>
        <Icon name="i-search" />
        <input
          ref={searchRef}
          data-ws-search=""
          placeholder={placeholder}
          aria-label={placeholder}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <kbd className="wide-only">/</kbd>
      </label>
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
    </div>
  );
}

/** The rows of the tab shown, in their sections; what to say when there are none. */
export function List({
  tab,
  entries,
  selected,
  selectedRef,
  paged,
  searching,
  ...parts
}: Parts & {
  readonly tab: "browse" | "installed";
  readonly entries: Entries;
  /** The row of the app whose page is beside the list (the desktop's width), or at the address. */
  readonly selected: string | undefined;
  readonly selectedRef: Ref<HTMLDivElement>;
  /** The address is the selected app's page (not the list's own, where the first row is selected). */
  readonly paged: boolean;
  readonly searching: boolean;
}): ReactNode {
  const { useMarket, useDevice, say, t } = parts;
  const read = useMarket((m) => m.read);
  const loading = useMarket((m) => m.loading);
  const listings = useMarket((m) => m.listings);
  const shipped = useDevice((d) => d.shipped);
  const tKiln = say("kiln");
  const empty =
    tab === "browse"
      ? loading && !read
        ? "…"
        : listings.length === 0
          ? tKiln("暂无应用")
          : tKiln("未找到")
      : searching
        ? tKiln("未找到")
        : t("还没有。");
  return (
    <div className="ws-rows">
      {entries.all.length === 0 ? <p className="empty">{empty}</p> : null}
      {entries.sections.map((section) => (
        <section key={section.title} className="ws-section">
          {section.title ? <h5>{section.title}</h5> : null}
          {section.entries.map((e) => (
            <Row
              key={e.id}
              e={e}
              on={e.path === selected}
              current={paged && e.path === selected}
              rowRef={e.path === selected ? selectedRef : undefined}
              {...parts}
            />
          ))}
        </section>
      ))}
      {/* What came with pol: kernel services and boot-group apps, behind one line, on a page of their own. */}
      {tab === "installed" && shipped.length > 0 ? (
        <a className="ws-system" href={addressOf("system")}>
          <span>{t("随 pol 附带的系统组件 · {n} 个", { n: shipped.length })}</span>
          <Icon name="i-right" />
        </a>
      ) : null}
      <p className="ws-keys wide-only">
        <kbd>↑</kbd> <kbd>↓</kbd> {t("选择")} <kbd>Enter</kbd> {t("安装或打开")}
      </p>
    </div>
  );
}

/** One row: the whole of it leads to the app's page (workshop.css: the link's box covers it), the button stands above. */
function Row({
  e,
  on,
  current,
  rowRef,
  say,
  t,
  install,
}: Parts & {
  readonly e: Entry;
  readonly on: boolean;
  readonly current: boolean;
  readonly rowRef: Ref<HTMLDivElement> | undefined;
}): ReactNode {
  const tKiln = say("kiln");
  return (
    <div ref={rowRef} className={on ? "ws-row on" : "ws-row"}>
      <AppIcon app={e.app} size="sm" />
      <a href={addressOf(e.path)} aria-current={current ? "page" : undefined}>
        <b>{e.name}</b>
        {e.tone === "err" ? <Err text={e.sub} /> : <span className={e.tone ? `sub ${e.tone}` : "sub"}>{e.sub}</span>}
      </a>
      <RowButton e={e} install={install} say={say} t={t} tKiln={tKiln} />
    </div>
  );
}

function RowButton({
  e,
  install,
  say,
  t,
  tKiln,
}: {
  readonly e: Entry;
  readonly install: Parts["install"];
  readonly say: Parts["say"];
  readonly t: Parts["t"];
  readonly tKiln: ReturnType<Parts["say"]>;
}): ReactNode {
  switch (e.act) {
    case "install":
      return (
        <button type="button" className="btn accent" onClick={() => void install(e.id)}>
          {tKiln("安装", { $ctx: "按钮：装上这个应用" })}
        </button>
      );
    case "open":
      return (
        <a className="btn soft" href={`/app/${e.id}`}>
          {tKiln("打开", { $ctx: "按钮：打开这个应用" })}
        </a>
      );
    case "view":
      return (
        <a className="btn accent" href={addressOf(e.path)}>
          {say("os")("查看")}
        </a>
      );
    case "blocked":
      return (
        <button type="button" className="btn" disabled>
          {t("无法安装")}
        </button>
      );
    default:
      return <span />;
  }
}
