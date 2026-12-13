import { type ReactNode, useId, useState } from "react";
import type { DemosToolGroupTurn } from "../turns.ts";
import { Markdown } from "./markdown.tsx";
import type { DemosTranslator } from "./shared.ts";

export function Activity({
  group,
  t,
  children,
}: {
  readonly group: DemosToolGroupTurn;
  readonly t: DemosTranslator;
  readonly children?: ReactNode;
}): ReactNode {
  const [expanded, setExpanded] = useState(false);
  const panel = useId();
  const count = group.traces.filter((entry) => entry.kind === "call").length;
  return (
    <div className="dm-activity">
      <button
        type="button"
        className="dm-activity-toggle"
        aria-expanded={expanded}
        aria-controls={panel}
        onClick={() => setExpanded(!expanded)}
      >
        {children ?? (
          <span>
            {t("Activity")}
            {count > 0 ? ` · ${count}` : null}
          </span>
        )}
      </button>
      <div id={panel} hidden={!expanded} className="dm-activity-log">
        {expanded
          ? group.traces.map((entry) =>
              entry.kind === "note" ? (
                <div key={entry.id} className="dm-activity-note" dir="auto">
                  <Markdown text={entry.text} citations={entry.citations} t={t} />
                </div>
              ) : (
                <details key={entry.id} className="dm-trace-details">
                  <summary className="dm-trace-pill">
                    <span className="dm-trace-dot" data-ok={entry.pending ? "pending" : String(entry.ok)} />
                    <span className="dm-trace-name">{entry.tool}</span>
                    {entry.outputSummary || entry.inputSummary ? (
                      <span className="dm-trace-summary" dir="auto">
                        · {entry.outputSummary || entry.inputSummary}
                      </span>
                    ) : null}
                  </summary>
                  <div className="dm-trace-panel">
                    {entry.inputJson && entry.inputJson !== "{}" ? <pre className="dm-code">{entry.inputJson}</pre> : null}
                    {entry.outputJson && entry.outputJson !== "{}" ? <pre className="dm-code">{entry.outputJson}</pre> : null}
                  </div>
                </details>
              ),
            )
          : null}
      </div>
    </div>
  );
}
