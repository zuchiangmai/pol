/* 开着的页面换新版（#45）。浏览器只在导航时查 sw.js；手机上加到主屏的城邦从后台切回来只是恢复，不导航，
   新版就一直查不到；新版接手了（controllerchange），开着的页面也照旧跑旧代码。2026-10 有手机停在十月中以前的一版：
   那一版不认建城的人一签就让人卸任，卸任的人还看到协调者的大使馆，服务器不收他签的东西，旧的大使馆又把不收说成「未连接中继」。
   所以：切回前台时请浏览器查一次新版（一分钟最多一次；开着的时候每半小时一次）；新版接手以后，在不打断人的时候重新载入——
   在后台的时候，或者刚切回前台十五秒内、人还没动手（没点、没按键）；十秒内最多载入一次。切回来已经点进了哪里，再载入就是从人手底下
   把页面抽走：等他下一次切走，或者下一次切回来。这些时候也等下一次：纸开着、看得见的输入框里有写到一半的字（搜索框除外）、
   在放录音视频、开着看得见的框（工坊应用、嵌进来的视频：框里的事外面看不见），应用说了正在做的事（hold，比如录音：
   载入会掐掉录音机，最后一段就丢了）。
   第一次装上 service worker 时页面本来就是这一版，不算新版。 */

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

  const check = (): void => {
    if (now() - checked < CHECK_GAP) return;
    checked = now();
    Promise.resolve(sw.getRegistration?.())
      .then((reg) => reg?.update())
      .catch(() => {});
  };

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
    reloaded = now();
    reload();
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
      stale = true;
      if (doc.visibilityState === "hidden" || (now() - shown < FRESH && !touched)) maybe();
      return;
    }
    const seq = ++changeSeq;
    void isCurrent()
      .catch(() => false)
      .then((current) => {
        if (seq !== changeSeq || current) return;
        stale = true;
        if (doc.visibilityState === "hidden" || (now() - shown < FRESH && !touched)) maybe();
      });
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
