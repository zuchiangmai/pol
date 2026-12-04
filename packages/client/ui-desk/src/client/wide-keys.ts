import type { Cell } from "@pol/app-kit/source";
import type { Turn } from "./page.tsx";

/**
 * Counts each press of the left or right key as a turn of a computer's home while `here` (the home is shown), but
 * not with a modifier held, not while typing in a field or a dialog is open, and not when something else took the key.
 * Loaded with the computer's home, so a phone never fetches it; returns the way to stop listening.
 */
export function listTurns(here: () => boolean, turns: Cell<Turn>): () => void {
  if (typeof document === "undefined") return () => {};
  const on = (e: KeyboardEvent): void => {
    if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || !here()) return;
    const target = e.target instanceof HTMLElement ? e.target : undefined;
    if (target?.isContentEditable || target?.closest("input, textarea, select, [role=dialog]")) return;
    const by = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (by === 0) return;
    e.preventDefault();
    turns.set({ n: turns.getSnapshot().n + 1, by });
  };
  document.addEventListener("keydown", on);
  return () => document.removeEventListener("keydown", on);
}
