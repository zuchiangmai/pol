// The pages of the shell the React layer draws until their plugins draw their
// own (zumind 0160 plan: P3 for the core plugins, P5b for the data trees): it
// registers their addresses with ctx.layout and their entries in `main`, as
// apps/web main.ts drew them before (P1b).
//
// - 设置 (/settings, /settings/<section>/…, /me), 护照 (/passport) and the
//   upgrade (/upgrade, /upgrade/key) are drawn by the views those plugins
//   show, which this layer registers in `main` under the plugin's name
//   (service.ts): the page says which one, at which `sub` (PageSpec draws).
// - A resident's page (/@name) is whichever app shows a reader for it (the
//   place shell.person this page declares), else the data tree garden draws.
// - An installed app with no page of its own, and the passport with no
//   booklet, are data trees (ctx.views), drawn with TreeView under the shell's
//   bar and the city's line (ui-city's factories city.bar and city.line).
// - 工坊 is a data tree too, in a file of its own (workshop.ts) that goes once
//   that plugin registers its own page. 出品 registers its own (app-push's
//   interface plugin).
//
// What these pages do besides drawing is here too, in the plugin: an
// invitation in a passport address is handed to the passport once.

import { cell, type Source } from "@pol/app-kit/source";
import { type AppStatus, type AppsService, type ServiceTable, type View, type ViewService, v } from "@pol/device";
import type { CityBarProps } from "@pol/ui-city/model";
import { APP_PAGE, type PageSpec, type PanelInfo } from "@pol/ui-layout";
import { passportAt } from "@pol/ui-layout/addresses";
import type { Context } from "cordis";
import { Fragment, type ReactNode } from "react";
import type { EntryProps } from "../dsh.ts";
import { TreeView } from "../tree/tree-view.tsx";
import { domain, appTitle as titleOf } from "../words.ts";
import type { ShellPages, TreePageOptions } from "./shell.ts";
import { workshopPage } from "./workshop.ts";

const tShell = domain("pol-shell");
const tId = domain("pol-identity");
const tKernel = domain("kernel");
const tHall = domain("hall");
const tPassport = domain("passport");
const tKiln = domain("kiln");
const tOs = domain("os");
const tWorkshop = domain("pol-workshop");

/** A page of the shell drawn by the view of the plugin `key`, at `sub`. */
const by =
  (key: string, sub = ""): NonNullable<PageSpec["draws"]> =>
  () => [{ key, sub }];

/** What an app's page says when the app did not come up (V0.2's words). */
const failedLine = (error: string): string => tOs("无法打开：{why}", { why: error });

/** The decoded parts of `rest`, each as it is when it is not a well-formed escape. */
const parts = (rest: string): string[] =>
  rest.split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return part;
    }
  });

/** A resident's name and the page within their site, from what follows /@. */
const personAt = (rest: string): { readonly name: string; readonly slug: string } => {
  const [name = "", slug = ""] = parts(rest);
  return { name, slug };
};

/** What a page of data trees is handed: the trees at its address, and the bar above them. */
interface TreeFace {
  readonly hooks: { readonly trees: Source<readonly View[]>; readonly words: Source<number> };
  /** The shell's bar above the trees at an address, the city's line under it; none for the passport's book. */
  readonly head: ((at: PanelInfo) => CityBarProps) | undefined;
  /** The box around the trees carries the kit's class (an app's page, a resident's). */
  readonly kit: boolean;
  readonly report: (err: unknown) => void;
  /** Once a callback of a tree has finished: drawn again with the app's new tree. */
  readonly after: () => void;
}

function TreePage({
  usePanelInfo,
  useTrees,
  useWords,
  renderFactorySlot,
  head,
  kit,
  report,
  after,
}: EntryProps<"main", TreeFace>): ReactNode {
  const info = usePanelInfo((value) => value);
  const drawn = useTrees((value) => value);
  // The bar says the page's name in the person's words: drawn again in new ones.
  useWords((n) => n);
  return (
    <>
      {head ? renderFactorySlot("city.bar", head(info)) : null}
      {head ? renderFactorySlot("city.line", {}) : null}
      <div className={kit ? "kit" : undefined}>
        {drawn.map((view, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the trees are by position, as the DOM renderer matched them
          <TreeView key={i} view={view} report={report} after={after} />
        ))}
      </div>
    </>
  );
}

interface PersonFace {
  readonly hooks: { readonly trees: Source<readonly View[]>; readonly words: Source<number>; readonly readers: Source<boolean> };
  readonly report: (err: unknown) => void;
  readonly after: () => void;
}

/** /@name: an app's reader when one is here (V0.2's look, in its box), else the tree garden draws. */
function PersonPage({
  usePanelInfo,
  useTrees,
  useWords,
  useReaders,
  useCity,
  renderSlot,
  report,
  after,
  t,
}: EntryProps<"main", PersonFace, "shell.person", "pol-shell">): ReactNode {
  const rest = usePanelInfo((value) => value.rest);
  const drawn = useTrees((value) => value);
  const words = useWords((n) => n);
  const readers = useReaders((value) => value);
  const city = useCity((value) => value.name);
  const { name, slug } = personAt(rest);
  if (readers) {
    return (
      <div className="ui-root v02">
        <Fragment key={words}>{renderSlot("shell.person", { sub: slug === "" ? name : `${name}/${slug}` }, { fallback: null })}</Fragment>
      </div>
    );
  }
  return (
    <>
      <p>
        <a href="/" className="back">
          {city || t("本城")}
        </a>
      </p>
      <div className="kit">
        {drawn.map((view, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the trees are by position, as the DOM renderer matched them
          <TreeView key={i} view={view} report={report} after={after} />
        ))}
      </div>
    </>
  );
}

/** While an invitation in the address is handed to the passport, the page waits: the booklet then turns to it. */
function Handing(): ReactNode {
  return null;
}

/** Registers the pages, for as long as `ctx`'s plugin (the React layer) stays loaded. */
export function registerPages(ctx: Context, readers: Source<boolean>): void {
  const layout = ctx.layout;
  const views = ctx.views as ViewService;
  const apps = (): AppsService | undefined => ctx.get("apps") as AppsService | undefined;
  const go = (address: string): void => layout.go(address);

  // The trees are drawn again when an app registers or asks (views.watch), and after each of their callbacks.
  const asked = new Set<() => void>();
  const redraw = (): void => {
    for (const read of [...asked]) read();
  };
  views.watch(redraw);
  // An app's version, its error or a version that waits for the person: an app's page says so (appTree).
  ctx.on("apps/changed", redraw);
  const after = (): void => {
    redraw();
    void (ctx.get("services") as ServiceTable | undefined)?.settled().then(redraw);
  };
  // New words: the bars above are drawn again, and the trees, which an app may draw in the person's words.
  const words = cell(0);
  ctx.on("locale/change", (revision) => {
    words.set(revision);
    redraw();
  });

  /**
   * The trees a page draws, as a source: drawn while the page is the one at the address, again when the address or an
   * app's trees change. Drawn here and not in the component: an app's drawing may say its trees changed (views.watch),
   * which must not reach a component while React draws another. A change said while drawing draws once more after.
   */
  const treesOf = (shown: (at: PanelInfo) => boolean, trees: (at: PanelInfo) => readonly View[]): Source<readonly View[]> => {
    const drawn = cell<readonly View[]>([]);
    let drawing = false;
    let again = false;
    const read = (): void => {
      if (drawing) {
        again = true;
        return;
      }
      drawing = true;
      try {
        // Once more at most: a drawing that says it changed each time it is drawn is drawn twice, not forever.
        for (let pass = 0; pass < 2; pass++) {
          again = false;
          const at = layout.panelInfo.getSnapshot();
          if (shown(at)) drawn.set(trees(at));
          if (!again) break;
        }
      } finally {
        drawing = false;
      }
    };
    ctx.effect(() => {
      asked.add(read);
      const off = layout.panelInfo.subscribe(read);
      return () => {
        asked.delete(read);
        off();
      };
    }, "ui.pages.trees");
    read();
    return drawn;
  };
  /** Whether the page at the address is `key`. */
  const at =
    (key: string) =>
    (info: PanelInfo): boolean =>
      info.activePanelId === key;

  const page = (spec: PageSpec): void => void layout.page(spec);
  const report = (slot: string) => (err: unknown) => ctx.logger(slot).warn(err);
  const drawn = (slot: string, props: Readonly<Record<string, unknown>> = {}): View[] => views.draw(slot, props).map((d) => d.view);
  const treePage = (key: string, options: TreePageOptions): void => {
    const face: TreeFace = {
      hooks: { trees: treesOf(options.shown ?? at(key), options.trees), words },
      head: options.head,
      kit: options.kit ?? false,
      report: report(options.slot),
      after,
    };
    ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key, inject: () => face }, TreePage));
  };
  /** The shell's bar over a page that says its own name under it (the picture stands for the name), the city's line beneath. */
  const headOf = (title: () => string, picture: CityBarProps["picture"]) => (): CityBarProps => ({ title: title(), picture, named: false });
  const shell: ShellPages = { ctx, layout, page, treePage, headOf, drawn };

  // 设置 and its sections, and 身份 in it, as in V0.2's 市政厅: the view packages/app-hall shows (app-hall).
  page({ key: "shell.me", exact: ["/me"], title: () => tHall("身份"), wide: true, draws: by("app-hall", "me") });
  page({ key: "shell.settings", exact: ["/settings"], title: () => tKiln("设置"), wide: true, draws: by("app-hall") });
  // /settings/<name>/…: the page the plugin app-<name> shows (日志, 语言与数据; hall's own sections); 设置 when it shows none.
  page({
    key: "shell.settings-section",
    prefixes: ["/settings/"],
    title: () => tKiln("设置"),
    wide: true,
    draws: (at) => {
      const [name = "", ...rest] = at.rest.split("/");
      return [
        { key: `app-${name}`, sub: parts(rest.join("/")).join("/") },
        { key: "app-hall", sub: "" },
      ];
    },
  });

  // 升级你的身份: the view packages/upgrade shows (its src/client), and its old recovery key. With the upgrade row
  // unloaded there is no such view, and the address says so.
  page({ key: "shell.upgrade", exact: ["/upgrade"], title: () => tId("升级你的身份"), wide: true, draws: by("upgrade") });
  page({ key: "shell.upgrade-key", exact: ["/upgrade/key"], title: () => tKernel("登录"), wide: true, draws: by("upgrade", "key") });

  // 护照: the booklet packages/app-passport shows, else the tree it draws. At /passport/join/<city>#<code> and
  // /passport/visit/<city> it is given the invitation or the city (ui-layout addresses.ts).
  const inviting = (at: PanelInfo): boolean => passportAt({ pathname: at.path, hash: at.hash }).invite !== undefined;
  page({
    key: "shell.passport",
    exact: ["/passport"],
    prefixes: ["/passport/"],
    title: () => tPassport("护照"),
    wide: true,
    draws: (at) =>
      inviting(at)
        ? [{ key: "shell.passport-handing", sub: "" }]
        : [
            { key: "app-passport", sub: "" },
            { key: "shell.passport-book", sub: "" },
          ],
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "shell.passport-handing" }, Handing));
  treePage("shell.passport-book", {
    slot: "passport.page",
    shown: at("shell.passport"),
    trees: (info) => drawn("passport.page", { ...passportAt({ pathname: info.path, hash: info.hash }) }),
  });
  // An invitation in the address is handed to the passport once (it holds it and turns to that city's page; it
  // signs nothing by itself). The address then is the passport's own, so going back does not hand it over again.
  let handing = false;
  const hand = (): void => {
    const at = layout.panelInfo.getSnapshot();
    if (handing || at.activePanelId !== "shell.passport" || !inviting(at)) return;
    handing = true;
    const passport = ctx.get("passport") as { joinWith(address: string): Promise<unknown> } | undefined;
    void Promise.resolve(passport?.joinWith(`${at.path}${at.hash}`))
      .catch((err: unknown) => ctx.logger("passport").warn(err))
      .finally(() => {
        handing = false;
        layout.go("/passport", { replace: true });
      });
  };
  ctx.effect(() => layout.panelInfo.subscribe(hand), "ui.pages.passport");
  hand();

  // 工坊, until its own plugin registers its page: delete the line with its file.
  workshopPage(shell);

  // An installed app's own page that is no view in `main`: the shell's bar (the way back, the app's name) over what
  // that one app put into app.page. The app is given where it is (`path`) and a way to move within itself (`go`).
  const installedAt = (at: PanelInfo) =>
    at.app === null
      ? undefined
      : apps()
          ?.list()
          .find((a) => a.id === at.app);
  page({ key: APP_PAGE, prefixes: ["/app/"], title: () => tHall("应用"), wide: true });
  // Drawn for any installed app's address: the frame shows it only for an app with no page of its own in main.
  const appTree = (info: PanelInfo): readonly View[] => {
    const installed = installedAt(info);
    const base = installed ? layout.appBase(installed) : "";
    const props = {
      path: parts(installed ? info.rest : "")
        .slice(1)
        .join("/"),
      go: (path: string): void => go(`${base}${path ? `/${path.split("/").map(encodeURIComponent).join("/")}` : ""}`),
    };
    const view = installed ? views.drawOne("app.page", installed.name, props) : undefined;
    if (view !== undefined) return [view];
    if (installed?.error !== undefined) return [failedLine(installed.error)];
    if (installed?.client) return awaited(installed);
    return [installed ? tShell("这个应用没有页面。") : tShell("没有装这个应用。")];
  };
  /**
   * An app whose interface came with pol while this device runs an older package of it, which hands no model in the
   * new shape (packages/device views.ts show), so its interface waits. Said with what the roster and the workshop say
   * already: opening, while the roster takes the newer package by itself (the interface's page then takes this one's
   * place); or that the newer version asks for more and waits for the person, with the way to its card in the
   * workshop, where it is agreed to (同意并更新).
   */
  const awaited = (installed: AppStatus): readonly View[] => {
    const more = installed.waiting;
    if (more === undefined) return [v("p", { class: "muted" }, tOs("正在打开…"))];
    return [
      v(
        "p",
        { class: "muted" },
        v("span", { class: "tag orange" }, tWorkshop("新版本")),
        " ",
        tWorkshop("{version} 多要了授权，等你同意", { version: more.version }),
      ),
      v(
        "div",
        { class: "acts" },
        v("button", { class: "btn primary", onClick: () => go(`/workshop/app/${installed.id}`) }, tOs("前往工坊")),
      ),
    ];
  };
  treePage(APP_PAGE, {
    slot: "app.page",
    shown: (info) => info.app !== null || info.activePanelId === APP_PAGE,
    trees: appTree,
    head: (info) => {
      const installed = installedAt(info);
      // The bar's picture is the app's own mark, as on its tile.
      const title = installed ? titleOf(installed.name, installed.title) : tHall("应用");
      return { title, picture: { app: installed }, named: false };
    },
    kit: true,
  });

  // A resident's page, /@name or /@name/<page>: what an app here draws for that name (园地's reader), else garden's tree.
  page({
    key: "shell.person",
    prefixes: ["/@"],
    title: (path) => `@${personAt(path.slice(2)).name}`,
    wide: true,
  });
  const personTrees = treesOf(at("shell.person"), (info) => {
    const { name, slug } = personAt(info.rest);
    return drawn("person.page", { name: name.toLowerCase(), slug });
  });
  const personFace: PersonFace = {
    hooks: { trees: personTrees, words, readers },
    report: report("person.page"),
    after,
  };
  ctx.slots.inject("main", () =>
    ctx.slots.register(
      {
        name: "main",
        key: "shell.person",
        locale: "pol-shell",
        children: { "shell.person": { kind: "list", scope: "root" } },
        inject: () => personFace,
      },
      PersonPage,
    ),
  );
}
