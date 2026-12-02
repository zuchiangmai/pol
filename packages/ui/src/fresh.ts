const CHECK_GAP = 60e3;
const CHECK_EVERY = 30 * 60e3;
const FRESH = 15e3;
const RELOAD_GAP = 10e3;

const holds = new Set<object>();

/** Something under way that a reload would cut short; what it returns ends it. */
export function hold(): () => void {
  const k = {};
  holds.add(k);
  return () => {
    holds.delete(k);
  };
}

const FIELDS =
  'textarea, input:not([type]), input[type="text"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], [contenteditable=""], [contenteditable="true"]';

export interface KeepFreshOptions {
  readonly sw: ServiceWorkerContainer;
  readonly doc: Document;
  readonly reload: () => void;
  readonly now?: () => number;
  readonly timers?: { setInterval: (fn: () => void, ms: number) => unknown };
  /** Checks whether the code running in this window already matches the host's live release. */
  readonly isCurrent?: () => Promise<boolean>;
}

interface FieldElement extends Element {
  readonly readOnly?: boolean;
  readonly disabled?: boolean;
  readonly isContentEditable?: boolean;
  readonly value?: string;
}

/**
 * Asks the browser for a new release when the page comes back to the front, and reloads
 * into a new release at a calm moment: in the background, or just back and not yet touched.
 */
export function keepFresh({ sw, doc, reload, now = Date.now, timers = globalThis, isCurrent }: KeepFreshOptions): void {
  let ctl = sw.controller;
  let stale = false;
  let checked = Number.NEGATIVE_INFINITY;
  let shown = now();
  let reloaded = Number.NEGATIVE_INFINITY;
  let touched = false;
  let changeSeq = 0;

  const ONBOARDING_PATH = /^\/(?:new|receive|recover|give|link|upgrade)(?:\/|$)/;

  const busy = (): boolean => {
    if (holds.size > 0 || doc.querySelector(".ui-sheet, .sheet-wrap, .k-wrap")) return true;
    if (ONBOARDING_PATH.test(doc.location?.pathname ?? "")) return true;
    const seen = (x: FieldElement): boolean =>
      x.checkVisibility ? x.checkVisibility({ visibilityProperty: true }) : x.getClientRects ? x.getClientRects().length > 0 : true;
    if ([...doc.querySelectorAll<HTMLMediaElement>("audio, video")].some((m) => !m.paused && !m.ended)) return true;
    if ([...doc.querySelectorAll("iframe")].some((el) => seen(el as FieldElement))) return true;
    return [...doc.querySelectorAll(FIELDS)].some((el) => {
      const x = el as FieldElement;
      return !x.readOnly && !x.disabled && seen(x) && Boolean(String(x.isContentEditable ? x.textContent : x.value || "").trim());
    });
  };

  const maybe = (): void => {
    if (!stale || busy() || now() - reloaded < RELOAD_GAP) return;
    stale = false;
    reloaded = now();
    reload();
  };

  const markStale = (): void => {
    stale = true;
    if (doc.visibilityState === "hidden" || (now() - shown < FRESH && !touched)) maybe();
  };

  const verifyLive = (fallbackOnError: boolean, notifySw: boolean): void => {
    if (!isCurrent || stale) return;
    const seq = ++changeSeq;
    void isCurrent()
      .catch(() => fallbackOnError)
      .then((current) => {
        if (seq !== changeSeq || current || stale) return;
        if (notifySw) {
          try {
            sw.controller?.postMessage({ type: "pol:refresh" });
          } catch {}
        }
        markStale();
      });
  };

  const check = (): void => {
    if (now() - checked < CHECK_GAP) return;
    checked = now();
    Promise.resolve(sw.getRegistration?.())
      .then((reg) => reg?.update())
      .catch(() => {});
    verifyLive(true, true);
  };

  for (const type of ["pointerdown", "keydown"]) {
    doc.addEventListener(
      type,
      () => {
        touched = true;
      },
      { capture: true, passive: true },
    );
  }
  sw.addEventListener("controllerchange", () => {
    const hadController = Boolean(ctl);
    ctl = sw.controller;
    if (!hadController) return;
    if (!isCurrent) {
      markStale();
      return;
    }
    verifyLive(false, false);
  });
  sw.addEventListener?.("message", (event: Event) => {
    const data: unknown = "data" in event ? event.data : undefined;
    if (typeof data !== "object" || data === null || !("type" in data) || data.type !== "pol:stale") return;
    if (!isCurrent) {
      markStale();
      return;
    }
    verifyLive(false, false);
  });
  doc.addEventListener("visibilitychange", () => {
    if (doc.visibilityState === "hidden") {
      maybe();
      return;
    }
    shown = now();
    touched = false;
    if (stale) {
      maybe();
      return;
    }
    check();
  });
  timers.setInterval(() => {
    if (doc.visibilityState === "visible") check();
  }, CHECK_EVERY);
}
