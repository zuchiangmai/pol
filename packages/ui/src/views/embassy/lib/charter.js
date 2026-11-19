/* The city's rules (城规) as pol runs them: specs/city.md, with the threshold worked out for the coordinators in office now.
   V0.2's page (council.jsx Charter) draws this list as it drew V0.2's; where a rule is still V0.2's its words are V0.2's,
   where pol's rule differs the sentence is new and says pol's rule.
   Each item: { title, text, tier }. tier: one (one coordinator), half (a vote of the coordinators), self (the person), all (everyone). */
import { need, stewardsOf, APPROVE_DAYS } from "./polis.js";
import { domain } from "../../../v02/lib/i18n.js";

const t = domain("os");

export function charterOf(c) {
  const n = stewardsOf(c).length, k = need(n);
  return [
    { tier: "half", title: t("门限", { $ctx: "城规的一条：任免协调者要几票" }), text: t("任命、卸任协调者，需提议时协调者人数的一半加一同意（向下取整）；现有 {n} 位协调者，需 {k} 票", { n, k }) },
    { tier: "half", title: t("时效", { $ctx: "城规的一条：议案多久过期" }), text: t("议案提出后 {days} 天内未达门限即过期；同一件事的议案并成一条，后提的算同意", { days: APPROVE_DAYS }) },
    { tier: "one", title: t("日常事务", { $ctx: "城规的一条：哪些事一位协调者签了就算" }), text: t("准入；签发邀请；任命、卸任邀请人和策展人") },
    { tier: "self", title: t("本人卸任", { $ctx: "城规的一条" }), text: t("任何人都可以卸任自己的角色，立即生效；最后一位协调者卸任后，本城没有协调者，直到城重新任命；任何人不能任命自己") },
    { tier: "all", title: t("任命", { $ctx: "城规的一条：被任命的人要满足什么" }), text: t("被任命为协调者、策展人、邀请人的，须是本城居民；离开本城即卸任全部角色") },
    { tier: "all", title: t("邀请", { $ctx: "城规的一条：邀请链接的上限" }), text: t("一份邀请准入一个人，没有期限；只有开邀请的人能撤回") },
    { tier: "all", title: t("城", { $ctx: "城规的一条：城的运营者" }), text: t("持有城的密钥的运营者可随时准入、任命、卸任任何人；这些记录以城的身份签名，人人看得到") },
  ];
}
