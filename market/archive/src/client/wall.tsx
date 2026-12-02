import type { ReactNode } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { ArchiveProps, T } from "./face.ts";
import { KindIcon, nameOf, PlayIcon, Wave } from "./home.tsx";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf } from "./lib/routes.ts";
import { clock as lengthOf } from "./lib/tape.ts";
import type { WallCell } from "./lib/wall.ts";
import { ReportWallFace } from "./live-report.tsx";
import { Pic } from "./parts.tsx";
import { docLabel } from "./sections.tsx";

type UseFile = ArchiveProps["useFile"];
const restOf = (b: Block): string => {
  const body = (b.body || "").trim();
  const title = (b.title || "").trim();
  return title && body.startsWith(title) ? body.slice(title.length).trim() : body;
};

/** What a cell shows, by kind. */
export function Face({
  cell,
  c,
  tapes,
  reports,
  useFile,
  t,
}: {
  readonly cell: WallCell;
  readonly c: Chan | undefined;
  readonly tapes: Archive["tapes"];
  readonly reports?: Archive["reports"];
  readonly useFile: UseFile;
  readonly t: T;
}): ReactNode {
  const { b } = cell;
  switch (cell.kind) {
    case "audio":
      return (
        <span className="ar-wc-box au">
          <span className="ar-wc-play">
            <PlayIcon />
          </span>
          <span className="ar-wc-wave">
            <Wave tapes={tapes} b={b} n={cell.wide ? 72 : 18} />
          </span>
          <span className="ar-wc-bd">{lengthOf(b.dur || 0)}</span>
        </span>
      );
    case "minutes": {
      if (b.kind === "report") {
        return <ReportWallFace b={b} c={c} wide={cell.wide} rep={b.report ? reports?.get(b.report) : undefined} t={t} />;
      }
      const rest = restOf(b);
      return (
        <span className="ar-wc-box tx min">
          <span className="ar-wc-kd">{t("纪要")}</span>
          <b>{nameOf(b, c, t)}</b>
          {rest ? <span className="ar-wc-words">{rest}</span> : null}
        </span>
      );
    }
    case "video":
      return (
        <span className="ar-wc-box vd">
          <Pic
            useFile={useFile}
            b={b}
            alt=""
            loading="lazy"
            draggable={false}
            fallback={
              <span className="ar-wc-none">
                <KindIcon k="video" />
                <b>{nameOf(b, c, t)}</b>
              </span>
            }
          />
          <span className="ar-wc-vplay" aria-hidden="true">
            <PlayIcon />
          </span>
          {b.dur ? <span className="ar-wc-bd">{lengthOf(b.dur)}</span> : null}
        </span>
      );
    case "image":
      return (
        <span className="ar-wc-box im">
          <Pic
            useFile={useFile}
            b={b}
            alt=""
            loading="lazy"
            draggable={false}
            fallback={
              <span className="ar-wc-none">
                <KindIcon k="image" />
                <b>{nameOf(b, c, t)}</b>
              </span>
            }
          />
        </span>
      );
    case "link": {
      const lp = linkParts(b);
      return (
        <span className={`ar-wc-box lk${b.pic ? " pic" : ""}`}>
          {b.pic ? (
            <span className="ar-wc-lkpic">
              <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} />
            </span>
          ) : null}
          <span className="ar-wc-lkw">
            <small>
              <KindIcon k="link" />
              {b.site || lp.host}
            </small>
            <b>{lp.main}</b>
          </span>
        </span>
      );
    }
    case "file": {
      const badge = [docLabel(b) || t("文件"), b.pages ? t("{n} 页", { n: b.pages }) : ""].filter(Boolean).join(" · ");
      return (
        <span className={`ar-wc-box dk${b.pic ? " pic" : ""}`}>
          <Pic useFile={useFile} b={b} alt="" loading="lazy" draggable={false} fallback={<b>{nameOf(b, c, t)}</b>} />
          <span className="ar-wc-bd">{badge}</span>
        </span>
      );
    }
    default:
      return <span className="ar-wc-box tx">{b.body || b.title}</span>;
  }
}
