import { domain } from "@pol/locale/words";
import { HeartPulse } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { localToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { CanteenCard } from "../meals/canteen-page.tsx";
import { HOME_MEALS } from "../meals/home.ts";
import { MealsCard, MealsRow } from "../meals/meals-card.tsx";
import { type MealsBoard, useMealsBoard } from "../meals/meals-data.ts";
import { Failed, RowButton } from "../parts.tsx";
import { riskText } from "./cvd-card.tsx";
import { type CvdView, useCvd } from "./cvd-data.ts";
import { CvdBoardCard } from "./cvd-page.tsx";
import { type SleepBoard, SleepCardView, SleepRow, useSleepBoard } from "./sleep-card.tsx";

const t = domain("health");

type BoardCard = { key: "sleep" | "unread" | "meals"; node: ReactNode; row?: ReactNode; full?: boolean };

export function Board({
  deps,
  go,
  stamp,
  on,
  reload,
  last,
  lastMeals,
  children,
}: {
  deps: Pick<Deps, "db" | "profile" | "meals" | "canteen">;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  reload: () => void;
  last?: RefObject<SleepBoard | null>;
  lastMeals?: RefObject<MealsBoard | null>;
  children: (cards?: BoardCard[], heart?: CvdView | null, sleep?: SleepBoard | null, meals?: MealsBoard | null) => ReactNode;
}) {
  const sleep = useSleepBoard(deps, stamp, on, last);
  const cvd = useCvd(deps, stamp, on);
  const meals = useMealsBoard(deps.meals, deps.db, stamp, on && HOME_MEALS, lastMeals);
  if (!on) return children();
  const noSleep = sleep.failed && !sleep.board;
  const food = HOME_MEALS ? meals.board : null;
  return children(
    [
      ...(food?.last
        ? [
            {
              key: "meals" as const,
              node: food.latest ? <MealsCard board={food} today={meals.today} go={go} /> : null,
              row: <MealsRow board={food} today={meals.today} go={go} />,
              full: !!food.latest,
            },
          ]
        : food && deps.canteen
          ? [{ key: "meals" as const, node: <CanteenCard go={go} /> }]
          : []),
      {
        key: "sleep",
        node: noSleep ? null : <SleepCardView board={sleep.board ?? null} today={localToday(sleep.now)} go={go} />,
        row: noSleep ? null : <SleepRow board={sleep.board ?? null} go={go} />,
        full: !!sleep.board?.sources.length,
      },
      {
        key: "unread",
        node:
          noSleep || (meals.failed && !food) || (cvd.failed && !cvd.view) ? (
            <Failed title={t("Can’t read the data.")} retry={reload} />
          ) : null,
      },
    ],
    cvd.view ?? (cvd.failed ? null : undefined),
    sleep.failed && !sleep.board ? null : sleep.board,
    meals.failed && !food ? null : food,
  );
}

export function WithHeart({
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
  children: (card: ReactNode | undefined) => ReactNode;
}) {
  const { view, failed, reload } = useCvd(deps, stamp, on);
  if (view) return children(<CvdBoardCard view={view} go={go} />);
  return children(failed ? <Failed title={t("Can’t read the data.")} retry={reload} /> : undefined);
}

export function RiskRow({ view, go }: { view: CvdView; go: (path: string) => void }) {
  return (
    <RowButton
      icon={<HeartPulse />}
      label={t("Cardiovascular risk")}
      note={view.result.kind === "risk" ? t("10-year risk estimate") : undefined}
      value={riskText(view)}
      onClick={() => go("health/cvd")}
    />
  );
}
