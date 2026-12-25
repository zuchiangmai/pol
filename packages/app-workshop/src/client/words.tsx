import type { Shipped } from "@pol/apps";
import type { T } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import { POL } from "../model.ts";

export type Say = (domain: string) => T;

const PLUGIN = { $ctx: "Name: a system component shipped with pol" };
const ABOUT = { $ctx: "Description: what a system component shipped with pol does" };

export function ago(say: Say, at: number, now: number = Date.now()): string {
  if (at <= 0) return "";
  if (now - at < 60_000) return say("pol-workshop")("Just now");
  return fmt.ago(at, now);
}

const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const LATIN = String.raw`\p{Script=Latin}\p{Nd}`;
const LATIN_CJK = new RegExp(`([${LATIN}])(?=[${CJK}])`, "gu");
const CJK_LATIN = new RegExp(`([${CJK}])(?=[${LATIN}])`, "gu");

export function spaced(text: string): string {
  return text.replace(LATIN_CJK, "$1 ").replace(CJK_LATIN, "$1 ");
}

export function short(did: string): string {
  return did.length > 20 ? `${did.slice(0, 12)}…${did.slice(-4)}` : did;
}

export function titleOf(say: Say, app: { readonly publisher: string; readonly name: string; readonly title: string }): string {
  return app.publisher === POL ? say(app.name)(app.title, { $ctx: "manifest.name" }) : app.title;
}

export function summaryOf(say: Say, l: { readonly publisher: string; readonly name: string; readonly summary: string }): string {
  return l.publisher === POL ? say(l.name)(l.summary, { $ctx: "manifest.about" }) : l.summary;
}

export function serviceTitle(say: Say, name: string): string {
  const t = say("pol-services");
  switch (name) {
    case "ai":
      return "AI";
    case "stt":
      return t("Speech to text");
    case "art":
      return t("Badge illustration");
    case "link":
      return t("Link previews");
    case "shot":
      return t("Web screenshots");
    case "geo":
      return t("Places");
    case "sola":
      return "Social Layer";
    case "echo":
      return say("echo")("Echo", { $ctx: "manifest.name" });
    case "zutalk":
      return t("Caption Quota");
    default:
      return name;
  }
}

function formatPlainName(slug: string): string {
  const cleaned = slug
    .replace(/^@[^/]+\//, "")
    .replace(/^svc\./, "")
    .replace(/[-_./]+/g, " ")
    .trim();
  return cleaned ? cleaned.charAt(0).toUpperCase() + cleaned.slice(1) : slug;
}

export function systemServiceTitle(say: Say, id: string): string {
  const part = partTitle(say, id);
  if (part !== undefined) return part;
  const svc = serviceTitle(say, id);
  return svc !== id ? svc : formatPlainName(id);
}

export function pluginName(say: Say, p: Shipped): string {
  return (
    partTitle(say, p.id) ??
    pluginTitle(say, p.title) ??
    (p.title === p.name.replace(/^@pol\//, "") ? formatPlainName(p.title) : say("os")(p.title))
  );
}

function partTitle(say: Say, id: string): string | undefined {
  const tW = say("pol-workshop");
  switch (id) {
    case "log":
      return tW("Runtime log", PLUGIN);
    case "keys":
      return tW("Signing", PLUGIN);
    case "confirm":
      return tW("Confirmation", PLUGIN);
    case "services":
      return tW("Service table", PLUGIN);
    case "env":
      return tW("Variables", PLUGIN);
    case "views":
      return tW("Slots", PLUGIN);
    case "data":
      return tW("Data", PLUGIN);
    case "data-health":
      return tW("Health data", PLUGIN);
    case "link":
      return tW("Connection", PLUGIN);
    case "host":
      return tW("Server connection", PLUGIN);
    case "store":
      return tW("Records", PLUGIN);
    case "sync":
      return tW("Sync", PLUGIN);
    case "files":
      return tW("Files", PLUGIN);
    case "near":
      return say("near")("Same Network", { $ctx: "manifest.name" });
    case "projections":
      return tW("Projections", PLUGIN);
    case "city":
      return tW("City", PLUGIN);
    case "clock":
      return tW("Clock", PLUGIN);
    case "random":
      return tW("Random numbers", PLUGIN);
    case "ui":
      return tW("Interface", PLUGIN);
    case "garden":
      return say("garden")("Garden");
    case "upgrade":
      return tW("Upgrade", PLUGIN);
    case "app-vault":
      return say("pol-vault")("Data Vault");
    case "apps":
      return tW("App list", PLUGIN);
    case "roster":
      return tW("App Roster", PLUGIN);
    case "uiIdentity":
      return say("hall")("Identity");
    case "layout":
      return tW("Layout", PLUGIN);
    case "ui-theme":
      return tW("Theme", PLUGIN);
    case "registration":
      return tW("Identity Registration", PLUGIN);
    case "locale":
      return tW("Language", PLUGIN);
    case "names":
      return tW("Names", PLUGIN);
    case "places":
      return tW("Places", PLUGIN);
    case "pod":
      return tW("Personal Pod", PLUGIN);
    case "ui-renderer":
      return tW("Renderer", PLUGIN);
    default:
      return undefined;
  }
}

export function partSummary(say: Say, p: Shipped): string {
  const tW = say("pol-workshop");
  switch (p.id) {
    case "log":
      return tW("Logs how each part of this device runs, to help find problems", ABOUT);
    case "keys":
      return tW("Keeps your keys and signs each record", ABOUT);
    case "confirm":
      return tW("Asks you to confirm before anything is signed", ABOUT);
    case "services":
      return tW("Notes where each service comes from", ABOUT);
    case "env":
      return tW("Keys and addresses you imported, kept only on this device", ABOUT);
    case "views":
      return tW("The places on a page where apps put their content", ABOUT);
    case "data":
      return tW("Data apps keep on this device, encrypted", ABOUT);
    case "data-health":
      return tW("Data the Health app keeps on this device, encrypted separately", ABOUT);
    case "link":
      return tW("Everything between this device and the city’s server goes through here", ABOUT);
    case "host":
      return tW("Lets this device use services from the city’s server", ABOUT);
    case "store":
      return tW("Records kept on this device, each with its signature checked", ABOUT);
    case "sync":
      return tW(
        "Keeps this device’s records in sync with the city’s server. When offline, keeps them here and sends them when back online",
        ABOUT,
      );
    case "files":
      return tW("Images, audio and other files from apps, kept on this device first, then sent to the city’s server", ABOUT);
    case "near":
      return say("near")("Finds devices on the same network or nearby and transfers with end-to-end encryption.", {
        $ctx: "manifest.about",
      });
    case "projections":
      return tW("Arranges records the way each app needs them", ABOUT);
    case "city":
      return tW("Tells apps which city you’re in and your role there", ABOUT);
    case "clock":
      return tW("Tells apps the current time", ABOUT);
    case "random":
      return tW("Generates random numbers for apps", ABOUT);
    case "garden":
      return tW("Each resident’s space in the city: name, personal page and usage", ABOUT);
    case "apps":
      return tW("The apps installed on this device", ABOUT);
    case "app-services":
      return tW("Where each service comes from, and the keys each one needs", ABOUT);
    case "app-log":
      return tW("Verifies, exports and imports all signed records", ABOUT);
    case "app-hall":
      return tW("The interface language, and what this device stores and how much space it uses", ABOUT);
    case "app-workshop":
      return tW("Browse and install the city’s apps", ABOUT);
    case "app-push":
      return tW("Publish your own apps and new versions, and withdraw apps", ABOUT);
    case "app-passport":
      return tW("Your identity, and the cities you live in and have visited", ABOUT);
    case "upgrade":
      return tW("Brings your identity and records from the old version to this one", ABOUT);
    case "ui":
      return tW("Shows the pages that come with the system", ABOUT);
    case "app-vault":
      return tW("Import, export, and mirror your personal data to local disk.", ABOUT);
    case "roster":
      return tW("Syncs which apps you installed, removed, or disabled across your devices.", ABOUT);
    case "uiCity":
      return tW("Manages the current city session, header bar, and status.", ABOUT);
    case "uiIdentity":
      return tW("Identities on this device: create, switch accounts, sign out, connect, and recover.", ABOUT);
    case "layout":
      return tW("Page addresses, navigation, and back history.", ABOUT);
    case "ui-theme":
      return tW("Light and dark appearance, plus icons and graphics on screen.", ABOUT);
    case "registration":
      return tW("Keeps this device’s identity registered before sending records.", ABOUT);
    case "locale":
      return tW("Interface text in your chosen language.", ABOUT);
    case "names":
      return tW("Display names this device knows for people.", ABOUT);
    case "places":
      return tW("Cities saved on this device, their addresses, and background sync for cities you belong to.", ABOUT);
    case "pod":
      return tW("Manages shared personal records, city sync, and local backups.", ABOUT);
    case "ui-renderer":
      return tW("Draws pages and app views on screen.", ABOUT);
    default:
      return say("os")(p.summary);
  }
}

function pluginTitle(say: Say, title: string): string | undefined {
  const tW = say("pol-workshop");
  switch (title) {
    case "日志":
      return say("log")("Log");
    case "护照":
      return say("passport")("Passport");
    case "花园":
      return say("garden")("Garden");
    case "工坊":
      return say("kiln")("Workshop");
    case "出品":
      return say("pol-shell")("Publish");
    case "服务":
      return tW("Services");
    case "语言与数据":
      return say("pol-hall")("Language & Data");
    case "主机连接":
      return tW("Server connection", PLUGIN);
    case "变量":
      return tW("Variables", PLUGIN);
    case "同步":
      return tW("Sync", PLUGIN);
    case "城":
      return tW("City", PLUGIN);
    case "应用名册":
      return tW("App list", PLUGIN);
    case "投影":
      return tW("Projections", PLUGIN);
    case "插槽":
      return tW("Slots", PLUGIN);
    case "数据":
      return tW("Data", PLUGIN);
    case "文件":
      return tW("Files", PLUGIN);
    case "时钟":
      return tW("Clock", PLUGIN);
    case "服务表":
      return tW("Service table", PLUGIN);
    case "界面":
      return tW("Interface", PLUGIN);
    case "确认框":
      return tW("Confirmation", PLUGIN);
    case "签名":
      return tW("Signing", PLUGIN);
    case "记录":
      return tW("Records", PLUGIN);
    case "连接":
      return tW("Connection", PLUGIN);
    case "随机数":
      return tW("Random numbers", PLUGIN);
    case "同网":
      return say("near")("Same Network", { $ctx: "manifest.name" });
    default:
      return undefined;
  }
}

export const CATEGORY_ORDER = ["活动", "空间", "记录", "工具", "AI"] as const;

export const categoryOf = (l: { readonly category: string }): (typeof CATEGORY_ORDER)[number] =>
  CATEGORY_ORDER.find((c) => c === l.category) ?? "工具";

export function categoryTitle(say: Say, category: (typeof CATEGORY_ORDER)[number]): string {
  const tW = say("pol-workshop");
  switch (category) {
    case "活动":
      return tW("Events");
    case "空间":
      return tW("Space");
    case "记录":
      return tW("Records");
    case "AI":
      return "AI";
    default:
      return tW("Tools");
  }
}

const FILE = { $ctx: "App page: a type of file the app stores" };

export function fileKinds(say: Say, types: readonly string[]): string[] {
  const tW = say("pol-workshop");
  const kinds = new Set(types.map((type) => (/^(image|audio|video)\//.exec(type)?.[1] ?? "data") as "image" | "audio" | "video" | "data"));
  const out: string[] = [];
  if (kinds.has("image")) out.push(tW("images", FILE));
  if (kinds.has("audio")) out.push(tW("audio", FILE));
  if (kinds.has("video")) out.push(tW("video", FILE));
  if (kinds.has("data")) out.push(tW("data files", FILE));
  return out;
}
