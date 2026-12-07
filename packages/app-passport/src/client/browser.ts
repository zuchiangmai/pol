import { domain } from "@pol/locale/words";
import { bindCommands } from "@pol/ui/helpers";
import type {} from "@pol/ui-identity";
import type { Context } from "cordis";
import type { PassportModel } from "../model.ts";
import type { PassportBrowser, PassportFace } from "./booklet.tsx";
import type { IslandController, IslandSceneOptions } from "./invitation-scene.ts";

export interface ScreenRect {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export const browser: PassportBrowser = {
  measure(box, fit) {
    const run = (): void => fit(box.clientWidth, window.innerHeight);
    run();
    window.addEventListener("resize", run);
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(run);
    observer?.observe(box);
    return () => {
      window.removeEventListener("resize", run);
      observer?.disconnect();
    };
  },
  arrows(turn) {
    const key = (e: KeyboardEvent): void => {
      if ((e.key !== "ArrowRight" && e.key !== "ArrowLeft") || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const from = e.target instanceof Element ? e.target : null;
      if (from?.closest("input, textarea, select, [contenteditable]")) return;
      turn(e.key, from);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  },
  sideways(row) {
    const wheel = (e: WheelEvent): void => {
      if (row.scrollWidth <= row.clientWidth || Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      row.scrollLeft += e.deltaY;
      e.preventDefault();
    };
    row.addEventListener("wheel", wheel, { passive: false });
    return () => row.removeEventListener("wheel", wheel);
  },
  calm: () => typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion:reduce)").matches,
  embedded: () =>
    /MicroMessenger|Weibo|\bQQ\/|DingTalk|LarkLocale|Feishu|BytedanceWebview|FBAN|FBAV|Instagram|\bLine\//i.test(
      globalThis.navigator?.userAgent ?? "",
    ),
  lens(box, onCode) {
    let stop: (() => void) | undefined;
    let gone = false;
    void import("@pol/qr").then(
      (ui) => {
        if (!gone) stop = ui.lens(box, onCode);
      },
      () => undefined,
    );
    return () => {
      gone = true;
      stop?.();
    };
  },
  mountIsland(canvas: HTMLCanvasElement, options: IslandSceneOptions): IslandController {
    let inner: IslandController | undefined;
    let dead = false;
    let pendingDone: (() => void) | undefined;
    void import("./invitation-scene.ts").then(
      (mod) => {
        if (dead) return;
        inner = mod.startIslandScene(canvas, options);
        if (pendingDone) {
          const fn = pendingDone;
          pendingDone = undefined;
          inner.flyToCourtyard(fn);
        }
      },
      () => {
        if (pendingDone) {
          const fn = pendingDone;
          pendingDone = undefined;
          fn();
        }
      },
    );
    return {
      flyToCourtyard(onDone) {
        if (dead) {
          onDone();
          return;
        }
        if (inner) inner.flyToCourtyard(onDone);
        else pendingDone = onDone;
      },
      destroy() {
        dead = true;
        pendingDone = undefined;
        inner?.destroy();
      },
    };
  },
  async copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {}
    if (typeof document === "undefined") return false;
    const ta = Object.assign(document.createElement("textarea"), { value: text, readOnly: true });
    ta.setAttribute("aria-hidden", "true");
    ta.style.cssText = "position:fixed;inset:0 auto auto 0;width:1px;height:1px;opacity:0;font-size:16px";
    document.body.append(ta);
    let ok = false;
    try {
      ta.select();
      ta.setSelectionRange(0, text.length);
      ok = document.execCommand("copy");
    } catch {
      ok = false;
    }
    ta.remove();
    return ok;
  },
  downloadBlob(blob: Blob, fileName: string): void {
    if (typeof document === "undefined") return;
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 2_000);
  },
  originHost(): string {
    const here = typeof location === "undefined" ? "" : location.origin;
    try {
      const saved = JSON.parse(globalThis.localStorage?.getItem("sibian:site") || "null") as { at?: unknown; canonical?: unknown } | null;
      if (saved && saved.at === here && typeof saved.canonical === "string" && /^https?:\/\/[^/?#\s]+$/.test(saved.canonical)) {
        return new URL(saved.canonical).host;
      }
    } catch {}
    return typeof location === "undefined" ? "zuzalu" : location.host || "zuzalu";
  },
  measureRect(el: HTMLElement): ScreenRect {
    const r = el.getBoundingClientRect();
    return { left: r.left, top: r.top, width: r.width, height: r.height };
  },
  animateFromRect(target: HTMLElement, from: ScreenRect): void {
    if (typeof target.animate !== "function") return;
    const to = target.getBoundingClientRect();
    if (to.width < 8 || to.height < 8) return;
    const dx = from.left + from.width / 2 - (to.left + to.width / 2);
    const dy = from.top + from.height / 2 - (to.top + to.height / 2);
    const scale = Math.max(0.18, Math.min(0.65, from.width / Math.max(1, to.width)));
    target.animate(
      [
        { transform: `translate3d(${dx}px, ${dy}px, 0) scale(${scale})`, opacity: 0.55 },
        { transform: "translate3d(0, 0, 0) scale(1)", opacity: 1 },
      ],
      { duration: 380, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "backwards" },
    );
  },
};

export function passportFace(ctx: Context, model: PassportModel): () => PassportFace {
  const cmds = bindCommands(model.commands, "pol-passport");
  const words = {
    passport: domain("passport"),
    os: domain("os"),
    kernel: domain("kernel"),
  };
  const uiId = () => ctx.get("uiIdentity");
  const needId = (msg: string) => {
    const id = uiId();
    if (!id) throw new Error(msg);
    return id;
  };
  return () => ({
    ...browser,
    hooks: model.sources,
    words,
    code: async (city) => {
      const res = await cmds.code(city ? { city } : {});
      if (!res.ok) throw new Error(res.error.messageKey);
      return res.data.code;
    },
    claim: (city, keep) => cmds.claimInvite({ city, ...(keep !== undefined ? { keepHandle: keep } : {}) }).then(() => undefined),
    settle: (city, keep) => cmds.acceptReserved({ city, keepHandle: keep }).then(() => undefined),
    ask: (city, invitation, note) =>
      cmds.ask({ city, ...(invitation ? { invitation } : {}), ...(note !== undefined ? { note } : {}) }).then(() => undefined),
    take: async (text) => {
      const res = await cmds.take({ text });
      if (!res.ok) return { kind: "no", why: res.error.messageKey };
      const d = res.data;
      if (d.kind === "city") return { kind: "city", city: d.city ?? "" };
      if (d.kind === "login") return { kind: "login", code: d.code ?? "" };
      return d.met ? { kind: "met", met: d.met } : { kind: "no", why: words.os("This code isn’t valid.") };
    },
    turned: model.turned,
    giveCode: (code) => uiId()?.giveCode(code) ?? false,
    prepareDraft: (handle) => uiId()?.create.prepareDraft(handle) ?? Promise.resolve(undefined),
    makePreparedCard: (draft, handle) => uiId()?.makePreparedCard(draft, handle) ?? Promise.resolve(undefined),
    claimWithNewPassport: (handle, key, nick) => needId(words.passport("Passport")).claimWithNewPassport(handle, key, nick),
    signInWithKey: (account, key) => needId(words.kernel("Sign In")).signInWithKey(account, key),
    signInWithSheet: (file) => needId(words.kernel("Sign In")).signInWithSheet(file),
    enterCity: (address) => {
      const id = uiId();
      if (id) id.enter(address ?? "/");
      else ctx.layout.go(address ?? "/", { replace: true });
    },
    bootedDid: () => uiId()?.bootedDid(),
    readCityError: (city) => model.sources.booklet.getSnapshot().pages.find((p) => p.city === city)?.error ?? "",
  });
}
