import { domain } from "@pol/locale/words";
import type { Context } from "cordis";
import { DESK, homeFace, showHome } from "./home.ts";
import { deskStore } from "./store.ts";
import { THEMES } from "./themes.ts";

export const name = "ui-desk-now";
export const inject = ["slots", "layout", "locale", "theme", "model.desk"];

const tShell = domain("pol-shell");

export function apply(ctx: Context, config: { readonly now: boolean } = { now: false }): void {
  let dropNow: (() => void) | undefined;
  const syncNow = (): void => {
    const on = config.now || ctx.theme.developerMode();
    if (on && !dropNow) {
      dropNow = ctx.theme.offer({
        id: THEMES.now,
        order: 20,
        title: () => tShell("Now"),
        sketch: {
          phone: [
            [3, 6, 24, 12],
            [3, 20, 11, 9],
            [16, 20, 11, 9],
            [3, 31, 24, 4],
            [3, 37, 24, 4],
            [3, 44, 24, 5, 4, 1],
          ],
          computer: [
            [6, 5, 24, 14],
            [32, 5, 12, 6],
            [32, 13, 12, 6],
            [6, 21, 11, 9],
            [19, 21, 11, 9],
            [32, 21, 12, 9],
            [6, 32, 11, 4],
            [19, 32, 11, 4],
            [47, 5, 11, 12, 3, 3],
          ],
        },
      });
    } else if (!on && dropNow) {
      dropNow();
      dropNow = undefined;
    }
  };
  ctx.effect(() => {
    syncNow();
    return () => {
      dropNow?.();
      dropNow = undefined;
    };
  }, "ui-desk.theme-now");
  ctx.on("theme/dev-mode", syncNow);
  const { face, now } = homeFace(ctx);
  const store = deskStore();
  showHome(
    ctx,
    THEMES.now,
    () => import("./now.tsx"),
    ({ NowPage, feedNow }) => {
      const feed = feedNow(ctx, now);
      const page = ctx.slots.register({ name: "main", key: DESK, locale: "pol-shell", store, inject: () => face }, NowPage);
      return () => {
        page();
        feed();
      };
    },
  );
}
