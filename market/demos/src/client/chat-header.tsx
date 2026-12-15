import { Unsent } from "@pol/ui-kit/unsent";
import { type ReactNode, useRef } from "react";
import { projectChat } from "../chat.ts";
import { agentToneOf, type DemosBot, type DemosSnapshot, type DemosTaskDetail, deliverableToMarkdown } from "../model.ts";
import { canReceiveInPost } from "../recap-delivery.ts";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { projectTitle } from "./learning-panel.tsx";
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

interface HeaderProps {
  readonly home: boolean;
  readonly onFind: () => void;
  readonly onProject: ((id: string) => void) | undefined;
  readonly reminders: (() => void) | undefined;
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot: DemosTaskDetail | undefined;
  readonly ui: ChatUiState;
  readonly uiActions: DemosUiActions;
  readonly isWebLocked: boolean;
  readonly saving: boolean;
  readonly duplicate: (bot: DemosBot) => void;
  readonly adopt: DemosFace["adopt"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function ChatHeader({
  home,
  onFind,
  onProject,
  reminders,
  snap,
  activeForCurrentBot,
  ui,
  uiActions,
  isWebLocked,
  saving,
  duplicate,
  adopt,
  go,
  toast,
  t,
}: HeaderProps): ReactNode {
  const share = useRef<HTMLFieldSetElement>(null);
  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const learning = personalLearning(snap);
  const project = learning?.projects.find((item) => item.id === learning.current);
  const title = learning && project ? projectTitle(learning.projects, project, t) : undefined;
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
    <>
      <button
        type="button"
        className="dm-agent-capsule"
        data-tone={agentToneOf(snap.activeBot)}
        aria-expanded={ui.drawerOpen && ui.drawerTab !== "canvas"}
        onClick={() =>
          uiActions.setDrawerOpen(
            !ui.drawerOpen || ui.drawerTab === "canvas",
            project ? "learning" : ui.drawerTab === "canvas" ? "activity" : ui.drawerTab,
          )
        }
      >
        <BotAvatar bot={snap.activeBot} className="dm-capsule-bot-svg" />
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
        {isWebLocked ? <span className="dm-capsule-lock">{t("Private")}</span> : null}
      </button>
      {!home && (
        <button
          className="dm-roster-toggle"
          type="button"
          aria-label={t("All Bots")}
          aria-expanded={ui.allAgentsOpen}
          onClick={() => uiActions.setAllAgentsOpen(true)}
        >
          <DrawerIcon icon="bots" />
        </button>
      )}
      <fieldset
        aria-label={t("More")}
        className="dm-share-wrap"
        ref={share}
        onBlur={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) close();
        }}
        onKeyDown={(event) => {
          if (!ui.shareMenuOpen || event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.stopPropagation();
            close();
            share.current?.querySelector("button")?.focus();
          } else moveFocus(event);
        }}
      >
        <button
          type="button"
          className="dm-share-pill"
          aria-label={t("More")}
          aria-expanded={ui.shareMenuOpen}
          onClick={(event) => {
            event.currentTarget.focus();
            uiActions.setShareMenuOpen(!ui.shareMenuOpen);
          }}
        >
          <DrawerIcon icon="more" />
        </button>
        {ui.shareMenuOpen ? (
          <div className="dm-share-menu">
            {onProject && learning && learning.projects.length > 0 && !ui.drawerOpen && (
              <section className="dm-project-list" aria-label={t("Project")}>
                {[undefined, ...learning.projects].map((item) => {
                  const id = item?.id ?? "";
                  const current = (learning.current ?? "") === id;
                  return (
                    <button
                      key={id}
                      type="button"
                      className="dm-popover-item"
                      aria-pressed={current}
                      disabled={snap.busy || snap.cityClosed}
                      onClick={() => {
                        close();
                        onProject(id);
                      }}
                    >
                      <bdi>{item ? projectTitle(learning.projects, item, t) : t("No Project")}</bdi>
                      {current && <DrawerIcon icon="check" />}
                    </button>
                  );
                })}
              </section>
            )}
            {home && (
              <button
                className="dm-popover-item dm-switch-bot"
                type="button"
                onClick={() => {
                  close();
                  uiActions.setAllAgentsOpen(true);
                }}
              >
                {t("All Bots")}
              </button>
            )}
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
            {option(t("Duplicate Bot"), () => duplicate(snap.activeBot), saving || snap.busy || snap.cityClosed)}
            {option(t("Connect Apps"), () => uiActions.setConnectorsOpen(true))}
          </div>
        ) : null}
      </fieldset>
    </>
  );
}
