import { ui } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import { decodedRest } from "@pol/contract/routes";
import type { View } from "@pol/contract/view";
import type { EntryProps } from "@pol/ui";
import { PageSkeleton } from "@pol/ui-kit/page-state";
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
  /** The line for a name no app here draws: said as V0.2's reader said it (os: 未找到花园), so its translations apply. */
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
  if (readers) {
    return (
      <div className="ui-root">{renderSlot("garden.reader", { sub: slug === "" ? name : `${name}/${slug}` }, { fallback: null })}</div>
    );
  }
  void words;
  if (!waited) {
    return <PageSkeleton variant="reader" label={`@${name}`} />;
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
