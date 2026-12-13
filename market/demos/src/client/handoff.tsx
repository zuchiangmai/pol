import type { ReactNode } from "react";
import type { DemosHandoffTurn } from "../handoffs.ts";
import type { DemosBot } from "../model.ts";
import { Markdown } from "./markdown.tsx";
import { botTitleOf, type DemosTranslator } from "./shared.ts";

export interface HandoffTarget {
  readonly bot: string;
  readonly job: string;
  readonly output?: string;
}

interface HandoffProps {
  readonly turn: DemosHandoffTurn;
  readonly bots: readonly DemosBot[];
  readonly clock: string;
  readonly onOpen: (target: HandoffTarget) => void;
  readonly t: DemosTranslator;
}

export function Handoff({ turn, bots, clock, onOpen, t }: HandoffProps): ReactNode {
  const outgoing = turn.direction === "outgoing";
  const peer = outgoing ? turn.toBot : turn.fromBot;
  const bot = bots.find((item) => item.id === peer);
  const name = bot ? botTitleOf(bot, t) : t("Bot unavailable");
  const job = outgoing ? turn.toJob : turn.fromJob;
  const state = outgoing ? turn.state : undefined;
  const label = outgoing ? t("Handed off to") : t("Handoff from");
  const link = `${label} · ${name}`;
  const summary = !outgoing || state === "done" ? turn.summary : "";
  const status = () => {
    switch (state) {
      case "running":
        return t("Working on it");
      case "waiting_approval":
        return t("Needs Your Input");
      case "done":
        return summary ? "" : t("Task completed");
      case "failed":
        return t("Failed");
      case "stopped":
        return t("Stopped");
    }
  };
  return (
    <div className="dm-handoff" data-handoff-state={state}>
      <div className="dm-handoff-line">
        {job && bot && state !== "waiting_approval" ? (
          <button
            type="button"
            className="dm-mini-link"
            data-handoff-open=""
            aria-label={t("Open {name}", { name })}
            onClick={() => onOpen({ job, bot: peer })}
          >
            {link}
          </button>
        ) : (
          <span>{link}</span>
        )}
        {status() ? (
          state === "waiting_approval" && job && bot ? (
            <button type="button" className="dm-pill-btn" data-handoff-open="" onClick={() => onOpen({ job, bot: peer })}>
              {status()}
            </button>
          ) : (
            <span role="status">{status()}</span>
          )
        ) : null}
        {clock ? <span>{clock}</span> : null}
      </div>
      {turn.ask && turn.ask !== summary ? (
        <div className="dm-handoff-ask" dir="auto">
          {turn.ask}
        </div>
      ) : null}
      {summary ? <Markdown text={summary} t={t} /> : null}
      {outgoing && bot && turn.deliverableIds.length > 0 ? (
        <div className="dm-acts">
          {turn.deliverableIds.map((output, index) => (
            <button
              type="button"
              key={output}
              className="dm-pill-btn"
              data-handoff-output=""
              onClick={() => onOpen({ job: turn.toJob, bot: peer, output })}
            >
              {t("Open Result")}
              {turn.deliverableIds.length > 1 ? ` ${index + 1}` : ""}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
