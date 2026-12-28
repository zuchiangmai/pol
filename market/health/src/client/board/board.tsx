import { domain } from "@pol/locale/words";
import { HeartPulse } from "lucide-react";
import type { ReactNode, RefObject } from "react";
import { localToday } from "../day.ts";
import type { Deps } from "../deps.ts";
import { Failed, RowButton } from "../parts.tsx";
import { riskText } from "./cvd-card.tsx";
import { type CvdView, useCvd } from "./cvd-data.ts";
import { CvdBoardCard } from "./cvd-page.tsx";
import { type SleepBoard, SleepCardView, SleepRow, useSleepBoard } from "./sleep-card.tsx";

const t = domain("health");

type BoardCard = { key: "sleep" | "unread"; node: ReactNode; row?: ReactNode; full?: boolean };

export function Board({
  deps,
  go,
  stamp,
  on,
  reload,
  last,
  children,
}: {
  deps: Pick<Deps, "db" | "profile">;
  go: (path: string) => void;
  stamp: number;
  on: boolean;
  reload: () => void;
  last?: RefObject<SleepBoard | null>;
  children: (cards?: BoardCard[], heart?: CvdView | null, sleep?: SleepBoard | null) => ReactNode;
}) {
  const sleep = useSleepBoard(deps, stamp, on, last);
  const cvd = useCvd(deps, stamp, on);
  if (!on) return children();
  const noSleep = sleep.failed && !sleep.board;
  return children(
    [
      {
        key: "sleep",
        node: noSleep ? null : <SleepCardView board={sleep.board ?? null} today={localToday(sleep.now)} go={go} />,
        row: noSleep ? null : <SleepRow board={sleep.board ?? null} go={go} />,
        full: !!sleep.board?.sources.length,
      },
      {
        key: "unread",
        node: noSleep || (cvd.failed && !cvd.view) ? <Failed title={t("Can’t read the data.")} retry={reload} /> : null,
      },
    ],
    cvd.view ?? (cvd.failed ? null : undefined),
    sleep.failed && !sleep.board ? null : sleep.board,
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
