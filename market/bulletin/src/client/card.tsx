import type { EntryProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { DeskCard, DeskHead } from "@pol/ui-kit/desk-card";
import type {} from "@pol/ui-widgets/model";
import type { ReactNode } from "react";
import type { Board, BoardNotice } from "../model.ts";
import "./card.css";

export interface BulletinCardFace {
  readonly hooks: { readonly board: Source<Board>; readonly now: Source<number> };
}

type Props = EntryProps<"desk.widget", BulletinCardFace, never, "bulletin">;
type QuickProps = EntryProps<"desk.quick", BulletinCardFace, never, "bulletin">;

export const READER_NOTICES = 5;

export interface Latest {
  readonly lead: BoardNotice | undefined;
  readonly more: number;
}

export function latestOf(notices: readonly BoardNotice[]): Latest {
  return { lead: notices[0], more: Math.max(0, notices.length - 1) };
}

export function recentNotices(notices: readonly BoardNotice[], limit = READER_NOTICES): readonly BoardNotice[] {
  return notices.slice(0, Math.max(0, limit));
}

export function BulletinCard({ mark, name, useBoard, useNow, t }: Props): ReactNode {
  const notices = useBoard((board) => board.notices);
  const loaded = useBoard((board) => board.loaded !== false);
  const now = useNow((at) => at);
  const { lead, more } = latestOf(notices);
  const foot = lead ? [fmt.ago(lead.at, now), more > 0 ? t("{n} more", { n: more }) : ""].filter(Boolean).join(" · ") : "";
  const aside = lead ? <span className="bb-w-pin">{t("Pinned")}</span> : undefined;
  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/bulletin" aside={aside} />
      <a className="bb-w-lead" href="/bulletin" data-empty={lead ? undefined : ""}>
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

export function BulletinQuick({ go, useBoard, useNow, t }: QuickProps): ReactNode {
  const notices = useBoard((board) => board.notices);
  const now = useNow((at) => at);
  const shown = recentNotices(notices);

  return (
    <div className="bb-q">
      {shown.length > 0 ? (
        <div className="bb-q-list">
          {shown.map((item, idx) => (
            <article key={item.id} className="bb-q-item" data-pinned={idx === 0 ? "" : undefined}>
              <div className="bb-q-meta">
                <span>{fmt.ago(item.at, now)}</span>
                {idx === 0 ? <span className="bb-w-pin">{t("Pinned")}</span> : null}
              </div>
              <p className="bb-q-body" dir="auto">
                {item.body.text}
              </p>
            </article>
          ))}
        </div>
      ) : (
        <p className="bb-w-none">{t("No notices yet")}</p>
      )}
      <div className="bb-q-foot">
        <button type="button" className="bb-q-open" onClick={() => go("/bulletin")}>
          {t("Open Bulletin ↗")}
        </button>
      </div>
    </div>
  );
}
