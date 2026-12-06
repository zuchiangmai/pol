import type { Cell } from "@pol/app-kit/source";
import type { Turn } from "./page.tsx";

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
