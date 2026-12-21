import { cell } from "@pol/app-kit/source";
import { loadSlotPart } from "@pol/ui/lazy";
import type {} from "@pol/ui-layout";
import type {} from "@pol/ui-theme";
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
  let mainOpen = false;
  let stop: (() => void) | undefined;
  let loading: (() => void) | undefined;
  const cancelLoad = (): void => {
    loading?.();
    loading = undefined;
  };
  const unmount = (): void => {
    cancelLoad();
    const dispose = stop;
    stop = undefined;
    dispose?.();
  };
  const onDesk = () => ctx.layout.panelInfo.getSnapshot().activePanelId === DESK;
  const draw = (): void => {
    if (!mainOpen || !ctx.fiber.isRunning) return;
    const chosen = ctx.theme.chosen();
    if (chosen !== id || !onDesk()) {
      cancelLoad();
      if (chosen === "") unmount();
      return;
    }
    if (stop || loading) return;
    const cancel = loadSlotPart(
      ctx,
      load(),
      (loaded) => {
        loading = undefined;
        if (!mainOpen || !ctx.fiber.isRunning || ctx.theme.chosen() !== id) return () => {};
        ctx.emit("theme/home-ready", id);
        stop = start(loaded);
        return () => {};
      },
      (error) => {
        loading = undefined;
        ctx.logger(id).warn(error);
      },
    );
    if (!stop) loading = cancel;
  };
  ctx.on("theme/home-ready", (nextId) => {
    if (nextId !== id) unmount();
  });
  ctx.on("theme/chosen", draw);
  ctx.effect(() => ctx.layout.panelInfo.subscribe(draw), "ui-desk.home-route");
  ctx.slots.inject("main", () => {
    mainOpen = true;
    draw();
    return () => {
      mainOpen = false;
      unmount();
    };
  });
}
