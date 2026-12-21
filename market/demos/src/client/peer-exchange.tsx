import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { Sheet } from "@pol/ui-kit/sheet";
import { useState } from "react";
import type { DemosSnapshot } from "../model.ts";
import type { CollaborationTurn } from "../turns.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosTranslator } from "./shared.ts";

export function PeerExchange({ turn, snap, t }: { turn: CollaborationTurn; snap: DemosSnapshot; t: DemosTranslator }) {
  const [opened, setOpened] = useState<string>();
  const current = snap.activeBot;
  const viewer = { owner: snap.me, bot: current.id };
  if (!snap.me || snap.scope !== "self" || current.scope !== "self" || !turn.visible(viewer)) return null;
  return (
    <div className="dm-participants">
      {turn.participants.map(({ bot, name, status }) => {
        const member = snap.bots.find((b) => b.scope === "self" && b.id === bot);
        const source = botTitleOf(current, t);
        const exchange = member && !member.restored && !current.restored ? turn.read(bot, viewer) : undefined;
        const statusText =
          status === "working"
            ? t("Working…")
            : status === "waiting"
              ? t("Waiting")
              : status === "completed"
                ? t("replied", { $ctx: "Reply on a note: follows the replier's name" })
                : status === "aborted"
                  ? t("Stopped")
                  : status === "skipped"
                    ? t("Skipped")
                    : t("Failed");
        const label = (
          <>
            {member && <BotAvatar bot={member} className="dm-participant-avatar" />}
            <bdi>{name}</bdi>
            {statusText}
          </>
        );
        if (!exchange || containsTelegramToken(exchange.request) || containsTelegramToken(exchange.answer))
          return (
            <span className="dm-participant" key={bot} data-state={status}>
              {label}
            </span>
          );
        return (
          <div key={bot}>
            <button type="button" className="dm-participant" data-state={status} aria-haspopup="dialog" onClick={() => setOpened(bot)}>
              {label}
              <DrawerIcon icon="chevron" />
            </button>
            {opened === bot && (
              <Sheet
                open
                title={[source, name].join(" · ")}
                closeLabel={t("Close")}
                onOpenChange={(open) => {
                  if (!open) setOpened(undefined);
                }}
                className="dm-peer-sheet"
              >
                <div className="dm-exchange">
                  {exchange.request && (
                    <section>
                      <strong>
                        <BotAvatar bot={current} className="dm-participant-avatar" />
                        <bdi>{source}</bdi>
                      </strong>
                      <p dir="auto">{exchange.request}</p>
                    </section>
                  )}
                  <section>
                    <strong>
                      {member && <BotAvatar bot={member} className="dm-participant-avatar" />}
                      <bdi>{name}</bdi>
                    </strong>
                    <p dir="auto">{exchange.answer || statusText}</p>
                  </section>
                </div>
              </Sheet>
            )}
          </div>
        );
      })}
    </div>
  );
}
