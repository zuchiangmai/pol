import { cell } from "@pol/app-kit";
import { sentence } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import { REDO_MS } from "../model.ts";
import { type PassFace, PassportPass } from "./pass.tsx";

const HOME = "shell.home";

/**
 * Puts 护照's widget on the home. While the home is on screen the person's code is signed again every REDO_MS, as
 * the booklet's 出示 does, so the code shown is fresh. Returns the way to take it off.
 */
export function pass(ctx: Context): () => void {
  const model = ctx["model.passport"];
  const booklet = model.sources.booklet;
  const code = cell("");
  let who: string | undefined;
  let live = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const sign = (): void => {
    const by = who;
    if (by === undefined || document.visibilityState === "hidden") return;
    model.code(undefined).then(
      (text) => {
        if (who === by) code.set(text);
      },
      () => undefined,
    );
  };
  const watch = (): void => {
    const did = booklet.getSnapshot().holder.did;
    if (did !== who) {
      who = did;
      code.set("");
      if (live) sign();
    }
    const home = ctx.layout.panelInfo.getSnapshot().activePanelId === HOME;
    if (home === live) return;
    live = home;
    clearInterval(timer);
    timer = home ? setInterval(sign, REDO_MS) : undefined;
    if (home) sign();
  };
  const seen = (): void => {
    if (live) sign();
  };
  const offBooklet = booklet.subscribe(watch);
  const offPanel = ctx.layout.panelInfo.subscribe(watch);
  document.addEventListener("visibilitychange", seen);
  watch();
  const widget: DeskWidget = {
    shape: "small",
    shapes: ["medium"],
    page: "events",
    what: () => sentence("passport", "Your code to show, and a way to scan another’s"),
  };
  const face: PassFace = { hooks: { booklet, code } };
  const off = ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "passport/pass",
        label: () => sentence("passport", "Passport"),
        order: 30,
        locale: "pol-passport",
        inject: () => ({ ...face, widget }),
      },
      PassportPass,
    ),
  );
  return () => {
    off();
    offBooklet();
    offPanel();
    document.removeEventListener("visibilitychange", seen);
    clearInterval(timer);
  };
}
