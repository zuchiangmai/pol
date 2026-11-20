// The shell's own pages as they register with the layout (packages/client
// ui-layout, `ctx.layout.page`): each page's key, the addresses that are it,
// and its name for the tab and for screen readers. main.ts draws each page
// by its key until the pages move to packages/client (P2). The names these
// addresses take are reserved for no app to be published under
// (apps/web/test/shell-reserved-names.test.ts reads them from the layout).

import { domain, appTitle as titleOf } from "@pol/ui/words";
import type { PageSpec } from "@pol/ui-layout";
import { type AppAt, appAt } from "@pol/ui-layout/addresses";

const tShell = domain("pol-shell");
const tId = domain("pol-identity");
const tKernel = domain("kernel");
const tHall = domain("hall");
const tPassport = domain("passport");
const tLog = domain("log");
const tKiln = domain("kiln");

export type OwnPage =
  | "home"
  | "me"
  | "notes"
  | "new"
  | "receive"
  | "give"
  | "receive-scan"
  | "recover"
  | "new-key"
  | "upgrade"
  | "upgrade-key"
  | "link"
  | "login"
  | "settings"
  | "workshop"
  | "passport"
  | "push"
  | "app"
  | "settings-section"
  | "person";

export interface OwnPageSpec extends PageSpec {
  readonly key: OwnPage;
}

/** The shell's pages; `apps` are the apps on this device, whose names an app's page is called by. */
export function ownPages(apps: () => readonly (AppAt & { readonly title: string })[]): readonly OwnPageSpec[] {
  return [
    { key: "home", exact: ["/"], title: () => undefined },
    // 身份 is a section of 设置, as in V0.2's 市政厅: /me opens 设置 at it.
    { key: "me", exact: ["/me"], title: () => tHall("身份"), wide: true },
    { key: "notes", exact: ["/notes"], title: () => tLog("日志") },
    { key: "new", exact: ["/new"], title: () => tKernel("新建身份") },
    { key: "receive", exact: ["/receive"], title: () => tKernel("登录") },
    { key: "give", exact: ["/give"], title: () => tId("连接新设备") },
    { key: "receive-scan", exact: ["/receive/scan"], title: () => tKernel("登录") },
    { key: "recover", exact: ["/recover"], title: () => tKernel("登录") },
    { key: "new-key", exact: ["/new/key"], title: () => tKernel("恢复密钥") },
    // The upgrade from V0.2 (packages/upgrade src/client), and its old recovery key.
    { key: "upgrade", exact: ["/upgrade"], title: () => tId("升级你的身份"), wide: true },
    { key: "upgrade-key", exact: ["/upgrade/key"], title: () => tKernel("登录"), wide: true },
    { key: "link", exact: ["/link"], title: () => tId("连接新设备") },
    { key: "login", exact: ["/login"], title: () => tKernel("登录") },
    { key: "settings", exact: ["/settings"], title: () => tKiln("设置"), wide: true },
    // An app's page in the workshop has an address of its own under it (shell/workshop.ts).
    { key: "workshop", exact: ["/workshop"], prefixes: ["/workshop/"], title: () => tKiln("工坊"), wide: true },
    // /passport/join/<city>#<code> and /passport/visit/<city> hand the passport an invitation or a city (ui-layout addresses.ts).
    { key: "passport", exact: ["/passport"], prefixes: ["/passport/"], title: () => tPassport("护照"), wide: true },
    { key: "push", exact: ["/push"], title: () => tShell("出品"), wide: true },
    // An installed app's own page, at its ID (the layout finds an app at its short name by itself).
    {
      key: "app",
      prefixes: ["/app/"],
      title: (path) => {
        const shown = appAt(path, apps())?.app;
        return shown ? titleOf(shown.name, shown.title) : tHall("应用");
      },
      wide: true,
    },
    // /settings/<name>/…: the page the plugin app-<name> shows (日志, 语言与数据).
    { key: "settings-section", prefixes: ["/settings/"], title: () => tKiln("设置"), wide: true },
    // A resident's page, /@name or /@name/<page>.
    { key: "person", prefixes: ["/@"], title: (path) => `@${decodeURIComponent(path.slice(2).split("/")[0] ?? "")}`, wide: true },
  ];
}
