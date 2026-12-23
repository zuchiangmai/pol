import { Confirm, Evidence, next, type Panel, waiting } from "./shared.tsx";
import { TaskCard } from "./tasks.tsx";

export function Decisions({ panel, open, manageWorkflows }: { panel: Panel; open: (id: string) => void; manageWorkflows: () => void }) {
  const { board, t, commands, run, readOnly, busy, go } = panel;
  const mine = board.tasks.filter((task) => waiting(task) && (task.owner === board.me || !task.owner));
  const scheduled = board.rules
    .filter((rule) => rule.liveStatus === "active" && Number(rule.nextAt) > 0)
    .sort((a, b) => Number(a.nextAt) - Number(b.nextAt))[0];

  return (
    <>
      <div className="cb-head">
        <h2>
          {t("Decisions")} <small className="cb-inline-count">{mine.length}</small>
        </h2>
        {!readOnly ? (
          <button type="button" className="cb-cta" onClick={manageWorkflows}>
            {t("Manage Workflows")}
          </button>
        ) : null}
      </div>

      {mine.length ? (
        <div className="cb-cards">
          {mine.map((task) => (
            <TaskCard task={task} key={task.id} panel={panel} open={() => open(task.id)} />
          ))}
        </div>
      ) : (
        <div className="cb-empty">
          <h3>{t("No pending decisions")}</h3>
          {board.rules.length ? (
            <p>
              {board.rules.filter((r) => r.liveStatus === "active").length} {t("Active rules")}
            </p>
          ) : (
            <p>{t("Set up a rule to check new public recordings.")}</p>
          )}
        </div>
      )}

      {scheduled ? (
        <p>
          {t("Next run")} · {scheduled.name} · {next(scheduled)}
        </p>
      ) : null}

      <div className="cb-row">
        <small>
          {t("Asking an assistant")} · {board.tasks.filter((job) => job.status === "consulting").length}
        </small>
        <small>
          {t("Waiting for materials")} · {board.materials.filter((m) => m.state === "missing").length}
        </small>
      </div>

      <section className="cb-panel">
        <div className="cb-head">
          <h3>{t("Main assistant")}</h3>
          <Evidence go={go} href="/demos">
            {t("Open Assistant")}
          </Evidence>
        </div>
        {board.primary ? (
          <p>
            {board.primary} · {board.consent ? t("Work replies on") : t("Work replies off")}
          </p>
        ) : (
          <p>{t("Choose a main assistant in Demos.")}</p>
        )}
        {!readOnly && board.primary ? (
          <fieldset disabled={busy}>
            <Confirm
              title={board.consent ? t("Turn Off") : t("Allow Replies")}
              detail={
                <p>
                  {board.consent
                    ? t("Stop accepting work questions for this assistant?")
                    : t("Let this assistant answer public work questions using shared materials? The city pays for these replies.")}
                </p>
              }
              cancel={t("Cancel")}
              action={() => void run(() => commands.consent({ id: board.primary, enabled: !board.consent }))}
            />
          </fieldset>
        ) : null}
      </section>

      {board.tasks.length ? (
        <>
          <h3>{t("Recent work")}</h3>
          <div className="cb-cards">
            {board.tasks.slice(0, 6).map((task) => (
              <TaskCard task={task} key={task.id} panel={panel} open={() => open(task.id)} />
            ))}
          </div>
        </>
      ) : null}
    </>
  );
}
