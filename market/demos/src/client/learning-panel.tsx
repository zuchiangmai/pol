import { Unsent } from "@pol/ui-kit/unsent";
import { type KeyboardEvent, type ReactNode, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { LearningChange, LearningView, StudyProject } from "../learning-types.ts";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { DemosFace, DemosTranslator } from "./shared.ts";
import "./learning-panel.css";

export function useDraftReview(view: LearningView | undefined, change: DemosFace["learning"], subscribe: DemosFace["onDraftReview"]) {
  const review = view?.enabled && view.sources.some((source) => source.included && source.available);
  const active = change && view ? JSON.stringify([view.bot, view.current, review]) : undefined;
  const refresh = useEffectEvent((entering: boolean) => {
    if (!active || !view || (entering && !review)) return;
    return change?.({ type: "refresh", bot: view.bot, revision: view.revision });
  });
  useEffect(() => {
    if (!active) return;
    return subscribe?.(refresh);
  }, [active, subscribe]);
}

interface ProjectMenuProps {
  readonly view: LearningView | undefined;
  readonly select: ((id: string) => void) | undefined;
  readonly change: DemosFace["learning"];
  readonly disabled: boolean;
  readonly close: () => void;
  readonly t: DemosTranslator;
  readonly children: ReactNode;
}

function ProjectEditor({
  view,
  change,
  project,
  disabled,
  t,
  close,
  cancel,
}: {
  readonly view: LearningView;
  readonly change: NonNullable<DemosFace["learning"]>;
  readonly project: StudyProject | undefined;
  readonly disabled: boolean;
  readonly t: DemosTranslator;
  readonly close: () => void;
  readonly cancel: () => void;
}) {
  const [title, setTitle] = useState(project?.title ?? "");
  const [brief, setBrief] = useState(project?.brief ?? "");
  const [removing, setRemoving] = useState(false);
  const [original] = useState(project);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const stale = original?.id !== project?.id || original?.title !== project?.title || original?.brief !== project?.brief;
  const confirming = removing && !stale;
  const name = useRef<HTMLInputElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const form = useRef<HTMLFormElement>(null);
  useLayoutEffect(() => {
    (confirming ? back : name).current?.focus();
  }, [confirming]);
  const locked = disabled || saving;
  const goBack = () => {
    if (confirming) setRemoving(false);
    else cancel();
  };
  const onEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.stopPropagation();
    event.preventDefault();
    if (!saving) goBack();
  };
  const conflict = t("Settings changed. Check them and try again.");
  const fallback = t("Couldn’t save changes. Try again.");
  const submit = async (action: LearningChange) => {
    if (locked || stale) return;
    form.current?.focus({ preventScroll: true });
    setSaving(true);
    setError("");
    try {
      const result = await change({ ...action, bot: view.bot, revision: view.revision });
      if (result.ok) {
        if (form.current) close();
        return;
      }
      setError(result.error.code === "conflict" ? conflict : fallback);
    } catch {
      setError(fallback);
    } finally {
      setSaving(false);
    }
  };
  return (
    <form
      className="dm-project-form"
      aria-label={project ? t("Edit Project") : t("New Project")}
      aria-busy={saving}
      tabIndex={-1}
      ref={form}
      onKeyDown={onEscape}
      onSubmit={(event) => {
        event.preventDefault();
        if (confirming || !title.trim()) return;
        const fields = { title: title.trim(), brief: brief.trim() };
        void submit(project ? { type: "edit", id: project.id, ...fields } : { type: "create", ...fields });
      }}
    >
      {project && confirming ? (
        <>
          <strong>{t("Delete “{name}”?", { name: project.title })}</strong>
          <span>{t("This removes project links. Drafts and chats will stay.")}</span>
        </>
      ) : (
        <>
          <input
            ref={name}
            dir="auto"
            aria-label={t("Project Name")}
            placeholder={t("Project Name")}
            value={title}
            onChange={(e) => setTitle(e.currentTarget.value)}
            maxLength={80}
            required
            disabled={locked}
          />
          <textarea
            rows={4}
            dir="auto"
            aria-label={t("Description (Optional)")}
            placeholder={t("Description (Optional)")}
            value={brief}
            onChange={(e) => setBrief(e.currentTarget.value)}
            maxLength={600}
            disabled={locked}
          />
        </>
      )}
      {(stale || error) && <span role="alert">{stale ? conflict : error}</span>}
      <div className="dm-project-actions">
        {project && !confirming && (
          <button
            type="button"
            className="dm-mini-link dm-project-delete"
            disabled={locked || stale}
            onClick={() => {
              setError("");
              setRemoving(true);
            }}
          >
            {t("Delete Project")}
          </button>
        )}
        <button type="button" ref={back} className="dm-mini-link" disabled={saving} onClick={goBack}>
          {t("Cancel")}
        </button>
        {project && confirming ? (
          <button
            key="delete"
            type="button"
            className="dm-mini-link dm-project-delete"
            disabled={locked}
            onClick={() => void submit({ type: "remove", id: project.id })}
          >
            {t("Delete")}
          </button>
        ) : (
          <button key="save" type="submit" className="dm-mini-link" disabled={locked || stale || !title.trim()}>
            {project ? t("Save") : t("Create")}
          </button>
        )}
      </div>
    </form>
  );
}

export function projectTitle(projects: readonly StudyProject[], project: StudyProject, t: DemosTranslator) {
  const peers = projects.filter((other) => other.title === project.title);
  return peers.length > 1 || project.title === t("No Project") ? `${peers.indexOf(project) + 1} · ${project.title}` : project.title;
}

export function ProjectMenu({ view, select, change, disabled, close, t, children }: ProjectMenuProps) {
  const [editing, setEditing] = useState<"new" | "edit">();
  const createButton = useRef<HTMLButtonElement>(null);
  const editButton = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<typeof editing>(undefined);
  useLayoutEffect(() => {
    if (editing || !returnFocus.current) return;
    (returnFocus.current === "edit" ? editButton : createButton).current?.focus({ preventScroll: true });
    returnFocus.current = undefined;
  }, [editing]);
  if (!view || !select || !change) return children;
  const project = view.projects.find((item) => item.id === view.current);
  if (editing)
    return (
      <ProjectEditor
        view={view}
        change={change}
        disabled={disabled}
        project={editing === "edit" ? project : undefined}
        close={close}
        cancel={() => {
          returnFocus.current = editing;
          setEditing(undefined);
        }}
        t={t}
      />
    );
  return (
    <>
      {view.projects.length > 0 && (
        <section className="dm-project-list" aria-label={t("Project")}>
          {[undefined, ...view.projects].map((item) => {
            const id = item?.id ?? "";
            const current = (view.current ?? "") === id;
            return (
              <button
                key={id}
                type="button"
                className="dm-popover-item"
                aria-pressed={current}
                disabled={disabled}
                onClick={() => {
                  close();
                  select(id);
                }}
              >
                <bdi>{item ? projectTitle(view.projects, item, t) : t("No Project")}</bdi>
                {current && <DrawerIcon icon="check" />}
              </button>
            );
          })}
        </section>
      )}
      <div className="dm-project-commands">
        {project && (
          <button type="button" ref={editButton} className="dm-popover-item" disabled={disabled} onClick={() => setEditing("edit")}>
            {t("Edit Project")}
          </button>
        )}
        <button type="button" ref={createButton} className="dm-popover-item" disabled={disabled} onClick={() => setEditing("new")}>
          {t("New Project")}
          <Unsent pending={!!view.unsent} />
        </button>
      </div>
      {children}
    </>
  );
}
