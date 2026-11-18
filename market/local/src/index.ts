// 在地传输: files and text sent between nearby devices. Sending needs a
// device-to-device link the kernel does not give apps yet, so this version
// draws the screens and does nothing else: no device is ever found, the send
// button is disabled, nothing is received.
//
// Record types: none. It signs nothing and keeps nothing, so there is no
// office to judge.

import { type AppContext, definePage, type Grants, PAGE_SERVICES, type Page, ui } from "@pol/app-kit";

export const name = "local";
export const inject = PAGE_SERVICES;
export const grants: Grants = {};

type Ctx = AppContext<(typeof PAGE_SERVICES)[number]>;

interface State {
  /** What the person has typed to send; it stays on the page. */
  draft: string;
}

export function apply(ctx: Ctx): void {
  const render = (page: Page<State>): ui.View =>
    ui.page(
      { title: "在地传输", sub: "向附近的设备发送文件和文字" },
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

  definePage<State>(ctx, { state: { draft: "" }, render });
}
