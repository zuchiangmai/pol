import { Editorial } from "./editorial.tsx";
import { Rules } from "./rules.tsx";
import { Services } from "./services.tsx";
import type { Panel } from "./shared.tsx";
import { TaskBoard } from "./tasks.tsx";

export type WorkflowView = "tasks" | "orchestration";

export function Workflows({
  panel,
  view,
  setView,
  open,
}: {
  panel: Panel;
  view: WorkflowView;
  setView: (view: WorkflowView) => void;
  open: (id: string) => void;
}) {
  const { t } = panel;
  return (
    <>
      <div className="cb-head">
        <h2>{t("Workflows")}</h2>
        <div className="cb-seg" role="tablist">
          <button type="button" role="tab" aria-selected={view === "tasks"} onClick={() => setView("tasks")}>
            {t("Tasks")}
          </button>
          <button type="button" role="tab" aria-selected={view === "orchestration"} onClick={() => setView("orchestration")}>
            {t("Orchestration")}
          </button>
        </div>
      </div>
      {view === "orchestration" ? (
        <>
          <Services panel={panel} />
          <Rules panel={panel} />
        </>
      ) : (
        <>
          <TaskBoard panel={panel} open={open} />
          <Editorial panel={panel} open={open} />
        </>
      )}
    </>
  );
}
