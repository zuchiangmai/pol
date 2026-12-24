import type { ReactNode } from "react";
import type { Deps } from "../deps.ts";
import { useCvd } from "./cvd-data.ts";
import { CvdBoardCard, hasBoardCard } from "./cvd-page.tsx";
import { SleepCardView, useSleepBoard } from "./sleep-card.tsx";
import { localToday } from "./sleep-today.ts";

type BoardCard = { key: "sleep" | "cvd"; node: ReactNode; full?: boolean };

export function Board({
  deps,
  go,
  stamp,
  on,
  children,
}: {
  deps: Pick<Deps, "db" | "profile">;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  children: (cards?: BoardCard[]) => ReactNode;
}) {
  const sleep = useSleepBoard(deps, stamp, on);
  const { view } = useCvd(deps, stamp, on);
  if (!on) return children();
  return children([
    {
      key: "sleep",
      node: <SleepCardView board={sleep.board ?? null} today={localToday(sleep.now)} go={go} />,
      full: !!sleep.board?.sources.length,
    },
    { key: "cvd", node: view && hasBoardCard(view) ? <CvdBoardCard view={view} go={go} /> : null },
  ]);
}
