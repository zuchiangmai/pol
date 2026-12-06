import { always, eventually } from "@antithesishq/bombadil";
import { actions, extract, registerCustomAction, weighted } from "@antithesishq/bombadil/browser";
import { back, clicks, forward, inputs, scroll } from "@antithesishq/bombadil/browser/defaults/actions";

export {
  noConsoleErrors,
  noHttpErrorCodes,
  noUncaughtExceptions,
  noUnhandledPromiseRejections,
} from "@antithesishq/bombadil/browser/defaults/properties";

const uiHealth = extract((state) => {
  const docEl = state.document.documentElement;
  const app = state.document.getElementById("app");
  const landing = state.document.getElementById("landing");
  const landingGone = landing === null || landing.classList.contains("gone") || landing.classList.contains("landing-finale");
  const ready = docEl.getAttribute("data-pol-ready") === "1" || (landingGone && (app?.childElementCount ?? 0) > 0);
  const bootFailed = docEl.getAttribute("data-pol-boot") === "failed";
  const fatalOverlay = state.document.querySelector("[data-fatal-error], vite-error-overlay") !== null;
  const bodyText = state.document.body?.textContent ?? "";
  return {
    pathname: state.window.location.pathname,
    ready,
    bootFailed,
    hasApp: app !== null,
    fatalOverlay,
    leaksAgeSecret: bodyText.includes("AGE-SECRET-KEY-1"),
    showsOldWipeCopy: bodyText.includes("其他设备上的登录会退出"),
  };
});

const openDesk = registerCustomAction("openDesk", async (_document, window) => {
  window.history.pushState(null, "", "/");
  window.dispatchEvent(new PopStateEvent("popstate"));
});

const openRecover = registerCustomAction("openRecover", async (_document, window) => {
  window.history.pushState(null, "", "/recover");
  window.dispatchEvent(new PopStateEvent("popstate"));
});

const openVault = registerCustomAction("openVault", async (_document, window) => {
  window.history.pushState(null, "", "/settings/vault");
  window.dispatchEvent(new PopStateEvent("popstate"));
});

const validHandleTyping = actions(() =>
  uiHealth.current.pathname === "/new" ? [{ TypeText: { text: { Regexp: "fuzz[a-z0-9]{4,8}" } } }] : [],
);

const leaveAuthLoop = actions(() =>
  uiHealth.current.pathname === "/receive" || uiHealth.current.pathname === "/upgrade/key" ? [openDesk()] : [],
);

export const waitWhileBooting = actions(() => ["Wait"]).when(() => !uiHealth.current.ready && !uiHealth.current.bootFailed);

export const exploreMountedPol = weighted([
  [100, clicks],
  [80, inputs],
  [40, validHandleTyping],
  [50, scroll],
  [15, leaveAuthLoop],
  [10, actions(() => [openRecover(), openVault()])],
  [8, back],
  [2, forward],
  [1, actions(() => ["Wait"])],
]).when(() => uiHealth.current.ready);

export const polBootsReady = eventually(() => uiHealth.current.ready).within(20, "seconds");

export const rootStaysMountedAndHealthy = always(
  () =>
    uiHealth.current.hasApp &&
    !uiHealth.current.bootFailed &&
    !uiHealth.current.fatalOverlay &&
    !uiHealth.current.leaksAgeSecret &&
    !uiHealth.current.showsOldWipeCopy,
);
