import { cell } from "@pol/app-kit/source";
import type {} from "@pol/device";
import type {} from "@pol/ui";
import type { LayoutService } from "@pol/ui-layout";
import type { Context } from "cordis";
import { type AskFace, AskIdentity } from "./ask.tsx";
import type { Words } from "./page.tsx";

/** How long after the person's tap or key a write that needs an identity is still theirs. */
export const GESTURE_MS = 10_000;

export function askWhenNeeded(ctx: Context, words: Words): void {
  const layout = ctx.layout as LayoutService;
  const asking = cell(false);
  let ended: (() => void) | undefined;
  let open: Promise<void> | undefined;
  let gesture = Number.NEGATIVE_INFINITY;

  const end = (): void => {
    asking.set(false);
    const done = ended;
    ended = undefined;
    open = undefined;
    done?.();
  };

  ctx.effect(() => {
    const doc = globalThis.document;
    if (!doc) return () => {};
    const mark = (): void => {
      gesture = Date.now();
    };
    doc.addEventListener("pointerdown", mark, true);
    doc.addEventListener("keydown", mark, true);
    return () => {
      doc.removeEventListener("pointerdown", mark, true);
      doc.removeEventListener("keydown", mark, true);
    };
  }, "ui-identity.gestures");

  ctx.on("store/no-identity", () => {
    if (Date.now() - gesture > GESTURE_MS) return undefined;
    if (!open) {
      open = new Promise<void>((resolve) => {
        ended = resolve;
      });
      asking.set(true);
    }
    return open;
  });

  let move = layout.panelInfo.getSnapshot().move;
  ctx.effect(
    () =>
      layout.panelInfo.subscribe(() => {
        const now = layout.panelInfo.getSnapshot().move;
        if (now === move) return;
        move = now;
        gesture = Number.NEGATIVE_INFINITY;
        end();
      }),
    "ui-identity.ask-moves",
  );
  ctx.effect(() => end, "ui-identity.ask");

  const to = (path: string) => (): void => {
    end();
    layout.go(path);
  };
  const face: AskFace = { hooks: { asking }, make: to("/new"), login: to("/receive"), close: end, words };
  ctx.slots.inject("shell.overlay", () =>
    ctx.slots.register({ name: "shell.overlay", id: "identity.ask", locale: "pol-identity", inject: () => face }, AskIdentity),
  );
}
