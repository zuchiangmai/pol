import { cell } from "@pol/app-kit";
import { bindCommands, sentence } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { DeskWidget } from "@pol/ui-widgets/model";
import type { Context } from "cordis";
import { REDO_MS } from "../model.ts";
import { type PassFace, PassportPass, PassportQuick } from "./pass.tsx";

const HOME = "shell.home";

export async function copyTextToClipboard(text: string): Promise<boolean> {
  try {
    if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {}
  return false;
}

export function pass(ctx: Context): () => void {
  const model = ctx["model.passport"];
  const cmds = bindCommands(model.commands, "pol-passport");
  const booklet = model.sources.booklet;
  const code = cell("");
  let who: string | undefined;
  let live = false;
  let timer: ReturnType<typeof setInterval> | undefined;
  const sign = (): void => {
    const by = who;
    if (by === undefined || document.visibilityState === "hidden") return;
    cmds.code({}).then(
      (res) => {
        if (who === by && res.ok) code.set(res.data.code);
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

  const identity = (): { login?(): void; signup?(): void } | undefined =>
    ctx.get("uiIdentity", false) as { login?(): void; signup?(): void } | undefined;

  const widget: DeskWidget = {
    shape: "small",
    shapes: ["medium"],
    page: "events",
    what: () => sentence("passport", "Your code to show, and a way to scan another’s"),
  };
  const face: PassFace = {
    hooks: { booklet, code },
    copyDid: copyTextToClipboard,
    login: () => {
      const id = identity();
      if (id?.login) id.login();
      else ctx.layout.go("/login");
    },
    signup: () => {
      const id = identity();
      if (id?.signup) id.signup();
      else ctx.layout.go("/new");
    },
  };
  const offWidget = ctx.slots.inject("desk.widget", () =>
    ctx.slots.register(
      {
        name: "desk.widget",
        id: "passport/pass",
        label: () => sentence("passport", "Passport"),
        order: 45,
        locale: "pol-passport",
        inject: () => ({ ...face, widget }),
      },
      PassportPass,
    ),
  );
  const offQuick = ctx.slots.inject("desk.quick", () =>
    ctx.slots.register(
      {
        name: "desk.quick",
        id: "passport/pass",
        label: () => sentence("passport", "Passport"),
        order: 45,
        locale: "pol-passport",
        inject: () => face,
      },
      PassportQuick,
    ),
  );
  return () => {
    offQuick();
    offWidget();
    offBooklet();
    offPanel();
    document.removeEventListener("visibilitychange", seen);
    clearInterval(timer);
  };
}
