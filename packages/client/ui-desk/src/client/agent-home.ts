import { domain } from "@pol/locale/words";
import type { Context } from "cordis";
import { DESK, homeFace, showHome } from "./home.ts";
import { THEMES } from "./themes.ts";

export const name = "ui-desk-agent";
export const inject = ["slots", "locale", "theme", "model.desk"];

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
          [12, 3, 7, 3],
          [3, 10, 21, 4],
          [3, 15, 22, 9],
          [3, 25, 22, 5],
          [3, 38, 24, 4],
        ],
        computer: [
          [2, 2, 5, 38],
          [31, 3, 8, 3],
          [18, 10, 24, 4],
          [18, 15, 25, 9],
          [18, 25, 25, 5],
          [18, 36, 34, 4],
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
