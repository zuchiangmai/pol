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
  readonly eventCount?: number | undefined;
  readonly spaceCount?: number | undefined;
}

export interface AboutCityFace {
  readonly hooks: {
    readonly about: Source<AboutCityData>;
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

export function AboutCityCard({ size, mark, name, useAbout, t }: WidgetProps): ReactNode {
  const data = useAbout((now) => now);
  const tagline = data.about.trim() !== "" ? data.about.trim() : t("Walkable spaces, open sessions, and local-first community memory.");
  const badge = standingLabel(data.standing, t);

  return (
    <div className="ac-w" data-size={size}>
      <DeskCard>
        <DeskHead
          mark={mark}
          name={name}
          href="/events"
          aside={
            <span className="ac-badge" data-standing={data.standing}>
              {badge}
            </span>
          }
        />
        <p className="ac-tagline">{tagline}</p>
        {size === "large" ? (
          <div className="ac-stats">
            <span className="ac-stat">
              <b>{data.appCount}</b>
              <span>{t("Apps")}</span>
            </span>
            {data.eventCount !== undefined ? (
              <span className="ac-stat">
                <b>{data.eventCount}</b>
                <span>{t("Sessions")}</span>
              </span>
            ) : null}
            {data.spaceCount !== undefined ? (
              <span className="ac-stat">
                <b>{data.spaceCount}</b>
                <span>{t("Space")}</span>
              </span>
            ) : null}
          </div>
        ) : null}
        <div className="ac-chips">
          <a className="ac-chip" href="/events">
            {t("Open Sessions")}
          </a>
          <a className="ac-chip" href="/spaces">
            {t("Shared Spaces")}
          </a>
          <a className="ac-chip" href="/plaza" data-accent="">
            {t("How It Works →")}
          </a>
        </div>
      </DeskCard>
    </div>
  );
}

type GuideTab = "overview" | "participate" | "local";

export function AboutCityQuick({ useAbout, login, signup, openCity, kernelSay, close, go, t }: QuickProps): ReactNode {
  const [tab, setTab] = useState<GuideTab>("overview");
  const data = useAbout((now) => now);
  const cityTitle = data.name !== "" ? data.name : t("This city");
  const tagline = data.about.trim() !== "" ? data.about.trim() : t("Walkable spaces, open sessions, and local-first community memory.");
  const badge = standingLabel(data.standing, t);

  const navItems: readonly { readonly href: string; readonly label: string }[] = [
    { href: "/events", label: t("Events") },
    { href: "/plaza", label: t("Plaza") },
    { href: "/spaces", label: t("Space") },
    { href: "/garden", label: t("Garden") },
  ];

  return (
    <div className="ac-q">
      <section className="ac-q-hero">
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
              <span>{t("{count} apps", { count: data.appCount })}</span>
              {data.eventCount !== undefined ? <span>{t("{count} sessions", { count: data.eventCount })}</span> : null}
              {data.spaceCount !== undefined ? <span>{t("{count} spaces", { count: data.spaceCount })}</span> : null}
            </div>
          </div>
        </div>
        <p className="ac-q-about">{tagline}</p>
        {data.signedOut ? (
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
        <button className="ac-q-tab" type="button" role="tab" aria-selected={tab === "overview"} onClick={() => setTab("overview")}>
          {t("Overview")}
        </button>
        <button className="ac-q-tab" type="button" role="tab" aria-selected={tab === "participate"} onClick={() => setTab("participate")}>
          {t("Participate")}
        </button>
        <button className="ac-q-tab" type="button" role="tab" aria-selected={tab === "local"} onClick={() => setTab("local")}>
          {t("Local-First")}
        </button>
      </div>

      {tab === "overview" ? (
        <div className="ac-q-panel" role="tabpanel">
          <button className="ac-q-row" type="button" onClick={() => go("/events")}>
            <b>{t("Open Sessions")}</b>
            <span>{t("Schedule →")}</span>
          </button>
          <button className="ac-q-row" type="button" onClick={() => go("/spaces")}>
            <b>{t("Shared Spaces")}</b>
            <span>{t("Rooms →")}</span>
          </button>
          <button className="ac-q-row" type="button" onClick={() => go("/plaza")}>
            <b>{t("Community Memory")}</b>
            <span>{t("Moments →")}</span>
          </button>
        </div>
      ) : tab === "participate" ? (
        <div className="ac-q-panel" role="tabpanel">
          <button className="ac-q-row" type="button" onClick={() => go("/events")}>
            <b>{t("Join or Host a Session")}</b>
            <span>{t("Events →")}</span>
          </button>
          <button className="ac-q-row" type="button" onClick={() => go("/spaces")}>
            <b>{t("Book a Space")}</b>
            <span>{t("Spaces →")}</span>
          </button>
          <button className="ac-q-row" type="button" onClick={() => go("/garden")}>
            <b>{t("Write in Garden")}</b>
            <span>{t("Garden →")}</span>
          </button>
        </div>
      ) : (
        <div className="ac-q-panel" role="tabpanel">
          <button className="ac-q-row" type="button" onClick={() => go("/passport")}>
            <b>{t("Self-Certifying Passport")}</b>
            <span>did:zu</span>
          </button>
          <div className="ac-q-row">
            <b>{t("Offline-First Sync")}</b>
            <span>0 ms</span>
          </div>
          <button className="ac-q-row" type="button" onClick={() => go("/workshop")}>
            <b>{t("Workshop Plugins")}</b>
            <span>{t("{count} apps", { count: data.appCount })}</span>
          </button>
        </div>
      )}

      <nav className="ac-q-nav" aria-label={t("Explore City")}>
        {navItems.map((item) => (
          <button key={item.href} className="ac-q-nav-pill" type="button" onClick={() => go(item.href)}>
            <span>{item.label}</span>
            <span aria-hidden="true">→</span>
          </button>
        ))}
      </nav>
    </div>
  );
}
