import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { LearningChange, LearningSource, LearningView, StudyProject, WritingRule } from "../learning-types.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";
import "./learning-panel.css";

export interface LearningPanelProps {
  readonly view: LearningView;
  readonly change: NonNullable<DemosFace["learning"]>;
  readonly disabled: boolean;
  readonly t: DemosTranslator;
}

export function useDraftReview(view: LearningView | undefined, change: DemosFace["learning"], panelOpen: boolean) {
  const active =
    change && view?.enabled && view.sources.some((source) => source.included) ? JSON.stringify([view.bot, view.current]) : undefined;
  const refresh = useEffectEvent((entering: boolean) => {
    if (!active || !view || document.visibilityState === "hidden" || (entering && panelOpen)) return;
    return change?.({ type: "refresh", bot: view.bot, revision: view.revision });
  });
  useEffect(() => {
    if (!active) return;
    let pending = false;
    const read = (entering: boolean) => {
      if (pending) return;
      const task = refresh(entering);
      if (!task) return;
      pending = true;
      const done = () => {
        pending = false;
      };
      void task.then(done, done);
    };
    const wake = () => read(false);
    read(true);
    window.addEventListener("focus", wake);
    document.addEventListener("visibilitychange", wake);
    return () => {
      window.removeEventListener("focus", wake);
      document.removeEventListener("visibilitychange", wake);
    };
  }, [active]);
}

function ruleLabel(rule: WritingRule, t: DemosTranslator) {
  switch (rule) {
    case "question":
      return t("Open with a question.");
    case "example":
      return t("Open with a speaker example.");
    case "idea":
      return t("Open with the main idea.");
    case "headings":
      return t("Use section headings.");
    case "short-paragraphs":
      return t("Split long paragraphs into shorter ones.");
    case "quotes":
      return t("Quote the speaker.");
  }
}

interface Controls {
  readonly disabled: boolean;
  readonly t: DemosTranslator;
  readonly save: (action: LearningChange) => Promise<boolean>;
}

function ProjectEditor({
  project,
  close,
  disabled,
  t,
  save,
}: Controls & {
  readonly project: StudyProject | undefined;
  readonly close: () => void;
}) {
  const [title, setTitle] = useState(project?.title ?? "");
  const [brief, setBrief] = useState(project?.brief ?? "");
  const [removing, setRemoving] = useState(false);
  const submit = async (action: LearningChange) => {
    if (await save(action)) close();
  };
  if (project && removing) {
    return (
      <div className="dm-drawer-card dm-memory-form">
        <strong>{t("Delete “{name}”?", { name: project.title })}</strong>
        <span>{t("This removes project links. Drafts and chats will stay.")}</span>
        <div className="dm-acts dm-memory-actions">
          <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => setRemoving(false)}>
            {t("Cancel")}
          </button>
          <button
            type="button"
            className="dm-mini-link dm-learning-delete"
            disabled={disabled}
            onClick={() => void submit({ type: "remove", id: project.id })}
          >
            {t("Delete")}
          </button>
        </div>
      </div>
    );
  }
  return (
    <form
      className="dm-drawer-card dm-memory-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || disabled) return;
        const fields = { title: title.trim(), brief: brief.trim() };
        void submit(project ? { type: "edit", id: project.id, ...fields } : { type: "create", ...fields });
      }}
    >
      <input
        className="dm-memory-input"
        dir="auto"
        aria-label={t("Project Name")}
        placeholder={t("Project Name")}
        value={title}
        onChange={(e) => setTitle(e.currentTarget.value)}
        maxLength={80}
        required
        disabled={disabled}
      />
      <textarea
        className="dm-memory-text"
        dir="auto"
        aria-label={t("Description (Optional)")}
        placeholder={t("Description (Optional)")}
        value={brief}
        onChange={(e) => setBrief(e.currentTarget.value)}
        maxLength={600}
        disabled={disabled}
      />
      <div className="dm-acts dm-memory-actions">
        {project && (
          <button type="button" className="dm-mini-link dm-learning-delete" disabled={disabled} onClick={() => setRemoving(true)}>
            {t("Delete Project")}
          </button>
        )}
        <button type="button" className="dm-mini-link" disabled={disabled} onClick={close}>
          {t("Cancel")}
        </button>
        <button type="submit" className="dm-mini-link" disabled={disabled || !title.trim()}>
          {project ? t("Save") : t("Create")}
        </button>
      </div>
    </form>
  );
}

function ProjectPicker({ view, ...controls }: Controls & { readonly view: LearningView }) {
  const { disabled, t, save } = controls;
  const project = view.projects.find((item) => item.id === view.current);
  const [editing, setEditing] = useState<"new" | "edit">();
  return (
    <section className="dm-brain-section">
      <div className="dm-brain-head">
        <span>{editing === "new" ? t("New Project") : editing === "edit" ? t("Edit Project") : t("Project")}</span>
        {!editing && (
          <div className="dm-acts">
            {project && (
              <button
                type="button"
                className="dm-mini-link"
                aria-label={t("Edit Project")}
                disabled={disabled}
                onClick={() => setEditing("edit")}
              >
                {t("Edit")}
              </button>
            )}
            <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => setEditing("new")}>
              {t("New Project")}
            </button>
          </div>
        )}
      </div>
      {editing ? (
        <ProjectEditor {...controls} project={editing === "edit" ? project : undefined} close={() => setEditing(undefined)} />
      ) : (
        <>
          <select
            aria-label={t("Project")}
            className="dm-memory-input"
            disabled={disabled || !view.projects.length}
            value={project?.id ?? ""}
            onChange={(event) => {
              const id = event.currentTarget.value;
              void save(id ? { type: "select", id } : { type: "select" });
            }}
          >
            <option value="">{t("No Project")}</option>
            {view.projects.map((item) => (
              <option key={item.id} value={item.id} dir="auto">
                {item.title}
              </option>
            ))}
          </select>
          {project?.brief && (
            <div className="dm-memory-body" dir="auto">
              {project.brief}
            </div>
          )}
        </>
      )}
    </section>
  );
}

type ActionButton = (label: string, action: LearningChange) => ReactNode;

function DraftRow({
  source,
  project,
  button,
  t,
}: {
  readonly source: LearningSource;
  readonly project: boolean;
  readonly button: ActionButton;
  readonly t: DemosTranslator;
}) {
  const { job, available, included, linked, example } = source;
  return (
    <details className="dm-learning-source">
      <summary>
        <bdi>{source.title}</bdi>
        {project && linked && <span>{t("Linked")}</span>}
        {example ? <span>{t("Example")}</span> : included && <span>{t("Included")}</span>}
        {!available && <span>{t("Unavailable")}</span>}
      </summary>
      <div className="dm-acts">
        {project &&
          (linked ? button(t("Unlink Draft"), { type: "unlink", job }) : available && button(t("Link Draft"), { type: "link", job }))}
        {available && !example && button(t("Set Example"), { type: "example", job })}
        {included ? button(t("Exclude"), { type: "exclude", job }) : available && button(t("Include"), { type: "include", job })}
      </div>
    </details>
  );
}

export function LearningPanel({ view, change, disabled, t }: LearningPanelProps): ReactNode {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);
  const refresh = useRef(false);
  const save = async (action: LearningChange): Promise<boolean> => {
    if (disabled || pending.current) return false;
    pending.current = true;
    setSaving(true);
    setError("");
    const fallback = action.type === "refresh" ? t("Couldn’t refresh drafts.") : t("Couldn’t save changes. Try again.");
    try {
      const result = await change({ ...action, bot: view.bot, revision: view.revision });
      if (result.ok) return true;
      setError(result.error.code === "conflict" ? t("Settings changed. Check them and try again.") : fallback);
    } catch {
      setError(fallback);
    } finally {
      pending.current = false;
      setSaving(false);
    }
    return false;
  };
  useEffect(() => {
    if (refresh.current || disabled) return;
    refresh.current = true;
    void save({ type: "refresh" });
  });
  const locked = disabled || saving;
  const button: ActionButton = (label, action) => (
    <button className="dm-mini-link" type="button" disabled={locked} onClick={() => void save(action)}>
      {label}
    </button>
  );
  return (
    <div className="dm-learning" aria-busy={saving}>
      {error && <div role="alert">{error}</div>}
      <ProjectPicker view={view} t={t} disabled={locked} save={save} />
      <section className="dm-brain-section">
        <div className="dm-brain-head">
          <span>{t("This Bot")}</span>
        </div>
        <div className="dm-drawer-card">
          <div className="dm-drawer-routine-row">
            <span className="dm-work-main">{t("Review Edits")}</span>
            <button
              type="button"
              role="switch"
              className="dm-switch"
              aria-checked={view.enabled}
              aria-label={t("Review Edits")}
              disabled={locked}
              onClick={() => void save({ type: "review", enabled: !view.enabled })}
            >
              <span className="dm-switch-thumb" />
            </button>
          </div>
          <details className="dm-learning-source">
            <summary>{t("How It Works")}</summary>
            <p>
              {t(
                "Selected drafts are reviewed on this device. This Bot suggests a style after similar edits to two drafts or a single example you choose.",
              )}
            </p>
          </details>
        </div>
      </section>
      {(view.trial || view.rules.length > 0 || view.undo) && (
        <section className="dm-brain-section">
          <div className="dm-brain-head">
            <span>{view.current ? t("Project Style") : t("Personal Style")}</span>
            {view.undo && button(t("Undo"), { type: "undo" })}
          </div>
          {(view.trial || view.rules.length > 0) && (
            <div className="dm-drawer-card">
              {view.trial && (
                <div className="dm-drawer-routine-row">
                  <span className="dm-work-main">
                    <span className="dm-work-sub">{t("Next Draft")}</span>
                    {ruleLabel(view.trial, t)}
                  </span>
                  {button(t("Cancel Trial"), { type: "cancel-trial" })}
                </div>
              )}
              {view.rules.map((rule) => (
                <div key={rule} className="dm-drawer-routine-row">
                  <span className="dm-work-main">{ruleLabel(rule, t)}</span>
                  {button(t("Disable"), { type: "disable", rule })}
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {view.suggestions.length > 0 && (
        <section className="dm-brain-section">
          <div className="dm-brain-head">
            <span>{view.current ? t("Project Suggestions") : t("Personal Suggestions")}</span>
          </div>
          {view.suggestions.map((item) => (
            <div key={item.id} className="dm-drawer-card dm-memory-form">
              <strong>{ruleLabel(item.rule, t)}</strong>
              <div className="dm-learning-titles">
                {item.example ? t("Example") : t("Sources")}
                <div dir="auto">{item.titles.join("\n")}</div>
              </div>
              <div className="dm-acts">
                {button(t("Try Once"), { type: "try", id: item.id })}
                {button(t("Always Use"), { type: "accept", id: item.id })}
                {button(t("Dismiss"), { type: "dismiss", id: item.id })}
              </div>
            </div>
          ))}
        </section>
      )}
      <section className="dm-brain-section">
        <div className="dm-brain-head">
          <span>{t("Post Drafts")}</span>
          {button(t("Refresh"), { type: "refresh" })}
        </div>
        {view.sources.length ? (
          <div className="dm-drawer-card">
            {view.sources.map((source) => (
              <DraftRow key={source.job} source={source} project={!!view.current} button={button} t={t} />
            ))}
          </div>
        ) : (
          <span>{t("No event drafts in Post.")}</span>
        )}
      </section>
    </div>
  );
}
