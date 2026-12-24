import { domain } from "@pol/locale/words";
import type { ReactNode } from "react";
import type { Deps } from "../deps.ts";
import { Failed } from "../parts.tsx";
import { useCvd } from "./cvd-data.ts";
import { CvdBoardCard, hasBoardCard } from "./cvd-page.tsx";
import { SleepCardView, useSleepBoard } from "./sleep-card.tsx";
import { localToday } from "./sleep-today.ts";

const t = domain("health");

type BoardCard = { key: "sleep" | "cvd" | "unread"; node: ReactNode; full?: boolean };

export function Board({
  deps,
  go,
  stamp,
  on,
  reload,
  children,
}: {
  deps: Pick<Deps, "db" | "profile">;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  reload: () => void;
  children: (cards?: BoardCard[]) => ReactNode;
}) {
  const sleep = useSleepBoard(deps, stamp, on);
  const cvd = useCvd(deps, stamp, on);
  if (!on) return children();
  const noSleep = sleep.failed && !sleep.board;
  return children([
    {
      key: "sleep",
      node: noSleep ? null : <SleepCardView board={sleep.board ?? null} today={localToday(sleep.now)} go={go} />,
      full: !!sleep.board?.sources.length,
    },
    { key: "cvd", node: cvd.view && hasBoardCard(cvd.view) ? <CvdBoardCard view={cvd.view} go={go} /> : null },
    {
      key: "unread",
      node: noSleep || (cvd.failed && !cvd.view) ? <Failed title={t("Can’t read the data.")} retry={reload} /> : null,
    },
  ]);
}
