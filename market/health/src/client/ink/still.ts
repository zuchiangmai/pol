import { useSyncExternalStore } from "react";

const query = (text: string): MediaQueryList | undefined => (typeof matchMedia === "function" ? matchMedia(text) : undefined);

function watch(text: string) {
  return (changed: () => void) => {
    const q = query(text);
    q?.addEventListener("change", changed);
    return () => q?.removeEventListener("change", changed);
  };
}

const CALM = "(prefers-reduced-motion: reduce)";
const watchCalm = watch(CALM);
export const useCalm = (): boolean => useSyncExternalStore(watchCalm, () => query(CALM)?.matches ?? false);

const DARK = "(prefers-color-scheme: dark)";
const watchDark = watch(DARK);
function watchTheme(changed: () => void) {
  const stop = watchDark(changed);
  const seen = new MutationObserver(changed);
  seen.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  return () => {
    stop();
    seen.disconnect();
  };
}
export const useTheme = (): string =>
  useSyncExternalStore(watchTheme, () => `${document.documentElement.dataset.theme ?? ""} ${query(DARK)?.matches ?? false}`);
