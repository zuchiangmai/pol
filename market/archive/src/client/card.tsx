import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import type { WidgetOption } from "@pol/ui-widgets/model";
import { type ReactNode, useMemo } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import type { Names } from "./face.ts";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, chanHrefById } from "./lib/routes.ts";
import { cityBlocks, cityRows, itemsOf, niceTitle, subsOf } from "./lib/shelf.ts";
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

/** The value of 全城, the option the widget shows while the person chose no collection (编辑小组件). */
export const WHOLE_CITY = "all";

const heldIn = (w: Archive, c: Chan): ReadonlySet<string> => {
  const ids = new Set(itemsOf(w, c).map((b) => b.id));
  if (c.kind === "set") for (const s of subsOf(w, c)) for (const b of itemsOf(w, s)) ids.add(b.id);
  return ids;
};

const sharedIn = (w: Archive, topic: Chan | undefined): readonly Block[] => {
  const open = openShared(w);
  if (!topic) return open;
  const held = heldIn(w, topic);
  return open.filter((b) => held.has(b.id));
};

interface SharedTopic {
  readonly chan: Chan;
  readonly items: readonly Block[];
}

function sharedTopics(w: Archive): readonly SharedTopic[] {
  return cityRows(w, { here: w.here, me: w.me }).flatMap((row): SharedTopic[] => {
    const c = row.chan;
    if (!row.topic || (c.kind === "channel" && c.status !== "open")) return [];
    const items = sharedIn(w, c);
    return items.length > 0 ? [{ chan: c, items }] : [];
  });
}

/** The collection the widget was set to show, by its ID; none for 全城, and none for one gone or no longer shared. */
export function topicOf(w: Archive, choice: string | undefined): Chan | undefined {
  if (choice === undefined || choice === WHOLE_CITY) return undefined;
  return sharedTopics(w).find((one) => one.chan.id === choice)?.chan;
}

/**
 * What 编辑小组件 offers for the widget: 全城 first, then each collection of the city it may show, the last updated
 * first, with how many items open to everyone it holds: a topic open to everyone, or a set, with its topics' items.
 */
export function topicOptions(w: Archive, say: (s: string, values?: Readonly<Record<string, number>>) => string): readonly WidgetOption[] {
  return [
    { value: WHOLE_CITY, label: say("Whole City"), note: say("Everything shared in the city") },
    ...sharedTopics(w).map(({ chan, items }) => ({
      value: chan.id,
      label: chan.title.trim() || say("No name"),
      note: say("{n} items", { n: items.length }),
    })),
  ];
}

/** The newest items shared in the city, or in collection `topic`, `n` at most, each with where it came from. */
export function latestShared(w: Archive, n = CARD_ITEMS, topic?: Chan): readonly SharedItem[] {
  return sharedIn(w, topic)
    .slice(0, n)
    .map((b) => ({ b, chan: fromOf(w, b) }));
}

/** How many items were shared in the city, or in collection `topic`, today, by this device's clock. */
export function sharedToday(w: Archive, now: number, topic?: Chan): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  return sharedIn(w, topic).filter((b) => b.at >= from).length;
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

/**
 * The archive's widget: the newest items shared in the city, in a strip, and how many came today; or, set to a
 * collection (`choice`), the newest in it, under its title, leading to it.
 */
export function ArchiveCard({ mark, name, choice, useArchive, useNames, useNow, useFile, t }: Props): ReactNode {
  const w = useArchive((a) => a);
  const names = useNames((n) => n);
  const now = useNow((n) => n);
  const topic = useMemo(() => topicOf(w, choice), [w, choice]);
  const items = useMemo(() => latestShared(w, CARD_ITEMS, topic), [w, topic]);
  const today = useMemo(() => sharedToday(w, now, topic), [w, now, topic]);
  const chanCodes = useMemo(() => chanCodesOf(w), [w]);
  const blockCodes = useMemo(() => blockCodesOf(w), [w]);
  const to = topic ? chanHrefById(w, topic.id, chanCodes) : "/archive";
  const aside = (
    <>
      {today > 0 ? <span>{t("{n} today", { n: today })}</span> : null}
      <a className="arc-w-all" href={to}>
        {t("All")}
        <svg viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M7 4l5 5-5 5" />
        </svg>
      </a>
    </>
  );
  return (
    <DeskCard>
      <DeskHead mark={mark} name={topic ? topic.title.trim() || t("No name") : name} href={to} aside={aside} />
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
