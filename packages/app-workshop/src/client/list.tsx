// The words of `t`: pol-workshop.

import type { AppStatus } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import { fmt } from "@pol/ui/helpers";
import { Icon } from "@pol/ui-kit/figures";
import { EmptyState } from "@pol/ui-kit/page-state";
import { type ReactNode, type Ref, useEffect, useRef, useState } from "react";
import { addressOf, pageOf } from "./address.ts";
import { AppIcon, Err, type Parts, useByDefault, useClosed, useDown, useMayUse, useMissing } from "./parts.tsx";
import { CATEGORY_ORDER, categoryOf, categoryTitle, serviceTitle, summaryOf, titleOf } from "./words.tsx";

type Act = "install" | "open" | "view" | "blocked" | "none";

export interface Entry {
  readonly path: string;
  readonly id: string;
  readonly app: { readonly icon: string; readonly color: string };
  readonly name: string;
  readonly sub: string;
  readonly tone?: "warn" | "err";
  readonly act: Act;
}

interface Entries {
  readonly sections: readonly { readonly title: string; readonly entries: readonly Entry[] }[];
  readonly all: readonly Entry[];
}

const flat = (sections: Entries["sections"]): Entries => ({ sections, all: sections.flatMap((s) => s.entries) });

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
        sub: t("{services} not loaded in this city", { services: fmt.list(missing.map((s) => serviceTitle(say, s))) }),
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
    const problem = a.error ?? (down(a) ? tKiln("Unpublished in this city") : undefined);
    if (problem !== undefined) return { ...base, sub: problem, tone: "err", act: a.enabled ? "open" : "none" };
    if (a.waiting) {
      return {
        ...base,
        sub: t("Version {version} asks for more permissions and needs your approval.", { version: a.waiting.version }),
        tone: "warn",
        act: "view",
      };
    }
    if (!a.enabled) return { ...base, sub: `${a.version} · ${t("Turned off")}`, act: "none" };
    return { ...base, sub: `${a.version} · ${byDefault(a) ? t("Default in this city") : t("Installed by you")}`, act: "open" };
  };
  const shown = all.filter((a) => mayUse(a) && (!q || `${titleOf(say, a)} ${a.title}`.toLowerCase().includes(q)));
  return flat([{ title: "", entries: shown.map(entry) }]);
}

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
  const placeholder = tab === "browse" ? t("Search apps or authors") : t("Search installed apps");
  return (
    <div className="ws-head">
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
          <span className={tab === "browse" ? "on" : ""}>{t("Browse")}</span>
        </a>
        <a href={addressOf("installed")} aria-current={tab === "installed" ? "page" : undefined}>
          <span className={tab === "installed" ? "on" : ""}>
            {`${t("Installed")} `}
            <span className="num">{installed}</span>
          </span>
        </a>
      </div>
    </div>
  );
}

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
  readonly selected: string | undefined;
  readonly selectedRef: Ref<HTMLDivElement>;
  readonly paged: boolean;
  readonly searching: boolean;
}): ReactNode {
  const { useCity, useCities, useMarket, useDevice, say, t } = parts;
  const read = useMarket((m) => m.read);
  const loading = useMarket((m) => m.loading);
  const shipped = useDevice((d) => d.shipped);
  const cities = useCities((c) => c);
  const closed = useClosed(useCity, cities.shown);
  const mayUse = useMayUse(useMarket);
  const canPublish = cities.shown === cities.home && mayUse({ for: ["resident"] }) && !closed;
  const tKiln = say("kiln");
  const emptyNode = ((): ReactNode => {
    if (entries.all.length > 0) return null;
    if (searching) return <p className="empty">{tKiln("No results")}</p>;
    if (tab === "browse") {
      if (loading && !read) return <p className="empty">…</p>;
      return (
        <EmptyState
          title={t("No apps in Workshop yet.")}
          action={
            canPublish ? (
              <a className="btn accent" href="/push">
                {tKiln("Publish App", { $note: "publish an app you made to this city's workshop" })}
              </a>
            ) : undefined
          }
        />
      );
    }
    return (
      <EmptyState
        title={t("No installed apps yet.")}
        action={
          <a className="btn accent" href={addressOf("")}>
            {t("Browse")}
          </a>
        }
      />
    );
  })();
  return (
    <div className="ws-rows">
      {emptyNode}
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
      {tab === "installed" && shipped.length > 0 ? (
        <a className="ws-system" href={addressOf("system")}>
          <span>{t("Built-in system components · {n}", { n: shipped.length })}</span>
          <Icon name="i-right" />
        </a>
      ) : null}
      <p className="ws-keys wide-only">
        <kbd>↑</kbd> <kbd>↓</kbd> {t("Select")} <kbd>Enter</kbd> {t("Install or open")}
      </p>
    </div>
  );
}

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
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const onInstall = (): void => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void install(e.id).finally(() => {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    });
  };
  switch (e.act) {
    case "install": {
      const label = tKiln("Install", { $ctx: "Button: install this app" });
      return (
        <button type="button" className="btn accent" disabled={busy} aria-busy={busy || undefined} onClick={onInstall}>
          {busy ? `${label}…` : label}
        </button>
      );
    }
    case "open":
      return (
        <a className="btn soft" href={`/app/${e.id}`}>
          {tKiln("Open", { $ctx: "Button: open this app" })}
        </a>
      );
    case "view":
      return (
        <a className="btn accent" href={addressOf(e.path)}>
          {say("os")("View")}
        </a>
      );
    case "blocked":
      return (
        <button type="button" className="btn" disabled>
          {t("Can’t install")}
        </button>
      );
    default:
      return <span />;
  }
}
