import { ui } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import { decodedRest } from "@pol/contract/routes";
import type { View } from "@pol/contract/view";
import type { EntryProps } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { TreeView } from "@pol/ui-kit/tree";
import { type ReactNode, useEffect, useState } from "react";
import "./person.css";

export function personAt(rest: string): { readonly name: string; readonly slug: string } {
  const [rawName = "", ...rawParts] = rest.split("/");
  const name = decodedRest(rawName);
  const slug = rawParts.map(decodedRest).filter(Boolean).join("/");
  return { name, slug };
}

interface ReservedBanner {
  readonly handle: string;
  readonly host: string;
  readonly label: string;
}

export interface PersonFace {
  readonly hooks: {
    readonly words: Source<number>;
    readonly readers: Source<boolean>;
    readonly reserved: Source<ReservedBanner | null>;
  };
  readonly backLabel?: () => string;
  readonly none: (name: string) => View;
  readonly report: (err: unknown) => void;
}

const after = (): void => {};

const WAIT_MS = 15_000;

export function PersonPage({
  usePanelInfo,
  useWords,
  useReaders,
  useReserved,
  renderSlot,
  renderFactorySlot,
  go,
  backLabel,
  none,
  report,
}: EntryProps<"main", PersonFace, "garden.reader", "pol-shell">): ReactNode {
  const rest = usePanelInfo((value) => value.rest);
  const words = useWords((n) => n);
  const readers = useReaders((value) => value);
  const reserved = useReserved((v) => v);
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    if (readers) return;
    const timer = setTimeout(() => setWaited(true), WAIT_MS);
    return () => clearTimeout(timer);
  }, [readers]);
  const { name, slug } = personAt(rest);
  const label = `@${name}`;
  const plain = <PageBar title={label} picture={null} back={{ label: backLabel?.() ?? label, go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title: label, picture: { app: { icon: "p-garden", color: "green" } } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  const readerShell = (
    <div className="frame">
      {bar}
      {line}
      <main className="v2page">
        <SectionSkeleton variant="reader" label={label} />
      </main>
    </div>
  );
  const inviteCapsule =
    reserved && reserved.handle === name.toLowerCase() ? (
      <button type="button" className="gd-invite-pill" onClick={() => go("/passport/welcome?stage=passport")}>
        <span className="gd-invite-emblem" aria-hidden="true">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" aria-hidden="true">
            <path d="M4.5 10L12 5l7.5 5H4.5z" strokeLinejoin="round" />
            <path d="M7.2 10v7.5M10.4 10v7.5M13.6 10v7.5M16.8 10v7.5" strokeLinecap="round" />
            <path d="M5 17.8h14" strokeLinecap="round" />
          </svg>
        </span>
        <span className="gd-invite-url">{`${reserved.host}/@${name.toLowerCase()}`}</span>
        <span className="gd-invite-cta">{reserved.label}</span>
      </button>
    ) : null;
  if (readers) {
    return (
      <div className="ui-root">
        {renderSlot("garden.reader", { sub: slug === "" ? name : `${name}/${slug}` }, { fallback: readerShell })}
        {inviteCapsule}
      </div>
    );
  }
  void words;
  if (!waited) {
    return (
      <>
        {readerShell}
        {inviteCapsule}
      </>
    );
  }
  return (
    <div className="kit">
      <TreeView view={none(name.toLowerCase())} report={report} after={after} />
      {inviteCapsule}
    </div>
  );
}

export function noGarden(name: string, line: string, home?: { readonly label: string; readonly go: () => void }): View {
  return ui.page({ title: `@${name}` }, ui.empty(line, home ? ui.button(home.label, home.go, { tone: "accent" }) : undefined));
}
