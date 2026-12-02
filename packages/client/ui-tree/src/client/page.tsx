import type { Source } from "@pol/app-kit/source";
import type { View } from "@pol/contract/view";
import type { EntryProps, ShellFactories } from "@pol/ui";
import { ShellPage } from "@pol/ui-kit/page-bar";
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

/** Face handed to a bridged third-party companion slot rendered inside a dsh React host slot. */
export interface CompanionFace {
  readonly hooks: { readonly revision: Source<number>; readonly words: Source<number> };
  readonly draw: (owner: Readonly<Record<string, unknown>>) => readonly View[];
  readonly report: (err: unknown) => void;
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
  useWords((n) => n);
  const barProps = head(info);
  return (
    <ShellPage bar={renderFactorySlot("city.bar", barProps)} line={renderFactorySlot("city.line", {})}>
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
    </ShellPage>
  );
}

export function CompanionTreeSlot(props: EntryProps<"shell.overlay", CompanionFace>): ReactNode {
  const { useRevision, useWords, draw, report, after } = props;
  useRevision((n) => n);
  useWords((n) => n);
  const entries = new Map<string, unknown>(Object.entries(props));
  const owner: Record<string, unknown> = {};
  for (const key of ["sub", "variant", "section", "place", "home", "city"]) {
    if (entries.has(key)) owner[key] = entries.get(key);
  }
  const views = draw(owner);
  if (views.length === 0) return null;
  return (
    <div className="kit">
      {views.map((view, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: declarative slot entries render in registration order
        <TreeView key={i} view={view} report={report} after={after} />
      ))}
    </div>
  );
}
