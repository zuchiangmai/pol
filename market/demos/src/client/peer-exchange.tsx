import { containsTelegramToken } from "@pol/contract/svc/telegram";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { Fragment, useState } from "react";
import type { DemosBot, DemosSnapshot } from "../model.ts";
import { type CollaborationTurn, type PeerExchangeRound, parseEventJson } from "../turns.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosFace, type DemosTranslator } from "./shared.ts";

export function PeerExchange({
  turn,
  snap,
  t,
  parent,
  stop,
  onContinue,
}: {
  turn: CollaborationTurn;
  snap: DemosSnapshot;
  t: DemosTranslator;
  parent: string;
  stop: DemosFace["stop"];
  onContinue?: ((peer: DemosBot, rounds: readonly PeerExchangeRound[]) => void) | undefined;
}) {
  const [stopping, setStopping] = useState(false);
  const [opened, setOpened] = useState<string>();
  const current = snap.activeBot;
  const viewer = { owner: snap.me, bot: current.id };
  if (!snap.me || snap.scope !== "self" || current.scope !== "self" || !turn.visible(viewer)) return null;
  const child = turn.child
    ? snap.libraryTasks.find(
        (task) =>
          task.job === turn.child &&
          task.owner === snap.me &&
          task.bot === current.id &&
          task.scope === "self" &&
          (task.state === "queued" || task.state === "running"),
      )
    : undefined;
  const rawLink =
    child?.recapProvenance?.triggerJson ??
    child?.entries?.find((e) => e.kind === "routine")?.data ??
    child?.events.find((e) => e.kind === "routine")?.data;
  const info = rawLink ? parseEventJson(rawLink) : undefined;
  const running = child && info?.parentJob === parent && info?.manual === true && info?.peerWork ? child.job : undefined;
  return (
    <div className="dm-participants">
      {turn.participants.map(({ bot, name, status }) => {
        const member = snap.bots.find((b) => b.scope === "self" && b.id === bot);
        const displayName = name && name !== bot ? name : member ? botTitleOf(member, t) : name;
        const source = botTitleOf(current, t);
        const allowed = Boolean(member && !member.restored && !current.restored);
        const exchange = allowed ? turn.read(bot, viewer) : undefined;
        const rounds = allowed ? (turn.readTurns?.(bot, viewer) ?? (exchange ? [exchange] : undefined)) : undefined;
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
        if (
          !exchange ||
          !rounds?.length ||
          containsTelegramToken(exchange.request) ||
          containsTelegramToken(exchange.answer) ||
          rounds.some((round) => containsTelegramToken(round.request) || containsTelegramToken(round.answer))
        )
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
                <div className="dm-exchange" data-exchange-sheet={bot} data-exchange-turns={rounds.length}>
                  <div className="dm-exchange-head">
                    <span className="dm-badge">{t("View-only")}</span>
                  </div>
                  {(() => {
                    const seenKeys = new Map<string, number>();
                    return rounds.map((round, idx) => {
                      const baseKey = `${round.request}\n${round.answer}`;
                      const occurrence = (seenKeys.get(baseKey) ?? 0) + 1;
                      seenKeys.set(baseKey, occurrence);
                      const roundKey = `${baseKey}:${occurrence}`;
                      const isLast = idx === rounds.length - 1;
                      return (
                        <Fragment key={roundKey}>
                          {round.request ? (
                            <section data-exchange-role="source">
                              <strong>
                                <BotAvatar bot={current} className="dm-participant-avatar" />
                                <bdi>{source}</bdi>
                              </strong>
                              <p dir="auto">{round.request}</p>
                            </section>
                          ) : null}
                          {round.answer || isLast ? (
                            <section data-exchange-role="peer">
                              <strong>
                                {member && <BotAvatar bot={member} className="dm-participant-avatar" />}
                                <bdi>{displayName}</bdi>
                              </strong>
                              <p dir="auto">{round.answer || statusText}</p>
                            </section>
                          ) : null}
                        </Fragment>
                      );
                    });
                  })()}
                  {(member && onContinue && !snap.cityClosed) || running ? (
                    <div className="dm-exchange-foot">
                      {member && onContinue && !snap.cityClosed ? (
                        <Button
                          type="button"
                          variant="primary"
                          data-continue-together={bot}
                          onClick={() => {
                            setOpened(undefined);
                            onContinue(member, rounds);
                          }}
                        >
                          {t("Continue Together")}
                        </Button>
                      ) : null}
                      {running ? (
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
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </Sheet>
            )}
          </div>
        );
      })}
    </div>
  );
}
