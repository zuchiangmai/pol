import { useState } from "react";
import { ASSIGNING_EDITOR, active, agentName, at, Badge, Confirm, Evidence, field, money, type Panel, sources, target } from "./shared.tsx";

function EventProgress({ panel, replay, open }: { panel: Panel; replay: boolean; open: () => void }) {
  const { board, t } = panel;
  const count = (...states: string[]) => board.editorial.filter((item) => states.includes(replay ? item.replay : item.assignment)).length;
  const totals: [string, number][] = replay
    ? [
        [t("Processing"), count("processing")],
        [t("Check quality"), count("quality_hold")],
      ]
    : [
        [t("In progress"), count("writing")],
        [t("Queued"), count("queued")],
        [t("Waiting for materials"), count("needs_recording", "needs_slides", "needs_check")],
        [t("Review needed"), count("review")],
      ];
  return (
    <>
      <div>
        {totals.map(([label, value]) => (
          <small key={label}>
            {label} · {value}
          </small>
        ))}
      </div>
      <button type="button" onClick={open}>
        {t("View Events")}
      </button>
    </>
  );
}

export function Agents({ panel, openEditorial }: { panel: Panel; openEditorial: () => void }) {
  const { board, t, commands, run, readOnly, busy, go } = panel;
  return (
    <>
      <div className="cb-head">
        <h2>{t("Agents")}</h2>
      </div>
      <section className="cb-panel">
        <div className="cb-head">
          <h3>{t("Main assistant")}</h3>
          <Evidence go={go} href="/demos?work=1">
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
      {!readOnly ? (
        <details className="cb-panel">
          <summary>{t("New Agent")}</summary>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const f = new FormData(form);
              void run(
                () => commands.addAgent({ name: field(f, "name"), duty: field(f, "duty") }),
                () => {
                  form.reset();
                  form.closest("details")?.removeAttribute("open");
                },
              );
            }}
          >
            <fieldset disabled={busy} className="cb-editor">
              <label>
                {t("Name")}
                <input name="name" required maxLength={140} />
              </label>
              <label>
                {t("Responsibility")}
                <textarea required name="duty" maxLength={1500} />
              </label>
              <button type="submit" className="cb-cta">
                {t("Create Agent")}
              </button>
            </fieldset>
          </form>
        </details>
      ) : null}
      <div className="cb-cards">
        {board.agents.map((agent) => {
          const isEditor = agent.id === ASSIGNING_EDITOR;
          const name = isEditor ? t("Assigning editor") : agent.name;
          const rules = sources(board, t).filter((r) => r.agentId === agent.id || ("reviewerId" in r && r.reviewerId === agent.id));
          const jobs = board.tasks.filter((task) => active(task) && task.agentId === agent.id);
          const ref = target(agent);
          return (
            <article className="cb-panel" key={`${agent.id}-${String(agent.revision)}`}>
              <div className="cb-head">
                <h3>{name}</h3>
                <Badge t={t} value={agent.status} />
              </div>
              <p>{isEditor ? t("Assign a private Recap to the host’s main assistant and request missing material.") : agent.duty}</p>
              {isEditor ? (
                <EventProgress panel={panel} replay={false} open={openEditorial} />
              ) : (
                <small>
                  {jobs.length} {t("Open tasks")} · {rules.length} {t("Rules")}
                </small>
              )}
              {!readOnly && !isEditor && agent.status === "active" && (
                <Evidence go={go} href={`/demos?citySkills=${encodeURIComponent(agent.id)}`}>
                  {t("Memory and Skills")}
                </Evidence>
              )}
              {rules.map((r) => (
                <div key={r.id}>
                  <strong>{r.name}</strong> ·{" "}
                  {"methodId" in r ? board.methods.find((m) => m.id === r.methodId)?.name : <Badge t={t} value={r.status} />}
                </div>
              ))}
              {!readOnly && agent.status !== "revoked" ? (
                <fieldset className="cb-row" disabled={busy}>
                  {agent.status === "active" ? (
                    <button type="button" onClick={() => void run(() => commands.pauseAgent(ref))}>
                      {t("Pause")}
                    </button>
                  ) : (
                    <Confirm
                      title={t("Resume")}
                      detail={<p>{[name, ...rules.map((r) => r.name)].join(" · ")}</p>}
                      cancel={t("Cancel")}
                      action={() => void run(() => commands.resumeAgent(ref))}
                    />
                  )}
                  <Confirm
                    warning
                    title={t("Revoke")}
                    detail={<p>{[t("Remove permission to run all assigned work?"), ...rules.map((r) => r.name)].join(" · ")}</p>}
                    cancel={t("Cancel")}
                    action={() => void run(() => commands.revokeAgent({ ...ref, confirmed: true }))}
                  />
                </fieldset>
              ) : null}
            </article>
          );
        })}
        <article className="cb-panel">
          <h3>{t("Replay agent")}</h3>
          <p>{t("Transcribe and edit recordings, align captions and check each replay.")}</p>
          <EventProgress panel={panel} replay open={openEditorial} />
        </article>
      </div>
    </>
  );
}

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
        <select aria-label={t("Rule")} value={rule} onChange={(e) => pickRule(e.target.value)}>
          <option value="">{t("All rules")}</option>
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
              {a.name}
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
                {agentName(board, charge.agentId)} · {at(task.createdAt)} · {String(charge.tokens)} {t("tokens")}
              </small>
            </span>
            <strong>{money(charge.spent)}</strong>
          </button>
        ))}
      </section>
    </>
  );
}
