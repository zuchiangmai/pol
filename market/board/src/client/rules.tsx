import type { BoardRule, BoardSnapshot, RuleInput } from "@pol/contract/svc/workflow";
import { useState } from "react";
import { ASSIGNING_EDITOR, agentName, Badge, Confirm, Evidence, field, money, next, owner, type Panel, type T, target } from "./shared.tsx";

function Stages({ board, rule, t }: { board: BoardSnapshot; rule: RuleInput; t: T }) {
  const stages = [
    { id: "materials", text: agentName(board, rule.agentId) },
    { id: "match", text: agentName(board, rule.reviewerId) },
    ...(rule.requireReview ? [{ id: "review", text: t("Review") }] : []),
    { id: "deliver", text: rule.autoAttach ? t("Attach Slides") : t("Suggestion") },
  ];
  return (
    <ol className="cb-stages">
      {stages.map((stage, i) => (
        <li key={stage.id}>
          <b>{i + 1}</b>
          {stage.text}
        </li>
      ))}
    </ol>
  );
}
function draft(board: BoardSnapshot): RuleInput {
  const agents = board.agents.filter((a) => a.status === "active" && a.id !== ASSIGNING_EDITOR);
  return {
    name: "Check Replay",
    methodId: board.methods.find((m) => m.id === "replay")?.id ?? board.methods[0]?.id ?? "",
    agentId: agents.find((a) => a.id === "materials")?.id ?? agents[0]?.id ?? "",
    reviewerId: agents.find((a) => a.id === "pairing")?.id ?? agents[1]?.id ?? "",
    coordinator: board.me,
    backup: "",
    trigger: "both",
    time: "09:00",
    timeZone: "UTC",
    days: 7,
    budgetMicros: 100000,
    monthlyMicros: 5000000,
    autoAttach: false,
    requireReview: true,
  };
}
const micros = (f: FormData, k: string) => Math.round(Number(field(f, k)) * 1000000);

function RuleEditor({ panel, rule, close }: { panel: Panel; rule?: BoardRule; close: () => void }) {
  const { board, commands, t, run } = panel;
  const initial = rule ?? draft(board);
  const [methodId, methodOf] = useState(initial.methodId);
  const [trigger, setTrigger] = useState(initial.trigger);
  const [auto, setAuto] = useState(initial.autoAttach);
  const [review, setReview] = useState(initial.requireReview);
  const [agents, setAgents] = useState([initial.agentId, initial.reviewerId]);
  const [contact, setContact] = useState(initial.coordinator);
  const method = board.methods.find((m) => m.id === methodId);
  const stagePicker = (index: number) => (
    <label>
      {index === 0 ? t("Materials agent") : t("Matching agent")}
      <select required value={agents[index] ?? ""} onChange={(e) => setAgents(agents.map((v, i) => (i === index ? e.target.value : v)))}>
        <option value="">{t("Choose an agent")}</option>
        {board.agents
          .filter((a) => a.status === "active" && a.id !== ASSIGNING_EDITOR)
          .map((a) => (
            <option key={a.id} value={a.id} disabled={a.id === agents[1 - index]}>
              {a.name}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <form
      className="cb-panel cb-editor"
      onSubmit={(e) => {
        e.preventDefault();
        const f = new FormData(e.currentTarget);
        const input = {
          name: field(f, "name"),
          methodId,
          agentId: agents[0] ?? "",
          reviewerId: agents[1] ?? "",
          coordinator: contact,
          backup: field(f, "backup"),
          trigger: (trigger === "daily" || trigger === "event" ? trigger : "both") as "daily" | "event" | "both",
          time: field(f, "time") || initial.time,
          timeZone: field(f, "zone") || initial.timeZone,
          days: Number(field(f, "days")),
          budgetMicros: micros(f, "budget"),
          monthlyMicros: micros(f, "monthly"),
          autoAttach: auto,
          requireReview: review,
        };
        void run(() => commands.save({ ...(rule ? target(rule) : {}), rule: input }), close);
      }}
    >
      <h2>{rule ? t("Edit Rule") : t("New Rule")}</h2>
      <label>
        {t("Rule name")}
        <input name="name" required defaultValue={initial.name} maxLength={140} />
      </label>
      <label>
        {t("Method")}
        <select value={methodId} onChange={(e) => methodOf(e.target.value)} required>
          {board.methods.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name} · v{String(m.version)}
            </option>
          ))}
        </select>
      </label>
      {method ? (
        <details>
          <summary>{t("Check Method")}</summary>
          <p>{method.steps}</p>
          <p>{method.checks}</p>
          <p>{method.exception}</p>
          <small>{owner(board, method.contributor, t)}</small>
        </details>
      ) : null}
      <div className="cb-grid">
        {stagePicker(0)}
        {stagePicker(1)}
      </div>
      <div className="cb-grid">
        <label>
          {t("When")}
          <select value={trigger} onChange={(e) => setTrigger(e.target.value)}>
            <option value="both">{t("On change and daily")}</option>
            <option value="event">{t("On change")}</option>
            <option value="daily">{t("Daily")}</option>
          </select>
        </label>
        <label>
          {t("Days to check")}
          <input type="number" min={1} max={30} required name="days" defaultValue={Number(initial.days)} />
        </label>
        {trigger !== "event" ? (
          <>
            <label>
              {t("Time")}
              <input name="time" type="time" required defaultValue={initial.time} />
            </label>
            <label>
              {t("Time zone")}
              <input name="zone" required defaultValue={initial.timeZone} maxLength={120} />
            </label>
          </>
        ) : null}
        <label>
          {t("Coordinator")}
          <select required value={contact} onChange={(e) => setContact(e.target.value)}>
            {board.coordinators.map((did) => (
              <option value={did} key={did}>
                {owner(board, did, t)}
              </option>
            ))}
          </select>
        </label>
        <label>
          {t("Backup")}
          <select name="backup" key={contact} defaultValue={initial.backup === contact ? "" : initial.backup}>
            <option value="">{t("None")}</option>
            {board.coordinators
              .filter((did) => did !== contact)
              .map((did) => (
                <option key={did} value={did}>
                  {owner(board, did, t)}
                </option>
              ))}
          </select>
        </label>
        <label>
          {t("Limit per run (USD)")}
          <input
            type="number"
            min="0.000001"
            step="0.000001"
            name="budget"
            required
            defaultValue={Number(initial.budgetMicros) / 1000000}
          />
        </label>
        <label>
          {t("Monthly limit (USD)")}
          <input
            type="number"
            min="0.000001"
            step="0.000001"
            name="monthly"
            required
            defaultValue={Number(initial.monthlyMicros) / 1000000}
          />
        </label>
      </div>
      <label className="cb-switch">
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} />
        {t("Attach uniquely matched slides")}
      </label>
      <label className="cb-switch">
        <input type="checkbox" checked={review} onChange={(e) => setReview(e.target.checked)} />
        {t("Review each result")}
      </label>
      <Stages
        board={board}
        rule={{ ...initial, agentId: agents[0] ?? "", reviewerId: agents[1] ?? "", requireReview: review, autoAttach: auto }}
        t={t}
      />
      <div className="cb-row">
        <button type="button" onClick={close}>
          {t("Cancel")}
        </button>
        <button type="submit" className="cb-cta">
          {t("Save Draft")}
        </button>
      </div>
    </form>
  );
}
function Controls({ rule, panel, edit }: { rule: BoardRule; panel: Panel; edit: () => void }) {
  const { t, board, commands, run } = panel;
  const ref = target(rule);
  const signed = { ...ref, confirmed: true };
  const live = rule.liveStatus;
  const affected = board.tasks.filter((job) => job.ruleId === rule.id && !["completed", "terminated"].includes(job.status)).length;
  const budget = (
    <p>
      {rule.name} · {money(rule.budgetMicros)} / {t("Run")} · {money(rule.monthlyMicros)} / {t("Month")} ·{" "}
      {rule.autoAttach ? t("Attach Slides") : t("Suggestions only")} · {rule.requireReview ? t("Review") : t("Automatic")}
    </p>
  );
  const [material, select] = useState("");
  return (
    <>
      <div className="cb-row">
        <button type="button" onClick={edit}>
          {t("Edit Rule")}
        </button>
        {["draft", "previewed"].includes(rule.status) ? (
          <button type="button" className="cb-cta" onClick={() => void run(() => commands.preview(ref))}>
            {t("Test Run")}
          </button>
        ) : null}
        {rule.grantRequired ? (
          <Confirm
            title={t("Approve Limits and Access")}
            detail={budget}
            cancel={t("Cancel")}
            action={() => void run(() => commands.grant(signed))}
          />
        ) : rule.status === "previewed" ? (
          <Confirm title={t("Enable")} detail={budget} cancel={t("Cancel")} action={() => void run(() => commands.enable(signed))} />
        ) : null}
        {live === "active" ? (
          <button type="button" onClick={() => void run(() => commands.pause(ref))}>
            {t("Pause")}
          </button>
        ) : null}
        {live === "paused" ? (
          <Confirm
            title={t("Resume")}
            detail={<p>{rule.liveSummary}</p>}
            cancel={t("Cancel")}
            action={() => void run(() => commands.resume(signed))}
          />
        ) : null}
        {rule.rollbackSummary && rule.rollbackGrantRequired ? (
          <Confirm
            title={t("Approve Previous Limits and Access")}
            detail={<p>{rule.rollbackSummary}</p>}
            cancel={t("Cancel")}
            action={() => void run(() => commands.grantRollback(signed))}
          />
        ) : rule.rollbackSummary ? (
          <Confirm
            title={t("Roll Back")}
            detail={
              <p>
                {t("Activate the last approved version?")}
                <br />
                {rule.rollbackSummary}
              </p>
            }
            cancel={t("Cancel")}
            action={() => void run(() => commands.rollback(signed))}
          />
        ) : null}
        {live ? (
          <Confirm
            warning
            title={t("Revoke")}
            detail={
              <p>
                {t("Stop future runs and cancel pending authorizations?")} · {affected} {t("Open tasks")}
              </p>
            }
            cancel={t("Cancel")}
            action={() => void run(() => commands.revoke(signed))}
          />
        ) : null}
      </div>
      {rule.status === "active" && board.materials.length ? (
        <div className="cb-row">
          <select aria-label={t("Public recording")} value={material} onChange={(e) => select(e.target.value)}>
            <option value="">{t("Choose a recording")}</option>
            {board.materials.map((m) => (
              <option value={m.id} key={m.id}>
                {m.title}
              </option>
            ))}
          </select>
          {material ? (
            <Confirm
              title={t("Run Now")}
              detail={budget}
              cancel={t("Cancel")}
              action={() =>
                void run(
                  () => commands.run({ ...ref, materialId: material }),
                  () => select(""),
                )
              }
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
function Share({ panel }: { panel: Panel }) {
  const { t, run, commands } = panel;
  return (
    <details className="cb-panel">
      <summary>{t("Share Method")}</summary>
      <form
        className="cb-editor"
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const f = new FormData(form);
          void run(
            () =>
              commands.share({
                name: field(f, "name"),
                steps: field(f, "steps"),
                checks: field(f, "checks"),
                exception: field(f, "exception"),
                confirmed: true,
              }),
            () => {
              form.reset();
              form.closest("details")?.removeAttribute("open");
            },
          );
        }}
      >
        <label>
          {t("Method name")}
          <input name="name" required maxLength={140} />
        </label>
        <label>
          {t("Steps")}
          <textarea name="steps" required maxLength={4000} />
        </label>
        <label>
          {t("How to verify")}
          <textarea name="checks" required maxLength={2000} />
        </label>
        <label>
          {t("When to ask")}
          <textarea name="exception" required maxLength={2000} />
        </label>
        <label className="cb-switch">
          <input type="checkbox" required />
          {t("I checked the contents and allow the city to keep and maintain this copy.")}
        </label>
        <button type="submit" className="cb-cta">
          {t("Share Method")}
        </button>
      </form>
    </details>
  );
}
export function Rules({ panel }: { panel: Panel }) {
  const { board, t, readOnly, busy } = panel;
  const [editing, edit] = useState<BoardRule | "new">();
  if (editing && !readOnly)
    return (
      <fieldset disabled={busy}>
        <RuleEditor panel={panel} {...(editing === "new" ? {} : { rule: editing })} close={() => edit(undefined)} />
      </fieldset>
    );
  return (
    <>
      <div className="cb-head">
        <h2>{t("Rules")}</h2>
        {!readOnly ? (
          <Evidence go={panel.go} href="/demos?skills=1">
            {t("Personal Skills")}
          </Evidence>
        ) : null}
        {!readOnly ? (
          <button type="button" className="cb-cta" onClick={() => edit("new")}>
            {t("New Rule")}
          </button>
        ) : null}
      </div>
      {board.rules.length === 0 ? (
        <div className="cb-empty">
          <h3>{t("Check public replays")}</h3>
          <p>{t("Match slides to recordings as they arrive, then check for missing materials each day.")}</p>
        </div>
      ) : null}
      {board.rules.map((rule) => (
        <article className="cb-panel" key={rule.id + rule.revision}>
          <div className="cb-head">
            <h3>
              {rule.name} · v{String(rule.version)}
            </h3>
            <Badge t={t} value={rule.status} />
          </div>
          {Number(rule.liveVersion) > 0 && rule.liveVersion !== rule.version ? (
            <details>
              <summary>
                {t("Compare")} · v{String(rule.liveVersion)} → v{String(rule.version)} <Badge t={t} value={rule.liveStatus} />
              </summary>
              <p>
                {t("Live version")} · {rule.liveSummary}
              </p>
              <p>
                {t("Draft")} · {rule.name} · {rule.autoAttach ? t("Attach Slides") : t("Suggestions only")} ·{" "}
                {rule.requireReview ? t("Review") : t("Automatic")} · {money(rule.budgetMicros)} / {t("Run")} · {money(rule.monthlyMicros)}{" "}
                / {t("Month")} · {owner(board, rule.coordinator, t)}
              </p>
            </details>
          ) : null}
          <div className="cb-meta">
            {board.methods.find((m) => m.id === rule.methodId)?.name} · {owner(board, rule.coordinator, t)} · {money(rule.spent)} /{" "}
            {money(rule.monthlyMicros)} · {rule.trigger !== "daily" ? t("On change") : ""}{" "}
            {rule.trigger !== "event" ? `${rule.time} ${rule.timeZone}` : ""}
          </div>
          <Stages board={board} rule={rule} t={t} />
          <small>
            {t("Created by")} · {owner(board, rule.creator, t)}
            {rule.approvedBy ? ` · ${t("Approved by")} · ${owner(board, rule.approvedBy, t)}` : ""}
          </small>
          {Number(rule.nextAt) > 0 ? (
            <p>
              {t("Next run")} · {next(rule)}
            </p>
          ) : null}
          {rule.preview ? <div className="cb-evidence">{rule.preview}</div> : null}
          {!readOnly && rule.status !== "revoked" ? (
            <fieldset disabled={busy}>
              <Controls rule={rule} panel={panel} edit={() => edit(rule)} />
            </fieldset>
          ) : null}
        </article>
      ))}
      {!readOnly ? (
        <fieldset disabled={busy}>
          <Share panel={panel} />
        </fieldset>
      ) : null}
    </>
  );
}
