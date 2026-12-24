import { type ReactNode, useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import { ReadFailed } from "../home.tsx";
import { useCvd } from "./cvd-data.ts";
import { CvdBoardCard, hasBoardCard } from "./cvd-page.tsx";
import { SleepCardView, useSleepBoard } from "./sleep-card.tsx";
import { localToday } from "./sleep-today.ts";

type Key = "sleep" | "cvd";
type BoardCard = { key: Key | "unread"; node: ReactNode; full?: boolean };

const ORDER_KEY = "board.order";

export function useBoardOrder(deps: Pick<Deps, "db">, stamp: number | undefined, on: boolean): [Key[], () => void] {
  const [order, setOrder] = useState<Key[]>(["sleep", "cvd"]);
  useEffect(() => {
    if (!on) return;
    let live = true;
    void stamp;
    void deps.db.rpc.getSettings({ keys: [ORDER_KEY] }).then(
      (s) => live && setOrder(String(s[ORDER_KEY]).startsWith("cvd") ? ["cvd", "sleep"] : ["sleep", "cvd"]),
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [deps, stamp, on]);
  const swap = () => {
    const next = [...order].reverse();
    setOrder(next);
    void deps.db.rpc.setSettings({ values: { [ORDER_KEY]: next.join(",") } }).catch(() => setOrder(order));
  };
  return [order, swap];
}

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
  const [order] = useBoardOrder(deps, stamp, on);
  if (!on) return children();
  const noSleep = sleep.failed && !sleep.board;
  const cards: Record<Key, BoardCard> = {
    sleep: {
      key: "sleep",
      node: noSleep ? null : <SleepCardView board={sleep.board ?? null} today={localToday(sleep.now)} go={go} />,
      full: !!sleep.board?.sources.length,
    },
    cvd: { key: "cvd", node: cvd.view && hasBoardCard(cvd.view) ? <CvdBoardCard view={cvd.view} go={go} /> : null },
  };
  const unread = noSleep || (cvd.failed && !cvd.view) ? <ReadFailed onReload={reload} /> : null;
  return children([...order.map((k) => cards[k]), { key: "unread", node: unread }]);
}
