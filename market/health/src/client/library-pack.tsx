import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Switch } from "@pol/ui-kit/switch";
import { ChevronDown } from "lucide-react";
import { useId, useMemo, useState } from "react";
import type { LibSub } from "./lib/health/db/lib-sub.ts";
import type { Catalog, CatPack } from "./lib/health/packs.ts";
import { type ChapterGroup, chapterTree, onlyElsewhere, type PackStatus, pickedCount, related, type UiLang } from "./library-view.ts";
import { Banner, TopBar } from "./parts.tsx";

const t = domain("health");

export const sizeText = (bytes: number): string =>
  bytes >= 1024 * 1024
    ? t("{n, number} MB", { n: Math.round((bytes / 1024 / 1024) * 10) / 10 })
    : t("{n, number} KB", { n: Math.max(1, Math.round(bytes / 1024)) });

const ROLE: Record<CatPack["publisher"]["role"], () => string> = {
  team: () => t("PhysiMind team"),
  dietitian: () => t("Dietitian (as stated by the publisher)"),
  coach: () => t("Coach (as stated by the publisher)"),
  advisor: () => t("Advisor (as stated by the publisher)"),
};

export const roleText = (r: CatPack["publisher"]["role"]): string => ROLE[r]();

const LANG: Record<CatPack["lang"], () => string> = {
  en: () => t("English"),
  "zh-Hans": () => t("Simplified Chinese"),
};

const langText = (l: CatPack["lang"]): string => LANG[l]();

export function reviewText(p: Pick<CatPack, "kind" | "reviewed" | "reviewer">): string {
  if (p.kind === "expert") return t("Expert opinion, not reviewed");
  if (!p.reviewed) return t("Not reviewed");
  return p.reviewer === "medical" ? t("Reviewed by a medical advisor") : t("Reviewed by the PhysiMind team");
}

const uiPackLang = (ui: UiLang): CatPack["lang"] => (ui === "en" ? "en" : "zh-Hans");

function Picker({
  groups,
  picked,
  setPicked,
  marked,
  elsewhere,
  addOther,
}: {
  groups: ChapterGroup[];
  picked: ReadonlySet<string>;
  setPicked: (next: Set<string>) => void;
  marked: ReadonlySet<string>;
  elsewhere: { id: string; name: string; pack: string; lang: CatPack["lang"] }[];
  addOther: (pack: string) => void;
}) {
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set());
  const toggle = (ids: string[], on: boolean) => {
    const next = new Set(picked);
    for (const id of ids) on ? next.add(id) : next.delete(id);
    setPicked(next);
  };
  return (
    <div className="h-libp">
      {groups.map((g) => {
        const key = g.id ?? "other";
        const ids = g.topics.map((x) => x.id);
        const n = ids.filter((id) => picked.has(id)).length;
        const shown = open.has(key);
        return (
          <section key={key} className="h-libp-ch">
            <div className="h-libp-h">
              <label className="h-libp-c">
                <input
                  type="checkbox"
                  checked={n === ids.length}
                  ref={(el) => {
                    if (el) el.indeterminate = n > 0 && n < ids.length;
                  }}
                  onChange={(e) => toggle(ids, e.currentTarget.checked)}
                />
                <span>{g.title ?? t("Other")}</span>
              </label>
              <button
                type="button"
                className="h-libp-x"
                aria-expanded={shown}
                aria-label={t("Show diseases in “{name}”", { name: g.title ?? t("Other") })}
                onClick={() => {
                  const next = new Set(open);
                  shown ? next.delete(key) : next.add(key);
                  setOpen(next);
                }}
              >
                <small>{t("{n, number} of {total, number} selected", { n, total: ids.length })}</small>
                <ChevronDown aria-hidden="true" />
              </button>
            </div>
            {shown ? (
              <ul className="h-libp-list">
                {g.topics.map((x) => (
                  <li key={x.id}>
                    <label className="h-libp-c">
                      <input type="checkbox" checked={picked.has(x.id)} onChange={(e) => toggle([x.id], e.currentTarget.checked)} />
                      <span>
                        {x.name}
                        {marked.has(x.id) ? <em className="h-libp-rel">{t("Related to your records")}</em> : null}
                        {x.icd ? <small className="h-libp-icd">{x.icd}</small> : null}
                      </span>
                      <small>{sizeText(x.bytes)}</small>
                    </label>
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        );
      })}
      {elsewhere.length ? (
        <section className="h-libp-ch" aria-label={t("Only in another library")}>
          <ul className="h-libp-list">
            {elsewhere.map((x) => (
              <li key={x.id}>
                <button type="button" className="h-libp-else" onClick={() => addOther(x.pack)}>
                  <span>{x.name}</span>
                  <small>{x.lang === "en" ? t("English only") : t("Simplified Chinese only")}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

export function PackPage({
  catalog,
  pack,
  status,
  ui,
  flagged,
  autoOn,
  back,
  save,
  remove,
  setAuto,
  openOther,
  choose = false,
  retry,
}: {
  catalog: Catalog;
  pack: CatPack;
  status: PackStatus;
  ui: UiLang;
  flagged: ReadonlySet<string>;
  autoOn: boolean;
  back: () => void;
  save: (picked: LibSub["picked"]) => void;
  remove: () => void;
  setAuto: (on: boolean) => void;
  openOther: (pack: string) => void;
  choose?: boolean;
  retry: () => void;
}) {
  const autoId = useId();
  const groups = useMemo(() => chapterTree(catalog, pack, ui), [catalog, pack, ui]);
  const all = useMemo(() => groups.flatMap((g) => g.topics.map((x) => x.id)), [groups]);
  const marked = useMemo(() => new Set(related(groups, flagged)), [groups, flagged]);
  const elsewhere = useMemo(() => onlyElsewhere(catalog, pack, ui), [catalog, pack, ui]);
  const held = status.s === "on" || status.s === "installing" || status.s === "failed" ? status.picked : null;
  const [picked, setPicked] = useState<Set<string>>(() =>
    held === "all" ? new Set(all) : held ? new Set(held) : marked.size && pack.kind === "public" ? new Set([...marked]) : new Set(all),
  );
  const [choosing, setChoosing] = useState(choose || (held !== null && held !== "all"));
  const files = pack.topics.length;
  const bytes = pack.bundle?.bytes ?? 0;
  const chosen: LibSub["picked"] = picked.size === all.length ? "all" : all.filter((id) => picked.has(id));
  const changed =
    held === null ||
    (held === "all" ? chosen !== "all" : chosen === "all" || [...chosen].sort().join("\n") !== [...held].sort().join("\n"));
  const facts = [
    t("{n, plural, one {# disease} other {# diseases}}", { n: files }),
    sizeText(bytes),
    langText(pack.lang),
    pack.updated ? t("Updated {date}", { date: fmt.date(Date.parse(pack.updated)) }) : null,
    pack.license || null,
  ].filter(Boolean);
  return (
    <div className="h-page h-lib">
      <TopBar title={pack.title} back="page" onBack={back} />
      <div className="h-card h-lib-pack">
        {pack.description ? <p>{pack.description}</p> : null}
        <p className="h-m">{t("Source: PhysiMind official library")}</p>
        <p className="h-m">
          {pack.publisher.name}
          {pack.kind === "expert" ? ` · ${roleText(pack.publisher.role)}` : ""}
        </p>
        <p className="h-m">{facts.join(" · ")}</p>
        <p className="h-lib-badge" data-kind={pack.kind} data-reviewed={pack.reviewed || undefined}>
          {reviewText(pack)}
        </p>
        {pack.kind === "expert" ? (
          <p className="h-warn">
            {t("Expert opinion, not reviewed. The publisher is responsible for the content. Ask a doctor about medicines and treatment.")}
          </p>
        ) : null}
        {pack.lang !== uiPackLang(ui) ? (
          <p className="h-help">{pack.lang === "en" ? t("This library is in English.") : t("This library is in Simplified Chinese.")}</p>
        ) : null}
      </div>
      {status.s === "withdrawn" || pack.status === "withdrawn" ? (
        <>
          <Banner tone="warn">{t("This library has been taken down. The Health Assistant no longer cites it.")}</Banner>
          {status.s === "withdrawn" ? (
            <div className="h-actions">
              <Button variant="ghost" onClick={remove}>
                {t("Remove library")}
              </Button>
            </div>
          ) : null}
        </>
      ) : (
        <>
          {status.s === "failed" ? (
            <p className="h-warn" role="status">
              {t("Couldn’t download this library. It will try again later.")}{" "}
              <Button variant="ghost" onClick={retry}>
                {t("Try again")}
              </Button>
            </p>
          ) : null}
          {status.s === "installing" ? (
            <p className="h-help" role="status">
              {t("Installing…")}
            </p>
          ) : null}
          {status.s === "on" ? (
            <div className="h-sync-on">
              <label htmlFor={autoId}>{t("Update automatically")}</label>
              <Switch id={autoId} checked={autoOn} onCheckedChange={setAuto} />
            </div>
          ) : null}
          {choosing || files === 0 ? (
            <Picker groups={groups} picked={picked} setPicked={setPicked} marked={marked} elsewhere={elsewhere} addOther={openOther} />
          ) : (
            <Button variant="ghost" onClick={() => setChoosing(true)}>
              {t("Choose diseases")}
            </Button>
          )}
          <div className="h-actions">
            {status.s === "off" || changed ? (
              <Button variant="primary" disabled={picked.size === 0} onClick={() => save(chosen)}>
                {status.s === "off" ? t("Add") : t("Save")}
              </Button>
            ) : null}
            {status.s === "off" ? (
              <Button variant="ghost" onClick={back}>
                {t("Cancel")}
              </Button>
            ) : (
              <Button variant="ghost" onClick={remove}>
                {t("Remove library")}
              </Button>
            )}
          </div>
        </>
      )}
    </div>
  );
}

export function packFacts(p: CatPack, status: PackStatus): string {
  const parts: string[] = [p.publisher.name];
  if (status.s === "on") {
    parts.push(
      `v${status.version}`,
      t("{n, plural, one {# disease} other {# diseases}}", { n: pickedCount(status.picked, p) }),
      sizeText(status.bytes),
    );
    if (status.updated) parts.push(fmt.date(status.updated));
  } else parts.push(sizeText(p.bundle?.bytes ?? 0));
  return parts.join(" · ");
}
