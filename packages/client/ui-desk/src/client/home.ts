import { cell } from "@pol/app-kit/source";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
import type { Context } from "cordis";
import type { DeskFace, Say } from "./face.ts";
import type { NowFeed } from "./now-rules.ts";

export const DESK = "shell.home";

export function homeFace(ctx: Context) {
  const model = ctx["model.desk"];
  const now = cell<NowFeed>({ ready: false, at: 0, happenings: [], blocks: [], notices: [] });
  const face: DeskFace = {
    ...model,
    hooks: { ...model.hooks, now },
    words: {
      os: ctx.locale.bind("os") as Say,
      passport: ctx.locale.bind("passport") as Say,
      hall: ctx.locale.bind("hall") as Say,
      kernel: ctx.locale.bind("kernel") as Say,
    },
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
      stop = ctx.slots.inject("main", () => later(load(), start, (error) => ctx.logger(id).warn(error)));
    }
  };
  ctx.on("theme/chosen", draw);
  ctx.effect(() => {
    draw();
    return () => stop?.();
  }, "ui-desk.home");
}

function later<T>(loading: Promise<T>, start: (loaded: T) => () => void, warn: (err: unknown) => void): () => void {
  let gone = false;
  let stop = (): void => {};
  void loading.then((loaded) => {
    if (!gone) stop = start(loaded);
  }, warn);
  return () => {
    gone = true;
    stop();
  };
}
