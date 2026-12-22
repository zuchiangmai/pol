import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { useState } from "react";
import type { DemosSnapshot } from "../model.ts";
import { type CollaborationTurn, parseEventJson } from "../turns.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosFace, type DemosTranslator } from "./shared.ts";

export function PeerExchange({
  turn,
  snap,
  t,
  parent,
  stop,
}: {
  turn: CollaborationTurn;
  snap: DemosSnapshot;
  t: DemosTranslator;
  parent: string;
  stop: DemosFace["stop"];
}) {
  const [stopping, setStopping] = useState(false);
  const [opened, setOpened] = useState<string>();
  const current = snap.activeBot;
  const viewer = { owner: snap.me, bot: current.id };
  if (!snap.me || snap.scope !== "self" || current.scope !== "self" || !turn.visible(viewer)) return null;
  const child =
    turn.child &&
    snap.libraryTasks.find(
      (task) =>
        task.job === turn.child &&
        task.owner === snap.me &&
        task.bot === current.id &&
        task.scope === "self" &&
        (task.state === "queued" || task.state === "running"),
    );
  const link = child && child.events.find((e) => e.kind === "routine");
  const info = link ? parseEventJson(link.data) : undefined;
  const running = child && info?.parentJob === parent && info?.manual === true && info?.peerWork ? child.job : undefined;
  return (
    <div className="dm-participants">
      {turn.participants.map(({ bot, name, status }) => {
        const member = snap.bots.find((b) => b.scope === "self" && b.id === bot);
        const displayName = name && name !== bot ? name : member ? botTitleOf(member, t) : name;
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
            <bdi>{displayName}</bdi>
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
            {turn.unsummarized && exchange.answer && (
              <p className="dm-peer-fallback" dir="auto">
                {exchange.answer}
              </p>
            )}
            {opened === bot && (
              <Sheet
                open
                title={[source, displayName].join(" · ")}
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
                      <bdi>{displayName}</bdi>
                    </strong>
                    <p dir="auto">{exchange.answer || statusText}</p>
                  </section>
                  {running && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={stopping}
                      onClick={async () => {
                        setStopping(true);
                        try {
                          const response = await stop(running);
                          if (response.ok) setOpened(undefined);
                        } finally {
                          setStopping(false);
                        }
                      }}
                    >
                      {t("Stop Task")}
                    </Button>
                  )}
                </div>
              </Sheet>
            )}
          </div>
        );
      })}
    </div>
  );
}
