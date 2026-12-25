import { SHIPPED_APPS } from "@pol/contract/routes";
import type { MainProps, Source } from "@pol/ui";
import { backTitle, fmt, v02AppTitle } from "@pol/ui/helpers";
import { PageBar, Picture, ShellPage } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useRef, useState } from "react";
import type { LinkOpen } from "../model.ts";
import { addressOf, pageOf } from "./address.ts";
import { AppIcon, Err } from "./parts.tsx";
import { type Say, serviceTitle, summaryOf, titleOf } from "./words.tsx";
import "@pol/ui-kit/kiln.css";
import "./workshop.css";

export type OpeningView = { readonly status: "opening" } | Exclude<LinkOpen, { readonly status: "installed" }>;

export interface OpeningFace {
  readonly hooks: {
    readonly state: Source<OpeningView>;
  };
  readonly say: Say;
  readonly back: () => void;
  readonly install: (id: string) => Promise<void>;
}

type OpeningProps = MainProps<OpeningFace, "pol-workshop">;

export function OpeningPage({ useState: useOpening, usePanelInfo, renderFactorySlot, say, t, back, go, install }: OpeningProps): ReactNode {
  const view = useOpening((s) => s);
  const missing = usePanelInfo((info) => info.missing);
  const backLabel = usePanelInfo((info) => backTitle(info));
  const tOs = say("os");
  const tKiln = say("kiln");
  const rawName = missing?.kind === "app" ? missing.name : "";
  const rawTitle = missing?.kind === "app" ? missing.title : "";
  const listing = view.status === "confirm" || view.status === "blocked" ? view.listing : undefined;
  const title = listing
    ? titleOf(say, listing)
    : rawName
      ? SHIPPED_APPS.has(rawName)
        ? v02AppTitle(rawName)
        : rawTitle || rawName
      : tKiln("Workshop");
  const plain = <PageBar title={title} picture={<Picture art="stoa" ground="kiln" />} back={{ label: backLabel, go: back }} />;
  const bar = renderFactorySlot(
    "city.bar",
    { title, picture: { art: "stoa", ground: "kiln" }, goBack: true, flow: true },
    { fallback: plain },
  );
  const line = renderFactorySlot("city.line", {});

  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const onConfirmInstall = (id: string): void => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    void install(id).finally(() => {
      busyRef.current = false;
      if (alive.current) setBusy(false);
    });
  };
  if (view.status === "opening") {
    return (
      <ShellPage bar={bar} line={line}>
        <SectionSkeleton variant="cards" rows={2} label={title} />
      </ShellPage>
    );
  }

  if (view.status === "confirm") {
    const { listing: l } = view;
    const openLabel = tKiln("Open", { $ctx: "Button: open this app" });
    return (
      <ShellPage bar={bar} line={line}>
        <div className="ws-page">
          <div className="hero">
            <AppIcon app={l} size="xl" />
            <div className="name">
              <h3>{titleOf(say, l)}</h3>
              <div className="tagline">{summaryOf(say, l)}</div>
            </div>
            <div className="acts">
              <button
                type="button"
                className="btn accent lg"
                disabled={busy}
                aria-busy={busy || undefined}
                onClick={() => onConfirmInstall(l.id)}
              >
                {busy ? `${openLabel}…` : openLabel}
              </button>
              <a className="btn ghost lg" href={addressOf(pageOf(l))}>
                {tOs("Go to Workshop")}
              </a>
            </div>
          </div>
        </div>
      </ShellPage>
    );
  }

  if (view.status === "blocked") {
    const services = fmt.list(view.missingServices.map((s) => serviceTitle(say, s)));
    return (
      <ShellPage bar={bar} line={line}>
        <Err text={t("{services} not loaded in this city", { services })} />
        <div className="acts">
          <button type="button" className="btn primary" onClick={() => go("/")}>
            {tOs("Back to Home")}
          </button>
        </div>
      </ShellPage>
    );
  }

  return (
    <ShellPage bar={bar} line={line}>
      <EmptyState
        title={tKiln("This app isn’t in the Workshop.")}
        action={
          <>
            <button type="button" className="btn primary" onClick={() => go("/")}>
              {tOs("Back to Home")}
            </button>
            <button type="button" className="btn" onClick={() => go("/workshop")}>
              {tOs("Go to Workshop")}
            </button>
          </>
        }
      />
    </ShellPage>
  );
}
