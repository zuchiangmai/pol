import { domain } from "@pol/locale/words";
import type { Context } from "cordis";
import { DESK, homeFace, showHome } from "./home.ts";
import { THEMES } from "./themes.ts";

export const name = "ui-desk-agent";
export const inject = ["slots", "layout", "locale", "theme", "model.desk"];

const tShell = domain("pol-shell");

export function apply(ctx: Context): void {
  let withdraw: (() => void) | undefined;
  const sync = () => {
    if (!ctx.theme.developerMode()) {
      withdraw?.();
      withdraw = undefined;
      return;
    }
    withdraw ??= ctx.theme.offer({
      id: THEMES.agent,
      order: 30,
      title: () => tShell("Chat"),
      sketch: {
        phone: [
          [11, 12, 16, 4.5],
          [10, 6, 10, 2.5],
          [3, 19, 19, 9],
          [13, 30.5, 14, 4.5],
          [3, 41.5, 24, 4.5],
        ],
        computer: [
          [33, 6, 21, 4.5],
          [5, 5, 8, 30],
          [18, 12.5, 29, 8.5],
          [36, 23, 18, 4],
          [18, 30.5, 36, 4.5],
        ],
      },
    });
  };
  ctx.on("theme/dev-mode", sync);
  ctx.effect(() => {
    sync();
    return () => withdraw?.();
  }, "ui-desk.theme-agent");

  const { face } = homeFace(ctx);
  showHome(
    ctx,
    THEMES.agent,
    () => import("./agent.tsx"),
    ({ AgentPage }) =>
      ctx.slots.register(
        {
          name: "main",
          key: DESK,
          locale: "pol-shell",
          children: { "desk.agent": { kind: "keyed", scope: "root" } },
          inject: () => face,
        },
        AgentPage,
      ),
  );
}
