import type { BoardTask } from "@pol/contract/svc/workflow";
import { useState } from "react";
import { workflowReportBody } from "./presentation.ts";
import {
  active,
  agentName,
  at,
  Badge,
  Confirm,
  Evidence,
  money,
  next,
  owner,
  type Panel,
  sources,
  status,
  target,
  titleOf,
  waiting,
} from "./shared.tsx";

function historyOf(lines: readonly string[]) {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const count = (seen.get(line) ?? 0) + 1;
    seen.set(line, count);
    return { id: JSON.stringify([line, count]), line };
  });
}
export function TaskCard({ task, panel, open }: { task: BoardTask; panel: Panel; open: () => void }) {
  const { t, board } = panel;
  const service = board.services?.find((s) => s.id === task.ruleId);
  return (
    <button type="button" className="cb-card" onClick={open}>
      <Badge t={t} value={task.status} />
      <strong>{task.title}</strong>
      <small>
        {titleOf(board, task.ruleId, t)} · {service ? task.stage : `v${task.version}`}
      </small>
      <span className="cb-excerpt">{service ? t(task.summary) : workflowReportBody(task.summary) || task.stage}</span>
      <span className="cb-head">
        <span>{agentName(board, task.agentId)}</span>
        <strong>{money(task.spent)}</strong>
      </span>
      <small>
        {t("Reserved")} · {money(task.held)} · {at(task.updatedAt)} · {owner(board, task.owner, t)}
      </small>
    </button>
  );
}

function Actions({ panel, task }: { task: BoardTask; panel: Panel }) {
  const { board, t, run, commands } = panel;
  const ref = target(task);
  const room = board.rooms.find((r) => r.taskId === task.id && r.id === task.roomId);
  const [text, setText] = useState("");
  const [contact, setContact] = useState("");
  const decision = task.status === "waiting_review" || task.status === "consulting";
  const mine = task.owner === board.me || !task.owner;
  const review = task.canReturn;
  const notes = text.trim();
  return (
    <fieldset disabled={panel.busy} className="cb-editor">
      {decision && mine && !task.canRetry ? (
        <>
          <label>
            {t("Notes")}
            <textarea maxLength={1500} value={text} onChange={(e) => setText(e.target.value)} />
          </label>
          <div className="cb-row">
            {room && room.state !== "closed" ? (
              <button
                type="button"
                disabled={!notes}
                onClick={() =>
                  void run(
                    () => commands.reply({ ...ref, text: notes }),
                    () => setText(""),
                  )
                }
              >
                {t("Reply")}
              </button>
            ) : null}
            {task.status === "consulting" ? (
              <button type="button" onClick={() => void run(() => commands.takeover(ref))}>
                {t("Take Over")}
              </button>
            ) : null}
            <Confirm
              title={t("Approve")}
              detail={
                <p>
                  {task.title} · {task.stage} · v{String(task.version)}
                  <br />
                  {notes}
                </p>
              }
              cancel={t("Cancel")}
              action={() => void run(() => commands.approve({ ...ref, text: notes, confirmed: true }))}
            />
            {review ? (
              <button type="button" disabled={!notes} onClick={() => void run(() => commands.return({ ...ref, text: notes }))}>
                {t("Return")}
              </button>
            ) : null}
            <Confirm
              title={t("Skip")}
              detail={<p>{t("Stop this task without changing the recording?")}</p>}
              cancel={t("Cancel")}
              action={() => void run(() => commands.defer(ref))}
            />
          </div>
        </>
      ) : null}
      {decision && board.coordinators.some((d) => d !== task.owner) ? (
        <div className="cb-row">
          <select aria-label={t("New coordinator")} value={contact} onChange={(e) => setContact(e.target.value)}>
            <option value="">{t("Choose a coordinator")}</option>
            {board.coordinators
              .filter((d) => d !== task.owner)
              .map((d) => (
                <option key={d} value={d}>
                  {owner(board, d, t)}
                </option>
              ))}
          </select>
          <button type="button" disabled={!contact} onClick={() => void run(() => commands.transfer({ ...ref, coordinator: contact }))}>
            {t("Transfer")}
          </button>
        </div>
      ) : null}
      <div className="cb-row">
        {task.canRetry ? (
          <Confirm
            title={t("Retry")}
            detail={<p>{t("Run this stage again? New charges may apply.")}</p>}
            cancel={t("Cancel")}
            action={() => void run(() => commands.retry(ref))}
          />
        ) : null}
        <Confirm
          warning
          title={t("Stop Task")}
          detail={<p>{t("Completed actions and charges will remain.")}</p>}
          cancel={t("Cancel")}
          action={() => void run(() => commands.stop(ref))}
        />
      </div>
    </fieldset>
  );
}
export function TaskDetails({ panel, task, close }: { panel: Panel; task: BoardTask; close: () => void }) {
  const { board, t, go } = panel;
  const service = board.services?.find((s) => s.id === task.ruleId);
  const material = !service && board.materials.find((m) => m.id === task.materialId);
  const room =
    !service && (board.rooms.find((r) => r.taskId === task.id && r.id === task.roomId) ?? board.rooms.find((r) => r.taskId === task.id));
  return (
    <div className="cb-stack">
      <div className="cb-head">
        <button type="button" onClick={close}>
          ‹ {t("Back")}
        </button>
        <Badge t={t} value={task.status} />
      </div>
      <article className="cb-panel">
        <h2>{task.title}</h2>
        <div className="cb-meta">
          {titleOf(board, task.ruleId, t)} · v{String(task.version)} · {task.stage} · {owner(board, task.owner, t)} · {at(task.updatedAt)}
        </div>
        {task.summary ? <div className="cb-evidence">{service ? t(task.summary) : workflowReportBody(task.summary)}</div> : null}
        <div className="cb-row">
          <Evidence go={go} href={task.href}>
            {t("Open Replay")}
          </Evidence>
          {room ? (
            <Evidence go={go} href={`/demos?room=${encodeURIComponent(room.id)}`}>
              {t("Open Chat")}
            </Evidence>
          ) : null}
        </div>
        {material ? (
          <details>
            <summary>
              {t("Sources")} · {material.slides.length}
            </summary>
            <p>
              {material.title} · {material.version}
            </p>
            {material.slides.map((s) => (
              <p key={s}>{s}</p>
            ))}
          </details>
        ) : null}
      </article>
      {room ? (
        <section className="cb-panel">
          <div className="cb-head">
            <h3>{t("Work group")}</h3>
            <small>{room.bot}</small>
          </div>
          {room.messages.map((m) => (
            <div key={JSON.stringify([m.at, m.author, m.text])} className="cb-message" data-role={m.role}>
              <small>
                {m.role === "agent" ? agentName(board, m.author) : owner(board, m.author, t)} · {m.role} · {at(m.at)}
              </small>
              <p>{m.text}</p>
            </div>
          ))}
        </section>
      ) : null}
      {service && !panel.readOnly && (task.status === "running" || task.status === "queued") ? (
        <fieldset disabled={panel.busy} key={String(task.revision)}>
          <Confirm
            title={t("Stop Task")}
            warning
            detail={<p>{t("Stop this task for everyone? Completed actions and charges will remain.")}</p>}
            cancel={t("Cancel")}
            action={() => void panel.run(() => panel.commands.cancelServiceTask({ ...target(task), confirmed: true }))}
          />
        </fieldset>
      ) : null}
      {!service && active(task) && !panel.readOnly ? (
        <section className="cb-panel">
          <Actions panel={panel} task={task} key={`${task.id}-${String(task.revision)}`} />
        </section>
      ) : null}
      <section className="cb-panel">
        <h3>{t("Activity")}</h3>
        <ol className="cb-history">
          {historyOf(task.history).map(({ id, line }) => (
            <li key={id}>{service ? t(line) : line}</li>
          ))}
        </ol>
        <h3>
          {t("Costs")} · {money(task.spent)}
        </h3>
        <small>
          {t("Reserved")} {money(task.held)} · {t("Unsettled")} {String(task.pending)}
        </small>
        {task.charges.map((c) => (
          <div key={c.job} className="cb-line">
            <div>
              <strong>{agentName(board, c.agentId)}</strong>
              <small>
                {c.job} · {String(c.tokens)} {t("tokens")}
              </small>
            </div>
            <strong>{money(c.spent)}</strong>
          </div>
        ))}
      </section>
    </div>
  );
}
export function Work({ panel, inbox, open, newRule }: { panel: Panel; inbox: boolean; open: (id: string) => void; newRule: () => void }) {
  const { board, t } = panel;
  const [rule, pickRule] = useState("");
  const [agent, pickAgent] = useState("");
  const [since, setSince] = useState("");
  const [filter, setFilter] = useState("");
  const tasks = board.tasks.filter(
    (task) =>
      (!rule || task.ruleId === rule) &&
      (!agent || task.agentId === agent) &&
      (!since || Number(task.updatedAt) >= new Date(`${since}T00:00`).valueOf()) &&
      (!filter || task.status === filter),
  );
  const groups = [
    { label: t("Queued"), states: ["queued"] },
    { label: t("In progress"), states: ["running"] },
    { label: t("Waiting"), states: ["consulting"] },
    { label: t("Decisions"), states: ["needs_attention", "waiting_review"] },
    { label: t("Completed"), states: ["completed", "terminated"] },
  ];
  const card = (task: BoardTask) => <TaskCard task={task} key={task.id} panel={panel} open={() => open(task.id)} />;
  const mine = board.tasks.filter((task) => waiting(task) && (task.owner === board.me || !task.owner));
  const scheduled = board.rules
    .filter((rule) => rule.liveStatus === "active" && Number(rule.nextAt) > 0)
    .sort((a, b) => Number(a.nextAt) - Number(b.nextAt))[0];
  if (inbox)
    return (
      <>
        <div className="cb-head">
          <h2>
            {t("Decisions")} <small>{mine.length}</small>
          </h2>
          {!panel.readOnly ? (
            <button type="button" className="cb-cta" onClick={newRule}>
              {t("Manage Rules")}
            </button>
          ) : null}
        </div>
        {mine.length ? (
          <div className="cb-cards">{mine.map(card)}</div>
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
        {board.tasks.length ? <h3>{t("Recent work")}</h3> : null}
        <div className="cb-cards">{board.tasks.slice(0, 6).map(card)}</div>
      </>
    );
  return (
    <>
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
        <select aria-label={t("Status")} value={filter} onChange={(e) => setFilter(e.target.value)}>
          <option value="">{t("All statuses")}</option>
          {groups
            .flatMap((g) => g.states)
            .map((k) => (
              <option value={k} key={k}>
                {status(t, k)}
              </option>
            ))}
        </select>
        <input type="date" aria-label={t("Since")} value={since} onChange={(e) => setSince(e.target.value)} />
      </div>
      <div className="cb-columns">
        {groups.map(({ label, states }) => {
          const items = tasks.filter((task) => states.includes(task.status));
          return (
            <section className="cb-lane" key={states[0]}>
              <div className="cb-head">
                <h3>{label}</h3>
                <small>{items.length}</small>
              </div>
              {items.map(card)}
            </section>
          );
        })}
      </div>
    </>
  );
}
