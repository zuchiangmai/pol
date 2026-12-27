import { Chevron } from "@pol/ui-kit/chevron";
import { X } from "lucide-react";
import { type MouseEvent, type ReactNode, useEffect, useRef } from "react";
import type { Archive, Chan } from "../model.ts";
import { Pager, seqOf, visOf } from "./block.tsx";
import { nameOf } from "./home.tsx";
import { blockHrefOf, chanHref } from "./lib/routes.ts";
import type { ArchiveFace, T } from "./store.ts";

export function BlockLayer({
  w,
  chan,
  id,
  close,
  replace,
  onClick,
  t,
  children,
}: {
  readonly w: Archive;
  readonly chan: Chan;
  readonly id: string;
  readonly close: () => void;
  readonly replace: ArchiveFace["replace"];
  readonly onClick: (e: MouseEvent<HTMLDivElement>) => void;
  readonly t: T;
  readonly children: ReactNode;
}): ReactNode {
  const box = useRef<HTMLDivElement | null>(null);
  const seq = seqOf(w, chan);
  const at = seq.indexOf(id);
  const step = (d: number): void => {
    const n = seq[at + d];
    if (at >= 0 && n) replace(blockHrefOf(w, n, chan.id));
  };
  useEffect(() => {
    void id;
    const take = (): void => {
      const el = box.current;
      if (el && !el.contains(document.activeElement)) el.focus();
    };
    take();
    const timer = setTimeout(take, 0);
    return () => clearTimeout(timer);
  }, [id]);
  const b = w.blocks.get(id);
  const label = b?.may.see && b.state !== "drop" ? nameOf(b, chan, t) : !b && (!w.read || w.syncing) ? t("Loading…") : t("Item not found");
  return (
    <div className="ar-scrim">
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: a click on a link inside the layer, heard on its way up */}
      <div ref={box} className="ar ar-layer" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} onClick={onClick}>
        <nav className="ar-lnav">
          <a href={chanHref(w, chan)} className={`vis-${visOf(chan)}`}>
            <Chevron />
            <span>{chan.title || t("No name")}</span>
          </a>
          <Pager at={at} total={seq.length} step={step} t={t} />
          <button type="button" className="ar-x" aria-label={t("Close")} onClick={close}>
            <X />
          </button>
        </nav>
        {children}
      </div>
    </div>
  );
}
