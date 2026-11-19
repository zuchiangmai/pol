/* 回声里一条帖子的几样数：服务器只给种类和数，字在这里按语言写（不引 ui.js，测试里也能用） */
import { domain } from "../../v02/lib/i18n.js";

const t = domain("echo");
/* 一条帖子的几样数写成一行（转发 3 · 评论 5 · 点赞 20）。服务器给的是 n：[[种类, 数], …]，按平台给的次序；
   早先存下的条目只有服务器拼好的中文 m（「转 3 · 评 5 · 赞 20」），照原样拆开再按现在的语言写 */
const OLD_METRIC = { 转: "repost", 评: "comment", 评论: "comment", 赞: "like", 收藏: "save", 播放: "play", 赞同: "upvote", 阅读: "read", 看: "view" }; // l10n-ignore
const METRIC = () => ({
  repost: (n) => t("转发 {n, number}", { n }), comment: (n) => t("评论 {n, number}", { n }), like: (n) => t("点赞 {n, number}", { n }),
  save: (n) => t("收藏 {n, number}", { n }), play: (n) => t("播放 {n, number}", { n }), upvote: (n) => t("赞同 {n, number}", { n }),
  read: (n) => t("阅读 {n, number}", { n }), view: (n) => t("浏览 {n, number}", { n }),
});
export function metrics(p) {
  const pairs = Array.isArray(p.n) ? p.n
    : String(p.m || "").split("·").map((s) => /^(\S+) (\d+)$/.exec(s.trim())).filter(Boolean).map((x) => [OLD_METRIC[x[1]], Number(x[2])]);
  const say = METRIC();
  return pairs.filter(([k]) => say[k]).map(([k, n]) => say[k](n)).join(" · ");
}
