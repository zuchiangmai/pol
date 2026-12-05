import type { EntryProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import type {} from "@pol/ui-widgets/model";
import type { ReactNode } from "react";
import type { Board, BoardNotice } from "../model.ts";
import "./card.css";

/** What the board's widget on the home reads: the board and the minute. */
export interface BulletinCardFace {
  readonly hooks: { readonly board: Source<Board>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", BulletinCardFace, never, "bulletin">;

/** What 最新公告 says: the newest notice, and how many others the board shows. */
export interface Latest {
  readonly lead: BoardNotice | undefined;
  readonly more: number;
}

/** The newest of the board's notices (they come newest first) and how many more there are. */
export function latestOf(notices: readonly BoardNotice[]): Latest {
  return { lead: notices[0], more: Math.max(0, notices.length - 1) };
}

/** The board's newest notice in large type, with how long ago it was put up and how many more there are. */
export function BulletinCard({ mark, name, useBoard, useNow, t }: Props): ReactNode {
  const notices = useBoard((board) => board.notices);
  const loaded = useBoard((board) => board.loaded !== false);
  const now = useNow((at) => at);
  const { lead, more } = latestOf(notices);
  const foot = lead ? [fmt.ago(lead.at, now), more > 0 ? t("{n} more", { n: more }) : ""].filter(Boolean).join(" · ") : "";
  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/bulletin" />
      <a className="bb-w-lead" href="/bulletin">
        {lead ? (
          <span className="bb-w-text">{lead.body.text}</span>
        ) : loaded ? (
          <span className="bb-w-none">{t("No notices yet")}</span>
        ) : null}
        {foot !== "" ? <span className="bb-w-foot">{foot}</span> : null}
      </a>
    </DeskCard>
  );
}
