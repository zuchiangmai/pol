import { fmt } from "@pol/locale/words";
import { type ReactNode, useCallback, useLayoutEffect, useRef, useState } from "react";
import type { Album } from "../recommend.ts";
import { dateOf, Thumbnail, type WorkFilter } from "./controls.tsx";
import { NEXT_ICON, PREV_ICON } from "./icons.tsx";
import type { PlazaProps } from "./page.tsx";
import "./albums.css";

interface Props {
  albums: readonly Album[];
  page: Pick<PlazaProps, "useFile" | "t">;
  choose: (id: WorkFilter["event"]) => void;
  children: ReactNode;
}

export function Albums({ albums, page: { t, useFile }, choose, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ prev: false, next: false });
  const sync = useCallback(() => {
    const list = ref.current;
    if (!list || !albums.length) return;
    const left = Math.abs(list.scrollLeft);
    const prev = left > 1;
    const next = left + list.clientWidth < list.scrollWidth - 1;
    setEdges((old) => (old.prev === prev && old.next === next ? old : { prev, next }));
  }, [albums.length]);
  useLayoutEffect(() => {
    const list = ref.current;
    if (!list) return;
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(sync) : undefined;
    observer?.observe(list);
    sync();
    return () => observer?.disconnect();
  }, [sync]);
  const turn = (dir: number) => {
    const list = ref.current;
    if (!list) return;
    const sign = getComputedStyle(list).direction === "rtl" ? -dir : dir;
    list.scrollBy({ left: sign * list.clientWidth });
  };
  return (
    <section className="pz-albums" aria-label={t("Recommended Events")}>
      <div className="pz-album-header">
        <h2 className="pz-section">{t("Recommended Events")}</h2>
        {(edges.prev || edges.next) && (
          <div className="pz-album-nav">
            <button type="button" className="pz-tool" aria-label={t("Previous")} disabled={!edges.prev} onClick={() => turn(-1)}>
              {PREV_ICON}
            </button>
            <button type="button" className="pz-tool" aria-label={t("Next")} disabled={!edges.next} onClick={() => turn(1)}>
              {NEXT_ICON}
            </button>
          </div>
        )}
        {children}
      </div>
      <div ref={ref} onScroll={sync} className="pz-album-strip">
        {albums.map(({ event, count, cover }, index) => {
          const date = dateOf(event);
          const name = event.title || t("Untitled event");
          return (
            <button className="pz-album" type="button" key={event.id} title={name} onClick={() => choose(event.id)}>
              <Thumbnail photo={cover} useFile={useFile} eager={index === 0} rootMargin="0px" />
              <b dir="auto">{name}</b>
              <small>
                <time dateTime={date}>{fmt.dateTime(new Date(date), { month: "short", day: "numeric", timeZone: "UTC" })}</time> ·{" "}
                {t("{n, plural, one {# work} other {# works}}", { n: count })}
              </small>
            </button>
          );
        })}
      </div>
    </section>
  );
}
