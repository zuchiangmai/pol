/* 权限说人话：清单里的「能读、能写」是记录的类型（ev/*、link/know），这里翻成人看得懂的一句，并标出敏感的那几类。
   工坊的详情和内核的安装确认都用它。翻不出来的（应用自己起的类型，比如 note/text）就是「它自己的记录」。
   敏感：读得到你认识谁、你去过哪里、你住在哪座城、你装了什么、你的一切；或者以你的名义往大家都看得到的地方写。 */
import { domain } from "./locale/i18n.js";

const t = domain("os");
/* 整句写，不拼：别的语言里「读」不一定放在前面。都是关键文案（安装确认里用），只认自己人的译文 */
const K = { $key: true };
const DOMAINS = () => ({
  "*": { read: t("读取你的全部记录", K), write: t("写入任意记录", K), hot: true },
  id: { read: t("读取名字和简介", K), write: t("修改你的名字和简介", K), hotWrite: true },
  name: { read: t("读取你为他人设置的备注名", K), write: t("为他人设置备注名", K) },
  link: { read: t("读取你的友人关系", K), write: t("以你的身份确认友人", K), hot: true },
  polis: { read: t("读取你所在的城", K), write: t("以你的身份申请入城", K), hot: true },
  ev: { read: t("读取活动和你的到场记录", K), write: t("以你的身份主办活动、报名、签到", K), hot: true },
  arc: { read: t("读取档案馆", K), write: t("以你的身份向档案馆添加内容", K), hotWrite: true },
  site: { read: t("读取个人网站", K), write: t("以你的身份发布网站，所有人可见", K), hotWrite: true },
  garden: { read: t("读取你提交给设计助手的网站", K), write: t("以你的身份使用设计助手排版", K) },
  os: { read: t("读取已安装的应用", K), write: t("安装或卸载应用", K), hot: true },
  app: { read: t("读取工坊里的发布", K), write: t("以你的身份发布应用", K), hotWrite: true },
  sleep: { read: t("读取城内分享的睡眠指数和评论", K), write: t("以你的身份在城内分享睡眠指数、发表评论", K), hotWrite: true },
});

/* 同一类里说法不一样的几种：交城的钥匙不是申请入城 */
const TYPES = () => ({
  "polis/keys": { write: t("以你的身份配置城的 API 密钥", K), hot: true },
  /* pol: the city's governance (city/role, city/invite) and a coordinator's word for the city's card (pol/card) */
  "city/role": { write: t("以你的身份申请入城、准入居民和任免职务", K), hot: true },
  "city/invite": { write: t("以你的身份签发入城邀请", K), hot: true },
  "pol/card": { write: t("以你的身份修改城的名称、简介和标志", K), hot: true },
});

/* 一个类型翻成一句：{ text, code, hot, own } */
export function describe(type, mode) {
  const dom = type === "*" ? "*" : String(type).split("/")[0];
  const one = TYPES()[type];
  if (one?.[mode]) return { text: one[mode], code: type, hot: !!one.hot, own: false };
  const d = DOMAINS()[dom];
  if (!d) return { text: mode === "read" ? t("读取应用自身的记录", K) : t("写入应用自身的记录", K), code: type, hot: false, own: true };
  return { text: mode === "read" ? d.read : d.write, code: type, hot: !!(d.hot || (mode === "write" && d.hotWrite)), own: false };
}

/* 一条记录属于哪一类，说成一个词：活动、认识的人、城……应用自己起的类型就用它的前缀 */
const NAMES = () => ({ "*": t("记录"), id: t("资料"), name: t("备注名"), link: t("友人"), polis: t("城"), ev: t("活动"), arc: t("档案馆"), site: t("网站"), garden: t("设计助手"), os: t("应用"), app: t("发布"),
  /* pol: every class pol signs has its word, so no record of pol is 其他 */
  tape: t("录制"), live: t("现场"), notice: t("布告栏"), pod: t("播客"), sola: t("Social Layer"), v02: t("升级"), pol: t("城"), health: t("健康"), hack: t("黑客松"), sleep: t("睡眠"), near: t("在地传输"), aide: t("助手"), me: t("私人"), door: t("网站"), clock: t("水钟"), echo: t("回声"), desk: t("桌面") });
/* pol 把 V0.2 的 polis/* 叫作 city/*（入城、角色、邀请）：说成同一个词 */
const ALIAS = { city: "polis" };
export const kindOf = (type) => { const p = String(type).split("/")[0]; return NAMES()[ALIAS[p] || p] || p; };
