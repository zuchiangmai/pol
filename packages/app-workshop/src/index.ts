// 工坊 (zumind 0123–0127, 0133): a city's apps, published by its residents
// through 出品 (@pol/app-push), installed onto this device. It reads app/*
// records and publishes nothing itself. It follows the approved design
// (apps/web/design/kiln-ui.html): browse, one page per app, the install card,
// 已装, the city switcher, and a coordinator's takedown and default install.
// An installed app whose newer version asks for more than the person agreed to
// says so on its page and in 已装, and is updated only when the person agrees
// there (0108, 0142). It belongs to the boot group, so it runs with its real ctx (0132);
// it draws through the workshop.page slot like any app. It does not configure
// services (0126); problems show where they happen (0127).

import { field, fields } from "@pol/boot/config";
import { evaluateBundle } from "@pol/boot/sandbox";
import {
  type AppStatus,
  appId,
  CATEGORIES,
  type City,
  codeCid,
  DEFAULT_TYPE,
  isPicture,
  type Listing,
  type Market,
  manifestOf,
  marketOf,
  readCity,
  type Shipped,
  TAKEDOWN_TYPE,
  type View,
  v,
  type Waiting,
} from "@pol/device";
import { appTitle, domain, fmt, onWords } from "@pol/ui/words";
import { hasRole } from "@pol/zu";
import type { Context } from "cordis";
import pkg from "../package.json" with { type: "json" };
import { ago } from "./ago.ts";

// The person's words (@pol/ui/words): V0.2's sentences in V0.2's domains, so its translations apply;
// the workshop's own in pol-workshop. Said while drawing, never here at the top.
const tW = domain("pol-workshop");
const tKiln = domain("kiln");
const tKernel = domain("kernel");
const tOs = domain("os");
const tEmbassy = domain("embassy");
const tEvents = domain("events");
const tIdentity = domain("identity");

export const name = "app-workshop";
export const about = { title: "工坊", summary: "浏览和安装城里的应用", version: pkg.version, home: "/workshop" };
export const inject = ["slots", "store", "projections", "apps", "services"];

export interface Config {
  /** The city this device lives in. */
  readonly city: string;
  /** Its name, as people say it. */
  readonly label: string;
  /** Where the page serves the apps that came with pol (market/dist): the address of its index.json; empty when it serves none. */
  readonly catalog: string;
  /** How long after the device is up the market is first read, so that installed apps follow their publishers; 0 reads it only when the page is opened. */
  readonly followAfterMs: number;
}

export const Config = fields<Config>({
  city: field.string(""),
  label: field.string("本城"),
  catalog: field.string(""),
  followAfterMs: field.integer(0, 600_000, 0),
});

/** Who the apps that came with pol are by: no one published them to the city, the page itself serves their code. */
export const POL = "pol";

/** The chip that shows every category; not a category a listing can have. */
const ALL = "全部";

interface State {
  city: string;
  known: string[];
  tab: "browse" | "installed";
  search: string;
  chip: string;
  selected: string | undefined;
  /** The row of what came with pol whose page is open. */
  shipped: string | undefined;
  installing: boolean;
  admin: boolean;
  switching: boolean;
  address: string;
  market: Market | undefined;
  town: City | undefined;
  loading: boolean;
  error: string | undefined;
}

export function apply(ctx: Context, config: Config): void {
  const home = config.city;
  const s: State = {
    city: home,
    known: home ? [home] : [],
    tab: "browse",
    search: "",
    chip: ALL,
    selected: undefined,
    shipped: undefined,
    installing: false,
    admin: false,
    switching: false,
    address: "",
    market: undefined,
    town: undefined,
    loading: false,
    error: undefined,
  };
  // A read or a signature may finish after the plugin is unloaded: then there is nothing to draw.
  let live = true;
  ctx.effect(
    () => () => {
      live = false;
    },
    "workshop redraw",
  );
  const redraw = (): void => {
    if (live) ctx.slots.refresh();
  };
  // The language packs arrived, or the person picked another language: the page is drawn again in the new words.
  ctx.effect(() => onWords(redraw), "workshop words");
  /** An app's page opens from its top, wherever the list it was picked from had been scrolled to. */
  const fromTop = (): void => {
    if (typeof globalThis.scrollTo === "function") globalThis.scrollTo(0, 0);
  };
  const me = (): string | undefined => ctx.get("keys")?.did();
  const label = (city: string): string => (city === home ? config.label : short(city));
  const projection = (city: string): string => `listings:${city}`;
  const defined = new Set<string>();
  let loadedAt = 0;
  // A city's app/* and city/* records that change on this device (出品 wrote one, or one arrived from the
  // city's host) are read at the next draw, and the page is drawn a moment after the last of them.
  let due: ReturnType<typeof setTimeout> | undefined;
  ctx.on("store/changed", (header) => {
    if (header.to !== s.city || !(header.type.startsWith("app/") || header.type.startsWith("city/"))) return;
    loadedAt = 0;
    due ??= setTimeout(() => {
      due = undefined;
      redraw();
    }, 150);
  });
  ctx.effect(() => () => clearTimeout(due), "workshop follow");
  // The upgrade handed over what the person had in V0.2 (ctx.apps.carry): the listings are read again now, so those apps are installed.
  ctx.on("apps/carried", () => void load());
  // 出品 links to an app's page here as /workshop/app/<id>; each link is followed once.
  let linked: string | undefined;
  const followLink = (): void => {
    const id = /^\/workshop\/app\/([a-z2-7]{26})$/.exec(globalThis.location?.pathname ?? "")?.[1];
    if (id !== linked) {
      linked = id;
      if (id) {
        s.selected = id;
        s.installing = false;
      }
    }
  };

  const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

  // The city services an app can do without, by listing CID: read once from its code, as 出品 reads the rest (0136).
  const optionals = new Map<string, readonly string[]>();
  const optionalServices = (l: Listing): readonly string[] => {
    if (l.services.length === 0) return [];
    let got = optionals.get(l.cid);
    if (!got) {
      got = optionalOf(l.code);
      optionals.set(l.cid, got);
    }
    return got;
  };

  let shipped: Listing[] | undefined;
  /** The apps that come with pol as default installs (their catalogue entry says `default`), by ID. */
  const shippedDefaults = new Set<string>();
  /** Reads the page's catalogue and each app's code, and reads each manifest from the code itself, as 出品 does (0135). */
  async function readShipped(): Promise<Listing[]> {
    if (!config.catalog) return [];
    const index = new URL(config.catalog, globalThis.location?.href);
    const res = await fetch(index);
    const entries: unknown = res.ok ? await res.json() : [];
    if (!Array.isArray(entries)) return [];
    const read = async (entry: Record<string, unknown>): Promise<Listing | undefined> => {
      const { name, title, summary, version, category, icon, color } = entry;
      if (![name, title, summary, version, category, icon, color].every((x) => typeof x === "string")) return undefined;
      const got = await fetch(new URL(`${name as string}.js`, index));
      if (!got.ok) return undefined;
      const code = await got.text();
      const manifest = manifestOf(code);
      if (entry.default === true) shippedDefaults.add(appId(POL, name as string));
      return {
        id: appId(POL, name as string),
        cid: codeCid(code),
        publisher: POL,
        name: name as string,
        title: title as string,
        summary: summary as string,
        version: version as string,
        notes: "",
        code,
        grants: manifest.grants,
        services: manifest.services,
        category: category as string,
        icon: icon as string,
        color: color as string,
        at: 0,
      };
    };
    const all = await Promise.all(entries.map((entry) => read(entry as Record<string, unknown>).catch(() => undefined)));
    return all.filter((l): l is Listing => l !== undefined);
  }

  async function load(): Promise<void> {
    const city = s.city;
    if (!city) return;
    s.loading = true;
    s.error = undefined;
    redraw();
    try {
      if (!defined.has(city)) {
        ctx.projections.define(projection(city), { query: { to: city, type: "app/*" }, fold: (records) => records });
        defined.add(city);
      }
      const [records, town] = await Promise.all([
        ctx.projections.value<Parameters<typeof marketOf>[1]>(projection(city)),
        readCity(ctx.store, city),
      ]);
      if (city !== s.city) return;
      s.town = town;
      const market = marketOf(city, records, town.state);
      // The apps that came with pol stand in the home city's workshop beside what residents published; the city can take one down as any other.
      // A catalogue that could not be read is read again at the next load, not taken for an empty one.
      if (city === home && shipped === undefined) shipped = await readShipped().catch(() => undefined);
      const own = city === home ? (shipped ?? []).filter((l) => !market.takenDown.has(l.id)) : [];
      // V0.2's default apps come with pol as defaults in every city (V0.2: a manifest's `default`), until the city says
      // one is not (app/default `ok: false`). Nothing is signed for them, as V0.2 signed nothing.
      const builtIn = own.filter((l) => shippedDefaults.has(l.id) && !market.notDefault.has(l.id)).map((l) => l.id);
      s.market = { ...market, listings: [...own, ...market.listings], defaults: new Set([...market.defaults, ...builtIn]) };
      await ctx.apps.follow(s.market.listings);
      // The design's rule: what the city takes down stops on every device that has it, and says why.
      if (city === home) {
        for (const app of ctx.apps.list()) {
          if (app.city === home && app.enabled && s.market.takenDown.has(app.id)) await ctx.apps.setEnabled(app.id, false);
        }
      }
      if (city === home) await ctx.apps.applyDefaults(home, s.market.listings, s.market.defaults);
    } catch (err) {
      s.error = message(err);
    } finally {
      s.loading = false;
      loadedAt = Date.now();
      redraw();
    }
  }

  async function act(fn: () => Promise<unknown>, onError: (text: string) => void): Promise<void> {
    try {
      await fn();
    } catch (err) {
      onError(message(err));
    }
    redraw();
  }

  const listing = (id: string | undefined): Listing | undefined => s.market?.listings.find((l) => l.id === id);
  const isCoordinator = (): boolean => {
    const did = me();
    return did !== undefined && s.town !== undefined && hasRole(s.town.state, did, "coordinator");
  };

  async function sign(type: string, id: string, ok: boolean): Promise<void> {
    await ctx.store.write({ type, key: id, to: s.city, body: { app: id, ok } });
    ctx.projections.refresh(projection(s.city));
    await load();
  }

  // ---- views ----

  const icon = (n: string, cls?: string): View => v("icon", { name: n, ...(cls ? { class: cls } : {}) });
  // A picture stands on its own ground (the page's art); an icon on the listing's color.
  const appIcon = (l: { icon: string; color: string }, size = ""): View =>
    v("span", { class: `ic ${size} ${isPicture(l.icon) ? `pic ${l.icon}` : l.color}`.replace(/ +/g, " ").trim() }, icon(l.icon));
  const err = (text: string | undefined): View => text && v("div", { class: "err" }, icon("i-alert"), text);

  function bar(): View {
    return v(
      "div",
      { class: "bar" },
      v("div", { class: "apptitle" }, tKiln("工坊")),
      v(
        "div",
        { class: "acts" },
        v(
          "button",
          {
            class: "btn",
            onClick: () => {
              s.switching = !s.switching;
            },
          },
          v("span", { class: "crest" }),
          label(s.city),
          icon("i-down"),
        ),
      ),
    );
  }

  function switcher(): View {
    if (!s.switching) return null;
    return v(
      "div",
      { class: "pop" },
      v("div", { class: "h" }, tKiln("工坊")),
      s.known.map((city) =>
        v(
          "div",
          {
            class: city === s.city ? "o on" : "o",
            onClick: () => {
              s.city = city;
              s.switching = false;
              s.selected = undefined;
              void load();
            },
          },
          v("span", { class: "crest" }),
          label(city),
          city === home && v("span", { class: "end" }, tW("所在的城")),
          city === s.city && icon("i-check", "chk"),
        ),
      ),
      v("hr", {}),
      v(
        "div",
        { class: "field" },
        v("input", { placeholder: tW("输入城的地址"), value: s.address, onInput: (t) => (s.address = t.trim()) }),
      ),
      v(
        "button",
        {
          class: "btn",
          onClick: () => {
            if (!/^did:(zu|web):/.test(s.address)) return;
            if (!s.known.includes(s.address)) s.known.push(s.address);
            s.city = s.address;
            s.address = "";
            s.switching = false;
            s.selected = undefined;
            void load();
          },
        },
        tW("前往"),
      ),
    );
  }

  function visiting(): View {
    if (s.city === home || !home) return null;
    return v(
      "div",
      { class: "visiting" },
      v("span", {}, tW("正在浏览{city}的工坊", { city: label(s.city) })),
      v(
        "button",
        {
          class: "btn ghost",
          onClick: () => {
            s.city = home;
            s.selected = undefined;
            void load();
          },
        },
        tW("返回{city}", { city: config.label }),
      ),
    );
  }

  function toolbar(): View {
    const installed = ctx.apps.list().length;
    return v(
      "div",
      { class: "toolbar" },
      v(
        "div",
        { class: "seg" },
        v(
          "span",
          {
            class: s.tab === "browse" ? "on" : "",
            onClick: () => {
              s.tab = "browse";
            },
          },
          tW("浏览"),
        ),
        v(
          "span",
          {
            class: s.tab === "installed" ? "on" : "",
            onClick: () => {
              s.tab = "installed";
            },
          },
          `${tW("已装")} `,
          v("span", { class: "num" }, installed),
        ),
      ),
      s.tab === "browse" &&
        v(
          "label",
          { class: "search" },
          icon("i-search"),
          v("input", { placeholder: tW("搜索应用或作者"), value: s.search, onInput: (t) => (s.search = t) }),
        ),
    );
  }

  function card(l: Listing): View {
    const installed = ctx.apps.installed(l.id);
    const services = missingServices(l);
    return v(
      "article",
      {
        class: "card",
        onClick: () => {
          s.selected = l.id;
          s.installing = false;
          fromTop();
        },
      },
      appIcon(l),
      v("h4", {}, titleOf(l)),
      v(
        "span",
        { class: "by" },
        l.publisher === POL ? tW("随 pol · {version}", { version: l.version }) : `${short(l.publisher)} · ${ago(l.at)}`,
      ),
      v("p", {}, summaryOf(l)),
      v(
        "div",
        { class: "foot" },
        s.market?.defaults.has(l.id)
          ? v("span", { class: "mark default" }, tW("本城默认"))
          : services.length > 0
            ? v("span", { class: "mark block" }, icon("i-alert"), tW("本城未加载{services}", { services: fmt.list(services) }))
            : v("span", {}),
        installed
          ? v("button", { class: "btn ghost" }, icon("i-check"), tKiln("已安装", { $ctx: "标记：现在装的是这一版" }))
          : services.length > 0
            ? v("button", { class: "btn", disabled: true }, tW("无法安装"))
            : v(
                "button",
                {
                  class: "btn accent",
                  onClick: () => {
                    s.selected = l.id;
                    s.installing = true;
                    fromTop();
                  },
                },
                tKiln("安装", { $ctx: "按钮：装上这个应用" }),
              ),
      ),
    );
  }

  function browse(): View {
    const all = s.market?.listings ?? [];
    const q = s.search.trim().toLowerCase();
    // Found by what the person reads and by what the publisher wrote.
    const shown = all.filter(
      (l) =>
        (s.chip === ALL || l.category === s.chip) &&
        (!q || `${titleOf(l)} ${summaryOf(l)} ${l.title} ${l.summary} ${l.publisher}`.toLowerCase().includes(q)),
    );
    return [
      v(
        "div",
        { class: "chips" },
        [ALL, ...CATEGORIES].map((c) =>
          v(
            "span",
            {
              class: c === s.chip ? "chip on" : "chip",
              onClick: () => {
                s.chip = c;
              },
            },
            categoryName(c),
          ),
        ),
      ),
      shown.length === 0
        ? v("p", { class: "empty" }, s.loading ? "…" : all.length === 0 ? tKiln("暂无应用") : tKiln("未找到"))
        : v("div", { class: "grid" }, shown.map(card)),
    ];
  }

  function installedView(): View {
    const apps = ctx.apps.list();
    const row = (a: AppStatus): View => {
      const down = a.city === home && s.market?.takenDown.has(a.id);
      const problem = a.error ?? (down ? tKiln("已在本城下架") : undefined);
      return v(
        "div",
        { class: "item" },
        appIcon(a, "sm"),
        v(
          "div",
          {
            onClick: () => {
              s.tab = "browse";
              s.selected = a.id;
              fromTop();
            },
          },
          v("b", {}, titleOf(a)),
          problem ? err(problem) : v("div", { class: "sub" }, `${a.version} · ${tW("{city}工坊", { city: label(a.city) })}`),
        ),
        down
          ? v("span", { class: "switch off locked", title: tKiln("已在本城下架") })
          : v("span", {
              class: a.enabled ? "switch" : "switch off",
              title: a.enabled ? tW("停用") : tW("启用"),
              onClick: () =>
                act(
                  () => ctx.apps.setEnabled(a.id, !a.enabled),
                  (t) => (s.error = t),
                ),
            }),
      );
    };
    // What came with pol: kernel services and boot-group apps. Shown, not switched or removed.
    const shippedRow = (p: Shipped): View =>
      v(
        "div",
        { class: "item" },
        appIcon({ icon: "keys" in p.grants ? "i-key" : "a-sheet", color: "blue" }, "sm"),
        v(
          "div",
          {
            onClick: () => {
              s.shipped = p.id;
            },
          },
          v("b", {}, p.title),
          p.running ? v("div", { class: "sub" }, [p.version, p.id].filter(Boolean).join(" · ")) : err(tW("没有运行")),
        ),
      );
    const byDefault = apps.filter((a) => a.byDefault);
    const own = apps.filter((a) => !a.byDefault);
    const shipped = ctx.apps.shipped();
    // Newer versions that ask for more: said here, agreed to on the app's page; nothing opens by itself (0142).
    const waiting = apps.filter((a) => a.waiting !== undefined);
    const attention =
      waiting.length > 0 &&
      v(
        "div",
        { class: "attention" },
        waiting.map((a) =>
          v(
            "div",
            { class: "att" },
            appIcon(a, "sm"),
            v(
              "div",
              {},
              v("b", {}, titleOf(a)),
              v(
                "div",
                { class: "sub" },
                v("span", { class: "tag orange" }, tW("新版本")),
                tW("{version} 多要了授权，等你同意", { version: a.waiting?.version ?? "" }),
              ),
            ),
            v(
              "button",
              {
                class: "btn",
                onClick: () => {
                  s.tab = "browse";
                  s.selected = a.id;
                  fromTop();
                },
              },
              tOs("查看"),
            ),
          ),
        ),
      );
    const groups = v(
      "div",
      { class: "groups" },
      byDefault.length > 0 && v("div", { class: "group" }, v("h5", {}, tW("本城默认")), byDefault.map(row)),
      v("div", { class: "group" }, v("h5", {}, tW("自行安装")), own.length > 0 ? own.map(row) : v("p", { class: "empty" }, tW("还没有。"))),
      shipped.length > 0 && v("div", { class: "group" }, v("h5", {}, tW("随 pol 发布")), shipped.map(shippedRow)),
    );
    return [attention, groups];
  }

  function grantsRows(grants: Listing["grants"], services: readonly string[], optional: readonly string[]): View {
    const rows: View[] = [];
    const g = grants as {
      keys?: { types?: string[] };
      data?: { read?: string[]; write?: string[] };
      files?: { write?: string[] };
      env?: { names?: string[] };
    };
    for (const type of g.keys?.types ?? []) rows.push(row("i-key", tW("签"), type, tW("以你的身份")));
    for (const type of g.data?.read ?? []) rows.push(row("i-sheet", tW("读"), type, tW("本机数据")));
    for (const type of g.data?.write ?? []) rows.push(row("i-sheet", tW("写"), type, tW("本机数据")));
    // Files the app may keep (ctx.files): on this device first, then on the city's host once a record refers to them.
    for (const type of g.files?.write ?? []) rows.push(row("i-sheet", tW("存"), type, tW("文件，先存本机再送到本城")));
    const active = new Set(
      ctx.services
        .list()
        .filter((x) => x.active !== undefined)
        .map((x) => x.name),
    );
    for (const svc of services)
      rows.push(
        v(
          "div",
          { class: "r" },
          v("span", { class: "ico" }, icon("i-spark")),
          v(
            "span",
            { class: "what" },
            optional.includes(svc) ? tW("可选服务") : tW("服务", { $ctx: "一行：应用要用的城的服务" }),
            v("code", {}, svc),
          ),
          v("span", { class: active.has(svc) ? "who ok" : "who" }, active.has(svc) ? tIdentity("可用") : tIdentity("不可用")),
        ),
      );
    return rows.length > 0 ? v("div", { class: "rows" }, rows) : null;
  }

  function row(ico: string, verb: string, what: string, who: string): View {
    return v(
      "div",
      { class: ico === "i-key" ? "r key" : "r" },
      v("span", { class: "ico" }, icon(ico === "i-sheet" ? "a-sheet" : ico)),
      v("span", { class: "what" }, verb, v("code", {}, what)),
      v("span", { class: "who" }, who),
    );
  }

  /** The page of one plugin that came with pol: what it is, what it uses and may sign. To read only. */
  function shippedPage(p: Shipped): View {
    const types = (p.grants as { keys?: { types?: readonly string[] } }).keys?.types ?? [];
    const home = p.home;
    return v(
      "div",
      { class: "app" },
      v(
        "div",
        {
          class: "crumb",
          onClick: () => {
            s.shipped = undefined;
          },
        },
        icon("i-left"),
        tW("已装"),
      ),
      v(
        "div",
        { class: "hero" },
        appIcon({ icon: types.length > 0 ? "i-key" : "a-sheet", color: "blue" }, "xl"),
        v("div", { class: "name" }, v("h3", {}, p.title), v("div", { class: "tagline" }, p.summary)),
        v(
          "div",
          { class: "acts" },
          home !== undefined &&
            v(
              "a",
              {
                class: "btn accent",
                href: home,
                onClick: () => {
                  s.shipped = undefined;
                },
              },
              tKiln("打开", { $ctx: "按钮：打开这个应用" }),
            ),
        ),
      ),
      v(
        "div",
        { class: "rows" },
        row("a-sheet", tKiln("版本"), p.version, tW("随 pol 发布")),
        row("a-sheet", tW("包"), p.name, p.id),
        row("a-sheet", tEvents("状态"), p.running ? tKernel("运行中") : tW("没有运行"), ""),
        p.uses.map((svc) => row("i-spark", tW("用到"), svc, "")),
        types.map((type) => row("i-key", tW("签"), type, tW("以你的身份"))),
      ),
    );
  }

  function appPage(l: Listing): View {
    const installed = ctx.apps.installed(l.id);
    const versions = s.market?.listings.filter((x) => x.id === l.id) ?? [l];
    const coordinator = isCoordinator();
    const down = s.market?.takenDown.has(l.id) ?? false;
    const byDefault = s.market?.defaults.has(l.id) ?? false;
    return v(
      "div",
      { class: "app" },
      v(
        "div",
        {
          class: "crumb",
          onClick: () => {
            s.selected = undefined;
            s.installing = false;
            s.admin = false;
          },
        },
        icon("i-left"),
        tKiln("工坊"),
      ),
      v(
        "div",
        { class: "hero" },
        appIcon(l, "xl"),
        v("div", { class: "name" }, v("h3", {}, titleOf(l)), v("div", { class: "tagline" }, summaryOf(l))),
        v(
          "div",
          { class: "acts" },
          coordinator &&
            v(
              "button",
              {
                class: "btn ghost",
                onClick: () => {
                  s.admin = !s.admin;
                },
              },
              icon("i-more"),
            ),
          // As in V0.2's workshop: an installed app's main button opens it (the shell follows the link without loading the page again).
          installed && v("a", { class: "btn accent lg", href: `/app/${l.id}` }, tKiln("打开", { $ctx: "按钮：打开这个应用" })),
          installed
            ? v(
                "button",
                {
                  class: "btn ghost lg",
                  onClick: () =>
                    act(
                      () => ctx.apps.uninstall(l.id),
                      (t) => (s.error = t),
                    ),
                },
                tKiln("卸载"),
              )
            : v(
                "button",
                {
                  class: "btn accent lg",
                  disabled: missingServices(l).length > 0,
                  onClick: () => {
                    s.installing = true;
                  },
                },
                tKiln("安装", { $ctx: "按钮：装上这个应用" }),
              ),
        ),
      ),
      s.admin &&
        coordinator &&
        v(
          "div",
          { class: "pop" },
          v(
            "div",
            {
              class: "o",
              onClick: () =>
                act(
                  () => sign(TAKEDOWN_TYPE, l.id, !down),
                  (t) => (s.error = t),
                ),
            },
            down ? tEmbassy("恢复上架") : tEmbassy("下架", { $ctx: "按钮：把这个应用从本城的工坊撤下" }),
          ),
          v(
            "div",
            {
              class: "o",
              onClick: () =>
                act(
                  () => sign(DEFAULT_TYPE, l.id, !byDefault),
                  (t) => (s.error = t),
                ),
            },
            byDefault ? tEmbassy("取消默认安装") : tEmbassy("设为默认安装"),
          ),
        ),
      installed?.waiting && updateCard(l, installed.waiting),
      s.installing && !installed && confirmCard(l),
      err(s.error),
      v(
        "div",
        { class: "facts" },
        fact(tKiln("作者"), short(l.publisher)),
        fact(tKiln("版本"), l.version),
        fact(tW("更新"), ago(l.at) || tW("随 pol 发布")),
        fact(tKiln("来源", { $ctx: "应用页：这个应用由哪座城托管，或是内置应用" }), tW("{city}工坊", { city: label(s.city) })),
        fact("ID", `${l.id.slice(0, 4)}…${l.id.slice(-4)}`, true),
      ),
      v(
        "div",
        { class: "cols" },
        v(
          "div",
          { class: "main" },
          v("div", {}, v("h5", {}, tEmbassy("介绍")), v("div", { class: "prose" }, v("p", {}, summaryOf(l)))),
          v(
            "div",
            {},
            v("h5", {}, tKiln("历史版本")),
            v(
              "div",
              { class: "versions" },
              versions.map((x) => v("div", { class: "ver" }, v("b", {}, x.version), v("span", {}, ""), v("span", {}, ago(x.at)))),
            ),
          ),
        ),
        v(
          "div",
          { class: "side" },
          v(
            "div",
            {},
            v("h5", {}, tW("服务")),
            grantsRows(l.grants, l.services, optionalServices(l)) ?? v("p", { class: "empty" }, tW("不用服务。")),
          ),
          v(
            "div",
            {},
            v("h5", {}, tKiln("作者")),
            v(
              "div",
              { class: "maker" },
              v("span", { class: "avatar" }, v("sigil", { value: l.publisher, size: 40 })),
              v(
                "div",
                {},
                v("b", {}, short(l.publisher)),
                v(
                  "div",
                  {},
                  v("span", { class: "ok" }, l.publisher === POL ? tW("随 pol 发布") : tOs("{city}居民", { city: label(s.city) })),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }

  function confirmCard(l: Listing): View {
    return v(
      "div",
      { class: "confirm" },
      v("div", { class: "head" }, appIcon(l, "sm"), v("h4", {}, tW("安装{title}", { title: titleOf(l) }))),
      grantsRows(l.grants, l.services, optionalServices(l)) ?? v("p", { class: "empty" }, tW("不用服务，也不以你的身份签名。")),
      v(
        "div",
        { class: "foot" },
        v(
          "button",
          {
            class: "btn ghost",
            onClick: () => {
              s.installing = false;
            },
          },
          tKiln("取消"),
        ),
        v(
          "button",
          {
            class: "btn accent",
            onClick: () =>
              act(
                async () => {
                  await ctx.apps.install(l, s.city, l.grants);
                  s.installing = false;
                  s.error = ctx.apps.installed(l.id)?.error;
                },
                (t) => (s.error = t),
              ),
          },
          tKiln("安装", { $ctx: "按钮：装上这个应用" }),
        ),
      ),
    );
  }

  function fact(k: string, value: string, mono = false): View {
    return v("div", { class: "fact" }, v("span", { class: "k" }, k), v("span", { class: mono ? "v mono" : "v" }, value));
  }

  /** The services an app cannot run without that the city has not loaded; one it can do without does not stop it. */
  function missingServices(l: Listing): string[] {
    const active = new Set(
      ctx.services
        .list()
        .filter((x) => x.active !== undefined)
        .map((x) => x.name),
    );
    const missing = l.services.filter((svc) => !active.has(svc));
    if (missing.length === 0) return missing;
    const optional = optionalServices(l);
    return missing.filter((svc) => !optional.includes(svc));
  }

  /** The newer version that waits for the person: only what more it asks for, in the install card's form, and one button. */
  function updateCard(l: Listing, waiting: Waiting): View {
    const current = l.cid === waiting.listing;
    return v(
      "div",
      { class: "confirm" },
      v("div", { class: "head" }, appIcon(l, "sm"), v("h4", {}, tW("新版本 {version} 多要了这些", { version: waiting.version }))),
      grantsRows(waiting.grants, waiting.services, current ? optionalServices(l) : []),
      v(
        "div",
        { class: "foot" },
        v(
          "button",
          {
            class: "btn accent",
            disabled: current && missingServices(l).length > 0,
            onClick: () =>
              act(
                async () => {
                  await ctx.apps.update(l.id);
                  s.error = ctx.apps.installed(l.id)?.error;
                },
                (t) => (s.error = t),
              ),
          },
          tW("同意并更新"),
        ),
      ),
    );
  }

  // The apps on this device follow their publishers from the start, not only once the workshop's page is opened:
  // a moment after the device is up the market is read once, in the background. With no way to the city this reads
  // what the device holds, and the next load tries again.
  if (config.followAfterMs > 0) {
    const first = setTimeout(() => void load(), config.followAfterMs);
    ctx.effect(() => () => clearTimeout(first), "workshop first follow");
  }

  ctx.slots.register("workshop.page", (): View => {
    if (!s.city) return v("p", { class: "empty" }, tW("这台设备还不属于哪座城。"));
    if (!s.loading && Date.now() - loadedAt > 10_000) void load();
    followLink();
    const selected = listing(s.selected);
    if (selected) return appPage(selected);
    const shipped = ctx.apps.shipped().find((p) => p.id === s.shipped);
    if (shipped) return shippedPage(shipped);
    return v(
      "div",
      { class: "app" },
      bar(),
      switcher(),
      visiting(),
      toolbar(),
      err(s.error),
      s.tab === "browse" ? browse() : installedView(),
    );
  });
}

/** The city services a bundle names in `inject.optional`; none when it names none or cannot be read. */
function optionalOf(code: string): readonly string[] {
  try {
    const exports = evaluateBundle("manifest", code, { shared: { "@pol/view": {} }, print: () => {} }) as { inject?: unknown } | null;
    const inject = exports?.inject;
    if (inject === null || typeof inject !== "object" || Array.isArray(inject)) return [];
    const optional: unknown = (inject as { optional?: unknown }).optional;
    if (!Array.isArray(optional)) return [];
    return optional.filter((x): x is string => typeof x === "string" && x.startsWith("svc.")).map((x) => x.slice(4));
  } catch {
    return [];
  }
}

/** A category as the person reads it; a listing keeps the stored value (CATEGORIES). */
function categoryName(c: string): string {
  switch (c) {
    case ALL:
      return tEvents("全部");
    case "活动":
      return tW("活动");
    case "记录":
      return tW("记录");
    case "空间":
      return tW("空间");
    case "工具":
      return tW("工具");
    default:
      return c;
  }
}

/** An app's name: one that came with pol in the person's language (V0.2's name for it); a resident's as they wrote it. */
function titleOf(app: { readonly publisher: string; readonly name: string; readonly title: string }): string {
  return app.publisher === POL ? appTitle(app.name, app.title) : app.title;
}

/**
 * What an app does: one that came with pol in the person's language where V0.2 translated that very sentence
 * (its manifest's about, in the app's domain); otherwise, and always for a resident's listing, as written.
 */
function summaryOf(l: Listing): string {
  return l.publisher === POL ? domain(l.name)(l.summary, { $ctx: "manifest.about" }) : l.summary;
}

function short(did: string): string {
  return did.length > 20 ? `${did.slice(0, 12)}…${did.slice(-4)}` : did;
}
