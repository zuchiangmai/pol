/* 城还没开的功能。设计助手、转写、画纪念章这些要用城自己的钥匙（协调者在大使馆「设置 › 钥匙」配，server/keys.py），
   服务器上不放钥匙是常态：城没配，就在这个功能本该出现的地方写一行「〈城〉还没开〈功能〉」；
   管这座城的人（协调者，建城的人也是）后面多一个「去配 ›」，点了到大使馆这座城的钥匙那一格。居民只看到这一行，看不到配置和服务商的话。
   只说给住在这座城里的人：不是居民的，这一行和他没关系，不写。
   各个应用都用这一个：园地的设计、档案馆的海报和纪要、活动的纪念章、录制的转写、现场的观点归纳、市政厅的加速翻译。
   cityOff(os, 城, 功能) 给 { text, href }（不用说的时候是 null）；React 的界面放 Off，拼 HTML 的用 offHtml。
   pol: the link only where the city's host runs the service that takes the key (`runs`: its bridge, svc.ai or
   svc.stt, is on the device, as 大使馆's 服务与密钥 lists it). A host that runs none has no key to set there: the line
   alone, for coordinators too. */
import { createElement } from "react";
import { esc } from "./ui.js";
import { domain } from "./i18n.js";
import { keysHref } from "./keygate.js";

const t = domain("os");

/* 功能的名字。服务器没钥匙时回的话（server/ai.py 的 AI_OFF、medal_check，server/stt.py）说的也是这几样 */
const NAMES = () => ({
  design: t("设计助手", { $ctx: "功能的名字：让大模型排园地、海报、纪要" }),
  medal: t("纪念章绘制", { $ctx: "功能的名字：让画图的模型给活动画纪念章" }),
  stt: t("转写", { $ctx: "功能的名字：录音时把声音转成文字" }),
  views: t("观点归纳", { $ctx: "功能的名字：现场让大模型把大家写的想法归纳成几种观点" }),
  l10n: t("机翻补全", { $ctx: "功能的名字：让大模型把一门语言缺的句子翻出来" }),
});

/* 大使馆里这座城的钥匙那一格（keysHref）；钥匙能不能用（余额已用完、密钥无效）的那一句在 keygate.js，这里一并给出去 */
export { keysHref, keyGate, keyStop, keyMark, keyLine, vendorOf } from "./keygate.js";

/** @param {any} os @param {string} id 城的指纹 @param {"design" | "medal" | "stt" | "views" | "l10n"} what @param {boolean} [runs] */
export function cityOff(os, id, what, runs = true) {
  const c = id ? os.city.get(id) : null, me = os.me().id;
  if (!c || !c.members.has(me)) return null;
  return {
    text: t("{city}尚未启用{what}", { city: c.name, what: NAMES()[what], $note: "city 是城的名字，what 是功能的名字（设计助手、转写、画纪念章……）" }),
    href: runs && os.city.can("manage", me, id) ? keysHref(id) : "",
  };
}

const GO = () => t("前往配置", { $ctx: "链接：去大使馆给这座城配钥匙" }) + " ›";
export const goLabel = GO;

/** @param {{ off: { text: string, href: string } | null, className?: string }} props */
export const Off = ({ off, className = "" }) => (off
  ? createElement("p", { className: "meta city-off " + className }, off.text, off.href ? [" ", createElement("a", { key: "go", className: "link", href: off.href }, GO())] : null)
  : null);

/** @param {{ text: string, href: string } | null} off */
export const offHtml = (off) => (off
  ? `<p class="meta city-off">${esc(off.text)}${off.href ? ` <a class="link" href="${esc(off.href)}" data-close>${esc(GO())}</a>` : ""}</p>`
  : "");
