// The pages for an address that leads nowhere yet (addresses.ts): one nothing
// answers to, one that carried what only V0.2 could read, and one of V0.2's
// apps that is not on this device. Each says so in a line and gives a way on;
// none falls back to the desktop in silence.

import { appId } from "@pol/device";
import { domain } from "@pol/ui/words";

const tShell = domain("pol-shell");
const tOs = domain("os");

/** What the shell lends these pages (main.ts). */
export interface Kit {
  /** Draws the page for this route, unless the person has moved on. */
  show(token: number, ...children: Node[]): void;
  /** A page under V0.2's bar, with the bar's way back. */
  page(title: string, ...children: Node[]): HTMLElement;
  go(path: string): void;
  /** Keeps something open until the next route, which stops it. */
  hold(stop: () => void): void;
  /** Watches the apps on this device; what it returns stops watching. */
  onApps(listener: () => void): () => void;
  /** Whether an app of this V0.2 name is on this device now. */
  has(name: string): boolean;
  /** Whether an app of this V0.2 name, not on this device, may still come by itself (a default install). */
  coming(name: string): boolean;
  /** Draws the page at the address again. */
  again(): void;
}

/** How long a V0.2 app's address waits for an app that may still come by itself (the city's default installs come a moment after the start). */
export const APP_WAIT_MS = 12_000;

const line = (text: string, cls = "muted"): HTMLElement =>
  Object.assign(document.createElement("p"), { className: cls, textContent: text });
function button(text: string, onclick: () => void, primary = true): HTMLElement {
  const b = Object.assign(document.createElement("button"), { className: primary ? "btn primary" : "btn", textContent: text, onclick });
  const row = Object.assign(document.createElement("div"), { className: "acts" });
  row.append(b);
  return row;
}

/** An address nothing here answers to. */
export function missing(kit: Kit, path: string): (token: number) => Promise<void> {
  return async (token) => {
    kit.show(
      token,
      kit.page(
        tShell("找不到这一页"),
        line(tShell("这里没有「{path}」这一页。", { path })),
        button(tOs("返回桌面"), () => kit.go("/")),
      ),
    );
  };
}

/** A V0.2 link whose content V0.2 alone could read (deploy/zuchiangmai.com/v02-gone.html says the same). */
export function gone(kit: Kit): (token: number) => Promise<void> {
  return async (token) => {
    kit.show(
      token,
      kit.page(
        tShell("旧版的地址"),
        line(tShell("这个地址是城邦旧版（V0.2）的。旧版的邀请链接、城的地址、证明页这类链接，里面带的东西新版读不了。"), ""),
        line(
          tShell("你在旧版里的身份和记录还在你自己的设备上：用原来那台设备打开首页，按提示升级就能接着用。邀请请向邀请你的人重新要一条。"),
        ),
        button(tOs("返回桌面"), () => kit.go("/")),
      ),
    );
  };
}

/**
 * One of V0.2's apps at its old address, not on this device. Which apps are
 * here is known on the device: an app that will not come by itself is said to
 * be missing at once, with the way to its card in the workshop, as V0.2 did
 * (未安装此应用, 前往工坊). Only a city default on a device that has not taken
 * the city's defaults yet may still arrive: until then the page says it is
 * opening, and says the app is missing after a while with none. Whenever the
 * app arrives, the address is drawn again, now as the app.
 */
export function appComing(kit: Kit, name: string, title: string, waitMs = APP_WAIT_MS): (token: number) => Promise<void> {
  return async (token) => {
    const missingHere = (): HTMLElement =>
      kit.page(
        title,
        line(tOs("未安装此应用")),
        button(tOs("前往工坊"), () => kit.go(`/workshop/app/${appId("pol", name)}`)),
      );
    const stopApps = kit.onApps(() => {
      if (kit.has(name)) kit.again();
    });
    const coming = kit.coming(name);
    const timer = coming ? setTimeout(() => kit.show(token, missingHere()), waitMs) : undefined;
    kit.hold(() => {
      stopApps();
      clearTimeout(timer);
    });
    kit.show(token, coming ? kit.page(title, line(tOs("正在打开…"))) : missingHere());
  };
}

/**
 * The app a person came to the workshop for: the workshop was opened from the address of one of V0.2's apps
 * (appComing's 前往工坊, `from`) and that app is not here yet. Once it is installed, the shell goes back to that
 * address. Undefined otherwise.
 */
export function cameForApp(
  from: string | undefined,
  appOf: (address: string) => string | undefined,
  has: (name: string) => boolean,
): string | undefined {
  if (from === undefined) return undefined;
  const name = appOf(from);
  return name !== undefined && !has(name) ? name : undefined;
}
