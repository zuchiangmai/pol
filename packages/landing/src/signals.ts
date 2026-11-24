// Boot progress and readiness signals exchanged on <html> between apps/web and @pol/landing.

export type BootProgress = number | "failed";

/** Records current boot progress (0..1) or "failed" on the document root. */
export function setBootProgress(value: BootProgress, root: HTMLElement | undefined = globalThis.document?.documentElement): void {
  if (!root) return;
  root.dataset.polBoot = String(value);
}

/** Reads numeric boot progress from <html>; returns NaN when unset or "failed". */
export function readBootProgress(root: HTMLElement | undefined = globalThis.document?.documentElement): number {
  return Number(root?.dataset.polBoot);
}

/** Whether pol reported that boot failed. */
export function isBootFailed(root: HTMLElement | undefined = globalThis.document?.documentElement): boolean {
  return root?.dataset.polBoot === "failed";
}

/** Whether the first page under the landing overlay has been drawn. */
export function isPageReady(root: HTMLElement | undefined = globalThis.document?.documentElement): boolean {
  return root?.dataset.polReady === "1";
}

/** Emits a pol performance mark when the Performance API is available. */
export function markPerf(name: "landing" | "landed"): void {
  try {
    globalThis.performance?.mark(`pol:${name}`);
  } catch {
    // Ignore browsers without performance.mark support.
  }
}
