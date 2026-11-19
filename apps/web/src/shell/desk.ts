// The desktop's tile marks on the page (tiles.ts decides them).

import "./tiles.css";
import type { TileMarks } from "./tiles.ts";

/** Puts a tile's state, its line, its count or dot, and its spoken name on the tile's button. */
export function markTile(button: HTMLElement, marks: TileMarks): void {
  button.setAttribute("aria-label", marks.label);
  if (marks.state !== undefined) button.dataset.state = marks.state;
  if (marks.note !== "") button.append(Object.assign(document.createElement("small"), { textContent: marks.note }));
  const badge = (cls: string, text: string): HTMLElement => {
    const b = Object.assign(document.createElement("b"), { className: cls, textContent: text });
    b.setAttribute("aria-hidden", "true");
    return b;
  };
  if (marks.count !== undefined) button.append(badge("tile-count", marks.count));
  else if (marks.dot) button.append(badge("tile-dot", ""));
}
