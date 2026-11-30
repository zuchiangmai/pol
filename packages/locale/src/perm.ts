import { domain } from "./locale/i18n.ts";

export interface PermissionWord {
  readonly text: string;
  readonly code: string;
  readonly hot: boolean;
  readonly own: boolean;
}

const t = domain("os");
const tPol = domain("pol-perm");
const K = { $key: true };

interface DomainRule {
  readonly read: string;
  readonly write: string;
  readonly hot?: boolean;
  readonly hotWrite?: boolean;
}

const DOMAINS = (): Record<string, DomainRule> => ({
  "*": { read: t("读取你的全部记录", K), write: t("写入任意记录", K), hot: true },
  id: { read: t("读取名字和简介", K), write: t("修改你的名字和简介", K), hotWrite: true },
  name: { read: t("读取你为他人设置的备注名", K), write: t("为他人设置备注名", K) },
  link: { read: t("读取你的友人关系", K), write: t("以你的身份确认友人", K), hot: true },
  polis: { read: t("读取你所在的城", K), write: t("以你的身份申请入城", K), hot: true },
  ev: { read: t("读取活动和你的到场记录", K), write: t("以你的身份发起活动、报名、签到", K), hot: true },
  arc: { read: t("读取档案馆", K), write: t("以你的身份向档案馆添加内容", K), hotWrite: true },
  site: { read: t("读取个人网站", K), write: t("以你的身份发布网站，所有人可见", K), hotWrite: true },
  garden: { read: t("读取你提交给设计助手的网站", K), write: t("以你的身份使用设计助手排版", K) },
  os: { read: t("读取已安装的应用", K), write: t("安装或卸载应用", K), hot: true },
  app: { read: t("读取工坊里的发布", K), write: t("以你的身份发布应用", K), hotWrite: true },
  sleep: { read: t("读取城内分享的睡眠指数和评论", K), write: t("以你的身份在城内分享睡眠指数、发表评论", K), hotWrite: true },
});

interface TypeRule {
  readonly read?: string;
  readonly write?: string;
  readonly hot?: boolean;
}

const TYPES = (): Record<string, TypeRule> => ({
  "polis/keys": { write: t("以你的身份配置城的 API 密钥", K), hot: true },
  "city/role": { write: t("以你的身份申请入城、准入居民和任免职务", K), hot: true },
  "city/invite": { write: t("以你的身份签发入城邀请", K), hot: true },
  "pol/card": { write: t("以你的身份修改城的名称、简介和标志", K), hot: true },
});

export function describe(type: string, mode: "read" | "write"): PermissionWord {
  const dom = type === "*" ? "*" : (String(type).split("/")[0] ?? "");
  const one = TYPES()[type];
  const oneText = one?.[mode];
  if (oneText) return { text: oneText, code: type, hot: !!one.hot, own: false };
  const d = DOMAINS()[dom];
  if (!d) return { text: mode === "read" ? t("读取应用自身的记录", K) : t("写入应用自身的记录", K), code: type, hot: false, own: true };
  return { text: mode === "read" ? d.read : d.write, code: type, hot: !!(d.hot || (mode === "write" && d.hotWrite)), own: false };
}

const NAMES = (): Record<string, string> => ({
  "*": t("记录"),
  id: t("资料"),
  name: t("备注名"),
  link: t("友人"),
  polis: t("城"),
  ev: t("活动"),
  arc: t("档案馆"),
  site: t("网站"),
  garden: tPol("园地"),
  os: t("应用"),
  app: t("发布"),
  tape: t("录制"),
  live: t("现场"),
  notice: t("布告栏"),
  pod: t("播客"),
  sola: t("Social Layer"),
  v02: t("升级"),
  pol: t("城"),
  health: t("健康"),
  hack: t("黑客松"),
  sleep: t("睡眠"),
  near: t("在地传输"),
  aide: t("助手"),
  me: t("私人"),
  door: t("网站"),
  clock: t("水钟"),
  echo: t("回声"),
  desk: t("桌面"),
  poap: t("纪念章"),
  post: t("发布"),
  space: t("空间"),
  spaces: t("空间"),
  talk: t("字幕额度"),
  zutalk: t("字幕额度"),
  plaza: t("广场"),
  curate: t("策展"),
  embassy: t("大使馆"),
  passport: t("护照"),
  "pod-r2": t("播客"),
  local: t("在地传输"),
});

const ALIAS: Record<string, string> = { city: "polis" };

export const kindOf = (type: string): string => {
  if (type === "garden/name") return tPol("句柄");
  if (type === "site/card") return tPol("个人名片");
  const p = String(type).split("/")[0] ?? "";
  return NAMES()[ALIAS[p] ?? p] ?? p;
};
