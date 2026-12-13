import { cell } from "@pol/app-kit/source";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import { loadThemePart } from "@pol/ui-theme/lazy";
import type { Context } from "cordis";
import type { DeskFace } from "./face.ts";
import type { NowFeed } from "./now-rules.ts";

export const DESK = "shell.home";

export function homeFace(ctx: Context) {
  const model = ctx["model.desk"];
  const now = cell<NowFeed>({ ready: false, at: 0, happenings: [], blocks: [], notices: [] });
  const face: DeskFace = {
    ...model,
    hooks: { ...model.hooks, now },
  };
  return { face, now };
}

export function showHome<T>(ctx: Context, id: string, load: () => Promise<T>, start: (loaded: T) => () => void): void {
  let stop: (() => void) | undefined;
  const draw = () => {
    if (ctx.theme.chosen() !== id) {
      stop?.();
      stop = undefined;
    } else if (!stop) {
      stop = ctx.slots.inject("main", () => loadThemePart(ctx, load(), start, (error) => ctx.logger(id).warn(error)));
    }
  };
  ctx.on("theme/chosen", draw);
  ctx.effect(() => {
    draw();
    return () => stop?.();
  }, "ui-desk.home");
}
