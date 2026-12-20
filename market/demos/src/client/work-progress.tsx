import { cityWorkStatus } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { useEffect, useRef, useState } from "react";
import { assignedRecaps } from "../chat.ts";
import type { DemosSnapshot } from "../model.ts";
import type { WorkInbox } from "../work.ts";
import type { DemosProps } from "./shared.ts";
import { eventNeedsReview, taskNeedsReview } from "./work-attention.tsx";

type Props = Pick<DemosProps, "t" | "go"> & { data: WorkInbox; snap: DemosSnapshot; eventRef: string };

export function WorkProgress({ data, snap, eventRef, go, t }: Props) {
  const [expanded, setExpanded] = useState(false);
  const focused = data.editorial.find((item) => item.event === eventRef);
  const primary = snap.bots.find((bot) => bot.id === data.primary);
  const assigned = primary && snap.me ? assignedRecaps(snap.libraryTasks, snap.me, primary.id, eventRef) : [];
  const target = eventRef && focused?.canOpen && assigned.length === 1 ? assigned[0]?.href : undefined;
  const followed = useRef(false);
  useEffect(() => {
    if (!target || followed.current) return;
    followed.current = true;
    go(target);
  }, [target, go]);
  const taskLink = (task: WorkInbox["tasks"][number]) => {
    const room = data.items.find((item) => item.active && item.taskId === task.id);
    const href = room ? `/demos?room=${encodeURIComponent(room.id)}` : `/board?task=${encodeURIComponent(task.id)}`;
    const names = [...task.contributors, task.agent].join(" → ");
    const stage = task.stage === "Delivery" ? t("Delivery") : task.stage === "Review" ? t("Review") : task.stage;
    return (
      <button key={task.id} type="button" className="dm-work-task" onClick={() => go(href)}>
        {!task.event && <strong>{task.title}</strong>}
        <span>{[names, task.stage !== task.agent && stage].filter(Boolean).join(" · ")}</span>
        <span>{cityWorkStatus(t, task.status)}</span>
      </button>
    );
  };
  const taskRows = data.tasks
    .filter((task) => !task.event)
    .map((task) => ({
      id: `task:${task.id}`,
      updated: task.updatedAt,
      attention: taskNeedsReview(task),
      entry: taskLink(task),
    }));
  const eventRows = data.editorial
    .filter((item) => !eventRef || item.event === eventRef)
    .map((item) => {
      const related = data.tasks.filter((task) => task.event === item.event);
      const links = item.canOpen ? assigned.filter((link) => link.event === item.event) : [];
      return {
        id: `event:${item.event}`,
        attention: eventNeedsReview(item) || related.some(taskNeedsReview),
        updated: Math.max(item.updatedAt, ...related.map((task) => task.updatedAt)),
        entry: (
          <>
            <strong>{item.title}</strong>
            <dl>
              <div>
                <dt>{t("Replay agent")}</dt>
                <dd>{cityWorkStatus(t, item.replay)}</dd>
              </div>
              <div>
                <dt>{t("Assigning editor")}</dt>
                <dd>{cityWorkStatus(t, item.assignment)}</dd>
              </div>
            </dl>
            {related.map(taskLink)}
            {(item.href || links.length > 0 || (item.canOpen && !eventRef)) && (
              <div className="dm-work-row">
                {links.map((link) => (
                  <Button key={link.href} variant="ghost" onClick={() => go(link.href)}>
                    {links.length === 1 ? t("Open Task") : new Date(link.updated).toLocaleString()}
                  </Button>
                ))}
                {!links.length && item.canOpen && !eventRef && (
                  <Button variant="ghost" onClick={() => go(`/demos?work=1&eventRef=${encodeURIComponent(item.event)}`)}>
                    {t("Open Assistant")}
                  </Button>
                )}
                {item.href && (
                  <Button variant="ghost" onClick={() => go(item.href)}>
                    {t("Open Archive")}
                  </Button>
                )}
              </div>
            )}
          </>
        ),
      };
    });
  const rows = [...eventRows, ...(eventRef ? [] : taskRows)].sort(
    (a, b) => Number(b.attention) - Number(a.attention) || b.updated - a.updated,
  );
  const extra = assigned.filter((link) => !data.editorial.some((item) => item.event === link.event));
  return (
    <>
      <div className="dm-work-links">
        <Button variant="ghost" onClick={() => go("/board")}>
          {t("City Board")}
        </Button>
        {eventRef && (
          <Button variant="ghost" onClick={() => go("/demos?work=1")}>
            {t("City Work")}
          </Button>
        )}
      </div>
      {eventRef && !focused && <p role="status">{t("This task is unavailable.")}</p>}
      {rows.length > 0 && (
        <div className="dm-work-feed">
          {(expanded ? rows : rows.slice(0, 4)).map((row) => (
            <section key={row.id}>
              {row.attention && <strong className="dm-work-attention">{t("Needs your attention")}</strong>}
              {row.entry}
              {row.updated > 0 && (
                <time dateTime={new Date(row.updated).toISOString()}>
                  {new Date(row.updated).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                </time>
              )}
            </section>
          ))}
          {rows.length > 4 && (
            <Button variant="ghost" onClick={() => setExpanded(!expanded)}>
              {expanded ? t("Show Less") : t("Show More")}
            </Button>
          )}
        </div>
      )}
      {!eventRef && extra.length > 0 && (
        <section>
          <strong>{t("Event Recaps")}</strong>
          {extra.map((item) => (
            <button type="button" key={item.href} className="dm-work-item" onClick={() => go(item.href)}>
              <strong>{item.title}</strong>
              <span>{t("Open Task")}</span>
            </button>
          ))}
        </section>
      )}
    </>
  );
}
