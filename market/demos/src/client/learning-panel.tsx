import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";
import type { LearningChange, LearningSource, LearningView, StudyProject, WritingRule, WritingSuggestion } from "../learning-types.ts";
import type { DemosFace, DemosTranslator } from "./shared.ts";
import "./learning-panel.css";

export interface LearningPanelProps {
  readonly view: LearningView;
  readonly change: NonNullable<DemosFace["learning"]>;
  readonly disabled: boolean;
  readonly t: DemosTranslator;
}

export function useDraftReview(
  view: LearningView | undefined,
  change: DemosFace["learning"],
  subscribe: DemosFace["onDraftReview"],
  panelOpen: boolean,
) {
  const active =
    change && view?.enabled && view.sources.some((source) => source.included && source.available)
      ? JSON.stringify([view.bot, view.current])
      : undefined;
  const refresh = useEffectEvent((entering: boolean) => {
    if (!active || !view || (entering && panelOpen)) return;
    return change?.({ type: "refresh", bot: view.bot, revision: view.revision });
  });
  useEffect(() => {
    if (!active) return;
    return subscribe?.(refresh);
  }, [active, subscribe]);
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
  const create = (
    <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => setEditing("new")}>
      {t("New Project")}
    </button>
  );
  if (!editing && !view.projects.length) return <div className="dm-acts">{create}</div>;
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
            {create}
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
            disabled={disabled}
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
  const title = source.title !== job && source.title.trim() ? source.title : undefined;
  if (project && !linked) {
    return (
      <div className="dm-learning-source dm-drawer-routine-row">
        <bdi className="dm-work-main">{title ?? t("Unavailable")}</bdi>
        {available ? button(t("Link Draft"), { type: "link", job }) : title && <span>{t("Unavailable")}</span>}
      </div>
    );
  }
  return (
    <details className="dm-learning-source">
      <summary>
        <bdi>{title ?? t("Unavailable")}</bdi>
        {example ? <span>{t("Example")}</span> : !included && <span>{t("Excluded")}</span>}
        {!available && title && <span>{t("Unavailable")}</span>}
      </summary>
      <div className="dm-acts">
        {project && button(t("Unlink Draft"), { type: "unlink", job })}
        {available && !example && button(t("Set Example"), { type: "example", job })}
        {included ? button(t("Exclude"), { type: "exclude", job }) : available && button(t("Restore"), { type: "include", job })}
      </div>
    </details>
  );
}

function useLearningChange({ view, change, disabled, t }: LearningPanelProps) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const pending = useRef(false);

  const save = async (action: LearningChange, automatic = false): Promise<boolean> => {
    if (disabled || pending.current) return false;
    pending.current = true;
    setSaving(true);
    setError("");
    const fallback = action.type === "refresh" ? t("Couldn’t refresh drafts.") : t("Couldn’t save changes. Try again.");
    try {
      const result = await change({ ...action, bot: view.bot, revision: view.revision });
      if (result.ok) return true;
      if (automatic && result.error.code === "conflict") return false;
      setError(result.error.code === "conflict" ? t("Settings changed. Check them and try again.") : fallback);
    } catch {
      setError(fallback);
    } finally {
      pending.current = false;
      setSaving(false);
    }
    return false;
  };
  return { save, saving, error, locked: disabled || saving };
}

function ruleQuestion(rule: WritingRule, project: boolean, t: DemosTranslator) {
  switch (rule) {
    case "question":
      return project ? t("Should I open this project’s recaps with a question?") : t("Should I open future event recaps with a question?");
    case "example":
      return project
        ? t("Should I start this project’s recaps with an example from the speaker?")
        : t("Should I start future event recaps with an example from the speaker?");
    case "idea":
      return project
        ? t("Should I lead with the main idea in this project’s recaps?")
        : t("Should I lead with the main idea in future event recaps?");
    case "headings":
      return project ? t("Should I use headings in this project’s recaps?") : t("Should I use headings in future event recaps?");
    case "short-paragraphs":
      return project
        ? t("Should I use shorter paragraphs in this project’s recaps?")
        : t("Should I use shorter paragraphs in future event recaps?");
    case "quotes":
      return project ? t("Should I quote the speaker in this project’s recaps?") : t("Should I quote the speaker in future event recaps?");
  }
}

function Suggestion({ item, view, disabled, t, save }: Controls & { readonly view: LearningView; readonly item: WritingSuggestion }) {
  const choose = (type: "try" | "accept" | "dismiss") => void save({ type, id: item.id });
  return (
    <div className="dm-writing-question">
      <div>{ruleQuestion(item.rule, !!view.current, t)}</div>
      <div className="dm-acts">
        <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => choose("accept")}>
          {t("Remember")}
        </button>
        <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => choose("dismiss")}>
          {t("No Thanks")}
        </button>
        <details className="dm-writing-details">
          <summary>{t("Details")}</summary>
          <div className="dm-learning-titles">
            {item.example ? t("Example") : t("Sources")}
            <div dir="auto">{item.titles.join("\n")}</div>
          </div>
          {item.rule !== view.trial && (
            <button type="button" className="dm-mini-link" disabled={disabled} onClick={() => choose("try")}>
              {t("Try Once")}
            </button>
          )}
        </details>
      </div>
    </div>
  );
}

export function WritingQuestion(props: LearningPanelProps): ReactNode {
  const { view, t } = props;
  const { save, locked, error } = useLearningChange(props);
  const [answered, setAnswered] = useState(false);
  const item = view.suggestions.find((suggestion) => suggestion.rule !== view.trial);
  if (answered || !item) return null;
  const respond = async (action: LearningChange) => {
    const ok = await save(action);
    if (ok) setAnswered(true);
    return ok;
  };
  return (
    <div className="dm-chat-question">
      <Suggestion key={item.id} item={item} view={view} disabled={locked} t={t} save={respond} />
      {error && <div role="alert">{error}</div>}
    </div>
  );
}

export function LearningPanel(props: LearningPanelProps): ReactNode {
  const { view, disabled, t } = props;
  const { save, saving, error, locked } = useLearningChange(props);
  const refresh = useRef(false);
  useEffect(() => {
    if (refresh.current || disabled) return;
    refresh.current = true;
    void save({ type: "refresh" }, true);
  });
  const button: ActionButton = (label, action) => (
    <button className="dm-mini-link" type="button" disabled={locked} onClick={() => void save(action)}>
      {label}
    </button>
  );
  return (
    <div className="dm-learning" aria-busy={saving}>
      {error && <div role="alert">{error}</div>}
      <ProjectPicker view={view} t={t} disabled={locked} save={save} />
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
      {view.suggestions.map((item) => (
        <Suggestion key={item.id} item={item} view={view} disabled={locked} t={t} save={save} />
      ))}
      <details className="dm-learning-drafts">
        <summary>{t("Post Drafts")}</summary>
        {view.sources.length ? (
          <div className="dm-drawer-card">
            {view.sources.map((source) => (
              <DraftRow key={source.job} source={source} project={!!view.current} button={button} t={t} />
            ))}
          </div>
        ) : (
          <span>{t("No event drafts in Post.")}</span>
        )}
        <div className="dm-acts dm-memory-actions">{button(t("Refresh"), { type: "refresh" })}</div>
      </details>
      <details className="dm-learning-source dm-review-options">
        <summary>
          {t("How It Works")}
          {!view.enabled && <span>{t("Paused")}</span>}
        </summary>
        <p>
          {view.current
            ? t("This Bot reviews event drafts linked to this project on this device.")
            : t("This Bot reviews your event drafts delivered to Post on this device.")}
        </p>
        <p>{t("Similar edits in two drafts or one example can suggest a style. It’s used only with your approval.")}</p>
        <div className="dm-drawer-routine-row">
          <span className="dm-work-main">{t("Pause Review")}</span>
          <button
            type="button"
            role="switch"
            className="dm-switch"
            aria-checked={!view.enabled}
            aria-label={t("Pause Review")}
            disabled={locked}
            onClick={() => void save({ type: "review", enabled: !view.enabled })}
          >
            <span className="dm-switch-thumb" />
          </button>
        </div>
      </details>
    </div>
  );
}
