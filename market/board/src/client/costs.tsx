import { useState } from "react";
import { agentName, at, money, type Panel, sources } from "./shared.tsx";

export function Costs({ panel, open }: { panel: Panel; open: (id: string) => void }) {
  const { board, t } = panel;
  const [rule, pickRule] = useState("");
  const [agent, pickAgent] = useState("");
  const [since, pickSince] = useState("");
  const tasks = board.tasks.filter(
    (job) => (!rule || job.ruleId === rule) && (!since || Number(job.createdAt) >= new Date(`${since}T00:00`).valueOf()),
  );
  const charges = tasks.flatMap((task) => task.charges.filter((c) => !agent || c.agentId === agent).map((charge) => ({ task, charge })));
  const total = (key: "spent" | "held" | "pending") => charges.reduce((acc, c) => acc + Number(c.charge[key]), 0);
  return (
    <>
      <div className="cb-head">
        <h2>{t("Costs")}</h2>
        <small>{t("Recent work")} · USD</small>
      </div>
      <div className="cb-filters">
        <select aria-label={t("Workflow")} value={rule} onChange={(e) => pickRule(e.target.value)}>
          <option value="">{t("All workflows")}</option>
          {sources(board, t).map((r) => (
            <option value={r.id} key={r.id}>
              {r.name}
            </option>
          ))}
        </select>
        <select aria-label={t("Agent")} value={agent} onChange={(e) => pickAgent(e.target.value)}>
          <option value="">{t("All agents")}</option>
          {board.agents.map((a) => (
            <option value={a.id} key={a.id}>
              {agentName(board, a.id, t)}
            </option>
          ))}
        </select>
        <input type="date" aria-label={t("Since")} value={since} onChange={(e) => pickSince(e.target.value)} />
      </div>
      <div className="cb-totals">
        <div>
          <small>{t("Spent")}</small>
          <strong>{money(total("spent"))}</strong>
        </div>
        <div>
          <small>{t("Reserved")}</small>
          <strong>{money(total("held"))}</strong>
        </div>
        <div>
          <small>{t("Unsettled")}</small>
          <strong>{money(total("pending"))}</strong>
        </div>
      </div>
      <section className="cb-panel">
        <h3>{t("Monthly limits")}</h3>
        {sources(board, t)
          .filter((r) => Number(r.monthlyMicros) > 0 && (!rule || r.id === rule))
          .map((r) => (
            <div className="cb-meter" key={r.id}>
              <div className="cb-head">
                <span>{r.name}</span>
                <b>
                  {money(Number(r.spent) + Number(r.held))} / {money(r.monthlyMicros)}
                </b>
              </div>
              <progress aria-label={r.name} value={Number(r.spent) + Number(r.held)} max={Number(r.monthlyMicros)} />
            </div>
          ))}
      </section>
      <section className="cb-panel">
        <h3>{t("Charges")}</h3>
        {charges.length === 0 ? <p>{t("No charges")}</p> : null}
        {charges.map(({ task, charge }) => (
          <button className="cb-line" type="button" key={task.id + charge.job} onClick={() => open(task.id)}>
            <span>
              {task.title}
              <small>
                {agentName(board, charge.agentId, t)} · {at(task.createdAt)} · {String(charge.tokens)} {t("tokens")}
              </small>
            </span>
            <strong>{money(charge.spent)}</strong>
          </button>
        ))}
      </section>
    </>
  );
}
