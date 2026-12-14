import type { Source } from "@pol/app-kit/source";
import type { EntryProps } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import { Sigil } from "@pol/ui-kit/figures";
import { type ReactNode, useState } from "react";
import "./about-city.css";

export type AboutStanding = "coordinator" | "curator" | "resident" | "waiting" | "visiting";

export interface AboutCityData {
  readonly did: string;
  readonly name: string;
  readonly about: string;
  readonly standing: AboutStanding;
  readonly visiting: boolean;
  readonly waiting: boolean;
  readonly signedOut: boolean;
  readonly appCount: number;
  readonly links: ReadonlyMap<string, string>;
  readonly residentCount?: number | undefined;
  readonly eventCount?: number | undefined;
  readonly spaceCount?: number | undefined;
}

export interface AboutCityFace {
  readonly hooks: {
    readonly about: Source<AboutCityData>;
    readonly canLogin: Source<boolean>;
  };
  readonly login: () => void;
  readonly signup: () => void;
  readonly openCity: () => void;
  readonly kernelSay: (key: string) => string;
}

type WidgetProps = EntryProps<"desk.widget", AboutCityFace, never, "pol-shell">;
type QuickProps = EntryProps<"desk.quick", AboutCityFace, never, "pol-shell">;
type Say = WidgetProps["t"];

function standingLabel(standing: AboutStanding, t: Say): string {
  switch (standing) {
    case "coordinator":
      return t("Coordinator");
    case "curator":
      return t("Curator");
    case "resident":
      return t("Resident");
    case "waiting":
      return t("Applying");
    default:
      return t("Visiting");
  }
}

function CampusPanoramaArt({ className = "ac-panorama" }: { readonly className?: string }): ReactNode {
  return (
    <svg className={className} viewBox="0 0 320 96" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <rect width="320" height="96" fill="color-mix(in srgb, var(--ui-clay) 12%, var(--ui-bg))" />
      <circle cx="256" cy="28" r="22" fill="color-mix(in srgb, var(--ui-clay) 28%, var(--ui-raised))" />
      <path d="M0 64 Q58 34 118 52 T236 44 T320 56 L320 96 L0 96 Z" fill="color-mix(in srgb, var(--ui-ok) 18%, var(--ui-soft))" />
      <path d="M0 74 Q82 54 168 68 T320 64 L320 96 L0 96 Z" fill="color-mix(in srgb, var(--ui-ink) 10%, var(--ui-soft))" />
      <g transform="translate(22 46)">
        <polygon points="0,16 32,2 64,16" fill="color-mix(in srgb, var(--ui-clay) 76%, var(--ui-ink))" />
        <rect x="7" y="16" width="50" height="24" rx="2" fill="var(--ui-raised)" />
        <rect x="14" y="22" width="9" height="12" rx="1.5" fill="color-mix(in srgb, var(--ui-clay) 45%, var(--ui-soft))" />
        <rect x="28" y="22" width="9" height="12" rx="1.5" fill="color-mix(in srgb, var(--ui-clay) 45%, var(--ui-soft))" />
        <rect x="42" y="22" width="9" height="12" rx="1.5" fill="color-mix(in srgb, var(--ui-clay) 45%, var(--ui-soft))" />
      </g>
      <g transform="translate(114 40)">
        <polygon points="0,18 44,0 88,18" fill="color-mix(in srgb, var(--ui-ink) 78%, var(--ui-accent))" />
        <rect x="9" y="18" width="70" height="28" rx="2" fill="var(--ui-raised)" />
        <rect x="18" y="24" width="14" height="16" rx="2" fill="color-mix(in srgb, var(--ui-accent) 34%, var(--ui-soft))" />
        <rect x="37" y="24" width="14" height="16" rx="2" fill="color-mix(in srgb, var(--ui-clay) 52%, var(--ui-raised))" />
        <rect x="56" y="24" width="14" height="16" rx="2" fill="color-mix(in srgb, var(--ui-accent) 34%, var(--ui-soft))" />
      </g>
      <g transform="translate(224 48)">
        <polygon points="0,15 34,2 68,15" fill="color-mix(in srgb, var(--ui-ok) 68%, var(--ui-ink))" />
        <rect x="8" y="15" width="52" height="23" rx="2" fill="var(--ui-raised)" />
        <circle cx="34" cy="26" r="6" fill="color-mix(in srgb, var(--ui-ok) 36%, var(--ui-soft))" />
      </g>
    </svg>
  );
}

export function AboutCityCard({ size, mark, name, useAbout, t }: WidgetProps): ReactNode {
  const data = useAbout((now) => now);
  const tagline = data.about.trim() !== "" ? data.about.trim() : t("Walkable spaces, open sessions, and local-first community memory.");
  const badge = standingLabel(data.standing, t);
  const metrics = [
    data.residentCount !== undefined ? t("{count, plural, one {# resident} other {# residents}}", { count: data.residentCount }) : "",
    data.eventCount !== undefined ? t("{count, plural, one {# session} other {# sessions}}", { count: data.eventCount }) : "",
    data.spaceCount !== undefined ? t("{count, plural, one {# space} other {# spaces}}", { count: data.spaceCount }) : "",
  ].filter(Boolean);

  return (
    <div className="ac-w" data-size={size}>
      <DeskCard>
        <DeskHead
          mark={mark}
          name={name}
          href={data.links.get("events") ?? "/"}
          aside={
            <span className="ac-badge" data-standing={data.standing}>
              {badge}
            </span>
          }
        />
        <div className="ac-card-body">
          <div className="ac-copy">
            <p className="ac-tagline">{tagline}</p>
            {metrics.length > 0 ? <div className="ac-live-line">{metrics.join(" · ")}</div> : null}
          </div>
          {size !== "small" ? (
            <div className="ac-art-box">
              <CampusPanoramaArt />
            </div>
          ) : null}
        </div>
        <div className="ac-chips">
          {data.links.has("events") ? (
            <a className="ac-chip" href={data.links.get("events")} data-quick-item="overview">
              {t("Open Sessions")}
            </a>
          ) : null}
          {data.links.has("spaces") ? (
            <a className="ac-chip" href={data.links.get("spaces")} data-quick-item="participate">
              {t("Shared Spaces")}
            </a>
          ) : null}
          {data.links.has("plaza") ? (
            <a className="ac-chip" href={data.links.get("plaza")} data-accent="" data-quick-item="local">
              {t("How It Works →")}
            </a>
          ) : null}
        </div>
      </DeskCard>
    </div>
  );
}

function GuideCard({ href, go, children }: { href: string | undefined; go: QuickProps["go"]; children: ReactNode }): ReactNode {
  return href ? (
    <button className="ac-q-card" type="button" onClick={() => go(href)}>
      {children}
    </button>
  ) : null;
}

type GuideTab = "overview" | "participate" | "local";

export function AboutCityQuick({ item, useAbout, useCanLogin, login, signup, openCity, kernelSay, close, go, t }: QuickProps): ReactNode {
  const [selected, setTab] = useState<GuideTab>(() => (item === "participate" || item === "local" ? item : "overview"));
  const data = useAbout((now) => now);
  const canLogin = useCanLogin((value) => value);
  const { links } = data;
  const overview = links.has("events") || links.has("spaces") || links.has("plaza");
  const participate = links.has("events") || links.has("spaces") || links.has("garden");
  const visible = { overview, participate, local: true };
  const tab = visible[selected] ? selected : overview ? "overview" : participate ? "participate" : "local";
  const cityTitle = data.name !== "" ? data.name : t("This city");
  const tagline = data.about.trim() !== "" ? data.about.trim() : t("Walkable spaces, open sessions, and local-first community memory.");
  const badge = standingLabel(data.standing, t);

  const navItems = [
    { name: "events", label: t("Events") },
    { name: "plaza", label: t("Plaza") },
    { name: "spaces", label: t("Space") },
    { name: "garden", label: t("Garden") },
  ].flatMap(({ name, label }) => {
    const href = links.get(name);
    return href ? [{ href, label }] : [];
  });

  return (
    <div className="ac-q">
      <section className="ac-q-hero">
        <div className="ac-q-banner">
          <CampusPanoramaArt className="ac-q-banner-art" />
        </div>
        <div className="ac-q-top">
          <Sigil value={data.did || "did:zu:city"} size={44} className="ac-q-sigil" />
          <div className="ac-q-heading">
            <div className="ac-q-name-row">
              <h3 className="ac-q-name">{cityTitle}</h3>
              <span className="ac-badge" data-standing={data.standing}>
                {badge}
              </span>
            </div>
            <div className="ac-q-meta">
              {data.residentCount !== undefined ? (
                <span>{t("{count, plural, one {# resident} other {# residents}}", { count: data.residentCount })}</span>
              ) : null}
              {data.eventCount !== undefined ? (
                <span>{t("{count, plural, one {# session} other {# sessions}}", { count: data.eventCount })}</span>
              ) : null}
              {data.spaceCount !== undefined ? (
                <span>{t("{count, plural, one {# space} other {# spaces}}", { count: data.spaceCount })}</span>
              ) : null}
              <span>{t("{count, plural, one {# app} other {# apps}}", { count: data.appCount })}</span>
            </div>
          </div>
        </div>
        <p className="ac-q-about">{tagline}</p>
        {data.signedOut && canLogin ? (
          <div className="ac-q-ctas">
            <Button
              variant="primary"
              onClick={() => {
                close();
                signup();
              }}
            >
              {t("Sign Up")}
            </Button>
            <Button
              onClick={() => {
                close();
                login();
              }}
            >
              {kernelSay("Sign In")}
            </Button>
          </div>
        ) : data.visiting && !data.waiting ? (
          <div className="ac-q-ctas">
            <Button
              variant="primary"
              onClick={() => {
                close();
                openCity();
              }}
            >
              {t("Apply to Join")}
            </Button>
          </div>
        ) : null}
      </section>

      <div className="ac-q-tabs" role="tablist" aria-label={t("City Guide")}>
        {overview ? (
          <button className="ac-q-tab" type="button" role="tab" aria-selected={tab === "overview"} onClick={() => setTab("overview")}>
            {t("Overview")}
          </button>
        ) : null}
        {participate ? (
          <button className="ac-q-tab" type="button" role="tab" aria-selected={tab === "participate"} onClick={() => setTab("participate")}>
            {t("Participate")}
          </button>
        ) : null}
        <button className="ac-q-tab" type="button" role="tab" aria-selected={tab === "local"} onClick={() => setTab("local")}>
          {t("Local-First")}
        </button>
      </div>

      {tab === "overview" ? (
        <div className="ac-q-panel" role="tabpanel">
          <GuideCard href={links.get("events")} go={go}>
            <div className="ac-q-card-main">
              <b>{t("Open Sessions")}</b>
              <p>{t("Daily roundtables, longevity labs, and open tea hours across walkable campus venues.")}</p>
            </div>
            <span className="ac-q-card-cta">{t("Schedule →")}</span>
          </GuideCard>
          <GuideCard href={links.get("spaces")} go={go}>
            <div className="ac-q-card-main">
              <b>{t("Shared Spaces")}</b>
              <p>{t("Library halls, commons lounges, and recording studios bookable in two-hour blocks.")}</p>
            </div>
            <span className="ac-q-card-cta">{t("Rooms →")}</span>
          </GuideCard>
          <GuideCard href={links.get("plaza")} go={go}>
            <div className="ac-q-card-main">
              <b>{t("Community Memory")}</b>
              <p>{t("Event photos, multilingual audio transcripts, and resident field notes kept together.")}</p>
            </div>
            <span className="ac-q-card-cta">{t("Moments →")}</span>
          </GuideCard>
        </div>
      ) : tab === "participate" ? (
        <div className="ac-q-panel" role="tabpanel">
          <GuideCard href={links.get("events")} go={go}>
            <span className="ac-q-step">01</span>
            <div className="ac-q-card-main">
              <b>{t("Join or Host a Session")}</b>
              <p>{t("Drop into public sessions as a visitor, or propose a workshop and invite co-hosts.")}</p>
            </div>
            <span className="ac-q-card-cta">{t("Events →")}</span>
          </GuideCard>
          <GuideCard href={links.get("spaces")} go={go}>
            <span className="ac-q-step">02</span>
            <div className="ac-q-card-main">
              <b>{t("Book a Space")}</b>
              <p>{t("Reserve a quiet study room, gallery floor, or podcast studio directly from the schedule.")}</p>
            </div>
            <span className="ac-q-card-cta">{t("Spaces →")}</span>
          </GuideCard>
          <GuideCard href={links.get("garden")} go={go}>
            <span className="ac-q-step">03</span>
            <div className="ac-q-card-main">
              <b>{t("Write in Garden")}</b>
              <p>{t("Publish your personal page, research notes, and ongoing projects at your own @handle.")}</p>
            </div>
            <span className="ac-q-card-cta">{t("Garden →")}</span>
          </GuideCard>
        </div>
      ) : (
        <div className="ac-q-panel" role="tabpanel">
          <GuideCard href={links.get("passport")} go={go}>
            <div className="ac-q-card-main">
              <b>{t("Self-Certifying Passport")}</b>
              <p>{t("Your did:zu identity key stays on your device, with no central password and offline QR check-in.")}</p>
            </div>
            <span className="ac-q-card-cta">did:zu</span>
          </GuideCard>
          <div className="ac-q-card">
            <div className="ac-q-card-main">
              <b>{t("Offline-First Sync")}</b>
              <p>{t("Schedules, recordings, and notes cache locally first so pages open fast even on weak Wi-Fi.")}</p>
            </div>
            <span className="ac-q-card-cta">0 ms</span>
          </div>
          <GuideCard href={links.get("archive")} go={go}>
            <div className="ac-q-card-main">
              <b>{t("Shared Archive")}</b>
              <p>
                {t("Browse slides, bilingual audio transcripts, and shared references across {count} city apps.", {
                  count: data.appCount,
                })}
              </p>
            </div>
            <span className="ac-q-card-cta">{t("Archive →")}</span>
          </GuideCard>
        </div>
      )}

      {navItems.length > 0 ? (
        <nav className="ac-q-nav" aria-label={t("Explore City")}>
          {navItems.map((item) => (
            <button key={item.href} className="ac-q-nav-pill" type="button" onClick={() => go(item.href)}>
              <span>{item.label}</span>
              <span aria-hidden="true">→</span>
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}
