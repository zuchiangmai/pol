import { domain, fmt, lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Switch } from "@pol/ui-kit/switch";
import { useId, useMemo } from "react";
import type { Catalog, CatPack } from "../lib/health/packs.ts";
import { Banner, TopBar } from "../parts.tsx";
import { chapterTree, type FamilyStatus, familyBytes, familyPack, liveMembers, type PackFamily, type UiLang } from "./library-view.ts";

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

const langsText = (fam: PackFamily): string =>
  new Intl.ListFormat(lang(), { type: "conjunction" }).format([...new Set(liveMembers(fam).map((p) => LANG[p.lang]()))]);

export function reviewText(p: Pick<CatPack, "kind" | "reviewed" | "reviewer">): string {
  if (p.kind === "expert") return t("Expert opinion, not reviewed");
  if (!p.reviewed) return t("Not reviewed");
  return p.reviewer === "medical" ? t("Reviewed by a medical advisor") : t("Reviewed by the PhysiMind team");
}

export const familyFacts = (fam: PackFamily): { n: number; bytes: number; langs: string } => ({
  n: familyPack(fam).topics.length,
  bytes: familyBytes(fam),
  langs: langsText(fam),
});

export function PackPage({
  catalog,
  fam,
  status,
  ui,
  autoOn,
  busy,
  back,
  add,
  remove,
  setAuto,
  retry,
}: {
  catalog: Catalog;
  fam: PackFamily;
  status: FamilyStatus;
  ui: UiLang;
  autoOn: boolean;
  busy: boolean;
  back: () => void;
  add: () => void;
  remove: () => void;
  setAuto: (on: boolean) => void;
  retry: () => void;
}) {
  const autoId = useId();
  const pack = fam.main;
  const groups = useMemo(() => chapterTree(catalog, familyPack(fam), ui), [catalog, fam, ui]);
  const f = familyFacts(fam);
  const facts = [
    t("{n, plural, one {# disease} other {# diseases}}", { n: f.n }),
    f.langs,
    sizeText(f.bytes),
    t("Version {n, number}", { n: pack.version }),
    pack.updated ? t("Updated {date}", { date: fmt.date(Date.parse(pack.updated)) }) : null,
    pack.license || null,
  ].filter(Boolean);
  const held = status.s !== "off";
  return (
    <div className="h-page h-lib">
      <TopBar title={pack.title} back="page" onBack={back} />
      <div className="h-card h-lib-pack">
        <div className="h-lib-pack-h">
          {pack.description ? <p>{pack.description}</p> : <span />}
          {status.s === "on" ? (
            <span className="h-lib-auto">
              <label htmlFor={autoId}>{t("Update automatically")}</label>
              <Switch id={autoId} className="h-lib-auto-s" checked={autoOn} onCheckedChange={setAuto} />
            </span>
          ) : null}
        </div>
        {pack.kind === "public" ? <p className="h-m">{t("Source: PhysiMind official library")}</p> : null}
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
      </div>
      {status.s === "withdrawn" ? (
        <Banner tone="warn">{t("This library has been taken down. The Health Assistant no longer cites it.")}</Banner>
      ) : null}
      {status.s === "failed" ? <Banner tone="warn">{t("Couldn’t download this library. It will try again later.")}</Banner> : null}
      {status.s === "partial" ? (
        <p className="h-help">
          {t("Part of this library is missing on this device. Download it again to get every disease and language.")}
        </p>
      ) : null}
      {status.s === "installing" ? (
        <p className="h-help" role="status">
          {t("Downloading…")}
        </p>
      ) : null}
      <div className="h-actions h-lib-top">
        {status.s === "off" ? (
          <Button variant="primary" disabled={busy} onClick={add}>
            {t("Download")}
          </Button>
        ) : null}
        {status.s === "partial" ? (
          <Button variant="primary" disabled={busy} onClick={add}>
            {t("Download all")}
          </Button>
        ) : null}
        {status.s === "failed" ? (
          <Button variant="primary" disabled={busy} onClick={retry}>
            {t("Try again")}
          </Button>
        ) : null}
      </div>
      {groups.length ? (
        <section className="h-lib-sec" aria-labelledby="h-libp-t">
          <h2 className="h-sect" id="h-libp-t">
            {t("Diseases in this library")}
          </h2>
          <div className="h-card h-libp">
            {groups.map((g) => (
              <section key={g.id ?? "other"} className="h-libp-ch">
                <h3>{g.title ?? t("Other")}</h3>
                <ul className="h-lib-chips">
                  {g.topics.map((x) => (
                    <li key={x.id} className="h-lib-chip">
                      {x.name}
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </section>
      ) : null}
      {held ? (
        <div className="h-actions h-lib-end">
          <Button variant="ghost" disabled={busy} onClick={remove}>
            {t("Remove library")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
