import { CITY_NOTE_LIMITS } from "@pol/contract/svc/demos";
import type { BoardAgent } from "@pol/contract/svc/workflow";
import { useCallback, useEffect, useRef, useState } from "react";
import type { CityMemory, CityPass, CitySkill } from "../commands.ts";
import {
  active,
  agentDuty,
  agentLabel,
  at,
  Badge,
  CITY_FEED_AGENT,
  CITY_RECAP_AGENT,
  Confirm,
  Evidence,
  isProtectedCityAgent,
  type Panel,
  sources,
  target,
  titleOf,
} from "./shared.tsx";

type SubTab = "overview" | "knowledge" | "capabilities";

const STANDARD_SCOPES = ["ai/*", "stt/*", "art/*", "link/*", "demos/publish-archive", "demos/publish-notice"] as const;

const EMPTY_SKILL: CitySkill = {
  slug: "",
  revision: "",
  name: "",
  summary: "",
  steps: [],
  learned: false,
  canRestore: false,
};

const EMPTY_NOTE: CityMemory = {
  id: "",
  bot: "",
  topic: "",
  text: "",
  updatedAt: 0,
};

function shortDid(did: string) {
  return did.length > 24 ? `${did.slice(0, 12)}…${did.slice(-8)}` : did;
}

function OverviewSection({
  agent,
  panel,
  openTask,
  openWorkflows,
}: {
  agent: BoardAgent;
  panel: Panel;
  openTask: (id: string) => void;
  openWorkflows: (view: "tasks" | "orchestration") => void;
}) {
  const { board, t, commands, run, readOnly, busy, go } = panel;
  const isRecap = agent.id === CITY_RECAP_AGENT;
  const isFeed = agent.id === CITY_FEED_AGENT;
  const displayName = agentLabel(agent, t);
  const assignedSources = sources(board, t).filter((r) => r.agentId === agent.id || ("reviewerId" in r && r.reviewerId === agent.id));
  const openTasks = board.tasks.filter((task) => active(task) && task.agentId === agent.id);
  const ref = target(agent);
  const [name, setName] = useState(agent.name);
  const [duty, setDuty] = useState(agent.duty);
  const dirty = name.trim() !== agent.name || duty.trim() !== agent.duty;
  const canEdit = !readOnly && !isProtectedCityAgent(agent.id) && agent.status !== "revoked";

  const countEditorial = (...states: string[]) => board.editorial.filter((item) => states.includes(item.assignment)).length;
  const editorialTotals: [string, number][] = [
    [t("In progress"), countEditorial("writing")],
    [t("Queued"), countEditorial("queued")],
    [t("Waiting for materials"), countEditorial("needs_recording", "needs_slides", "needs_check")],
    [t("Review needed"), countEditorial("review")],
  ];

  return (
    <div className="cb-profile-stack">
      <section className="cb-section">
        {canEdit ? (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (!name.trim() || !duty.trim()) return;
              void run(() => commands.updateAgent({ ...ref, name: name.trim(), duty: duty.trim() }));
            }}
          >
            <fieldset disabled={busy} className="cb-form-stack">
              <label>
                {t("Name")}
                <input name="name" required maxLength={140} value={name} onChange={(e) => setName(e.target.value)} />
              </label>
              <label>
                {t("Responsibility")}
                <textarea name="duty" required maxLength={1500} value={duty} onChange={(e) => setDuty(e.target.value)} />
              </label>
              <div className="cb-row">
                <button type="submit" className="cb-cta" disabled={!dirty || !name.trim() || !duty.trim()}>
                  {t("Save")}
                </button>
                {dirty ? (
                  <button
                    type="button"
                    onClick={() => {
                      setName(agent.name);
                      setDuty(agent.duty);
                    }}
                  >
                    {t("Cancel")}
                  </button>
                ) : null}
              </div>
            </fieldset>
          </form>
        ) : (
          <p>{agentDuty(agent, t)}</p>
        )}
      </section>

      {!readOnly && agent.status !== "revoked" ? (
        <section className="cb-section">
          <fieldset className="cb-row" disabled={busy}>
            {agent.status === "active" ? (
              <button type="button" onClick={() => void run(() => commands.pauseAgent(ref))}>
                {t("Pause")}
              </button>
            ) : (
              <Confirm
                title={t("Resume")}
                detail={<p>{[displayName, ...assignedSources.map((r) => r.name)].join(" · ")}</p>}
                cancel={t("Cancel")}
                action={() => void run(() => commands.resumeAgent(ref))}
              />
            )}
            <Confirm
              warning
              title={t("Revoke")}
              detail={<p>{[t("Remove permission to run all assigned work?"), ...assignedSources.map((r) => r.name)].join(" · ")}</p>}
              cancel={t("Cancel")}
              action={() => void run(() => commands.revokeAgent({ ...ref, confirmed: true }))}
            />
          </fieldset>
        </section>
      ) : null}

      {isRecap ? (
        <section className="cb-section">
          <div className="cb-head">
            <h4>{t("Event pipeline")}</h4>
            <button type="button" onClick={() => openWorkflows("tasks")}>
              {t("View Events")}
            </button>
          </div>
          <div className="cb-metrics">
            {editorialTotals.map(([label, value]) => (
              <div key={label} className="cb-metric">
                <small>{label}</small>
                <strong>{value}</strong>
              </div>
            ))}
          </div>
        </section>
      ) : isFeed ? (
        <section className="cb-section">
          <div className="cb-head">
            <h4>{t("Feed")}</h4>
            <Evidence go={go} href="/feed">
              {t("Open Feed")}
            </Evidence>
          </div>
        </section>
      ) : (
        <>
          <section className="cb-section">
            <div className="cb-head">
              <h4>
                {t("Workflows")} <small className="cb-inline-count">{assignedSources.length}</small>
              </h4>
              <button type="button" onClick={() => openWorkflows("orchestration")}>
                {t("Manage")}
              </button>
            </div>
            {assignedSources.length === 0 ? (
              <small>{t("No assigned workflows")}</small>
            ) : (
              <div className="cb-list">
                {assignedSources.map((r) => (
                  <div className="cb-item" key={r.id}>
                    <div>
                      <strong>{r.name}</strong>
                      {"methodId" in r ? <small>{board.methods.find((m) => m.id === r.methodId)?.name ?? ""}</small> : null}
                    </div>
                    <Badge t={t} value={r.status} />
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="cb-section">
            <div className="cb-head">
              <h4>
                {t("Open tasks")} <small className="cb-inline-count">{openTasks.length}</small>
              </h4>
              <button type="button" onClick={() => openWorkflows("tasks")}>
                {t("View Tasks")}
              </button>
            </div>
            {openTasks.length === 0 ? (
              <small>{t("No open tasks")}</small>
            ) : (
              <div className="cb-list">
                {openTasks.map((task) => (
                  <button type="button" className="cb-item cb-item-btn" key={task.id} onClick={() => openTask(task.id)}>
                    <div>
                      <strong>{task.title}</strong>
                      <small>{titleOf(board, task.ruleId, t)}</small>
                    </div>
                    <Badge t={t} value={task.status} />
                  </button>
                ))}
              </div>
            )}
          </section>
        </>
      )}
    </div>
  );
}

function KnowledgeSection({ agent, panel }: { agent: BoardAgent; panel: Panel }) {
  const { t, commands, readOnly } = panel;
  const [skills, setSkills] = useState<readonly CitySkill[] | undefined>();
  const [memories, setMemories] = useState<readonly CityMemory[] | undefined>();
  const [skillDraft, setSkillDraft] = useState<CitySkill | undefined>();
  const [skillSteps, setSkillSteps] = useState("");
  const [noteDraft, setNoteDraft] = useState<CityMemory | undefined>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const load = useCallback(async () => {
    if (agent.status !== "active") return;
    const req = ++seq.current;
    setError("");
    const [skillRes, memRes] = await Promise.all([
      commands.listSkills({ bot: agent.id }).catch(() => undefined),
      commands.listMemories({ bot: agent.id }).catch(() => undefined),
    ]);
    if (req !== seq.current) return;
    if (skillRes?.ok) setSkills(skillRes.data.skills);
    if (memRes?.ok) setMemories(memRes.data.memories);
    if (!skillRes?.ok || !memRes?.ok) {
      setError(
        skillRes && !skillRes.ok
          ? skillRes.error.messageKey
          : memRes && !memRes.ok
            ? memRes.error.messageKey
            : "Agent service is unavailable.",
      );
    }
  }, [agent.id, agent.status, commands]);

  useEffect(() => {
    void load();
  }, [load]);

  if (agent.status !== "active") {
    return <p className="cb-empty">{t("Resume this agent to manage skills and memory.")}</p>;
  }

  const parsedSteps = skillSteps
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  const validSkill =
    !!skillDraft?.name.trim() &&
    !!skillDraft.summary.trim() &&
    parsedSteps.length > 0 &&
    parsedSteps.length <= 8 &&
    parsedSteps.every((line) => line.length <= 512);

  async function saveSkill(action: "save" | "restore" | "delete", targetSkill: CitySkill) {
    if (busy) return;
    ++seq.current;
    setBusy(true);
    setError("");
    try {
      const res = await commands.changeSkill({
        bot: agent.id,
        slug: targetSkill.slug,
        revision: targetSkill.revision,
        action,
        confirmed: true,
        ...(action === "save" ? { name: targetSkill.name.trim(), summary: targetSkill.summary.trim(), steps: parsedSteps } : {}),
      });
      if (!res.ok) {
        setError(res.error.messageKey);
        return;
      }
      setSkills(res.data.skills);
      setSkillDraft(undefined);
      setSkillSteps("");
    } finally {
      setBusy(false);
    }
  }

  async function saveNote() {
    if (!noteDraft || busy || !noteDraft.text.trim()) return;
    setBusy(true);
    setError("");
    try {
      const res = await commands.saveMemory({
        bot: agent.id,
        ...(noteDraft.id ? { id: noteDraft.id, expectedUpdatedAt: Number(noteDraft.updatedAt) } : {}),
        ...(noteDraft.topic.trim() ? { topic: noteDraft.topic.trim() } : {}),
        text: noteDraft.text.trim(),
      });
      if (!res.ok) {
        setError(res.error.messageKey);
        return;
      }
      setNoteDraft(undefined);
      await load();
    } finally {
      setBusy(false);
    }
  }

  async function removeNote(note: CityMemory) {
    if (!note.id || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await commands.deleteMemory({
        bot: agent.id,
        id: note.id,
        expectedUpdatedAt: Number(note.updatedAt),
        confirmed: true,
      });
      if (!res.ok) {
        setError(res.error.messageKey);
        return;
      }
      setNoteDraft(undefined);
      await load();
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="cb-profile-stack">
      {error ? (
        <div role="alert" className="cb-notice">
          {t(error)}
          <button type="button" onClick={() => setError("")}>
            {t("Dismiss")}
          </button>
        </div>
      ) : null}

      <section className="cb-section">
        <div className="cb-head">
          <h4>{t("Skills")}</h4>
          <div className="cb-row">
            {!readOnly && !skillDraft ? (
              <button
                type="button"
                className="cb-cta"
                disabled={busy || !skills}
                onClick={() => {
                  setSkillDraft(EMPTY_SKILL);
                  setSkillSteps("");
                }}
              >
                {t("New Skill")}
              </button>
            ) : null}
            <button type="button" disabled={busy} onClick={() => void load()}>
              {t("Refresh")}
            </button>
          </div>
        </div>

        {skillDraft ? (
          readOnly || (Boolean(skillDraft.slug) && skillDraft.revision === "") ? (
            <div className="cb-form-stack">
              <div className="cb-head">
                <strong>{skillDraft.name}</strong>
                <span className="cb-badge">{skillDraft.learned ? t("Learned") : t("Protected")}</span>
              </div>
              <p>{skillDraft.summary}</p>
              <ol className="cb-history">
                {skillDraft.steps.map((step, index) => (
                  <li key={`${skillDraft.slug}-${String(index)}`}>{step}</li>
                ))}
              </ol>
              <div className="cb-row">
                <button
                  type="button"
                  onClick={() => {
                    setSkillDraft(undefined);
                    setSkillSteps("");
                  }}
                >
                  {t("Back")}
                </button>
              </div>
            </div>
          ) : (
            <fieldset disabled={busy} className="cb-form-stack">
              <label>
                {t("Name")}
                <input maxLength={80} value={skillDraft.name} onChange={(e) => setSkillDraft({ ...skillDraft, name: e.target.value })} />
              </label>
              <label>
                {t("When to use it")}
                <textarea
                  maxLength={240}
                  value={skillDraft.summary}
                  onChange={(e) => setSkillDraft({ ...skillDraft, summary: e.target.value })}
                />
              </label>
              <label>
                {t("Steps, one per line (up to 8)")}
                <textarea rows={4} value={skillSteps} onChange={(e) => setSkillSteps(e.target.value)} />
              </label>
              <div className="cb-row">
                {validSkill ? (
                  <Confirm
                    title={t("Save")}
                    detail={<p>{t("Manual edits are protected from automatic changes.")}</p>}
                    cancel={t("Cancel")}
                    action={() => void saveSkill("save", skillDraft)}
                  />
                ) : (
                  <button type="button" className="cb-cta" disabled>
                    {t("Save")}
                  </button>
                )}
                {skillDraft.canRestore ? (
                  <Confirm
                    title={t("Revert")}
                    detail={<p>{t("Replace this skill with its previous version?")}</p>}
                    cancel={t("Cancel")}
                    action={() => void saveSkill("restore", skillDraft)}
                  />
                ) : null}
                {skillDraft.slug ? (
                  <Confirm
                    warning
                    title={t("Delete")}
                    detail={<p>{t("Remove this skill from this assistant?")}</p>}
                    cancel={t("Cancel")}
                    action={() => void saveSkill("delete", skillDraft)}
                  />
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setSkillDraft(undefined);
                    setSkillSteps("");
                  }}
                >
                  {t("Cancel")}
                </button>
              </div>
            </fieldset>
          )
        ) : skills === undefined ? (
          <small>{t("Loading…")}</small>
        ) : skills.length === 0 ? (
          <small>{t("No skills yet.")}</small>
        ) : (
          <div className="cb-list">
            {skills.map((skill) => (
              <div className="cb-item" key={skill.slug}>
                <button
                  type="button"
                  className="cb-item-main"
                  onClick={() => {
                    setSkillDraft(skill);
                    setSkillSteps(skill.steps.join("\n"));
                  }}
                >
                  <strong>{skill.name}</strong>
                  <small>{skill.summary}</small>
                </button>
                <div className="cb-row">
                  <span className="cb-badge">{skill.learned ? t("Learned") : t("Protected")}</span>
                  {!readOnly && skill.revision !== "" && skill.canRestore ? (
                    <button type="button" disabled={busy} onClick={() => void saveSkill("restore", skill)}>
                      {t("Revert")}
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>

      <section className="cb-section">
        <div className="cb-head">
          <h4>{t("Memory")}</h4>
          {!readOnly && !noteDraft ? (
            <button
              type="button"
              className="cb-cta"
              disabled={busy || !memories}
              onClick={() => setNoteDraft({ ...EMPTY_NOTE, bot: agent.id })}
            >
              {t("Add Note")}
            </button>
          ) : null}
        </div>

        {noteDraft ? (
          <fieldset disabled={busy} className="cb-form-stack">
            <label>
              {t("Topic")}
              <input
                maxLength={CITY_NOTE_LIMITS.topic}
                value={noteDraft.topic}
                onChange={(e) => setNoteDraft({ ...noteDraft, topic: e.target.value })}
              />
            </label>
            <label>
              {t("Note")}
              <textarea
                rows={4}
                maxLength={CITY_NOTE_LIMITS.text}
                value={noteDraft.text}
                onChange={(e) => setNoteDraft({ ...noteDraft, text: e.target.value })}
              />
            </label>
            <div className="cb-row">
              <button type="button" className="cb-cta" disabled={!noteDraft.text.trim()} onClick={() => void saveNote()}>
                {t("Save")}
              </button>
              {noteDraft.id ? (
                <Confirm
                  warning
                  title={t("Delete")}
                  detail={<p>{t("Remove this reference note?")}</p>}
                  cancel={t("Cancel")}
                  action={() => void removeNote(noteDraft)}
                />
              ) : null}
              <button type="button" onClick={() => setNoteDraft(undefined)}>
                {t("Cancel")}
              </button>
            </div>
          </fieldset>
        ) : memories === undefined ? (
          <small>{t("Loading…")}</small>
        ) : memories.length === 0 ? (
          <small>{t("No reference notes yet.")}</small>
        ) : (
          <div className="cb-list">
            {memories.map((note) => (
              <button
                type="button"
                className="cb-item cb-item-btn"
                key={note.id}
                onClick={() => {
                  if (!readOnly) setNoteDraft(note);
                }}
              >
                <div>
                  <strong>{note.topic}</strong>
                  <p>{note.text}</p>
                </div>
                <small>{at(note.updatedAt)}</small>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

function CapabilitiesSection({ agent, panel, openTask }: { agent: BoardAgent; panel: Panel; openTask: (id: string) => void }) {
  const { board, t, commands, readOnly } = panel;
  const [pass, setPass] = useState<CityPass | null | undefined>();
  const [scopes, setScopes] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);

  const loadPasses = useCallback(async () => {
    const req = ++seq.current;
    setError("");
    const res = await commands.listPasses({ cityId: board.city, bot: agent.id }).catch(() => undefined);
    if (req !== seq.current) return;
    if (res?.ok) {
      const hit = res.data.passes.find((p) => p.bot === agent.id.toLowerCase()) ?? res.data.passes[0] ?? null;
      setPass(hit);
      setScopes(hit ? [...hit.can] : ["ai/*", "stt/*"]);
    } else {
      setPass(null);
      setError(res?.error.messageKey ?? "Agent service is unavailable.");
    }
  }, [agent.id, board.city, commands]);

  useEffect(() => {
    void loadPasses();
  }, [loadPasses]);

  const toggleScope = (scope: string) => {
    setScopes((prev) => (prev.includes(scope) ? prev.filter((item) => item !== scope) : [...prev, scope]));
  };

  async function grant() {
    if (busy || scopes.length === 0) return;
    setBusy(true);
    setError("");
    try {
      const res = await commands.grantPass({ bot: agent.id, can: scopes, confirmed: true });
      if (!res.ok) {
        setError(res.error.messageKey);
        return;
      }
      setPass(res.data.pass);
      setScopes([...res.data.pass.can]);
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await commands.revokePass({ bot: agent.id, confirmed: true });
      if (!res.ok) {
        setError(res.error.messageKey);
        return;
      }
      setPass(null);
      setScopes(["ai/*", "stt/*"]);
    } finally {
      setBusy(false);
    }
  }

  const tasks = board.tasks.filter((task) => task.agentId === agent.id || task.charges.some((charge) => charge.agentId === agent.id));

  return (
    <div className="cb-profile-stack">
      {error ? (
        <div role="alert" className="cb-notice">
          {t(error)}
          <button type="button" onClick={() => setError("")}>
            {t("Dismiss")}
          </button>
        </div>
      ) : null}

      <section className="cb-section">
        <div className="cb-head">
          <h4>{t("City pass")}</h4>
          {pass ? (
            <Badge t={t} value={pass.active ? "active" : "revoked"} />
          ) : pass === null ? (
            <small>{t("Not issued")}</small>
          ) : (
            <small>{t("Loading…")}</small>
          )}
        </div>

        {pass ? (
          <div className="cb-pass-meta">
            <small>{shortDid(pass.who)}</small>
            <div className="cb-scopes">
              {pass.can.map((scope) => (
                <code className="cb-scope" key={scope}>
                  {scope}
                </code>
              ))}
            </div>
          </div>
        ) : null}

        {!readOnly && agent.status === "active" && pass !== undefined ? (
          <fieldset disabled={busy} className="cb-form-stack">
            <div className="cb-scope-grid">
              {STANDARD_SCOPES.map((scope) => (
                <label className="cb-switch" key={scope}>
                  <input type="checkbox" checked={scopes.includes(scope)} onChange={() => toggleScope(scope)} />
                  <code>{scope}</code>
                </label>
              ))}
            </div>
            <div className="cb-row">
              {scopes.length > 0 ? (
                <Confirm
                  title={pass ? t("Update Pass") : t("Grant Pass")}
                  detail={<p>{scopes.join(" · ")}</p>}
                  cancel={t("Cancel")}
                  action={() => void grant()}
                />
              ) : (
                <button type="button" className="cb-cta" disabled>
                  {pass ? t("Update Pass") : t("Grant Pass")}
                </button>
              )}
              {pass ? (
                <Confirm
                  warning
                  title={t("Revoke Pass")}
                  detail={<p>{t("Revoke this agent’s city capability pass?")}</p>}
                  cancel={t("Cancel")}
                  action={() => void revoke()}
                />
              ) : null}
            </div>
          </fieldset>
        ) : null}
      </section>

      <section className="cb-section">
        <div className="cb-head">
          <h4>
            {t("Assigned tasks")} <small className="cb-inline-count">{tasks.length}</small>
          </h4>
        </div>
        {tasks.length === 0 ? (
          <small>{t("No assigned tasks")}</small>
        ) : (
          <div className="cb-list">
            {tasks.map((task) => (
              <button type="button" className="cb-item cb-item-btn" key={task.id} onClick={() => openTask(task.id)}>
                <div>
                  <strong>{task.title}</strong>
                  <small>
                    {titleOf(board, task.ruleId, t)} · {at(task.updatedAt)}
                  </small>
                </div>
                <Badge t={t} value={task.status} />
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function AgentProfile({
  agent,
  panel,
  openTask,
  openWorkflows,
}: {
  agent: BoardAgent;
  panel: Panel;
  openTask: (id: string) => void;
  openWorkflows: (view: "tasks" | "orchestration") => void;
}) {
  const { t } = panel;
  const displayName = agentLabel(agent, t);
  const [subTab, setSubTab] = useState<SubTab>("overview");

  return (
    <article className="cb-panel cb-profile">
      <div className="cb-head">
        <h3>{displayName}</h3>
        <Badge t={t} value={agent.status} />
      </div>
      <div className="cb-subnav" role="tablist">
        <button type="button" role="tab" aria-selected={subTab === "overview"} onClick={() => setSubTab("overview")}>
          {t("Overview")}
        </button>
        <button type="button" role="tab" aria-selected={subTab === "knowledge"} onClick={() => setSubTab("knowledge")}>
          {t("Skills & Memory")}
        </button>
        <button type="button" role="tab" aria-selected={subTab === "capabilities"} onClick={() => setSubTab("capabilities")}>
          {t("Capabilities & Work")}
        </button>
      </div>
      {subTab === "knowledge" ? (
        <KnowledgeSection key={`${agent.id}-${agent.status}`} agent={agent} panel={panel} />
      ) : subTab === "capabilities" ? (
        <CapabilitiesSection key={`${agent.id}-${agent.status}`} agent={agent} panel={panel} openTask={openTask} />
      ) : (
        <OverviewSection
          key={`${agent.id}-${String(agent.revision)}`}
          agent={agent}
          panel={panel}
          openTask={openTask}
          openWorkflows={openWorkflows}
        />
      )}
    </article>
  );
}
