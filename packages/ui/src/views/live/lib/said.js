// pol: what 现场's room rejects with (REFUSED in @pol/app-kit/views/live, thrown by market/live), said in the
// person's language; anything else as it came.
import { REFUSED } from "@pol/app-kit/views/live";
import { domain } from "../../../v02/lib/i18n.js";

const t = domain("live");

export const said = (x) => {
  const m = x instanceof Error ? x.message : String(x);
  if (m === REFUSED.resident) return t("仅本城居民可发表想法");
  if (m === REFUSED.host) return t("仅主办可执行此操作");
  if (m === REFUSED.mine) return t("此条由另一位主办隐藏，仅隐藏者可恢复");
  if (m === REFUSED.alias) return t("暂不支持匿名发表");
  return m;
};
