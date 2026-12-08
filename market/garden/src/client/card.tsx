import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { DeskCard, DeskHead, DeskMore } from "@pol/ui-kit/desk-card";
import { PersonAvatar } from "@pol/ui-kit/figures";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type { WidgetOption } from "@pol/ui-widgets/model";
import { type CSSProperties, type ReactNode, useMemo } from "react";
import type { Exhibit, Garden, Run } from "../model.ts";
import "./card.css";

export interface GardenCardFace {
  readonly hooks: { readonly garden: Source<Garden>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", GardenCardFace, never, "garden">;

export const CARD_PAGES = 4;

export const WHOLE_CITY = "all";

export const RESIDENTS = "residents";

export const FEATURED = "featured";

export interface NotebookEntry {
  readonly id: string;
  readonly kind: "heading" | "paragraph" | "quote" | "item";
  readonly text: string;
}

const EXCERPT_BLOCK_TYPES = new Set(["paragraph", "quote", "bulletListItem", "numberedListItem", "checkListItem", "toggle"]);

const RECENT_FACE_WINDOW_MS = 30 * 86_400_000;

export function shownPages(exhibits: readonly Exhibit[], choice: string | undefined): readonly Exhibit[] {
  if (choice === RESIDENTS) return exhibits.filter((ex) => ex.resident);
  if (choice === FEATURED) return exhibits.filter((ex) => ex.featured === true);
  return exhibits;
}

export function pageOptions(
  exhibits: readonly Exhibit[],
  say: (s: string, values?: Readonly<Record<string, number>>) => string,
): readonly WidgetOption[] {
  const people = (choice: string): string =>
    say("{n, plural, one {# person} other {# people}}", { n: shownPages(exhibits, choice).length });
  return [
    { value: WHOLE_CITY, label: say("Whole City"), note: people(WHOLE_CITY) },
    { value: RESIDENTS, label: say("Residents"), note: people(RESIDENTS) },
    { value: FEATURED, label: say("Featured"), note: people(FEATURED) },
  ];
}

export function recentPages(exhibits: readonly Exhibit[], n = CARD_PAGES): readonly Exhibit[] {
  return [...exhibits].sort((a, b) => b.at - a.at || a.handle.localeCompare(b.handle)).slice(0, n);
}

const HEX = /^#[0-9a-f]{6}$/i;
const plain = (runs: readonly Run[] | undefined): string => (runs ?? []).map((r) => r.text).join("");
const cleanLine = (raw: string): string => raw.replace(/\s+/g, " ").trim();

export function pageTitle(ex: Exhibit): string {
  if (ex.kind === "static") return ex.coverSnap?.headline?.trim() || ex.bio.trim() || ex.name;
  const home = ex.site?.pages[ex.site.root];
  const heading = home?.blocks.find((b) => b.type === "heading" && plain(b.content).trim() !== "");
  return home?.title.trim() || plain(heading?.content).trim() || ex.bio.trim() || ex.name;
}

export function pageExcerpt(ex: Exhibit): string {
  const title = cleanLine(pageTitle(ex));
  if (ex.kind === "static") {
    const sub = cleanLine(ex.coverSnap?.subline ?? "");
    if (sub && sub !== title) return sub;
    const bio = cleanLine(ex.bio);
    return bio && bio !== title ? bio : "";
  }
  const home = ex.site?.pages[ex.site.root];
  for (const block of home?.blocks ?? []) {
    if (!EXCERPT_BLOCK_TYPES.has(block.type)) continue;
    const text = cleanLine(plain(block.content));
    if (text && text !== title) return text;
  }
  const bio = cleanLine(ex.bio);
  return bio && bio !== title ? bio : "";
}

export function notebookBlocks(ex: Exhibit): readonly NotebookEntry[] {
  const title = cleanLine(pageTitle(ex));
  const out: NotebookEntry[] = [];
  if (ex.kind !== "static") {
    const home = ex.site?.pages[ex.site.root];
    for (const block of home?.blocks ?? []) {
      const text = cleanLine(plain(block.content));
      if (!text) continue;
      if (block.type === "heading") {
        if (text === title && out.length === 0) continue;
        out.push({ id: block.id, kind: "heading", text });
      } else if (block.type === "quote") {
        out.push({ id: block.id, kind: "quote", text });
      } else if (block.type === "bulletListItem" || block.type === "numberedListItem" || block.type === "checkListItem") {
        out.push({ id: block.id, kind: "item", text });
      } else if (block.type === "paragraph" || block.type === "toggle") {
        out.push({ id: block.id, kind: "paragraph", text });
      }
      if (out.length >= 10) break;
    }
  }
  if (out.length === 0) {
    const sub = cleanLine(ex.coverSnap?.subline ?? "");
    if (sub && sub !== title) out.push({ id: `${ex.owner}-sub`, kind: "paragraph", text: sub });
    const bio = cleanLine(ex.bio);
    if (bio && bio !== title && bio !== sub) out.push({ id: `${ex.owner}-bio`, kind: "paragraph", text: bio });
  }
  return out;
}

export function recentFaces(exhibits: readonly Exhibit[], now: number): { readonly list: readonly Exhibit[]; readonly count: number } {
  const pool = exhibits.some((ex) => ex.resident) ? exhibits.filter((ex) => ex.resident) : exhibits;
  const sorted = [...pool].sort((a, b) => b.at - a.at || a.handle.localeCompare(b.handle));
  const recent = sorted.filter((ex) => now - ex.at <= RECENT_FACE_WINDOW_MS);
  const active = recent.length > 0 ? recent : sorted;
  return { list: active, count: active.length };
}

export function stripColor(ex: Exhibit): string {
  const own = ex.kind === "static" ? (ex.coverSnap?.accent ?? ex.coverSnap?.bg) : ex.site?.style.colors?.accent;
  if (own && HEX.test(own)) return own;
  let h = 0;
  for (const ch of ex.owner) h = (h * 31 + ch.charCodeAt(0)) % 360;
  return `hsl(${h} 38% 36%)`;
}

function coverOf(ex: Exhibit): { readonly cid: string; readonly type: string } {
  if (ex.kind === "static") return { cid: ex.coverSnap?.coverCid ?? "", type: "image/jpeg" };
  const cid = ex.site?.style.cover?.media ?? "";
  return { cid, type: (cid && ex.site?.files[`/media/${cid}`]?.mime) || "image/jpeg" };
}

function Tile({
  ex,
  now,
  useFile,
  t,
}: {
  readonly ex: Exhibit;
  readonly now: number;
  readonly useFile: Props["useFile"];
  readonly t: Props["t"];
}): ReactNode {
  const cover = coverOf(ex);
  const src = useFile(cover.cid, cover.type);
  const ground = { "--gd-w-c": stripColor(ex) } as CSSProperties;
  const excerpt = pageExcerpt(ex);
  return (
    <a className="gd-w-tile" href={`/@${ex.handle}`} data-quick-item={ex.owner}>
      <span className="gd-w-strip" style={ground}>
        {cover.cid && src ? <img className="gd-w-cover" src={src} alt="" loading="lazy" /> : null}
        <span className="gd-w-title" dir="auto">
          {pageTitle(ex)}
        </span>
      </span>
      <span className="gd-w-excerpt" dir="auto">
        {excerpt}
      </span>
      <span className="gd-w-foot">
        <span className="gd-w-av">
          <PersonAvatar did={ex.owner} avatar={ex.avatar} useFile={useFile} size={24} />
        </span>
        <span className="gd-w-who">
          <span className="gd-w-name" dir="auto">
            {ex.name}
          </span>
          <span className="gd-w-handle">/@{ex.handle}</span>
        </span>
        <span className="gd-w-when">{t("Updated {ago}", { ago: fmt.ago(Math.min(ex.at, now), now) })}</span>
      </span>
    </a>
  );
}

export function GardenCard({ mark, name, choice, useGarden, useNow, useFile, t }: Props): ReactNode {
  const exhibits = useGarden((g) => g.exhibits);
  const read = useGarden((g) => g.read);
  const syncing = useGarden((g) => g.syncing === true);
  const now = useNow((n) => n);
  const pages = useMemo(() => recentPages(shownPages(exhibits, choice)), [exhibits, choice]);
  const aside =
    choice === RESIDENTS
      ? t("Residents · Recently updated")
      : choice === FEATURED
        ? t("Featured · Recently updated")
        : t("Whole city · Recently updated");
  const ready = read && !syncing;
  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/garden" aside={aside} />
      {pages.length > 0 ? (
        <div className="gd-w-grid">
          {pages.map((ex) => (
            <Tile key={ex.owner} ex={ex} now={now} useFile={useFile} t={t} />
          ))}
        </div>
      ) : !ready ? (
        <SectionSkeleton variant="cards" rows={2} />
      ) : (
        <div className="gd-w-resting">
          <p className="gd-w-none">{t("No pages yet")}</p>
        </div>
      )}
      {exhibits.length > 0 ? (
        <DeskMore href="/garden">{t("{n, plural, one {All # person} other {All # people}}", { n: exhibits.length })}</DeskMore>
      ) : null}
    </DeskCard>
  );
}

export function GardenFacesCard({ size, mark, name, useGarden, useNow, useFile, t }: Props): ReactNode {
  const exhibits = useGarden((g) => g.exhibits);
  const read = useGarden((g) => g.read);
  const now = useNow((n) => n);
  const { list, count } = useMemo(() => recentFaces(exhibits, now), [exhibits, now]);
  const avatars = list.slice(0, 4);
  const extra = Math.max(0, count - avatars.length);

  return (
    <div className="dc gd-w-faces">
      <DeskHead mark={mark} name={name} href="/garden" />
      <div className="gd-w-faces-body">
        <div className="gd-w-faces-stat">
          <div className="gd-w-faces-count-row">
            <span className="gd-w-faces-num">{count}</span>
            <span className="gd-w-faces-sub">{count > 0 ? t("Recently active") : read ? t("No pages yet") : ""}</span>
          </div>
          {avatars.length > 0 ? (
            <div className="gd-w-faces-stack">
              {avatars.map((ex, i) => (
                <a key={ex.owner} className="gd-w-face-ring" href={`/@${ex.handle}`} data-first={i === 0 ? "" : undefined}>
                  <PersonAvatar did={ex.owner} avatar={ex.avatar} useFile={useFile} size={30} />
                </a>
              ))}
              {extra > 0 ? <span className="gd-w-face-more">{`+${extra}`}</span> : null}
            </div>
          ) : null}
        </div>
        {size === "medium" && list.length > 0 ? (
          <div className="gd-w-faces-side">
            {list.slice(0, 2).map((ex) => (
              <a key={ex.owner} className="gd-w-faces-row" href={`/@${ex.handle}`}>
                <b className="gd-w-faces-handle">{`@${ex.handle}`}</b>
                <span className="gd-w-faces-bio" dir="auto">
                  {ex.bio.trim() || pageExcerpt(ex) || pageTitle(ex)}
                </span>
              </a>
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
