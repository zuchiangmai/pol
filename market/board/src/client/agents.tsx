import { useState } from "react";
import { AgentProfile } from "./agent-profile.tsx";
import { ASSIGNING_EDITOR, active, Badge, field, type Panel, sources } from "./shared.tsx";

export function Agents({
  panel,
  openTask,
  openWorkflows,
}: {
  panel: Panel;
  openTask: (id: string) => void;
  openWorkflows: (view: "tasks" | "orchestration") => void;
}) {
  const { board, t, commands, run, readOnly, busy } = panel;
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState(() => board.agents[0]?.id ?? "");
  const selected = board.agents.find((a) => a.id === selectedId) ?? board.agents[0];
  const allSources = sources(board, t);

  return (
    <>
      <div className="cb-head">
        <h2>{t("Agents")}</h2>
        {!readOnly ? (
          <button type="button" className="cb-cta" onClick={() => setCreating((v) => !v)}>
            {creating ? t("Cancel") : t("New Agent")}
          </button>
        ) : null}
      </div>

      {creating && !readOnly ? (
        <section className="cb-panel">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              void run(
                () => commands.addAgent({ name: field(f, "name"), duty: field(f, "duty") }),
                () => {
                  form.reset();
                  setCreating(false);
                },
              );
            }}
          >
            <fieldset disabled={busy} className="cb-form-stack">
              <label>
                {t("Name")}
                <input name="name" required maxLength={140} />
              </label>
              <label>
                {t("Responsibility")}
                <textarea required name="duty" maxLength={1500} />
              </label>
              <div className="cb-row">
                <button type="submit" className="cb-cta">
                  {t("Create Agent")}
                </button>
                <button type="button" onClick={() => setCreating(false)}>
                  {t("Cancel")}
                </button>
              </div>
            </fieldset>
          </form>
        </section>
      ) : null}

      {board.agents.length === 0 ? (
        <div className="cb-empty">
          <h3>{t("No agents yet.")}</h3>
        </div>
      ) : (
        <div className="cb-agents-layout">
          <ul className="cb-roster">
            {board.agents.map((agent) => {
              const isEditor = agent.id === ASSIGNING_EDITOR;
              const name = isEditor ? t("Assigning editor") : agent.name;
              const duty = isEditor ? t("Assign a private Recap to the host’s main assistant and request missing material.") : agent.duty;
              const wfCount = allSources.filter((r) => r.agentId === agent.id || ("reviewerId" in r && r.reviewerId === agent.id)).length;
              const jobCount = board.tasks.filter((task) => active(task) && task.agentId === agent.id).length;
              const editorialCount = board.editorial.filter((item) =>
                ["writing", "queued", "needs_recording", "needs_slides", "needs_check", "review"].includes(item.assignment),
              ).length;
              const current = selected?.id === agent.id;
              return (
                <li key={agent.id}>
                  <button
                    type="button"
                    className="cb-roster-item"
                    aria-current={current ? "true" : undefined}
                    onClick={() => setSelectedId(agent.id)}
                  >
                    <div className="cb-head">
                      <strong>{name}</strong>
                      <Badge t={t} value={agent.status} />
                    </div>
                    <span className="cb-excerpt">{duty}</span>
                    <small>
                      {isEditor ? `${editorialCount} ${t("Events")}` : `${wfCount} ${t("Workflows")} · ${jobCount} ${t("Open tasks")}`}
                    </small>
                  </button>
                </li>
              );
            })}
          </ul>
          {selected ? (
            <AgentProfile key={selected.id} agent={selected} panel={panel} openTask={openTask} openWorkflows={openWorkflows} />
          ) : null}
        </div>
      )}
    </>
  );
}
