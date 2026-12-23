import { cell } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import { field, fields } from "@pol/boot/config";
import { RESERVED_NAMES } from "@pol/contract/market";
import { cityInPath } from "@pol/contract/places";
import { domain, appTitle as titleOfApp } from "@pol/locale/words";
import type { Source } from "@pol/ui";
import { carriesInvite } from "@pol/ui/fresh";
import type { ArtName } from "@pol/ui-theme/art";
import { type Context, Service } from "cordis";
import { type Address, type AppAt, appAt, appBase, appTitle, type KnownListing, type Lead, leadOf, SHIPPED_APPS } from "./addresses.ts";
import { arriving, back, cameFrom, leaving, stepUp } from "./back.ts";
import type { Missing, PanelInfo } from "./panel.ts";
import { pathIn, pathOut } from "./place.ts";
import { keepsInShell, legacyPath, longestPrefix, pageFor, scrollOf } from "./routes.ts";
import { type Said, type Sayer, sayer } from "./said.ts";
import { VERSION } from "./version.ts";

export type { Missing, PanelInfo } from "./panel.ts";

const tShell = domain("pol-shell");

declare module "cordis" {
  interface Context {
    layout: LayoutService;
  }
}

/** One entry of `main` that may draw an address, and the `sub` it is given there (the owner's share). */
export interface Drawn {
  readonly key: string;
  readonly sub: string;
}

import { APP_PAGE, MISSING_PAGE, OPENING_PAGE } from "@pol/contract/routes";

export { APP_PAGE, MISSING_PAGE, OPENING_PAGE };

type PageMark = { readonly icon: string; readonly color: string };

interface NavigationSpec {
  readonly order: number;
  readonly picture: { readonly art: ArtName; readonly ground?: string } | { readonly app: PageMark };
  readonly label?: () => string;
  readonly terms?: string;
  readonly switcher?: boolean;
  readonly desk?: "tile";
  readonly add?: () => { readonly name: string; readonly title: string };
  readonly widget?: { readonly name: string; readonly mark: PageMark; readonly signed?: boolean };
}

export interface PageLink extends Omit<NavigationSpec, "label" | "add"> {
  readonly add?: { readonly name: string; readonly title: string };
  readonly key: string;
  readonly path: string;
  readonly title: string;
}

export interface PageSpec {
  readonly navigation?: NavigationSpec;
  readonly key: string;
  readonly exact?: readonly string[];
  readonly prefixes?: readonly string[];
  readonly title: (path: string) => string | undefined;
  readonly titleSource?: Source<unknown>;
  readonly wide?: boolean;
  readonly draws?: (at: PanelInfo) => readonly Drawn[];
}

function appSub(rest: string): string {
  return rest
    .split("/")
    .slice(1)
    .map((part) => {
      try {
        return decodeURIComponent(part);
      } catch {
        return part;
      }
    })
    .join("/");
}

export interface GoOptions {
  readonly replace?: boolean;
}

export interface LayoutConfig {
  readonly prefix: string;
  readonly standalone?: boolean;
  readonly siteName?: string;
}

export class LayoutError extends Error {
  override name = "LayoutError";
}

/** V0.2's pages that are the shell's own pages in pol. */
export const V02_PAGES: Readonly<Record<string, string>> = {
  "": "/",
  kiln: "/workshop",
  passport: "/passport",
  hall: "/settings",
  identity: "/me",
  log: "/settings/log",
};

const START: PanelInfo = Object.freeze({
  activePanelId: null,
  app: null,
  rest: "",
  missing: { kind: "none" } as const,
  path: "/",
  search: "",
  hash: "",
  from: undefined,
  move: 0,
  moved: false,
  y: 0,
});

const sameMissing = (a: Missing | null, b: Missing | null): boolean =>
  a === b ||
  (a !== null &&
    b !== null &&
    a.kind === b.kind &&
    (a.kind !== "app" || (b.kind === "app" && a.name === b.name && a.title === b.title && a.id === b.id)));
const same = (a: PanelInfo, b: PanelInfo): boolean =>
  a.activePanelId === b.activePanelId &&
  a.app === b.app &&
  a.rest === b.rest &&
  sameMissing(a.missing, b.missing) &&
  a.path === b.path &&
  a.search === b.search &&
  a.hash === b.hash &&
  a.from === b.from &&
  a.move === b.move &&
  a.moved === b.moved &&
  a.y === b.y;

const firstOf = (address: string): string => address.split("/")[1] ?? "";

const PLAIN_CLICK = { button: 0, modified: false, target: "", download: false };

const servedByHost = (address: string): boolean => {
  if (typeof location === "undefined" || !address.startsWith("/")) return false;
  const here = new URL(location.href);
  const there = new URL(address, here);
  return !keepsInShell(there, here, PLAIN_CLICK) && !carriesInvite(there.hash);
};

export class LayoutService extends Service {
  static readonly inject = ["slots"];
  static readonly Config = fields<LayoutConfig>({
    prefix: field.string(""),
    standalone: field.boolean(false),
    siteName: field.string(""),
  });
  static readonly about = { title: "Layout", summary: "Page routing, navigation, and back history", version: VERSION };

  /** dsh's panelInfo: where the page is. The root's hook usePanelInfo reads it. */
  readonly panelInfo: Source<PanelInfo>;
  /** The line at the foot of the page (said.ts), which the frame's toast entry reads. */
  readonly said: Source<Said>;
  /** The move (PanelInfo.move) whose page has last drawn: the frame scrolls, focuses and names a page once it has. */
  readonly landing: Source<number>;
  /** Incremented when an on-demand app opening settles without replacing the page (confirm, blocked, or missing). */
  readonly settled: Source<number>;
  readonly navigation: Source<readonly PageLink[]>;

  private readonly m: {
    prefix: string;
    readonly standalone: boolean;
    readonly pages: PageSpec[];
    readonly navigation: ReturnType<typeof cell<readonly PageLink[]>>;
    readonly catalogs: Set<Source<ReadonlyMap<string, KnownListing>>>;
    readonly listeners: Set<() => void>;
    snapshot: PanelInfo;
    readonly sayer: Sayer;
    readonly landing: ReturnType<typeof cell<number>>;
    readonly settled: ReturnType<typeof cell<number>>;
  };

  constructor(ctx: Context, config: LayoutConfig = { prefix: "" }) {
    super(ctx, "layout");
    const said = cell<Said>({ text: "", bad: false, show: false });
    const m: LayoutService["m"] = {
      prefix: config.prefix,
      standalone: config.standalone === true,
      pages: [],
      navigation: cell<readonly PageLink[]>([]),
      catalogs: new Set(),
      listeners: new Set(),
      snapshot: START,
      sayer: sayer(said),
      landing: cell(-1),
      settled: cell(0),
    };
    this.m = m;
    this.navigation = { getSnapshot: m.navigation.getSnapshot, subscribe: m.navigation.subscribe };
    ctx.on("locale/change", () => this.refreshNavigation());
    this.said = { getSnapshot: said.getSnapshot, subscribe: said.subscribe };
    this.landing = { getSnapshot: m.landing.getSnapshot, subscribe: m.landing.subscribe };
    this.settled = { getSnapshot: m.settled.getSnapshot, subscribe: m.settled.subscribe };
    ctx.effect(() => () => m.sayer.stop(), "ui-layout.said");
    this.panelInfo = {
      getSnapshot: () => m.snapshot,
      subscribe: (listener) => {
        m.listeners.add(listener);
        return () => m.listeners.delete(listener);
      },
    };
    if (typeof location === "undefined") return;
    history.scrollRestoration = "manual";

    if (m.prefix === "") {
      const named = cityInPath(location.pathname);
      if (named) history.replaceState(history.state, "", named.rest + location.search + location.hash);
    } else if (!location.pathname.startsWith(`${m.prefix}/`) && location.pathname !== m.prefix) {
      const named = cityInPath(location.pathname);
      if (named) history.replaceState(history.state, "", pathOut(m.prefix, named.rest) + location.search + location.hash);
    }
    this.update(0, false, 0);

    const go = (address: string, options?: GoOptions): void => (options !== undefined ? this.go(address, options) : this.go(address));
    const up = (fallback?: string): void => this.up(fallback);
    const toast = (text: string, bad = false): void => this.toast(text, bad);
    ctx.effect(() => {
      const onPop = (event: PopStateEvent): void => this.update(m.snapshot.move + 1, true, scrollOf(event.state));
      const onClick = (event: MouseEvent): void => {
        if (event.defaultPrevented) return;
        if ((event.target as Element | null)?.closest?.("[data-home]")) {
          event.preventDefault();
          go("/");
          return;
        }
        const link = (event.target as Element | null)?.closest?.("a[href]");
        if (!(link instanceof HTMLAnchorElement) || event.defaultPrevented) return;
        const click = {
          button: event.button,
          modified: event.metaKey || event.ctrlKey || event.shiftKey || event.altKey,
          target: link.target,
          download: link.hasAttribute("download"),
        };
        const href = new URL(link.href);
        if (!keepsInShell(href, new URL(location.href), click)) return;
        if (cityInPath(href.pathname) && `/${firstOf(href.pathname)}` !== m.prefix) return;
        event.preventDefault();
        const target = href.pathname + href.search + href.hash;
        if (link.hasAttribute("data-up")) up(link.getAttribute("data-up") || target);
        else if (link.hasAttribute("data-replace")) go(target, { replace: true });
        else go(target);
      };
      addEventListener("popstate", onPop);
      document.addEventListener("click", onClick, true);
      return () => {
        removeEventListener("popstate", onPop);
        document.removeEventListener("click", onClick, true);
      };
    }, "ui-layout.moves");
    const again = (): void => this.update(m.snapshot.move, m.snapshot.moved, m.snapshot.y);
    ctx.on("apps/changed", again);
    ctx.on("internal/service", (name) => {
      if (name === "apps") again();
    });
    ctx.slots.provideRoot({ hooks: { panelInfo: this.panelInfo }, props: { go, up, toast } });
  }

  /** Says one line at the foot of the page; `bad` for bad news, which stays longer. */
  toast(text: string, bad = false): void {
    this.m.sayer.say(text, bad);
  }

  /** The page of the move now on the page has drawn. Said again, it changes nothing. */
  landed(): void {
    this.m.landing.set(this.m.snapshot.move);
  }

  /** Tells the shell that an on-demand app opening has settled on a static screen without mounting an app. */
  openingSettled(): void {
    this.m.settled.set(this.m.settled.getSnapshot() + 1);
  }

  /**
   * The entries of `main` that may draw the page at `info`, best first, the page that says nothing answers last: an
   * installed app's own page, else its data tree; a registered page's (its `draws`, else its own key).
   */
  entriesAt(info: PanelInfo): readonly Drawn[] {
    const missing: Drawn = { key: MISSING_PAGE, sub: "" };
    if (info.missing?.kind === "app") {
      return [{ key: OPENING_PAGE, sub: info.missing.id ?? info.missing.name }, missing];
    }
    if (info.missing !== null || info.activePanelId === null) return [missing];
    if (info.app !== null) return [{ key: info.activePanelId, sub: appSub(info.rest) }, { key: APP_PAGE, sub: info.rest }, missing];
    const spec = this.m.pages.find((page) => page.key === info.activePanelId);
    if (!spec) return [missing];
    return [...(spec.draws?.(info) ?? [{ key: spec.key, sub: info.rest }]), missing];
  }

  /** The name of the page at `info` in the person's words, for the tab and for screen readers; undefined: the city's own name. */
  titleOf(info: PanelInfo): string | undefined {
    const lost = info.missing;
    if (lost?.kind === "app") return lost.name ? (SHIPPED_APPS.has(lost.name) ? appTitle(lost.name) : lost.title || lost.name) : undefined;
    if (lost?.kind === "gone") return tShell("Address from the old version");
    if (lost !== null || info.activePanelId === null) return tShell("Page Not Found", { $ctx: "panel title" });
    if (info.app !== null) {
      const app = this.apps()?.find((a) => a.id === info.app);
      return app ? titleOfApp(app.name, (app as { readonly title?: string }).title ?? app.name) : undefined;
    }
    return this.m.pages.find((page) => page.key === info.activePanelId)?.title(info.path);
  }

  /** Registers a source of city workshop listings that hold `/<short name>`; revoked when the caller unloads. */
  knownListings(source: Source<ReadonlyMap<string, KnownListing>>): () => void {
    const { m } = this;
    return this.ctx.effect(() => {
      m.catalogs.add(source);
      const off = source.subscribe(() => this.again());
      this.again();
      return () => {
        off();
        m.catalogs.delete(source);
        this.again();
      };
    }, "layout.knownListings");
  }

  /** Whether the page at `info` is drawn wide: an installed app's, or a page registered wide. */
  wideAt(info: PanelInfo): boolean {
    if (info.missing !== null) return false;
    if (info.app !== null) return true;
    return this.m.pages.find((page) => page.key === info.activePanelId)?.wide === true;
  }

  /**
   * Registers a page's addresses, for as long as the calling plugin stays loaded. An address or a key another page
   * registered is refused: an address leads to one page.
   */
  page(spec: PageSpec): () => void {
    const { m } = this;
    const addresses = [...(spec.exact ?? []), ...(spec.prefixes ?? [])];
    return this.ctx.effect(() => {
      if (spec.key === "") throw new LayoutError("a page needs a key");
      for (const address of addresses) if (!address.startsWith("/")) throw new LayoutError(`${spec.key}: ${address} is not a path`);
      for (const other of m.pages) {
        if (other.key === spec.key) throw new LayoutError(`a page ${spec.key} is registered already`);
        const taken = [...(other.exact ?? []), ...(other.prefixes ?? [])];
        const twice = addresses.find((a) => taken.includes(a));
        if (twice !== undefined) throw new LayoutError(`${spec.key}: ${twice} is ${other.key}'s already`);
      }
      if (spec.navigation && !spec.exact?.[0]) throw new LayoutError(`${spec.key}: navigation needs an exact path`);
      m.pages.push(spec);
      if (spec.navigation) this.refreshNavigation();
      this.again();
      return () => {
        m.pages.splice(m.pages.indexOf(spec), 1);
        if (spec.navigation) this.refreshNavigation();
        this.again();
      };
    }, `layout.page(${spec.key})`);
  }

  private refreshNavigation(): void {
    const links: PageLink[] = [];
    for (const spec of this.m.pages) {
      const path = spec.exact?.[0];
      if (!spec.navigation || !path) continue;
      const { label, add, ...navigation } = spec.navigation;
      const title = label?.() ?? spec.title(path);
      if (title) links.push({ ...navigation, key: spec.key, path, title, ...(add ? { add: add() } : {}) });
    }
    this.m.navigation.set(links.sort((a, b) => a.order - b.order || a.key.localeCompare(b.key)));
  }

  /** The registered pages, in the order they came. */
  pages(): readonly PageSpec[] {
    return [...this.m.pages];
  }

  /** The first parts of the addresses the registered pages take ("settings", "app", "@"): no app is at /<one of these>. */
  names(): ReadonlySet<string> {
    const out = new Set<string>();
    for (const page of this.m.pages) for (const address of [...(page.exact ?? []), ...(page.prefixes ?? [])]) out.add(firstOf(address));
    out.delete("");
    return out;
  }

  /** Whether a short name is someone else's: reserved for good (RESERVED_NAMES), or a registered page's (zumind 0151). */
  reserved(name: string): boolean {
    return RESERVED_NAMES.has(name) || this.names().has(name);
  }

  /** Updates the shown foreign city's URL prefix in place (for example when its domain handle is confirmed). */
  setPrefix(nextPrefix: string): void {
    const { m } = this;
    const clean = nextPrefix === "" || nextPrefix.startsWith("/") ? nextPrefix : `/${nextPrefix}`;
    if (m.prefix === "" || clean === "" || clean === m.prefix) return;
    if (typeof location === "undefined") {
      m.prefix = clean;
      return;
    }
    const inner = pathIn(m.prefix, location.pathname);
    m.prefix = clean;
    history.replaceState(history.state, "", pathOut(clean, inner) + location.search + location.hash);
    this.again();
  }

  /** Moves to an address of the shell, a path with its search and #, with or without the shown city's prefix. */
  go(address: string, options: GoOptions = {}): void {
    const { m } = this;
    if (servedByHost(address) && this.match(address.split(/[?#]/)[0] || "/") === undefined) {
      if (options.replace) location.replace(address);
      else location.assign(address);
      return;
    }
    if (m.standalone && typeof location !== "undefined" && typeof location.assign === "function") {
      const targetPath = pathIn(m.prefix, address.split(/[?#]/)[0] || "/");
      if (this.match(targetPath) === undefined) {
        try {
          sessionStorage.setItem("pol:quiet-boot", "1");
        } catch {}
        location.assign(pathOut(m.prefix, address));
        return;
      }
    }
    if (options.replace) {
      history.replaceState(history.state, "", pathOut(m.prefix, address));
      this.again();
      return;
    }
    const here = pathIn(m.prefix, location.pathname) + location.search;
    if (address !== here) {
      history.replaceState(leaving(history.state, window.scrollY), "");
      history.pushState(arriving(here), "", pathOut(m.prefix, address));
    }
    this.update(m.snapshot.move + 1, true, 0);
  }

  /** The bar's way back: one step back when the page was opened from another of the shell's pages, else the desktop. */
  back(): void {
    back((path) => this.go(path), history);
  }

  /**
   * Steps one hierarchy level up toward `fallback`: pops browser history when opened from a non-descendant shell page,
   * or replaces the current address with `fallback` on cold deep-links and child-pushed entries.
   */
  up(fallback = "/"): void {
    const { m } = this;
    const here = typeof location === "undefined" ? m.snapshot.path : pathIn(m.prefix, location.pathname);
    stepUp(
      here,
      fallback,
      (target) => {
        if (m.standalone && typeof location !== "undefined" && typeof location.assign === "function") {
          const targetPath = pathIn(m.prefix, target.split(/[?#]/)[0] || "/");
          if (this.match(targetPath) === undefined) {
            try {
              sessionStorage.setItem("pol:quiet-boot", "1");
            } catch {}
            location.assign(pathOut(m.prefix, target));
            return;
          }
        }
        if (typeof location !== "undefined") {
          history.replaceState({}, "", pathOut(m.prefix, target));
        }
        this.update(m.snapshot.move + 1, true, 0);
      },
      typeof history === "undefined" ? { state: null, back: () => {} } : history,
    );
  }

  /** Where an address of the shell (a path with its search and #) leads on this device, as the page would take it. */
  lead(address: string): Lead {
    return this.leadAt(new URL(address, "https://page.invalid"));
  }

  /** Where an installed app's pages are: /<short name>, or /app/<ID> (addresses.ts appBase). */
  appBase(app: AppAt): string {
    return appBase(app, this.apps() ?? [], (name) => this.reserved(name));
  }

  /**
   * Where a V0.2 address leads on this device. V0.2's views and the links
   * people kept point at its paths (/events/…): such a path is the installed
   * app of that name, or the shell's own page for it. Undefined for an
   * address that is pol's already, and for one nothing here answers to.
   */
  oldPath(path: string): string | undefined {
    const [name = "", ...rest] = path.replace(/^\/+/, "").split("/");
    const tail = rest.length > 0 ? `/${rest.join("/")}` : "";
    const [bare = "", query = ""] = name.split(/(?=[?#])/);
    if (bare.startsWith("@") || this.names().has(bare)) return undefined;
    const page = Object.hasOwn(V02_PAGES, bare) ? V02_PAGES[bare] : undefined;
    if (page !== undefined) return page === "/" ? `/${query}` : `${page}${tail}${query}`;
    const app = this.apps()?.find((a) => a.name === bare);
    return app ? `/app/${app.id}${tail}${query}` : undefined;
  }

  /**
   * Where a V0.2 view's os.go(path) leads: as oldPath, else a page of the shell's own, else the address of an app that
   * comes with pol as it is (/health/more: not on the device yet, or the roster not read yet, it opens on demand in
   * place, leadOf), else an app not installed, in the workshop.
   */
  addressOf(path: string): string {
    const clean = `/${path.replace(/^\/+/, "")}`;
    const [bare = ""] = clean.slice(1).split(/[/?#]/);
    return this.oldPath(path) ?? (bare.startsWith("@") || this.names().has(bare) || SHIPPED_APPS.has(bare) ? clean : "/workshop");
  }

  private leadAt(at: Address): Lead {
    let listed: Map<string, KnownListing> | undefined;
    for (const source of this.m.catalogs) {
      for (const [k, v] of source.getSnapshot()) {
        listed ??= new Map();
        listed.set(k, v);
      }
    }
    return leadOf(
      at,
      (path) => this.match(path) !== undefined,
      (path) => this.oldPath(path),
      this.apps(),
      (name) => this.reserved(name),
      listed,
    );
  }

  private apps(): readonly (AppAt & { readonly enabled?: boolean; readonly uiKey?: string })[] | undefined {
    return (this.ctx.get("apps") as AppsService | undefined)?.list();
  }

  private match(path: string): { readonly key: string; readonly app: AppAt | null; readonly rest: string } | undefined {
    const { m } = this;
    const exact: Record<string, PageSpec> = {};
    for (const page of m.pages) for (const address of page.exact ?? []) exact[address] = page;
    const byExact = pageFor<PageSpec | undefined>(path, exact, [], undefined);
    if (byExact) return { key: byExact.key, app: null, rest: "" };
    const apps = this.apps();
    const app = apps && appAt(path, apps, (name) => this.reserved(name));
    if (app) return { key: app.app.uiKey ?? app.app.name, app: app.app, rest: app.rest };
    const prefixed = m.pages.flatMap((page) => (page.prefixes ?? []).map((prefix) => [prefix, page] as const));
    const found = longestPrefix(path, prefixed);
    return found && { key: found[1].key, app: null, rest: path.slice(found[0].length) };
  }

  private again(): void {
    const { snapshot } = this.m;
    this.update(snapshot.move, snapshot.moved, snapshot.y);
  }

  private update(move: number, moved: boolean, y: number): void {
    const { m } = this;
    const old = legacyPath(location.hash);
    if (old !== undefined) history.replaceState(history.state, "", pathOut(m.prefix, old));
    const lead = this.leadAt({ pathname: pathIn(m.prefix, location.pathname), search: location.search, hash: location.hash });
    if (lead.kind === "to") history.replaceState(history.state, "", pathOut(m.prefix, lead.address));
    const path = pathIn(m.prefix, location.pathname);
    const missing: Missing | null =
      lead.kind === "app"
        ? { kind: "app", name: lead.name, title: lead.title, ...(lead.id === undefined ? {} : { id: lead.id }) }
        : lead.kind === "gone"
          ? { kind: "gone" }
          : null;
    const found = missing === null ? this.match(path) : undefined;
    const next: PanelInfo = {
      activePanelId: found?.key ?? null,
      app: found?.app?.id ?? null,
      rest: found?.rest ?? "",
      missing: missing ?? (found ? null : { kind: "none" }),
      path,
      search: location.search,
      hash: location.hash,
      from: cameFrom(history.state),
      move,
      moved,
      y,
    };
    if (same(next, m.snapshot)) return;
    if (next.move !== m.snapshot.move) m.sayer.moved();
    m.snapshot = next;
    for (const listener of [...m.listeners]) listener();
  }
}

export default LayoutService;
