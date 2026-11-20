/* 档案馆's block on an event's page (the place "events.materials", left by 活动): the event's channel, its newest
   open items that are not private, up to six thumbnails, and 全部 / 添加素材 for those who may add. The owner gives
   `sub`, the event's ref; its channel is the one whose `ref` it is. Pictures are shown by their CID. A link is a line
   under the thumbnails, its title and host, not a square with a few words in its corner. */
import type { MainProps, Source } from "@pol/ui";
import type { ReactNode } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { T } from "./face.ts";
import { linkParts } from "./lib/link.ts";
import { clock } from "./lib/tape.ts";
import { Pic } from "./parts.tsx";
import { docLabel } from "./sections.tsx";
import "./archive.css";

/** What the block's registration hands it (index.ts): the archive. */
export interface MaterialsFace {
  readonly hooks: { readonly archive: Source<Archive> };
}

/**
 * Its props. The place's owner hands `sub`, as `main`'s owner does: 活动 declares events.materials in its own model
 * once it is rewritten; until then it is the place its V0.2 view leaves, and its props are these.
 */
export type MaterialsProps = MainProps<MaterialsFace, "archive">;

/* The event's channel: by its ref (the event page's `sub`), or by its own id */
const chanOf = (w: Archive, sub: string): Chan | undefined =>
  w.chans.get(sub) ?? [...w.chans.values()].find((c) => c.kind === "event" && c.ref === sub);

function Thumb({
  c,
  b,
  useFile,
  t,
}: {
  readonly c: Chan;
  readonly b: Block;
  readonly useFile: MaterialsProps["useFile"];
  readonly t: T;
}): ReactNode {
  const href = `/archive/c/${c.id}/b/${b.id}`;
  if (b.kind === "image" && b.pic)
    return (
      <a className="arm-t" href={href}>
        <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" />
      </a>
    );
  if (b.kind === "audio")
    return (
      <a className="arm-t aud" href={href}>
        <span>
          <i />
          <b>{clock(b.dur)}</b>
        </span>
      </a>
    );
  if (b.kind === "file") {
    const n = [docLabel(b), t("{n} 页", { n: b.pages })].join(" · ");
    return b.pic ? (
      <a className="arm-t dk" href={href}>
        <Pic useFile={useFile} b={b} alt={b.title} loading="lazy" />
        <b>{n}</b>
      </a>
    ) : (
      <a className="arm-t txt dk" href={href}>
        <span>
          {b.title}
          <br />
          <b>{n}</b>
        </span>
      </a>
    );
  }
  return (
    <a className="arm-t txt" href={href}>
      <span>{b.body || b.title}</span>
    </a>
  );
}

/* A link: its title and its site or host, one line each, wrapped whole */
function LinkLine({ c, b }: { readonly c: Chan; readonly b: Block }): ReactNode {
  const lp = linkParts(b);
  return (
    <a className="arm-lk" href={`/archive/c/${c.id}/b/${b.id}`}>
      <b>{lp.main}</b>
      <span>{b.site || lp.host}</span>
    </a>
  );
}

export function Materials({ useArchive, useFile, sub, t }: MaterialsProps): ReactNode {
  const w = useArchive((a) => a);
  const c = sub ? chanOf(w, sub) : undefined;
  const items =
    c?.kind === "event"
      ? c.list
          .map((x) => (x.block !== undefined ? w.blocks.get(x.block) : undefined))
          .filter((b): b is Block => !!b && b.state === "open" && !b.private)
      : [];
  if (!c || (!items.length && !c.may.add)) return null;
  const shown = items.slice(0, 6);
  const thumbs = shown.filter((b) => b.kind !== "link");
  const links = shown.filter((b) => b.kind === "link");
  return (
    <div className="arm">
      <div className="arm-h">
        <h4>{t("素材")}</h4>
        <a href={`/archive/c/${c.id}`}>{items.length ? t("全部 {n}", { n: items.length }) : t("添加素材")}</a>
      </div>
      {thumbs.length ? (
        <div className="arm-g">
          {thumbs.map((b) => (
            <Thumb key={b.id} c={c} b={b} useFile={useFile} t={t} />
          ))}
        </div>
      ) : null}
      {links.length ? (
        <div className="arm-lks">
          {links.map((b) => (
            <LinkLine key={b.id} c={c} b={b} />
          ))}
        </div>
      ) : null}
    </div>
  );
}
