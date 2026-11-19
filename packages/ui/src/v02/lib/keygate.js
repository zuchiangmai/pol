/* 城的 API 密钥能不能用（#75）：用到城的钥匙的应用动手之前看一眼（os.city.key / keyNow，状态见 system/keys-core.js、server/keystate.py），
   用不了的不开始、写一句原因，余额较低的给协调者提一句；大使馆配密钥那一页、今天的待办用这里的小标记。
   不碰 DOM（Node 里能测，test/keys.test.mjs）；「〈城〉还没开〈功能〉」那一行在 city-off.js。 */
import { domain } from "./i18n.js";

const t = domain("os");

/* 大使馆里这座城的钥匙那一格 */
export const keysHref = (/** @type {string} */ id) => "/embassy/" + id + "/foundations/keys";

/* 厂商的名字：只在密钥的配置和它的报错里出现（COPY.md） */
const VENDOR = () => ({ deepseek: "DeepSeek", soniox: "Soniox", openrouter: "OpenRouter", justoneapi: "Just One API", bocha: t("博查", { $ctx: "厂商的名字：博查搜索 API" }), cloudflare: "Cloudflare" });
export const vendorOf = (/** @type {string} */ kind) => VENDOR()[kind] || kind;

/* 状态的小标记：大使馆配密钥那一页、今天的待办用 */
export const keyMark = (/** @type {string} */ state) => ({
  ok: t("可用", { $ctx: "API 密钥的状态：检测过，能用" }),
  low: t("余额较低", { $ctx: "API 密钥的状态：能用，但账户余额已低于提醒线" }),
  empty: t("余额已用完", { $ctx: "API 密钥的状态：账户余额用完，调用会被拒" }),
  invalid: t("密钥无效", { $ctx: "API 密钥的状态：密钥不对或已被撤销" }),
  unreachable: t("检测失败", { $ctx: "API 密钥的状态：这一次没能连上服务商检测" }),
  unknown: t("未检测", { $ctx: "API 密钥的状态：还没有检测过" }),
})[state] || "";

const stop = (/** @type {string} */ s) => s === "empty" || s === "invalid";
/* 「用不了」测过多久算旧：旧了先请服务器再测一次再说（stop.stale 为真时界面不锁按钮，点下去 keyGate 再测） */
const STALE = 600e3;
/* 页面请再测时服务器不测的几种（server/keystate.py 的 NO_PAGE_RECHECK）：旧了也不放开按钮，再测不会变 */
const NO_RECHECK = new Set(["justoneapi"]);

/* 一句原因：城名：厂商 余额已用完 / API 密钥无效 / 余额较低 */
/** @param {string} city @param {string} kind @param {string} state */
export function keyLine(city, kind, state) {
  const name = vendorOf(kind);
  if (state === "empty") return t("{city}：{name} 余额已用完", { city, name, $note: "city 是城的名字，name 是服务商（DeepSeek、OpenRouter……）。动手之前发现这把密钥的余额用完，不开始" });
  if (state === "invalid") return t("{city}：{name} API 密钥无效", { city, name: name.replace(/ API$/, ""), $note: "同上：密钥不对或已被撤销，不开始" });
  if (state === "low") return t("{city}：{name} 余额较低", { city, name, $note: "同上：还能用，提醒协调者充值" });
  return "";
}

/* 动手之前看一眼要用的几把（kinds）：有用不了的（余额已用完、密钥无效），stop 是 { text, href }，不开始；
   余额较低的，low 是给协调者的一句（不是协调者的不写）。都能用、没配、问不到（离线）的都不拦。
   手上的状态比 10 分钟还旧又是用不了的，先请服务器再测一次（钥匙可能刚充好），再按测的结果说。
   只看住在这座城里的人：不是居民的，服务器本来就不用城的钥匙替他做（server/keys.py 的 city_key）。
   同步的 keyStop 只看手上的（界面上先画一句），async 的 keyGate 动手那一刻再问一次 */
/** @param {any} os @param {string} id 城的指纹 @param {string[]} kinds */
export function keyStop(os, id, kinds) {
  const c = id ? os.city.get(id) : null;
  if (!c || !c.members?.has(os.me().id)) return { stop: null, low: null };
  return verdict(os, c, kinds.map((k) => [k, os.city.key(k, id)]));
}

/** @param {any} os @param {string} id @param {string[]} kinds */
export async function keyGate(os, id, kinds) {
  const c = id ? os.city.get(id) : null;
  if (!c || !c.members?.has(os.me().id)) return { stop: null, low: null };
  const got = [];
  for (const k of kinds) {
    let s = await os.city.keyNow(k, id);
    if (s?.on && stop(s.state) && !NO_RECHECK.has(k) && Date.now() - (s.at || 0) > STALE) s = (await os.city.recheck(k, id)) || s;
    got.push([k, s]);
  }
  return verdict(os, c, got);
}

/** @param {any} os @param {any} c @param {[string, any][]} got */
function verdict(os, c, got) {
  const me = os.me().id;
  let manage = false;
  try { manage = os.city.can("manage", me, c.id); } catch (e) { /* 清单没读城的数据：当不是协调者 */ }
  const bad = got.find(([, s]) => s?.on && stop(s.state)), low = got.find(([, s]) => s?.on && s.state === "low");
  return {
    stop: bad ? { text: keyLine(c.name, bad[0], bad[1].state), href: manage ? keysHref(c.id) : "", kind: bad[0], state: bad[1].state, stale: !NO_RECHECK.has(bad[0]) && Date.now() - (bad[1].at || 0) > STALE } : null,
    low: low && manage ? { text: keyLine(c.name, low[0], "low"), href: keysHref(c.id), kind: low[0], state: "low" } : null,
  };
}
