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

const ONBOARDING_PATH = /^\/(?:new|receive|recover|give|link|upgrade)(?:\/|$)/;

/** Whether the document currently has an active sheet, onboarding flow, media playback, iframe, or non-empty input. */
export function isPageBusy(doc: Document): boolean {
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

  const maybe = (): void => {
    if (!stale || isPageBusy(doc) || now() - reloaded < RELOAD_GAP) return;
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
  check();
}

export type SoftwareAction = "control" | "ready" | "failed" | "open" | "install" | "uninstall";

export interface ReleaseBridgeOptions {
  readonly sw: Pick<ServiceWorkerContainer, "controller" | "addEventListener"> | undefined;
  readonly workerPath: string;
  readonly doc: Document;
  readonly software: (action: SoftwareAction, ids?: string[]) => Promise<void>;
}

export interface ReleaseBridge {
  readonly save: (action: "open" | "install" | "uninstall", ids: string[]) => Promise<void>;
  readonly observeReady: () => void;
}

export function createReleaseBridge({ sw, workerPath, doc, software }: ReleaseBridgeOptions): ReleaseBridge {
  const openedIds = new Set<string>();
  let observing = false;

  const isReady = (): boolean => doc.documentElement.dataset.polReady === "1";

  sw?.addEventListener("controllerchange", () => {
    if (openedIds.size > 0) {
      void software("open", [...openedIds]).catch(() => undefined);
    }
    if (isReady()) {
      void software("ready").catch(() => undefined);
    }
  });

  const save = async (action: "open" | "install" | "uninstall", ids: string[]): Promise<void> => {
    if (action === "open") {
      for (const id of ids) openedIds.add(id);
    } else if (action === "uninstall") {
      for (const id of ids) openedIds.delete(id);
    }
    const pending = software(action, ids);
    if (action === "open" && sw?.controller && !sw.controller.scriptURL.endsWith(workerPath)) {
      void pending.catch(() => undefined);
      return;
    }
    try {
      await pending;
    } catch (err) {
      if (action === "open" && err instanceof Error && err.message === "Missing release") return;
      throw err;
    }
  };

  const observeReady = (): void => {
    if (!sw || observing) return;
    observing = true;
    const confirm = (): void => {
      if (!isReady()) return;
      ready.disconnect();
      void software("ready").catch(() => undefined);
    };
    const ready = new MutationObserver(confirm);
    ready.observe(doc.documentElement, { attributes: true, attributeFilter: ["data-pol-ready"] });
    confirm();
  };

  return { save, observeReady };
}

type BootStage = "city-shell" | "city-kernel" | "boot-shell";

export class BootModuleError extends Error {
  readonly stage: BootStage;
  constructor(stage: BootStage, cause?: unknown) {
    super("Missing boot module", { cause });
    this.name = "BootModuleError";
    this.stage = stage;
  }
}

export async function requireBootModule<T extends object>(
  load: Promise<T | null | undefined>,
  stage: BootStage,
  ...keys: (keyof T)[]
): Promise<T> {
  const value = await load.catch((cause: unknown) => {
    throw new BootModuleError(stage, cause);
  });
  if (value == null || keys.some((key) => value[key] == null)) throw new BootModuleError(stage);
  return value;
}

const STALE_CHUNK_KEY = "pol.stale-chunk";
const DYNAMIC_IMPORT_ERR = /dynamically imported module|Importing a module script failed|Unable to preload CSS/i;

export function isDynamicImportError(err: unknown): boolean {
  if (err instanceof BootModuleError) err = err.cause;
  const text = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return DYNAMIC_IMPORT_ERR.test(text);
}

export interface StaleChunkRecoveryOptions {
  readonly buildId: string;
  readonly isCurrent: () => Promise<boolean>;
  readonly reload: () => void;
  readonly refreshShell?: (() => Promise<void>) | undefined;
  readonly session?: Pick<Storage, "getItem" | "setItem"> | undefined;
  readonly win?: Pick<EventTarget, "addEventListener"> | undefined;
  readonly beforeReload?: (() => void) | undefined;
}

export interface StaleChunkRecovery {
  readonly recover: (err: unknown) => Promise<boolean>;
  readonly guard: <T>(load: () => Promise<T>) => Promise<T>;
  readonly wrap: <T extends Record<string, () => Promise<unknown>>>(modules: T) => T;
}

export function createStaleChunkRecovery(options: StaleChunkRecoveryOptions): StaleChunkRecovery {
  let reloading: Promise<boolean> | null = null;

  const claimSlot = (): boolean => {
    if (!options.buildId || !options.session) return false;
    try {
      if (options.session.getItem(STALE_CHUNK_KEY) === options.buildId) return false;
      options.session.setItem(STALE_CHUNK_KEY, options.buildId);
      return true;
    } catch {
      return false;
    }
  };

  const recover = (err: unknown): Promise<boolean> => {
    if (!options.buildId || !isDynamicImportError(err)) return Promise.resolve(false);
    if (reloading) return reloading;
    const attempt = (async (): Promise<boolean> => {
      const current = await options.isCurrent().catch(() => true);
      if (current || !claimSlot()) return false;
      if (options.refreshShell) {
        await options.refreshShell().catch(() => undefined);
      }
      options.beforeReload?.();
      options.reload();
      return true;
    })();
    reloading = attempt.then((didReload) => {
      if (!didReload) reloading = null;
      return didReload;
    });
    return reloading;
  };

  const guard = <T>(load: () => Promise<T>): Promise<T> =>
    load().catch(async (err: unknown) => {
      if (await recover(err)) {
        return new Promise<never>(() => {});
      }
      throw err;
    });

  const wrap = <T extends Record<string, () => Promise<unknown>>>(modules: T): T => {
    const out: Record<string, () => Promise<unknown>> = {};
    for (const [name, load] of Object.entries(modules)) {
      out[name] = () => guard(load);
    }
    return out as T;
  };

  options.win?.addEventListener("vite:preloadError", (event: Event) => {
    const payload: unknown = "payload" in event ? event.payload : new Error("Unable to preload CSS");
    void recover(payload).then((didReload) => {
      if (didReload) event.preventDefault();
    });
  });

  return { recover, guard, wrap };
}

const AT_SITE_PATH = /^\/@[a-z0-9]/i;
const PLAIN_ANCHOR = /^[a-z]+(?:[-_][a-z0-9]+)*$/;
const HEX_SECRET = /^[0-9a-f]{32}(?:[0-9a-f]{32})?$/i;
const BREAKOUT_KEY = "pol.at-breakout";
const ACTIVATE_WAIT_MS = 3000;

interface BreakoutPlace {
  readonly pathname: string;
  readonly hash: string;
  reload(): void;
}

interface BreakoutWorkers {
  getRegistrations(): Promise<readonly ServiceWorkerRegistration[]>;
}

/** Whether an address's `#` part is a visa secret rather than a plain anchor. */
export const carriesInvite = (hash: string): boolean => {
  if (hash.length <= 1) return false;
  let token: string;
  try {
    token = decodeURIComponent(hash.slice(1));
  } catch {
    return true;
  }
  return HEX_SECRET.test(token) || !PLAIN_ANCHOR.test(token);
};

const settled = (worker: ServiceWorker | null | undefined): Promise<void> =>
  new Promise((resolve) => {
    if (!worker || worker.state === "activated" || worker.state === "redundant") return resolve();
    const timer = setTimeout(resolve, ACTIVATE_WAIT_MS);
    worker.addEventListener("statechange", () => {
      if (worker.state === "activated" || worker.state === "redundant") {
        clearTimeout(timer);
        resolve();
      }
    });
  });

/**
 * Updates service workers once per `/@<handle>` path and reloads so stale shells yield to static sites.
 * Paths carrying a visa secret in the hash stay with the app shell to finish claiming.
 */
export function breakOutOfStaleShell(place: BreakoutPlace, workers: BreakoutWorkers | undefined, session: Storage | undefined): boolean {
  if (!workers || !AT_SITE_PATH.test(place.pathname) || carriesInvite(place.hash)) return false;
  try {
    if (session?.getItem(BREAKOUT_KEY) === place.pathname) return false;
    session?.setItem(BREAKOUT_KEY, place.pathname);
  } catch {
    return false;
  }
  void workers
    .getRegistrations()
    .then((regs) =>
      Promise.all(
        regs.map(async (reg) => {
          await reg.update().catch(() => undefined);
          await settled(reg.installing ?? reg.waiting);
        }),
      ),
    )
    .catch(() => undefined)
    .finally(() => place.reload());
  return true;
}
