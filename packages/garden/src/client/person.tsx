// A resident's page at /@name, or /@name/<page>: what an app here draws for
// that name in the place this page leaves for it (花园's reader, in V0.2's
// box, drawn afresh when the words change), else a line that there is no
// garden to find, under the way back to the city.

import { ui } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import type { View } from "@pol/device";
import type { EntryProps } from "@pol/ui";
import { TreeView } from "@pol/ui/tree";
import { decodedRest } from "@pol/ui-layout/routes";
import { Fragment, type ReactNode } from "react";
import "./person.css";

/** A resident's name and the page within their site, from what follows /@, each part decoded. */
export function personAt(rest: string): { readonly name: string; readonly slug: string } {
  const [name = "", slug = ""] = rest.split("/").map(decodedRest);
  return { name, slug };
}

/** What the page is given: the words' revision, whether an app reads residents' pages, and the line for no garden. */
export interface PersonFace {
  readonly hooks: { readonly words: Source<number>; readonly readers: Source<boolean> };
  /** The line for a name no app here draws: said as V0.2's reader said it (os: 未找到花园), so its translations apply. */
  readonly none: (name: string) => View;
  readonly report: (err: unknown) => void;
}

const after = (): void => {};

export function PersonPage({
  usePanelInfo,
  useWords,
  useReaders,
  useCity,
  renderSlot,
  none,
  report,
  t,
}: EntryProps<"main", PersonFace, "garden.reader", "pol-shell">): ReactNode {
  const rest = usePanelInfo((value) => value.rest);
  const words = useWords((n) => n);
  const readers = useReaders((value) => value);
  const city = useCity((value) => value.name);
  const { name, slug } = personAt(rest);
  if (readers) {
    return (
      <div className="ui-root v02">
        <Fragment key={words}>{renderSlot("garden.reader", { sub: slug === "" ? name : `${name}/${slug}` }, { fallback: null })}</Fragment>
      </div>
    );
  }
  return (
    <>
      <p>
        <a href="/" className="back">
          {city || t("本城")}
        </a>
      </p>
      <div className="kit">
        <TreeView view={none(name.toLowerCase())} report={report} after={after} />
      </div>
    </>
  );
}

/** The line for a name no app here draws, as a tree the kernel draws (a page titled @name, with one empty line). */
export function noGarden(name: string, line: string): View {
  return ui.page({ title: `@${name}` }, ui.empty(line));
}
