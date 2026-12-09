export interface UiHealthElement<E> {
  readonly parentElement: E | null;
  hasAttribute(name: string): boolean;
}

export interface UiHealthImage<E> extends UiHealthElement<E> {
  readonly complete: boolean;
  readonly naturalWidth: number;
  getAttribute(name: string): string | null;
}

export interface UiHealthDocument<E extends UiHealthElement<E>, I extends UiHealthImage<E>> {
  readonly documentElement: {
    readonly scrollWidth: number;
    getAttribute(name: string): string | null;
  };
  readonly body: { readonly textContent: string | null } | null;
  getElementById(id: string): {
    readonly childElementCount: number;
    readonly classList: { contains(token: string): boolean };
  } | null;
  querySelector(selector: string): unknown;
  querySelectorAll(selector: "img"): Iterable<I> | ArrayLike<I>;
}

export interface UiHealthWindow<E> {
  readonly innerWidth: number;
  readonly location: { readonly pathname: string };
  getComputedStyle(element: E): { readonly display: string };
}

export interface UiHealthState<E extends UiHealthElement<E>, I extends UiHealthImage<E>> {
  readonly document: UiHealthDocument<E, I>;
  readonly window: UiHealthWindow<E>;
}

export type UiHealthSnapshot = {
  readonly pathname: string;
  readonly ready: boolean;
  readonly bootFailed: boolean;
  readonly hasApp: boolean;
  readonly fatalOverlay: boolean;
  readonly horizontalOverflow: boolean;
  readonly brokenImageCount: number;
  readonly leaksObjectString: boolean;
  readonly leaksAgeSecret: boolean;
  readonly showsOldWipeCopy: boolean;
};

export interface FuzzRouteSpec {
  readonly name: string;
  readonly path: string;
}

export const CITY_AND_WORKSHOP_ROUTES: readonly FuzzRouteSpec[] = [
  { name: "openDesk", path: "/" },
  { name: "openBulletin", path: "/bulletin" },
  { name: "openEvents", path: "/events" },
  { name: "openPlaza", path: "/plaza" },
  { name: "openSpaces", path: "/spaces" },
  { name: "openWho", path: "/who" },
];

export const SHELL_ROUTES: readonly FuzzRouteSpec[] = [
  { name: "openRecover", path: "/recover" },
  { name: "openVault", path: "/settings/vault" },
];

export function isDisplayNone<E extends UiHealthElement<E>>(window: Pick<UiHealthWindow<E>, "getComputedStyle">, element: E): boolean {
  let current: E | null = element;
  while (current !== null) {
    if (current.hasAttribute("hidden")) return true;
    if (window.getComputedStyle(current).display === "none") return true;
    current = current.parentElement;
  }
  return false;
}

export function countBrokenRenderedImages<E extends UiHealthElement<E>, I extends UiHealthImage<E> & E>(
  document: Pick<UiHealthDocument<E, I>, "querySelectorAll">,
  window: Pick<UiHealthWindow<E>, "getComputedStyle">,
): number {
  let broken = 0;
  const images = Array.from(document.querySelectorAll("img"));
  for (const img of images) {
    const src = img.getAttribute("src")?.trim() ?? "";
    if (src.length === 0) continue;
    if (!img.complete || img.naturalWidth > 0) continue;
    if (isDisplayNone(window, img)) continue;
    broken += 1;
  }
  return broken;
}

export function readUiHealth<E extends UiHealthElement<E>, I extends UiHealthImage<E> & E>(state: UiHealthState<E, I>): UiHealthSnapshot {
  const docEl = state.document.documentElement;
  const app = state.document.getElementById("app");
  const landing = state.document.getElementById("landing");
  const landingGone = landing === null || landing.classList.contains("gone") || landing.classList.contains("landing-finale");
  const ready = docEl.getAttribute("data-pol-ready") === "1" || (landingGone && (app?.childElementCount ?? 0) > 0);
  const bootFailed = docEl.getAttribute("data-pol-boot") === "failed";
  const fatalOverlay = state.document.querySelector("[data-fatal-error], vite-error-overlay") !== null;
  const bodyText = state.document.body?.textContent ?? "";
  const horizontalOverflow = state.window.innerWidth > 0 && docEl.scrollWidth > state.window.innerWidth + 2;
  const brokenImageCount = countBrokenRenderedImages(state.document, state.window);
  return {
    pathname: state.window.location.pathname,
    ready,
    bootFailed,
    hasApp: app !== null,
    fatalOverlay,
    horizontalOverflow,
    brokenImageCount,
    leaksObjectString: bodyText.includes("[object Object]"),
    leaksAgeSecret: bodyText.includes("AGE-SECRET-KEY-1"),
    showsOldWipeCopy: bodyText.includes("其他设备上的登录会退出"),
  };
}

export function isRootHealthy(snapshot: UiHealthSnapshot): boolean {
  return snapshot.hasApp && !snapshot.bootFailed && !snapshot.fatalOverlay && !snapshot.leaksAgeSecret && !snapshot.showsOldWipeCopy;
}

export function navigateWindowRoute(
  window: {
    readonly history: { pushState(data: unknown, unused: string, url?: string | URL | null): void };
    dispatchEvent(event: Event): boolean;
  },
  path: string,
): void {
  window.history.pushState(null, "", path);
  const event = typeof PopStateEvent === "function" ? new PopStateEvent("popstate") : new Event("popstate");
  window.dispatchEvent(event);
}
