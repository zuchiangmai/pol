import { Unsent } from "@pol/ui-kit/unsent";
import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  type LearningChange,
  type LearningSource,
  type LearningView,
  type StudyProject,
  WRITING_RULES,
  type WritingRule,
} from "../learning-types.ts";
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
  const review = view?.enabled && view.sources.some((source) => source.included && source.available);
  const active = change && view ? JSON.stringify([view.bot, view.current, review]) : undefined;
  const refresh = useEffectEvent((entering: boolean) => {
    if (!active || !view || (entering && (panelOpen || !review))) return;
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
  const [original] = useState(project);
  const stale = original?.title !== project?.title || original?.brief !== project?.brief;
  const confirming = removing && !stale;
  const name = useRef<HTMLInputElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    (confirming ? cancel : name).current?.focus();
  }, [confirming]);
  const onEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (disabled || event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.stopPropagation();
    event.preventDefault();
    if (confirming) setRemoving(false);
    else close();
  };
  const submit = async (action: LearningChange) => {
    if (await save(action)) close();
  };
  if (project && confirming) {
    return (
      <fieldset className="dm-drawer-card dm-memory-form" onKeyDown={onEscape}>
        <strong>{t("Delete “{name}”?", { name: project.title })}</strong>
        <span>{t("This removes project links. Drafts and chats will stay.")}</span>
        <div className="dm-acts dm-memory-actions">
          <button type="button" ref={cancel} className="dm-mini-link" disabled={disabled} onClick={() => setRemoving(false)}>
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
      </fieldset>
    );
  }
  return (
    <form
      className="dm-drawer-card dm-memory-form"
      onKeyDown={onEscape}
      onSubmit={(event) => {
        event.preventDefault();
        if (!title.trim() || disabled || stale) return;
        const fields = { title: title.trim(), brief: brief.trim() };
        void submit(project ? { type: "edit", id: project.id, ...fields } : { type: "create", ...fields });
      }}
    >
      <input
        ref={name}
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
      {stale && <span role="alert">{t("Settings changed. Check them and try again.")}</span>}
      <div className="dm-acts dm-memory-actions">
        {project && (
          <button type="button" className="dm-mini-link dm-learning-delete" disabled={disabled || stale} onClick={() => setRemoving(true)}>
            {t("Delete Project")}
          </button>
        )}
        <button type="button" className="dm-mini-link" disabled={disabled} onClick={close}>
          {t("Cancel")}
        </button>
        <button type="submit" className="dm-mini-link" disabled={disabled || stale || !title.trim()}>
          {project ? t("Save") : t("Create")}
        </button>
      </div>
    </form>
  );
}

export function projectTitle(projects: readonly StudyProject[], project: StudyProject, t: DemosTranslator) {
  const peers = projects.filter((other) => other.title === project.title);
  return peers.length > 1 || project.title === t("No Project") ? `${peers.indexOf(project) + 1} · ${project.title}` : project.title;
}

function ProjectPicker({ view, ...controls }: Controls & { readonly view: LearningView }) {
  const { disabled, t, save } = controls;
  const project = view.projects.find((item) => item.id === view.current);
  const [editing, setEditing] = useState<"new" | "edit">();
  const createButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<typeof editing>(undefined);
  useLayoutEffect(() => {
    if (editing || disabled || !returnFocus.current) return;
    (returnFocus.current === "edit" ? editButton : createButton).current?.focus({ preventScroll: true });
    returnFocus.current = undefined;
  }, [editing, disabled]);
  const create = (
    <button type="button" ref={createButton} className="dm-mini-link" disabled={disabled} onClick={() => setEditing("new")}>
      {t("New Project")}
    </button>
  );
  const status = <Unsent pending={!!view.unsent} />;
  if (!editing && !view.projects.length)
    return (
      <div className="dm-acts">
        {create}
        {status}
      </div>
    );
  return (
    <section className="dm-brain-section">
      <div className="dm-brain-head">
        <span className="dm-acts">
          {editing === "new" ? t("New Project") : editing === "edit" ? t("Edit Project") : t("Project")}
          {status}
        </span>
        {!editing && (
          <div className="dm-acts">
            {project && (
              <button
                type="button"
                className="dm-mini-link"
                ref={editButton}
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
        <ProjectEditor
          {...controls}
          project={editing === "edit" ? project : undefined}
          close={() => {
            returnFocus.current = editing;
            setEditing(undefined);
          }}
        />
      ) : (
        <div className="dm-drawer-card dm-project-card">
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
                {projectTitle(view.projects, item, t)}
              </option>
            ))}
          </select>
          {project?.brief && (
            <div className="dm-memory-body" dir="auto">
              {project.brief}
            </div>
          )}
        </div>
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
    <div className="dm-learning-source">
      <div className="dm-source-title">
        <bdi>{title ?? t("Unavailable")}</bdi>
        {example ? <span>{t("Example")}</span> : !included && <span>{t("Excluded")}</span>}
        {!available && title && <span>{t("Unavailable")}</span>}
      </div>
      <div className="dm-acts">
        {project && button(t("Unlink Draft"), { type: "unlink", job })}
        {available && !example && button(t("Set Example"), { type: "example", job })}
        {included ? button(t("Exclude"), { type: "exclude", job }) : available && button(t("Restore"), { type: "include", job })}
      </div>
    </div>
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

export function LearningPanel(props: LearningPanelProps): ReactNode {
  const { view, disabled, t } = props;
  const { save, saving, error, locked } = useLearningChange(props);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState(false);
  const rules = editing ? WRITING_RULES : [...view.rules, ...view.disabled];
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
      <section className="dm-brain-section">
        <div className="dm-brain-head">
          <span>{view.current ? t("Project Style") : t("Personal Style")}</span>
          <div className="dm-acts">
            {view.undo && button(t("Undo"), { type: "undo" })}
            <button
              type="button"
              className="dm-mini-link"
              aria-label={editing ? t("Done") : `${t("Edit")} ${view.current ? t("Project Style") : t("Personal Style")}`}
              disabled={locked}
              onClick={() => setEditing(!editing)}
            >
              {editing ? t("Done") : t("Edit")}
            </button>
          </div>
        </div>
        {rules.length > 0 && (
          <div className="dm-drawer-card">
            {rules.map((rule) => {
              const titles = view.learned.find((item) => item.rule === rule)?.titles;
              return (
                <div key={rule} className="dm-drawer-routine-row">
                  <div className="dm-work-main">
                    <div>{ruleLabel(rule, t)}</div>
                    {titles && titles.length > 0 && (
                      <div className="dm-learning-titles" dir="auto">
                        {titles.join(" · ")}
                      </div>
                    )}
                  </div>
                  {view.disabled.includes(rule)
                    ? button(t("Restore"), { type: "restore", rule })
                    : view.rules.includes(rule)
                      ? button(t("Disable"), { type: "disable", rule })
                      : button(t("Enable"), { type: "enable", rule })}
                </div>
              );
            })}
          </div>
        )}
      </section>
      <section className="dm-brain-section">
        <div className="dm-acts">
          <button type="button" className="dm-mini-link" aria-expanded={drafts} onClick={() => setDrafts(!drafts)}>
            {t("Post Drafts")}
          </button>
          {drafts && button(t("Refresh"), { type: "refresh" })}
        </div>
        {drafts &&
          (view.sources.length ? (
            <div className="dm-drawer-card">
              {view.sources.map((source) => (
                <DraftRow key={source.job} source={source} project={!!view.current} button={button} t={t} />
              ))}
            </div>
          ) : (
            <span>{t("No event drafts in Post.")}</span>
          ))}
      </section>
      <button
        type="button"
        role="switch"
        className="dm-drawer-routine-row dm-review-switch"
        aria-checked={!view.enabled}
        aria-label={t("Pause Review")}
        disabled={locked}
        onClick={() => void save({ type: "review", enabled: !view.enabled })}
      >
        <span className="dm-work-main">{t("Pause Review")}</span>
        <span className="dm-switch">
          <span className="dm-switch-thumb" />
        </span>
      </button>
    </div>
  );
}
