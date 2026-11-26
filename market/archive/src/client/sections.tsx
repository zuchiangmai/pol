/* What an event's or a topic's page draws besides its wall (wall.tsx): a set's 「活动和专题」 (the events and topics placed
   into a topic only coordinators add to), after the wall, as rows of the home page; and a document's kind, which the
   wall, the block page, the person page and an event's materials write. */
import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";
import { ShelfRow } from "./home.tsx";
import { rowOf, subsOf } from "./lib/shelf.ts";

/** A document's kind as its file says: PDF or PPTX. */
export const docLabel = (b: Block): string => (b.files?.[0]?.type === "application/pdf" ? "PDF" : b.files?.[0] ? "PPTX" : "");

/** A set's 「活动和专题」, with its count; nothing for any other channel, or a set with none. */
export function SetPart({
  w,
  c,
  useFile,
  t,
}: {
  readonly w: Archive;
  readonly c: Chan;
  readonly useFile: ArchiveProps["useFile"];
  readonly t: T;
}): ReactNode {
  const subs = c.kind === "set" ? subsOf(w, c) : [];
  if (!subs.length) return null;
  return (
    <section id="ar-s-sub" className="ar-sec k-sub">
      <h3>
        {t("活动和专题")}
        <span className="n">{fmt.number(subs.length)}</span>
      </h3>
      <div className="ar-subs">
        {subs.map((x) => (
          <ShelfRow key={x.id} row={rowOf(w, x)} tapes={w.tapes} useFile={useFile} t={t} />
        ))}
      </div>
    </section>
  );
}
