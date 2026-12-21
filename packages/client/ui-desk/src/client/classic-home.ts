import { domain } from "@pol/locale/words";
import type { Context } from "cordis";
import { DESK, homeFace, showHome } from "./home.ts";
import { THEMES } from "./themes.ts";

export const name = "ui-desk-classic";
export const inject = ["slots", "layout", "locale", "theme", "model.desk"];

const tShell = domain("pol-shell");

export function apply(ctx: Context): void {
  ctx.effect(
    () =>
      ctx.theme.offer({
        id: THEMES.classic,
        order: 10,
        title: () => tShell("Classic"),
        sketch: { phone: [[3, 6, 24, 36, 4, 6]], computer: [[6, 5, 52, 30, 9, 5]] },
      }),
    "ui-desk.theme-classic",
  );

  const { face } = homeFace(ctx);
  showHome(
    ctx,
    THEMES.classic,
    () => import("./classic.tsx"),
    ({ ClassicPage }) => ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell", inject: () => face }, ClassicPage),
  );
}
