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
