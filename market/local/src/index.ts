// 在地传输: files and text sent between nearby devices. Where the page draws
// views (packages/ui), 在地传输 is V0.2's local: the people nearby with the
// page open, a file or a few words handed to one of them over the kernel's
// 同网 (ctx.near, end-to-end encrypted), and the history of what was sent and
// received, kept on this device (history.ts). Elsewhere it is the page below,
// which lists that history; finding people and sending is the view's.
//
// Record types: none. It signs nothing, so there is no office to judge. 同网
// is optional: a device without it still opens the page and its history.

import { type AppContext, definePage, type Grants, PAGE_SERVICES, type Page, ui } from "@pol/app-kit";
import type { LocalEntry } from "@pol/app-kit/views/local";
import { historyOf } from "./history.ts";

export const name = "local";
export const inject = { required: [...PAGE_SERVICES, "data", "random"], optional: ["near"] } as const;
export const grants: Grants = {
  data: { read: ["local/history"], write: ["local/history"] },
  near: { topics: ["local"] },
};

type Ctx = AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>;

interface State {
  /** What the person has typed to send; it stays on the page. */
  draft: string;
}

/** One thing sent or received, as the page lists it. */
const entryRow = (entry: LocalEntry): ui.View =>
  ui.row({
    title: ui.who(entry.who, entry.name || undefined),
    sub: entry.kind === "text" ? entry.text : `${entry.file} · ${Math.max(1, Math.round(entry.size / 1000))} KB`,
    end: ui.chip(entry.via === "direct" ? "直连" : "中转"),
  });

export function apply(ctx: Ctx): void {
  const history = historyOf(ctx);
  ctx.views.show("local", history);
  ctx.effect(() => history.subscribe(() => ctx.views.refresh()), "local.page");

  const render = (page: Page<State>): ui.View => {
    // Read on each draw: the device may get 同网 or lose it while the app runs.
    if (ctx.near === undefined) {
      return ui.page(
        { title: "在地传输", sub: "向附近的设备发送文件和文字，端到端加密" },
        ui.note("要等设备直连，现在还不能收发。", "warn"),
        ui.section("附近的设备", ui.empty("没有发现附近的设备。")),
        ui.section(
          "发送",
          ui.form(
            ui.field(
              "文字",
              ui.textarea(page.state.draft, (draft) => page.set({ draft })),
            ),
            // Disabled whatever is typed: there is no device to send to.
            ui.actions(ui.button("发送", () => {}, { tone: "accent", disabled: true })),
          ),
        ),
        ui.section("收到的", ui.empty("还没有收到东西。")),
      );
    }
    const list = history.history();
    const got = list.filter((entry) => entry.dir === "in");
    const sent = list.filter((entry) => entry.dir === "out");
    return ui.page(
      { title: "在地传输", sub: "向附近的设备发送文件和文字，端到端加密" },
      ui.note("附近的人和收发在在地传输的完整页面上；这里列出这台设备收发过的。"),
      ui.section("收到的", got.length > 0 ? ui.list(...got.map(entryRow)) : ui.empty("还没有收到东西。")),
      ui.section("发出的", sent.length > 0 ? ui.list(...sent.map(entryRow)) : ui.empty("还没有发出东西。")),
    );
  };

  definePage<State>(ctx, { state: { draft: "" }, render });
}
