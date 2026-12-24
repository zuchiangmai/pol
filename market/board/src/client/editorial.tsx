import { type BoardTask, eventsByReplay, taskContributors } from "@pol/contract/svc/workflow";
import { agentName, at, Badge, Evidence, owner, type Panel } from "./shared.tsx";

export function Editorial({ panel, open }: { panel: Panel; open: (id: string) => void }) {
  const { board, go, t, readOnly } = panel;
  const events = eventsByReplay(board.editorial);
  const work = new Map<string, BoardTask[]>();
  for (const task of board.tasks) {
    const event = events.get(task.href);
    if (!event) continue;
    const tasks = work.get(event) ?? [];
    tasks.push(task);
    work.set(event, tasks);
  }
  if (board.editorial.length === 0) return null;
  return (
    <section className="cb-pipeline">
      <div className="cb-head">
        <h3>{t("Event pipeline")}</h3>
        <small>{board.editorial.length}</small>
      </div>
      <div className="cb-cards">
        {board.editorial.map((item) => {
          const archive = item.href.startsWith("/archive/");
          const assistant = !readOnly && item.canOpen && item.owner === board.me;
          return (
            <article className="cb-panel cb-event" key={item.event}>
              <header>
                <h3>{item.title}</h3>
                <small>{at(item.updatedAt)}</small>
              </header>
              <dl>
                <div className="cb-head">
                  <dt>{t("Replay")}</dt>
                  <dd>
                    <Badge t={t} value={item.replay} />
                  </dd>
                </div>
                <div className="cb-head">
                  <dt>{t("Assigning editor")}</dt>
                  <dd>
                    <Badge t={t} value={item.assignment} />
                  </dd>
                </div>
                {work.get(item.event)?.map((task) => (
                  <div className="cb-head" key={task.id}>
                    <dt>
                      <button type="button" onClick={() => open(task.id)}>
                        {[...taskContributors(task), task.agentId].map((id) => agentName(board, id, t)).join(" → ")}
                      </button>
                    </dt>
                    <dd>
                      <Badge t={t} value={task.status} />
                    </dd>
                  </div>
                ))}
                {item.owner ? (
                  <div className="cb-head">
                    <dt>{t("Host")}</dt>
                    <dd>{owner(board, item.owner, t)}</dd>
                  </div>
                ) : null}
              </dl>
              {archive || assistant ? (
                <footer className="cb-head">
                  {archive ? (
                    <Evidence go={go} href={item.href}>
                      {t("Open Archive")}
                    </Evidence>
                  ) : null}
                  {assistant ? (
                    <Evidence go={go} href={`/demos?eventRef=${encodeURIComponent(item.event)}`}>
                      {t("Open Assistant")}
                    </Evidence>
                  ) : null}
                </footer>
              ) : null}
            </article>
          );
        })}
      </div>
    </section>
  );
}
