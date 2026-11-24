// A resident's page at /@name, or /@name/<page>: what an app here draws for
// that name in the place this page leaves for it (花园's reader, in V0.2's
// box, drawn afresh when the words change), and nothing of the city's around
// it (owner 2026-11-22: the person's site, as little of the city as can be).
// Until an app that reads it has had time to come up the page says only that
// it is opening; with none by then, a line that there is no garden to find.

import { ui } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import { decodedRest } from "@pol/contract/routes";
import type { View } from "@pol/contract/view";
import type { EntryProps } from "@pol/ui";
import { TreeView } from "@pol/ui-kit/tree";
import { Fragment, type ReactNode, useEffect, useState } from "react";
import "./person.css";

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

/** How long the page waits for an app that reads residents' pages to come up before it says there is none. */
const WAIT_MS = 15_000;

export function PersonPage({
  usePanelInfo,
  useWords,
  useReaders,
  renderSlot,
  none,
  report,
  t,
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
      <div className="ui-root v02">
        <Fragment key={words}>{renderSlot("garden.reader", { sub: slug === "" ? name : `${name}/${slug}` }, { fallback: null })}</Fragment>
      </div>
    );
  }
  // Apps come up one by one, 花园 among them: until it has had time to, the page only says it is opening.
  if (!waited) {
    return (
      <p className="person-opening" aria-live="polite">
        {t("正在打开")}
      </p>
    );
  }
  return (
    <div className="kit">
      <TreeView view={none(name.toLowerCase())} report={report} after={after} />
    </div>
  );
}

/** The line for a name no app here draws, as a tree the kernel draws (a page titled @name, with one empty line). */
export function noGarden(name: string, line: string): View {
  return ui.page({ title: `@${name}` }, ui.empty(line));
}
