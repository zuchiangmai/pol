import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import type {} from "@pol/ui-desk/model";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { type ReactNode, useMemo } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { Names } from "./face.ts";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf } from "./lib/routes.ts";
import { cityBlocks, niceTitle } from "./lib/shelf.ts";
import "./card.css";

/** What the archive's widget on the home reads: the archive, the names of people, and the minute. */
export interface ArchiveCardFace {
  readonly hooks: { readonly archive: Source<Archive>; readonly names: Source<Names>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", ArchiveCardFace, never, "archive">;
type T = Props["t"];

/** How many items the strip holds at most; a narrow card shows fewer of them at once. */
export const CARD_ITEMS = 12;

/** One item the strip shows, and the event or topic it came from. */
export interface SharedItem {
  readonly b: Block;
  readonly chan: Chan | undefined;
}

const shared = (b: Block): boolean => b.state === "open" && !b.private && b.waiting !== true;

/** The city's items open to everyone, the newest first: those the city's archive lists, none private, hidden or waiting. */
export function openShared(w: Archive): readonly Block[] {
  return cityBlocks(w, w.here).filter(shared);
}

/** Where an item came from: the event it was shared at, else the first event or topic it is in. */
export function fromOf(w: Pick<Archive, "chans">, b: Block): Chan | undefined {
  const own = b.event ? w.chans.get(b.event) : undefined;
  if (own) return own;
  for (const x of b.in) {
    const c = w.chans.get(x.chan);
    if (c) return c;
  }
  return undefined;
}

/** The newest items shared in the city, `n` at most, each with where it came from. */
export function latestShared(w: Archive, n = CARD_ITEMS): readonly SharedItem[] {
  return openShared(w)
    .slice(0, n)
    .map((b) => ({ b, chan: fromOf(w, b) }));
}

/** How many items were shared in the city today, by this device's clock. */
export function sharedToday(w: Archive, now: number): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  return openShared(w).filter((b) => b.at >= from).length;
}

/** The word a tinted box says for an item's kind. */
export function kindWord(b: Block, t: T): string {
  switch (b.kind) {
    case "link":
      return t("Link");
    case "audio":
      return t("Recording");
    case "deck":
      return t("Slide transcripts");
    case "file":
      return t("Files");
    case "video":
      return t("Video");
    case "image":
      return t("Image");
    case "report":
      return t("Live");
    default:
      return t("Text");
  }
}

/** An item's short title, as its box says it. */
export function shortTitle(b: Block, c: Chan | undefined, t: T): string {
  const n = niceTitle(b.title, b.kind, c?.title ?? "");
  if (n.whole) return t("Full recording");
  if (b.kind === "link") return linkParts({ ...b, title: n.text }).main;
  if (n.text.trim()) return n.text.trim();
  if (b.kind === "text") return b.body.replace(/\s+/g, " ").trim().slice(0, 64);
  return "";
}

/** Who shared an item: the person or name it is credited to, else who put it in. */
export function whoOf(b: Block, names: Names): string {
  if (b.sharer) return "by" in b.sharer ? names.of(b.sharer.by) : b.sharer.who;
  return names.of(b.by);
}

function Item({
  item,
  href,
  names,
  useFile,
  t,
}: {
  readonly item: SharedItem;
  readonly href: string;
  readonly names: Names;
  readonly useFile: Props["useFile"];
  readonly t: T;
}): ReactNode {
  const { b, chan } = item;
  const photo = b.kind === "image" && b.pic !== "";
  const src = useFile(photo ? b.pic : "", b.picType || "image/jpeg");
  const who = whoOf(b, names);
  return (
    <a className="arc-w-item" href={href}>
      {photo && src ? (
        <img className="arc-w-pic" src={src} alt={shortTitle(b, chan, t)} loading="lazy" draggable={false} />
      ) : photo ? (
        <span className="arc-w-pic" aria-hidden="true" />
      ) : (
        <span className={`arc-w-doc arc-w-k-${b.kind}`}>
          <span className="arc-w-kind">{kindWord(b, t)}</span>
          <span className="arc-w-text" dir="auto">
            {shortTitle(b, chan, t)}
          </span>
        </span>
      )}
      <span className="arc-w-meta" dir="auto">
        {chan?.title ? `${who} · ${chan.title}` : who}
      </span>
    </a>
  );
}

/** The archive's widget: the newest items shared in the city, in a strip, and how many came today. */
export function ArchiveCard({ mark, name, useArchive, useNames, useNow, useFile, t }: Props): ReactNode {
  const w = useArchive((a) => a);
  const names = useNames((n) => n);
  const now = useNow((n) => n);
  const items = useMemo(() => latestShared(w), [w]);
  const today = useMemo(() => sharedToday(w, now), [w, now]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const aside = (
    <>
      {today > 0 ? <span>{t("{n} today", { n: today })}</span> : null}
      <a className="arc-w-all" href="/archive">
        {t("All")}
        <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M7 4l5 5-5 5" />
        </svg>
      </a>
    </>
  );
  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/archive" aside={aside} />
      {items.length > 0 ? (
        <div className="arc-w-strip">
          {items.map((item) => (
            <Item
              key={item.b.id}
              item={item}
              href={blockHrefOf(w, item.b.id, item.chan?.id, chanCodes, blockCodes)}
              names={names}
              useFile={useFile}
              t={t}
            />
          ))}
        </div>
      ) : (
        <p className="arc-w-none">{w.read ? t("Nothing shared yet") : null}</p>
      )}
    </DeskCard>
  );
}
