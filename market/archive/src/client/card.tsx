import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import type { WidgetOption } from "@pol/ui-widgets/model";
import { type ReactNode, useMemo } from "react";
import type { Archive, Block, Chan } from "../model.ts";
import { linkParts } from "./lib/link.ts";
import { blockCodesOf, blockHrefOf, chanCodesOf, chanHrefById } from "./lib/routes.ts";
import { cityBlocks, cityRows, itemsOf, niceTitle, subsOf } from "./lib/shelf.ts";
import type { Names } from "./store.ts";
import "./card.css";

export interface ArchiveCardFace {
  readonly hooks: { readonly archive: Source<Archive>; readonly names: Source<Names>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", ArchiveCardFace, never, "archive">;
type T = Props["t"];

export const CARD_ITEMS = 12;

export interface SharedItem {
  readonly b: Block;
  readonly chan: Chan | undefined;
}

const shared = (b: Block): boolean => b.state === "open" && !b.private && b.waiting !== true;

export function openShared(w: Archive): readonly Block[] {
  return cityBlocks(w, w.here).filter(shared);
}

export function fromOf(w: Pick<Archive, "chans">, b: Block): Chan | undefined {
  const own = b.event ? w.chans.get(b.event) : undefined;
  if (own) return own;
  for (const x of b.in) {
    const c = w.chans.get(x.chan);
    if (c) return c;
  }
  return undefined;
}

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

export function topicOf(w: Archive, choice: string | undefined): Chan | undefined {
  if (choice === undefined || choice === WHOLE_CITY) return undefined;
  return sharedTopics(w).find((one) => one.chan.id === choice)?.chan;
}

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

export function latestShared(w: Archive, n = CARD_ITEMS, topic?: Chan): readonly SharedItem[] {
  return sharedIn(w, topic)
    .slice(0, n)
    .map((b) => ({ b, chan: fromOf(w, b) }));
}

export function sharedToday(w: Archive, now: number, topic?: Chan): number {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const from = day.getTime();
  return sharedIn(w, topic).filter((b) => b.at >= from).length;
}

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

export function shortTitle(b: Block, c: Chan | undefined, t: T): string {
  const n = niceTitle(b.title, b.kind, c?.title ?? "");
  if (n.whole) return t("Full recording");
  if (b.kind === "link") return linkParts({ ...b, title: n.text }).main;
  if (n.text.trim()) return n.text.trim();
  if (b.kind === "text") return b.body.replace(/\s+/g, " ").trim().slice(0, 64);
  return "";
}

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
