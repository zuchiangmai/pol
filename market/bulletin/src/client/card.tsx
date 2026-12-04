import type { EntryProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import type {} from "@pol/ui-desk/model";
import { DeskCard, DeskCardLead, type DeskCardRow, DeskCardRows } from "@pol/ui-kit/desk-card";
import type { ReactNode } from "react";
import type { Board } from "../model.ts";

/** What the board's card on the desktop reads: the board. */
export interface BulletinCardFace {
  readonly hooks: { readonly board: Source<Board> };
}

type Props = EntryProps<"desk.widget", BulletinCardFace, never, "bulletin">;

const CARD_NOTICES = 3;

/** The board's newest notice, and at a larger size the two before it. */
export function BulletinCard({ size, useBoard, t }: Props): ReactNode {
  const notices = useBoard((board) => board.notices);
  const loaded = useBoard((board) => board.loaded !== false);
  const lead = notices[0];
  if (lead === undefined) {
    return (
      <DeskCard>
        <DeskCardLead href="/bulletin" meta={loaded ? t("No notices yet") : undefined} />
      </DeskCard>
    );
  }
  const rows = notices
    .slice(1, CARD_NOTICES)
    .map((notice): DeskCardRow => ({ key: notice.id, href: "/bulletin", title: notice.body.text, note: fmt.stamp(notice.at) }));
  return (
    <DeskCard split={size === "medium"}>
      <DeskCardLead href="/bulletin" kicker={fmt.stamp(lead.at)} body={lead.body.text} />
      {size === "small" ? null : <DeskCardRows rows={rows} />}
    </DeskCard>
  );
}
