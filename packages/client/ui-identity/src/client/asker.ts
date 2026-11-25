// When to ask for an identity, and the ask's actions: what touches the
// browser is here, in the interface plugin, not in the sheet (ask.tsx).
//
// - The kernel's store sends store/no-identity before it refuses a write for
//   want of an identity (packages/device records.ts). The ask answers when the
//   person did something just now (a tap or a key, GESTURE_MS): a write the
//   page makes by itself asks no one, so nothing is laid over a page as it opens.
// - One ask at a time: writes refused while it is open wait on the same one.
// - It ends, and the waiting writes are refused, when the person takes a way in
//   (新建身份 or 登录, which move the page), closes it, moves to another page,
//   or the row goes.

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

  // The person's own taps and keys, wherever on the page; captured, so a part that stops them is still heard.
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

  // Another page: the ask was about what the person did on this one.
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
