import type { Context } from "cordis";

export function loadThemePart<T>(
  ctx: Context,
  loading: Promise<T>,
  start: (loaded: T) => () => void,
  warn: (err: unknown) => void,
): () => void {
  let gone = false;
  let stop: (() => void) | undefined;
  void loading
    .then((loaded) => {
      if (gone || !ctx.fiber.isRunning) return;
      const dispose = start(loaded);
      if (gone) dispose();
      else stop = dispose;
    })
    .catch(warn);
  return () => {
    if (gone) return;
    gone = true;
    stop?.();
  };
}
