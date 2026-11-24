// An installed app's page drawn from its data tree: the shell's bar (the way
// back, the app's name and mark: ui-city's factory city.bar) and the city's
// line under it (city.line), over the trees at the address, each drawn with
// TreeView.

import type { Source } from "@pol/app-kit/source";
import type { View } from "@pol/contract/view";
import type { EntryProps, ShellFactories } from "@pol/ui";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import { TreeView } from "@pol/ui-kit/tree";
import type { PanelInfo } from "@pol/ui-layout";
import type { ReactNode } from "react";
import "@pol/ui-kit/kiln.css";

export type TreeState = { readonly kind: "loading" } | { readonly kind: "trees"; readonly views: readonly View[] };

/** What a page of data trees is handed: the trees at its address, and the bar above them. */
export interface TreeFace {
  readonly hooks: { readonly trees: Source<TreeState>; readonly words: Source<number> };
  /** The shell's bar above the trees at an address, the city's line under it. */
  readonly head: (at: PanelInfo) => ShellFactories["city.bar"]["props"];
  readonly report: (err: unknown) => void;
  /** Once a callback of a tree has finished: drawn again with the app's new tree. */
  readonly after: () => void;
}

export function TreePage({
  usePanelInfo,
  useTrees,
  useWords,
  renderFactorySlot,
  head,
  report,
  after,
}: EntryProps<"main", TreeFace>): ReactNode {
  const info = usePanelInfo((value) => value);
  const state = useTrees((value) => value);
  // The bar says the page's name in the person's words: drawn again in new ones.
  useWords((n) => n);
  const barProps = head(info);
  return (
    <>
      {renderFactorySlot("city.bar", barProps)}
      {renderFactorySlot("city.line", {})}
      {state.kind === "loading" ? (
        <PageSkeleton label={barProps.title} />
      ) : (
        <div className="kit">
          {state.views.map((view, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: the trees are by position, as the DOM renderer matched them
            <TreeView key={i} view={view} report={report} after={after} />
          ))}
        </div>
      )}
    </>
  );
}
