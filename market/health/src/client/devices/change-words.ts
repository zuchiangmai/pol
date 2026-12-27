import { domain } from "@pol/locale/words";
import type { Change } from "../lib/health/score/change.ts";

const t = domain("health");

export const SURE_DAYS = 6;

export function sayOf(c: Change, d: string): string {
  if (c.days === 2)
    return c.way === "same"
      ? t("About the same as last time.")
      : c.way === "up"
        ? t("About {d} higher than last time.", { d })
        : t("About {d} lower than last time.", { d });
  if (c.days < SURE_DAYS)
    return c.way === "same"
      ? t("About the same as before.")
      : c.way === "up"
        ? t("About {d} higher than before.", { d })
        : t("About {d} lower than before.", { d });
  return c.way === "same"
    ? t("About the same as when you started.")
    : c.way === "up"
      ? t("About {d} higher than when you started.", { d })
      : t("About {d} lower than when you started.", { d });
}
