/* A block opened inside an event or a topic on a wide screen (decided 2026-11-26, after Are.na): a layer over that
   page, whose wall stays drawn underneath, dimmed and still. The layer is a modal dialog named by the block; focus goes
   into it as it opens (page.tsx gives it back to the cell it was opened from when it closes). Its top line: the page's
   name, a link back to it; where the block stands on the wall (n / N) with 上一件 and 下一件; 关闭. Under it the block
   page's two columns (block.tsx): the content filling the height on the left, a column 372px wide on the right. Esc and
   the arrows are heard by page.tsx and block.tsx. */

import { Chevron } from "@pol/ui-kit/chevron";
import { X } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";
import type { Archive, Chan } from "../model.ts";
import { Pager, seqOf, visOf } from "./block.tsx";
import type { ArchiveProps, T } from "./face.ts";
import { blockHref, nameOf } from "./home.tsx";

export function BlockLayer({
  w,
  chan,
  id,
  close,
  go,
  onClick,
  t,
  children,
}: {
  readonly w: Archive;
  /** The page it is opened over. */
  readonly chan: Chan;
  readonly id: string;
  readonly close: () => void;
  readonly go: ArchiveProps["go"];
  /** A click on a link inside it, heard on its way up (page.tsx). */
  readonly onClick: (e: MouseEvent<HTMLDivElement>) => void;
  readonly t: T;
  /** The block page. */
  readonly children: ReactNode;
}): ReactNode {
  const box = useRef<HTMLDivElement | null>(null);
  const seq = seqOf(w, chan);
  const at = seq.indexOf(id);
  const step = (d: number): void => {
    const n = seq[at + d];
    if (at >= 0 && n) go(blockHref(n, chan.id));
  };
  /* Focus goes into the layer as it opens; a step draws the next block afresh, and what had focus in the last one is
     gone with it, so the layer takes it again. The top line stays, and a button pressed there keeps it. */
  useEffect(() => {
    void id;
    const el = box.current;
    if (el && !el.contains(document.activeElement)) el.focus();
  }, [id]);
  const b = w.blocks.get(id);
  const label = b?.may.see && b.state !== "drop" ? nameOf(b, chan, t) : t("素材不存在");
  return (
    <div className="ar-scrim">
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a click on a link inside the layer, heard on its way up */}
      <div ref={box} className="ar ar-layer" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onClick={onClick}>
        <nav className="ar-lnav">
          <a href={`/archive/c/${chan.id}`} className={`vis-${visOf(chan)}`}>
            <Chevron />
            <span>{chan.title || t("未命名")}</span>
          </a>
          <Pager at={at} total={seq.length} step={step} t={t} />
          <button type="button" className="ar-x" aria-label={t("关闭")} onClick={close}>
            <X />
          </button>
        </nav>
        {children}
      </div>
    </div>
  );
}
