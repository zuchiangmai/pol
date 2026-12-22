import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { projectChat } from "../chat.ts";
import { agentToneOf, type DemosBot, type DemosSnapshot, type DemosTaskDetail, deliverableToMarkdown } from "../model.ts";
import { canReceiveInPost } from "../recap-delivery.ts";
import { BotAvatar, botFaceState } from "./bot-avatar.tsx";
import { BotKnowledge } from "./bot-knowledge.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { ProjectMenu, projectTitle } from "./learning-panel.tsx";
import { moveFocus } from "./message-actions.tsx";
import {
  botTitleOf,
  copyToClipboardSafe,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  draftActions,
  outcomeErrorMessage,
} from "./shared.ts";
import { type ChatUiState, type DemosUiActions, personalLearning } from "./store.ts";

import "./bot-manage.css";

interface HeaderProps {
  readonly onFind: () => void;
  readonly onProject: ((id: string) => void) | undefined;
  readonly onProjectChange: DemosFace["learning"];
  readonly reminders: (() => void) | undefined;
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot: DemosTaskDetail | undefined;
  readonly ui: ChatUiState;
  readonly uiActions: DemosUiActions;
  readonly saving: boolean;
  readonly duplicate: (bot: DemosBot) => void;
  readonly adopt: DemosFace["adopt"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function ChatHeader({ snap, ui, uiActions, t }: Pick<HeaderProps, "snap" | "ui" | "uiActions" | "t">): ReactNode {
  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const learning = personalLearning(snap);
  const project = learning?.projects.find((item) => item.id === learning.current);
  const title = learning && project ? projectTitle(learning.projects, project, t) : undefined;
  return (
    <>
      <button
        type="button"
        className="dm-agent-capsule"
        data-tone={agentToneOf(snap.activeBot)}
        aria-expanded={!ui.shareMenuOpen && ui.drawerOpen && ui.drawerTab !== "canvas"}
        onClick={() => {
          if (ui.shareMenuOpen) uiActions.setShareMenuOpen(false);
          else uiActions.setDrawerOpen(!ui.drawerOpen || ui.drawerTab === "canvas", ui.drawerTab === "canvas" ? "activity" : ui.drawerTab);
        }}
      >
        <BotAvatar bot={snap.activeBot} state={botFaceState(snap, snap.activeBot.id)} className="dm-capsule-bot-svg" />
        <span dir="auto" className="dm-capsule-name">
          {activeBotTitle}
          {title ? (
            <span className="dm-capsule-project" dir="auto" title={title}>
              {title}
            </span>
          ) : null}
        </span>
        <span className="dm-capsule-arrow">
          <DrawerIcon icon="chevron" />
        </span>
        {snap.activeBot.pending ? <Unsent pending={true} /> : null}
      </button>

      <button
        className="dm-roster-toggle"
        type="button"
        aria-label={t("All Bots")}
        aria-expanded={ui.allAgentsOpen}
        onClick={() => {
          uiActions.setShareMenuOpen(false);
          uiActions.setDrawerOpen(false);
          uiActions.setAllAgentsOpen(true);
        }}
      >
        <DrawerIcon icon="bots" />
      </button>
    </>
  );
}

export function BotManagement({
  onFind,
  onProject,
  onProjectChange,
  reminders,
  snap,
  activeForCurrentBot,
  ui,
  uiActions,
  saving,
  duplicate,
  adopt,
  go,
  toast,
  t,
}: HeaderProps): ReactNode {
  const [review, setReview] = useState(false);
  const back = useRef<HTMLButtonElement>(null);
  const connectors = useRef<HTMLButtonElement>(null);
  const hadDirectory = useRef(false);
  useLayoutEffect(() => {
    if (hadDirectory.current && !ui.connectorsOpen) connectors.current?.focus({ preventScroll: true });
    hadDirectory.current = ui.connectorsOpen;
  }, [ui.connectorsOpen]);
  useLayoutEffect(() => {
    back.current?.focus({ preventScroll: true });
  }, []);
  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const learning = personalLearning(snap);
  const locked = saving || snap.busy || snap.cityClosed;
  const project = learning && onProject && onProjectChange;
  const showKnowledge = learning || (!snap.learning && snap.scope === "self" && snap.activeBot.scope === "self");
  const reference =
    ui.drawerOpen && ui.drawerTab === "canvas" && ui.canvasJobId && ui.canvasDeliverableId
      ? { job: ui.canvasJobId, deliverableId: ui.canvasDeliverableId }
      : ui.draftRef;
  const target =
    reference && reference.job !== activeForCurrentBot?.job
      ? snap.libraryTasks.find((task) => task.job === reference.job && task.bot === snap.activeBot.id)
      : activeForCurrentBot;
  const draft = ui.shareMenuOpen ? draftActions(target, reference?.deliverableId) : undefined;
  const close = () => uiActions.setShareMenuOpen(false);
  const option = (label: string, run: () => void, disabled = false) => (
    <button
      className="dm-popover-item"
      type="button"
      disabled={disabled}
      onClick={() => {
        close();
        run();
      }}
    >
      {label}
    </button>
  );
  const onShareCopyMarkdown = async (): Promise<void> => {
    const { turns } = projectChat(activeForCurrentBot, snap.libraryTasks);
    const md = draft
      ? deliverableToMarkdown(draft.deliverable)
      : turns
          .filter((item) => item.kind === "user" || item.kind === "assistant")
          .map((item) =>
            item.kind === "user" ? `**You:** ${item.resumed ? t("Resume") : item.text}` : `**${activeBotTitle}:**\n\n${item.text}`,
          )
          .join("\n\n");
    if (!(await copyToClipboardSafe(md))) toast(t("Couldn’t copy."), true);
  };

  const onShareSaveDraft = async (): Promise<void> => {
    if (!draft) return;
    const res = await adopt({
      job: draft.job,
      deliverableId: draft.deliverable.id,
      target: "post_draft",
    });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  return (
    <main
      className="dm-manage-view"
      aria-label={t("Bot Settings")}
      inert={ui.connectorsOpen || !!ui.botEditor}
      data-tone={agentToneOf(snap.activeBot)}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return;
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
        } else if (event.target === back.current && event.key === "ArrowDown") {
          event.preventDefault();
          const first = event.currentTarget.querySelector<HTMLButtonElement>(
            ".dm-project-list button:not(:disabled), .dm-project-commands button:not(:disabled)",
          );
          if (first) first.focus();
          else moveFocus(event);
        } else if (event.target instanceof HTMLButtonElement) moveFocus(event);
      }}
    >
      <div className="dm-manage-cover">
        <button type="button" ref={back} aria-label={t("Back")} onClick={close}>
          <DrawerIcon icon="chevron" />
        </button>
        <button type="button" disabled={locked} onClick={() => uiActions.openEditBot(snap.activeBot, activeBotTitle)}>
          <DrawerIcon icon="edit" />
          {t("Edit")}
        </button>
      </div>
      <div className="dm-manage-body">
        <button
          className="dm-manage-avatar"
          type="button"
          aria-label={t("Edit Bot avatar")}
          disabled={locked}
          onClick={() => uiActions.openEditBot(snap.activeBot, activeBotTitle, "avatar")}
        >
          <BotAvatar bot={snap.activeBot} state={botFaceState(snap, snap.activeBot.id)} className="dm-manage-face" />
        </button>
        <h1 dir="auto">{activeBotTitle}</h1>
        {snap.activeBot.scope === "self" && (
          <div className="dm-manage-visibility">
            <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8">
              <rect x="5" y="10" width="14" height="11" rx="2" />
              <path d="M8 10V7a4 4 0 1 1 8 0v3M12 14v3" />
            </svg>
            {t("Only You")}
          </div>
        )}
        {showKnowledge && (
          <nav aria-label={t("Bot Settings")} className="dm-manage-tabs">
            <button type="button" aria-pressed={!review} onClick={() => setReview(false)}>
              {t("Settings")}
            </button>
            <button type="button" aria-pressed={review} onClick={() => setReview(true)}>
              {t("Knowledge")}
            </button>
          </nav>
        )}
        {review && showKnowledge ? (
          learning ? (
            <BotKnowledge key={learning.revision} view={learning} change={onProjectChange} busy={locked} t={t} />
          ) : (
            <p className="dm-manage-empty">{t("No knowledge yet.")}</p>
          )
        ) : (
          <div className="dm-manage-settings">
            <section className="dm-manage-connectors">
              <div className="dm-manage-head">
                <h2>{t("Bot Connectors")}</h2>
                <button type="button" ref={connectors} aria-haspopup="dialog" onClick={() => uiActions.setConnectorsOpen(true)}>
                  {t("Connect Apps")}
                </button>
              </div>
              <p className="dm-manage-connector-note">
                <svg
                  width="19"
                  height="19"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth="1.7"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                  aria-hidden="true"
                >
                  <path d="M9 3v5m6-5v5M5 8h14m-2 0v4a5 5 0 0 1-10 0V8m5 9v4" />
                </svg>
                {t("This Bot also uses your own connectors.")}
              </p>
            </section>
            {project && <h2>{t("Project")}</h2>}
            <ProjectMenu
              view={learning}
              select={
                onProject
                  ? (id) => {
                      uiActions.setDrawerOpen(false);
                      onProject(id);
                    }
                  : undefined
              }
              change={onProjectChange}
              disabled={locked}
              close={close}
              t={t}
            >
              <details className="dm-manage-more">
                <summary>
                  {t("More")}
                  <DrawerIcon icon="chevron" />
                </summary>
                <div className="dm-drawer-card">
                  {reminders && option(t("Event Reminders"), reminders)}
                  <button
                    className="dm-popover-item"
                    type="button"
                    aria-keyshortcuts="Meta+f Control+f"
                    onClick={() => {
                      close();
                      onFind();
                    }}
                  >
                    {t("Find in Chat")}
                    <kbd>{/Mac|iPhone|iPad|iPod/i.test(navigator.platform) ? "⌘F" : "Ctrl+F"}</kbd>
                  </button>
                  {draft || (activeForCurrentBot && !reference) ? option(t("Copy Markdown"), onShareCopyMarkdown) : null}
                  {draft ? (
                    <>
                      {draft.post
                        ? option(
                            target?.postDraftId ? t("Open in Post") : t("Receive in Post"),
                            () => draft.post && go(draft.post),
                            !target || !canReceiveInPost(snap, target),
                          )
                        : option(t("Save Draft"), onShareSaveDraft, snap.busy || snap.cityClosed)}
                      {option(t("Open Canvas"), () => uiActions.openCanvas({ job: draft.job, deliverableId: draft.deliverable.id }))}
                    </>
                  ) : null}

                  {option(t("Duplicate Bot"), () => duplicate(snap.activeBot), locked)}
                </div>
              </details>
            </ProjectMenu>
          </div>
        )}
      </div>
    </main>
  );
}
