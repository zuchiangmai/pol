import type { BoardService } from "@pol/contract/svc/workflow";
import { useState } from "react";
import { ASSIGNING_EDITOR, Badge, Confirm, field, money, type Panel, serviceName, target } from "./shared.tsx";
import { TaskCard } from "./tasks.tsx";

type Assignment = { panel: Panel; service: BoardService };

function Editor({ panel, service, close }: Assignment & { close: () => void }) {
  const { t, run, commands, board, busy } = panel;
  const [limit, setLimit] = useState(Number(service.budgetMicros) / 1000000);
  const agents = board.agents.filter((agent) => agent.status === "active" && agent.id !== ASSIGNING_EDITOR);
  function checkPrecision(input: HTMLInputElement) {
    const micros = Math.round(input.valueAsNumber * 1000000);
    input.setCustomValidity(
      !input.value || (Number.isSafeInteger(micros) && micros / 1000000 === input.valueAsNumber)
        ? ""
        : t("Enter a limit with up to six decimal places."),
    );
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        const agentId = field(f, "agent");
        if (!agents.some((agent) => agent.id === agentId)) return;
        const budgetMicros = Math.round(Number(field(f, "budget")) * 1000000);
        const monthlyMicros = Math.round(Number(field(f, "monthly")) * 1000000);
        void run(() => commands.saveService({ ...target(service), service: { agentId, budgetMicros, monthlyMicros } }), close);
      }}
    >
      <fieldset className="cb-stack" disabled={busy}>
        <div className="cb-grid">
          <label>
            {t("Agent")}
            <select name="agent" required defaultValue={service.agentId}>
              <option value="">{t("Choose an agent")}</option>
              {agents.map((agent) => (
                <option key={agent.id} value={agent.id}>
                  {agent.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t("Limit per task (USD)")}
            <input
              type="number"
              name="budget"
              min="0.000001"
              step="any"
              onInput={(event) => checkPrecision(event.currentTarget)}
              required
              defaultValue={limit || ""}
              onChange={(event) => setLimit(event.currentTarget.valueAsNumber || 0)}
            />
          </label>
          <label>
            {t("Monthly limit (USD)")}
            <input
              type="number"
              name="monthly"
              min={Math.max(0.000001, limit)}
              step="any"
              onInput={(event) => checkPrecision(event.currentTarget)}
              required
              defaultValue={Number(service.monthlyMicros) / 1000000 || ""}
            />
          </label>
        </div>
        {!agents.length && <p>{t("Add an active agent in Agents.")}</p>}
        <div className="cb-row">
          <button type="button" onClick={close}>
            {t("Cancel")}
          </button>
          <button type="submit" className="cb-cta" disabled={!agents.length}>
            {t("Save Draft")}
          </button>
        </div>
      </fieldset>
    </form>
  );
}

function Settings({ panel, service }: Assignment) {
  const { t, board, commands, run, busy, readOnly } = panel;
  const [editing, edit] = useState(false);
  const agent = board.agents.find((a) => a.id === service.agentId);
  const configured = service.status !== "unconfigured";
  const draft = service.status === "draft";
  const paused = service.status === "paused";
  const active = service.status === "active";
  const ready = agent?.status === "active" && agent.id !== ASSIGNING_EDITOR;
  const ref = target(service);
  const confirmed = { ...ref, confirmed: true };
  const summary = (
    <div className="cb-grid">
      <div>
        <small>{t("Agent")}</small>
        <strong>{agent?.name ?? t("Unassigned")}</strong>
      </div>
      <div>
        <small>{t("Limit per task")}</small>
        <strong>{money(service.budgetMicros)}</strong>
      </div>
      <div>
        <small>{t("Monthly limit")}</small>
        <strong>{money(service.monthlyMicros)}</strong>
      </div>
    </div>
  );
  return (
    <section className="cb-panel">
      <div className="cb-head">
        <h3>{serviceName(service, t)}</h3>
        {configured ? <Badge t={t} value={service.status} /> : <small>{t("Not set up")}</small>}
      </div>
      {editing && !readOnly ? (
        <Editor panel={panel} service={service} close={() => edit(false)} />
      ) : (
        <>
          {configured && summary}
          {configured && !ready && service.status !== "revoked" && <small>{t("This agent is unavailable.")}</small>}
          {configured ? (
            <div className="cb-head">
              <span>
                {t("Spent")} · {money(service.spent)}
              </span>
              <span>
                {t("Reserved")} · {money(service.held)}
              </span>
            </div>
          ) : null}
          {!readOnly && (
            <fieldset disabled={busy} className="cb-row">
              {(!configured || draft || service.status === "revoked") && (
                <button type="button" onClick={() => edit(true)}>
                  {draft ? t("Edit") : t("Set Up")}
                </button>
              )}
              {(draft || paused) && ready && (
                <Confirm
                  title={paused ? t("Resume") : t("Enable")}
                  detail={
                    <>
                      <p>{t("Allow this agent to update public materials at the city’s expense?")}</p>
                      {summary}
                    </>
                  }
                  cancel={t("Cancel")}
                  action={() => void run(() => (paused ? commands.resumeService(confirmed) : commands.enableService(confirmed)))}
                />
              )}
              {active && (
                <button type="button" onClick={() => void run(() => commands.pauseService(ref))}>
                  {t("Pause")}
                </button>
              )}
              {(active || paused || draft) && (
                <Confirm
                  title={t("Revoke")}
                  warning
                  detail={
                    <p>{t("Revoke permission and stop outstanding tasks for everyone? Completed actions and charges will remain.")}</p>
                  }
                  cancel={t("Cancel")}
                  action={() => void run(() => commands.revokeService(confirmed))}
                />
              )}
            </fieldset>
          )}
        </>
      )}
    </section>
  );
}

export function Services({ panel, open }: { panel: Panel; open: (id: string) => void }) {
  const { board, t } = panel;
  const tasks = board.tasks.filter((task) => board.services?.some((s) => s.id === task.ruleId));
  return (
    <>
      <h2>{t("Services")}</h2>
      {board.services?.map((service) => (
        <Settings panel={panel} service={service} key={`${service.id}-${service.revision}`} />
      ))}
      {tasks.length > 0 && (
        <>
          <h3>{t("Recent work")}</h3>
          <div className="cb-cards">
            {tasks.map((task) => (
              <TaskCard key={task.id} panel={panel} task={task} open={() => open(task.id)} />
            ))}
          </div>
        </>
      )}
    </>
  );
}
