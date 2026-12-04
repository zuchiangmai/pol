import type { Shipped } from "@pol/apps";
import type { T } from "@pol/locale/words";
import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import { POL } from "../model.ts";

/** A domain's words: the person's for its sentences. */
export type Say = (domain: string) => T;

const PLUGIN = { $ctx: "Name: a system component shipped with pol" };
const ABOUT = { $ctx: "Description: what a system component shipped with pol does" };

/**
 * How long ago, in words: within a minute (or ahead of this device's clock) 刚刚, otherwise as V0.2 said it
 * (fmt.ago: 5 分钟前, 昨天, 3 个月前, in the person's language). An app that came with pol has no time of its
 * own (at 0): no words.
 */
export function ago(say: Say, at: number, now: number = Date.now()): string {
  if (at <= 0) return "";
  if (now - at < 60_000) return say("pol-workshop")("刚刚");
  return fmt.ago(at, now);
}

const CJK = String.raw`\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}`;
const LATIN = String.raw`\p{Script=Latin}\p{Nd}`;
const LATIN_CJK = new RegExp(`([${LATIN}])(?=[${CJK}])`, "gu");
const CJK_LATIN = new RegExp(`([${CJK}])(?=[${LATIN}])`, "gu");

/**
 * A sentence that names a city, with a space where a name in Latin letters or digits meets Chinese: the words of a
 * Chinese sentence run on with no space between them, which a Latin name does not (Zuzalu ChiangMai 工坊, not
 * Zuzalu ChiangMai工坊). A sentence in a language that spaces its words is left as it is.
 */
export function spaced(text: string): string {
  return text.replace(LATIN_CJK, "$1 ").replace(CJK_LATIN, "$1 ");
}

/** A DID cut short for a city with no name here. */
export function short(did: string): string {
  return did.length > 20 ? `${did.slice(0, 12)}…${did.slice(-4)}` : did;
}

/** An app's name: one that came with pol in the person's language (V0.2's name for it); a resident's as they wrote it. */
export function titleOf(say: Say, app: { readonly publisher: string; readonly name: string; readonly title: string }): string {
  return app.publisher === POL ? say(app.name)(app.title, { $ctx: "manifest.name" }) : app.title;
}

/**
 * What an app does: one that came with pol in the person's language where V0.2 translated that very sentence
 * (its manifest's about, in the app's domain); otherwise, and always for a resident's listing, as written.
 */
export function summaryOf(say: Say, l: { readonly publisher: string; readonly name: string; readonly summary: string }): string {
  return l.publisher === POL ? say(l.name)(l.summary, { $ctx: "manifest.about" }) : l.summary;
}

/** A city service's name as people say it, as 设置's 服务 says it, in its words; another service keeps its own name. */
export function serviceTitle(say: Say, name: string): string {
  const t = say("pol-services");
  switch (name) {
    case "ai":
      return "AI";
    case "stt":
      return t("语音转写");
    case "art":
      return t("纪念章绘制");
    case "link":
      return t("链接预览");
    case "shot":
      return t("网页截图");
    case "geo":
      return t("地点");
    case "sola":
      return "Social Layer";
    case "echo":
      return say("echo")("回声", { $ctx: "manifest.name" });
    case "zutalk":
      return t("字幕额度");
    default:
      return name;
  }
}

/** What a plugin that came with pol is called: the name it gave itself in the person's words, or, with no name of its own, its package's, as code. */
export function pluginName(say: Say, p: Shipped): ReactNode {
  return (
    partTitle(say, p.id) ??
    pluginTitle(say, p.title) ??
    (p.title === p.name.replace(/^@pol\//, "") ? <code>{p.title}</code> : say("os")(p.title))
  );
}

function partTitle(say: Say, id: string): string | undefined {
  const tW = say("pol-workshop");
  switch (id) {
    case "log":
      return tW("运行日志", PLUGIN);
    case "data-health":
      return tW("健康数据", PLUGIN);
    case "garden":
      return say("garden")("花园");
    case "upgrade":
      return tW("升级", PLUGIN);
    case "app-vault":
      return say("pol-vault")("数据舱");
    case "roster":
      return tW("应用跟着人走", PLUGIN);
    case "uiIdentity":
      return say("hall")("身份");
    case "layout":
      return tW("布局", PLUGIN);
    case "ui-theme":
      return tW("外观", PLUGIN);
    case "registration":
      return tW("身份注册", PLUGIN);
    case "locale":
      return tW("语言", PLUGIN);
    case "names":
      return tW("名字", PLUGIN);
    case "places":
      return tW("城的列表", PLUGIN);
    case "pod":
      return tW("个人 Pod", PLUGIN);
    case "ui-renderer":
      return tW("渲染器", PLUGIN);
    default:
      return undefined;
  }
}

/**
 * What a part that came with pol does, in the person's words, by its row in pol's tree. A part's own summary is
 * written for whoever reads the code; this is what 已装 says to the person. One not listed here says its own.
 */
export function partSummary(say: Say, p: Shipped): string {
  const tW = say("pol-workshop");
  switch (p.id) {
    case "log":
      return tW("记下本机各个组件的运行情况，用于排查问题", ABOUT);
    case "keys":
      return tW("保管本人的密钥，为每一条记录签名", ABOUT);
    case "confirm":
      return tW("签名之前，请本人确认", ABOUT);
    case "services":
      return tW("记下每种服务由哪里提供", ABOUT);
    case "env":
      return tW("本人导入的密钥和地址，只保存在本机", ABOUT);
    case "views":
      return tW("应用在页面上放置内容的位置", ABOUT);
    case "data":
      return tW("应用保存在本机的数据，加密存放", ABOUT);
    case "data-health":
      return tW("健康应用保存在本机的数据，单独加密存放", ABOUT);
    case "link":
      return tW("本机与本城主机之间的往来都经过这里", ABOUT);
    case "host":
      return tW("让本机使用本城主机提供的服务", ABOUT);
    case "store":
      return tW("本机保存的记录，每一条都核对签名", ABOUT);
    case "sync":
      return tW("让本机与本城主机的记录保持一致；离线时先保存在本机，恢复联网后再发送", ABOUT);
    case "files":
      return tW("应用的图片、音频等文件，先保存在本机，再发送到本城主机", ABOUT);
    case "near":
      return say("near")("发现同一网络或附近的设备，端到端加密传输", { $ctx: "manifest.about" });
    case "projections":
      return tW("把记录整理成应用需要的样子", ABOUT);
    case "city":
      return tW("告诉应用当前在哪座城，以及本人在城里的角色", ABOUT);
    case "clock":
      return tW("告诉应用现在的时间", ABOUT);
    case "random":
      return tW("为应用生成随机数", ABOUT);
    case "garden":
      return tW("每位居民在城里的空间：名字、个人页和用量", ABOUT);
    case "apps":
      return tW("本机装了哪些应用", ABOUT);
    case "app-services":
      return tW("每种服务由哪里提供，以及各自需要的密钥", ABOUT);
    case "app-log":
      return tW("查验、导出和导入全部已签名的记录", ABOUT);
    case "app-hall":
      return tW("界面使用的语言；这台设备存了什么、占用多少", ABOUT);
    case "app-workshop":
      return tW("浏览和安装城里的应用", ABOUT);
    case "app-push":
      return tW("发布自己的应用、发布新版本、撤下应用", ABOUT);
    case "app-passport":
      return tW("本人的身份，以及住在和参观过的城", ABOUT);
    case "upgrade":
      return tW("把本人在旧版里的身份和记录带到新版", ABOUT);
    case "ui":
      return tW("显示随系统附带的页面", ABOUT);
    case "app-vault":
      return tW("个人数据导入、导出与本机磁盘镜像", ABOUT);
    case "roster":
      return tW("本人装了、卸了、停了哪些应用，带到本人的每台设备", ABOUT);
    case "uiCity":
      return tW("这一页的城：dsh 的会话作用域、城的面板和状态词", ABOUT);
    case "uiIdentity":
      return tW("本机的身份：新建、多账户切换、退出、连接、找回", ABOUT);
    case "layout":
      return tW("页面的地址、换页和后退", ABOUT);
    case "ui-theme":
      return tW("明暗，以及页面上的图标和图", ABOUT);
    case "registration":
      return tW("问 PLC 这台设备的身份还在不在；不在时重新注册，注册好之前不往城里发", ABOUT);
    case "locale":
      return tW("界面的文字，按人选的语言", ABOUT);
    case "names":
      return tW("本机知道的每个人叫什么", ABOUT);
    case "places":
      return tW("这台设备记着哪几座城、各在哪里，后台同步住的城", ABOUT);
    case "pod":
      return tW("一账户一 Pod：应用与公共域的受控中间层、统一表驱动、首城同步锚点与本机归档内核", ABOUT);
    case "ui-renderer":
      return tW("插槽注册表与 React 渲染器，照 DeepSeek Harness", ABOUT);
    default:
      return say("os")(p.summary);
  }
}

function pluginTitle(say: Say, title: string): string | undefined {
  const tW = say("pol-workshop");
  switch (title) {
    case "日志":
      return say("log")("日志");
    case "护照":
      return say("passport")("护照");
    case "花园":
      return say("garden")("花园");
    case "工坊":
      return say("kiln")("工坊");
    case "出品":
      return say("pol-shell")("出品");
    case "服务":
      return tW("服务");
    case "语言与数据":
      return say("pol-hall")("语言与数据");
    case "主机连接":
      return tW("主机连接", PLUGIN);
    case "变量":
      return tW("变量", PLUGIN);
    case "同步":
      return tW("同步", PLUGIN);
    case "城":
      return tW("城", PLUGIN);
    case "应用名册":
      return tW("应用名册", PLUGIN);
    case "投影":
      return tW("投影", PLUGIN);
    case "插槽":
      return tW("插槽", PLUGIN);
    case "数据":
      return tW("数据", PLUGIN);
    case "文件":
      return tW("文件", PLUGIN);
    case "时钟":
      return tW("时钟", PLUGIN);
    case "服务表":
      return tW("服务表", PLUGIN);
    case "界面":
      return tW("界面", PLUGIN);
    case "确认框":
      return tW("确认框", PLUGIN);
    case "签名":
      return tW("签名", PLUGIN);
    case "记录":
      return tW("记录", PLUGIN);
    case "连接":
      return tW("连接", PLUGIN);
    case "随机数":
      return tW("随机数", PLUGIN);
    case "同网":
      return say("near")("同网", { $ctx: "manifest.name" });
    default:
      return undefined;
  }
}

/** The workshop's categories in the order the list shows them (zumind 0187); a listing names one of them. */
export const CATEGORY_ORDER = ["活动", "空间", "记录", "工具", "AI"] as const;

/** Which of the workshop's categories a listing is in: one it does not name is a tool, as a listing reads it. */
export const categoryOf = (l: { readonly category: string }): (typeof CATEGORY_ORDER)[number] =>
  CATEGORY_ORDER.find((c) => c === l.category) ?? "工具";

/** A category's name in the person's words, as the list heads a section with it and an app's page says it. */
export function categoryTitle(say: Say, category: (typeof CATEGORY_ORDER)[number]): string {
  const tW = say("pol-workshop");
  switch (category) {
    case "活动":
      return tW("活动");
    case "空间":
      return tW("空间");
    case "记录":
      return tW("记录");
    case "AI":
      return "AI";
    default:
      return tW("工具");
  }
}

const FILE = { $ctx: "App page: a type of file the app stores" };

/** The kinds of files an app keeps, in words, each once, from the media types it may write (image/*, audio/ogg …). */
export function fileKinds(say: Say, types: readonly string[]): string[] {
  const tW = say("pol-workshop");
  const kinds = new Set(types.map((type) => (/^(image|audio|video)\//.exec(type)?.[1] ?? "data") as "image" | "audio" | "video" | "data"));
  const out: string[] = [];
  if (kinds.has("image")) out.push(tW("图片", FILE));
  if (kinds.has("audio")) out.push(tW("音频", FILE));
  if (kinds.has("video")) out.push(tW("视频", FILE));
  if (kinds.has("data")) out.push(tW("数据", FILE));
  return out;
}
