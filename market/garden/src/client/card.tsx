import type { Source } from "@pol/app-kit";
import type { EntryProps } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { DeskCard, DeskHead, DeskMore } from "@pol/ui-kit/desk-card";
import { PersonAvatar } from "@pol/ui-kit/figures";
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

export function pageTitle(ex: Exhibit): string {
  if (ex.kind === "static") return ex.coverSnap?.headline?.trim() || ex.bio.trim() || ex.name;
  const home = ex.site?.pages[ex.site.root];
  const heading = home?.blocks.find((b) => b.type === "heading" && plain(b.content).trim() !== "");
  return home?.title.trim() || plain(heading?.content).trim() || ex.bio.trim() || ex.name;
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
  return (
    <a className="gd-w-tile" href={`/@${ex.handle}`}>
      <span className="gd-w-strip" style={ground}>
        {cover.cid && src ? <img className="gd-w-cover" src={src} alt="" loading="lazy" /> : null}
        <span className="gd-w-title" dir="auto">
          {pageTitle(ex)}
        </span>
      </span>
      <span className="gd-w-av">
        <PersonAvatar did={ex.owner} avatar={ex.avatar} useFile={useFile} size={30} />
      </span>
      <span className="gd-w-who">
        <span className="gd-w-name" dir="auto">
          {ex.name}
        </span>
        <span className="gd-w-handle">/@{ex.handle}</span>
      </span>
      <span className="gd-w-when">{t("Updated {ago}", { ago: fmt.ago(Math.min(ex.at, now), now) })}</span>
    </a>
  );
}

export function GardenCard({ mark, name, choice, useGarden, useNow, useFile, t }: Props): ReactNode {
  const exhibits = useGarden((g) => g.exhibits);
  const read = useGarden((g) => g.read);
  const now = useNow((n) => n);
  const pages = useMemo(() => recentPages(shownPages(exhibits, choice)), [exhibits, choice]);
  const aside =
    choice === RESIDENTS
      ? t("Residents · Recently updated")
      : choice === FEATURED
        ? t("Featured · Recently updated")
        : t("Whole city · Recently updated");
  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/garden" aside={aside} />
      {pages.length > 0 ? (
        <div className="gd-w-grid">
          {pages.map((ex) => (
            <Tile key={ex.owner} ex={ex} now={now} useFile={useFile} t={t} />
          ))}
        </div>
      ) : (
        <p className="gd-w-none">{read ? t("No pages yet") : null}</p>
      )}
      {exhibits.length > 0 ? (
        <DeskMore href="/garden">{t("{n, plural, one {All # person} other {All # people}}", { n: exhibits.length })}</DeskMore>
      ) : null}
    </DeskCard>
  );
}
