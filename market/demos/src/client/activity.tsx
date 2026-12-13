import { type ReactNode, useId, useState } from "react";
import { activityLabelKey, type DemosToolGroupTurn } from "../turns.ts";
import { type DemosTranslator, liveActivityLabel } from "./shared.ts";

function summaries(group: DemosToolGroupTurn) {
  const rows: { key: string; label: string; status: "pending" | "done" | "failed"; count: number }[] = [];
  for (const call of group.traces) {
    const label = activityLabelKey(call.tool);
    const status = call.pending ? "pending" : call.ok ? "done" : "failed";
    const previous = rows.at(-1);
    if (previous && previous.label === label && previous.status === status) previous.count++;
    else rows.push({ key: call.id, label, status, count: 1 });
  }
  return rows;
}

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
            {t("Activity")} · {group.traces.length}
          </span>
        )}
      </button>
      <ol id={panel} hidden={!expanded} className="dm-activity-log">
        {expanded
          ? summaries(group).map(({ key, label, status, count }) => (
              <li key={key}>
                <span aria-hidden="true" className="dm-trace-dot" data-ok={status === "pending" ? "pending" : String(status === "done")} />
                {liveActivityLabel(label, t)}
                {count > 1 ? ` · ${count}` : null}
                {status === "failed" ? ` · ${t("Failed")}` : null}
              </li>
            ))
          : null}
      </ol>
    </div>
  );
}
