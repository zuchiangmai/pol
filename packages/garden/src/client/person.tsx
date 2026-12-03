import { ui } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import { decodedRest } from "@pol/contract/routes";
import type { View } from "@pol/contract/view";
import type { EntryProps } from "@pol/ui";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { TreeView } from "@pol/ui-kit/tree";
import { type ReactNode, useEffect, useState } from "react";

/** A resident's name and the page within their site, from what follows /@, each part decoded. */
export function personAt(rest: string): { readonly name: string; readonly slug: string } {
  const [name = "", slug = ""] = rest.split("/").map(decodedRest);
  return { name, slug };
}

/** What the page is given: the words' revision, whether an app reads residents' pages, and the line for no garden. */
export interface PersonFace {
  readonly hooks: {
    readonly words: Source<number>;
    readonly readers: Source<boolean>;
  };
  /** Accessible label for the fallback desktop back button while waiting on a reader app. */
  readonly backLabel?: () => string;
  /** Fallback view when no app renders the requested handle, using the V0.2 reader message from the `os` domain. */
  readonly none: (name: string) => View;
  readonly report: (err: unknown) => void;
}

const after = (): void => {};

const WAIT_MS = 15_000;

export function PersonPage({
  usePanelInfo,
  useWords,
  useReaders,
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
  if (readers) {
    return (
      <div className="ui-root">
        {renderSlot("garden.reader", { sub: slug === "" ? name : `${name}/${slug}` }, { fallback: readerShell })}
      </div>
    );
  }
  void words;
  if (!waited) {
    return readerShell;
  }
  return (
    <div className="kit">
      <TreeView view={none(name.toLowerCase())} report={report} after={after} />
    </div>
  );
}

/** The line for a name no app here draws, as a tree the kernel draws (a page titled @name, with one empty line). */
export function noGarden(name: string, line: string, home?: { readonly label: string; readonly go: () => void }): View {
  return ui.page({ title: `@${name}` }, ui.empty(line, home ? ui.button(home.label, home.go, { tone: "accent" }) : undefined));
}
