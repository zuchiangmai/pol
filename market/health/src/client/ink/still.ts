import { useEffect, useState } from "react";

const query = (text: string): MediaQueryList | undefined => (typeof matchMedia === "function" ? matchMedia(text) : undefined);

function watch(text: string, changed: () => void): () => void {
  const q = query(text);
  q?.addEventListener("change", changed);
  return () => q?.removeEventListener("change", changed);
}

const CALM = "(prefers-reduced-motion: reduce)";
const calmNow = (): boolean => query(CALM)?.matches ?? false;

export function useCalm(): boolean {
  const [calm, setCalm] = useState(calmNow);
  useEffect(() => {
    const changed = () => setCalm(calmNow());
    changed();
    return watch(CALM, changed);
  }, []);
  return calm;
}

const DARK = "(prefers-color-scheme: dark)";
const themeNow = (): string => `${document.documentElement.dataset.theme ?? ""} ${query(DARK)?.matches ?? false}`;

export function useTheme(): string {
  const [theme, setTheme] = useState(themeNow);
  useEffect(() => {
    const changed = () => setTheme(themeNow());
    changed();
    const stop = watch(DARK, changed);
    const seen = new MutationObserver(changed);
    seen.observe(document.documentElement, { attributeFilter: ["data-theme"] });
    return () => {
      stop();
      seen.disconnect();
    };
  }, []);
  return theme;
}
