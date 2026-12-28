import { deliveryStatusCopy, draftSchedule, readInteraction, readQuestionSteps, recapDelay } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { GeneratedCard, GeneratedQuestions, GeneratedSurface, readActivity } from "@pol/ui-kit/generative";
import { Unsent } from "@pol/ui-kit/unsent";
import { Fragment, memo, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { resumeAgentInput } from "../agent-events.ts";
import { appAccess, type ChatRow, delegatedJobs, editorialEvent, pendingInputs, projectCommittedChat } from "../chat.ts";
import type { ApprovalScope } from "../commands.ts";
import { hasGardenPreview, isGardenSite } from "../garden.ts";
import { type Binding, endsName, mentionStart } from "../mention-bindings.ts";
import {
  type AdoptTarget,
  agentToneOf,
  canScopeToolApproval,
  cloudSetupIssue,
  type DemosDeliverable,
  type DemosPendingSubmission,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  defaultTargetFor,
  deliverableToMarkdown,
  extractErrorEventText,
  isAiQuotaText,
  isMissingAiKeyText,
  isPlainRecord,
  parseBodyJson,
  previewDeliverable,
} from "../model.ts";
import { recoveryFor } from "../recovery.ts";
import { resolveTaskRoomId } from "../studio.ts";
import type { LiveTurnSnapshot } from "../turn-store.ts";
import {
  type DemosAssistantTurn,
  type DemosHomeTurn,
  type DemosTurnSkillDiff,
  type LiveActivityStatus,
  liveTurnForTask,
  parseEventJson,
  projectHomeTurns,
  resolveLiveActivityStatus,
} from "../turns.ts";
import { AccessCard } from "./access-card.tsx";
import { useActionDraft } from "./action-drafts.tsx";
import { ActionCard, ActionReceipt, ReviewValue, ScopedApprovalActions } from "./action-review.tsx";
import { AppBadge, type PluginAppLike, type ShellAppLike } from "./app-badge.tsx";
import { ArticleImage } from "./article-image.tsx";
import { useChatAttachments } from "./attachment-input.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { ChatFind } from "./chat-find.tsx";
import { HomeComposer } from "./composer.tsx";
import { applyEditedProposal, DraftDiffCard, extractProposalDraft, SkillDiffPreview } from "./draft-diff-card.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { ToggleDrafts } from "./event-drafts.tsx";
import { type HomeContext, ReminderOptions } from "./event-home.tsx";
import { chatTime, EventMessage, type MaterialAction, materialRequest } from "./event-message.tsx";
import { chatWithEvents, deliverEvent, type EventNotice, type EventRow, linkedMessage, promptsBeforeActions } from "./event-rules.ts";
import { Markdown } from "./markdown.tsx";
import { memoryReview } from "./memory-review.tsx";
import { buildMentionEntityMap } from "./mention-capsule.tsx";
import { Message, UserText } from "./message-actions.tsx";
import { PeerExchange } from "./peer-exchange.tsx";
import { InlinePluginActionsCard } from "./plugin-actions.tsx";
import { publishedPrompts } from "./prompt-history.ts";
import { RecoveryCard } from "./recovery-card.tsx";
import { ServiceReply } from "./service-reply.tsx";
import {
  adoptNavButtonOf,
  botTitleOf,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  formatRoutineSubtitle,
  formatTurnClock,
  isRecapDeliverable,
  liveActivityLabel,
  outcomeErrorMessage,
  pluginTitleOf,
  recapPath,
} from "./shared.ts";
import { type ChatUiState, type DemosUiActions, draftOwner } from "./store.ts";
import { TasksPeek } from "./tasks-peek.tsx";
import { useTurnTiming } from "./turn-timing.ts";

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"] as const;
const RECENT_ACTIVITY_MS = 1000;
const EMPTY_LIVE_MAP: ReadonlyMap<string, LiveTurnSnapshot> = new Map();
const useEmptyLive: DemosProps["useLive"] = (pick) => pick(EMPTY_LIVE_MAP);
const GARDEN_SITE_ACTION_COMMANDS = new Set(["import", "publish", "setCard"]);

function useHeld<T>(value: T | undefined, active: boolean, key: string): T | undefined {
  const [held, setHeld] = useState<{ readonly key: string; readonly value: T }>();
  const previous = useRef<{ readonly key: string; readonly value: T | undefined }>({ key, value: undefined });
  const match = previous.current.key === key ? previous.current.value : undefined;
  useEffect(() => {
    const prev = previous.current.key === key ? previous.current.value : undefined;
    previous.current = { key, value };
    if (!active || value !== undefined || prev === undefined) {
      setHeld(undefined);
      return;
    }
    setHeld({ key, value: prev });
    const timer = setTimeout(() => setHeld(undefined), RECENT_ACTIVITY_MS);
    return () => clearTimeout(timer);
  }, [active, key, value]);
  if (!active || value !== undefined) return value;
  if (held?.key === key) return held.value;
  return match;
}

function isValidDraftBinding(text: string, item: Binding): boolean {
  return (
    item.start >= 0 &&
    item.end <= text.length &&
    text.slice(item.start, item.end) === `@${item.name}` &&
    mentionStart(text.slice(0, item.start)) &&
    endsName(item.name, text.slice(item.end))
  );
}

function shiftBindingsForEdit(
  nextText: string,
  bindings: readonly Binding[],
  replaceStart: number,
  replaceEnd: number,
  insertedLength: number,
): Binding[] {
  const delta = insertedLength - (replaceEnd - replaceStart);
  return bindings.flatMap((item) => {
    if (item.start < replaceEnd && item.end > replaceStart) return [];
    const shift = item.start >= replaceEnd ? delta : 0;
    const shifted = { ...item, start: item.start + shift, end: item.end + shift };
    return isValidDraftBinding(nextText, shifted) ? [shifted] : [];
  });
}

function mergeContinueTogetherDraft(input: {
  readonly existingDraft: string;
  readonly existingBindings: readonly Binding[] | undefined;
  readonly peerId: string;
  readonly peerName: string;
  readonly summary: string;
  readonly canBind: boolean;
}): { readonly draft: string; readonly bindings: Binding[] } {
  const { existingDraft, peerId, peerName, summary, canBind } = input;
  const prefix = `@${peerName} `;
  const seedText = summary ? `${prefix}(${summary}) ` : prefix;
  const leading = /^\s+/.exec(existingDraft)?.[0].length ?? 0;
  const rest = existingDraft.slice(leading);
  if (!rest) {
    return {
      draft: seedText,
      bindings: canBind ? [{ kind: "bot", id: peerId, name: peerName, start: 0, end: 1 + peerName.length }] : [],
    };
  }

  const validExisting = (input.existingBindings ?? [])
    .filter((item) => isValidDraftBinding(existingDraft, item))
    .sort((a, b) => a.start - b.start);
  const hasPeerBinding = validExisting.some((item) => item.kind === "bot" && item.id === peerId);
  const peerTokenEnd = leading + 1 + peerName.length;
  const overlapsLeadingToken = validExisting.some((item) => item.start < peerTokenEnd && item.end > leading);
  const startsWithPeer =
    rest.startsWith(`@${peerName}`) &&
    endsName(peerName, rest.slice(1 + peerName.length)) &&
    (hasPeerBinding
      ? validExisting.some((item) => item.kind === "bot" && item.id === peerId && item.start === leading)
      : !overlapsLeadingToken);
  const hasSummary = !summary || existingDraft.includes(`(${summary})`);

  if (hasPeerBinding || startsWithPeer) {
    const withLeadingPeerBinding = (draft: string, bindings: Binding[], peerStart: number): Binding[] => {
      if (!canBind || bindings.some((item) => item.kind === "bot" && item.id === peerId)) return bindings;
      const candidate: Binding = { kind: "bot", id: peerId, name: peerName, start: peerStart, end: peerStart + 1 + peerName.length };
      return isValidDraftBinding(draft, candidate) ? [...bindings, candidate].sort((a, b) => a.start - b.start) : bindings;
    };
    if (hasSummary) {
      return {
        draft: existingDraft,
        bindings: startsWithPeer ? withLeadingPeerBinding(existingDraft, validExisting, leading) : validExisting,
      };
    }
    if (startsWithPeer) {
      const afterToken = existingDraft.slice(peerTokenEnd);
      const spacesAfter = /^[ ]+/.exec(afterToken)?.[0].length ?? 0;
      const tail = afterToken.slice(spacesAfter);
      const inserted = !tail || !/^[\r\n]/.test(tail) ? ` (${summary}) ` : ` (${summary})`;
      const replaceStart = peerTokenEnd;
      const replaceEnd = peerTokenEnd + spacesAfter;
      const nextDraft = existingDraft.slice(0, replaceStart) + inserted + existingDraft.slice(replaceEnd);
      const shifted = shiftBindingsForEdit(nextDraft, validExisting, replaceStart, replaceEnd, inserted.length);
      return {
        draft: nextDraft,
        bindings: withLeadingPeerBinding(nextDraft, shifted, leading),
      };
    }
    const summaryPrefix = `(${summary}) `;
    const nextDraft = summaryPrefix + rest;
    const shifted = shiftBindingsForEdit(nextDraft, validExisting, 0, leading, summaryPrefix.length);
    return { draft: nextDraft, bindings: shifted };
  }

  const nextDraft = seedText + rest;
  const shifted = shiftBindingsForEdit(nextDraft, validExisting, 0, leading, seedText.length);
  const peerBinding: Binding | undefined = canBind
    ? { kind: "bot", id: peerId, name: peerName, start: 0, end: 1 + peerName.length }
    : undefined;
  return {
    draft: nextDraft,
    bindings: peerBinding && isValidDraftBinding(nextDraft, peerBinding) ? [peerBinding, ...shifted] : shifted,
  };
}

function ArticleCard({
  draft,
  preview = previewDeliverable(draft),
  useFile,
  open,
  label,
  pair,
  children,
}: {
  readonly draft: DemosDeliverable;
  readonly preview?: ReturnType<typeof previewDeliverable>;
  readonly useFile: DemosProps["useFile"];
  readonly open: () => void;
  readonly label: string;
  readonly pair?: boolean;
  readonly children: ReactNode;
}): ReactNode {
  const cover =
    (preview.kind === "post_article" ? preview.blocks.find((b) => b.kind === "image" && b.blob)?.blob : undefined) ??
    draft.blobs.find((b) => b.mime.startsWith("image/"));
  return (
    <button
      type="button"
      className={pair ? "dm-paper-card dm-pair" : "dm-paper-card dm-article-card"}
      aria-label={`${label} · ${draft.title}`}
      data-deliverable-id={draft.id}
      onClick={open}
    >
      {cover ? <ArticleImage className="dm-pair-cover" useFile={useFile} blob={cover} alt={cover.alt ?? draft.title} /> : null}
      <span className="dm-pair-copy">
        <strong dir="auto">{draft.title}</strong>
        <span>{children}</span>
      </span>
      <DrawerIcon icon="open" />
    </button>
  );
}

function DeliverableAttachmentCard({
  useFile,
  cards,
  job,
  task,
  deliverable,
  plugins,
  shellApps,
  receipts,
  canManageCity,
  cityClosed,
  busy,
  adopt,
  onOpenCanvas,
  go,
  toast,
  t,
}: {
  readonly job: string;
  readonly cards?: DemosFace["cards"];
  readonly task?: DemosTaskDetail | undefined;
  readonly deliverable: DemosDeliverable;
  readonly plugins?: readonly PluginAppLike[] | undefined;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly receipts: readonly DemosReceipt[];
  readonly canManageCity: boolean;
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly adopt: DemosFace["adopt"];
  readonly onOpenCanvas: () => void;
  readonly useFile: DemosProps["useFile"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}): ReactNode {
  const preview = previewDeliverable(deliverable);
  const surface = preview.kind === "report" ? readActivity(preview.activity, deliverable.id) : undefined;
  const matchingReceipts = receipts.filter((r) => r.job === job && r.deliverableId === deliverable.id);
  const latestReceipt = matchingReceipts[0];

  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  if (preview.kind === "post_article") {
    const isRecap = isRecapDeliverable(deliverable, task);
    return (
      <ArticleCard draft={deliverable} preview={preview} useFile={useFile} open={onOpenCanvas} label={t("Open Article")}>
        {isRecap ? `${t("Recap")} · ${t("Draft")}` : deliverableKindLabel(deliverable.kind, t)}
        {latestReceipt ? (
          <>
            {" "}
            · {t("Signed Off")} <Unsent pending={latestReceipt.pending} />
          </>
        ) : null}
      </ArticleCard>
    );
  }
  const firstImage = deliverable.blobs.find((b) => b.mime.startsWith("image/"));
  if (isGardenSite(deliverable)) {
    const cover =
      deliverable.blobs.find((b) => /(^|\/)cover\.(jpe?g|png|webp)$/i.test(b.path) && b.mime.startsWith("image/")) ?? firstImage;
    return (
      <button
        type="button"
        className="dm-att-card dm-site-card"
        aria-label={t("Preview Website")}
        data-deliverable-id={deliverable.id}
        onClick={onOpenCanvas}
      >
        {cover ? (
          <ArticleImage className="dm-img dm-att-hero-img" blob={cover} alt={cover.alt ?? deliverable.title} useFile={useFile} />
        ) : null}
        <span className="dm-att-hit">
          <span className="dm-att-body">
            <strong className="dm-att-title" dir="auto">
              {deliverable.title}
            </strong>
            <span className="dm-att-sub">{t("Preview Website")}</span>
          </span>
          <DrawerIcon icon="open" />
        </span>
      </button>
    );
  }
  const missing = preview.kind === "report" && !preview.text && !surface;
  const summary =
    preview.kind === "report"
      ? deliverable.summary.trim() || preview.text
      : preview.kind === "bulletin_notice"
        ? preview.text
        : deliverable.summary;
  const subtitle = missing
    ? t("Unavailable")
    : summary.length > 140
      ? `${summary.slice(0, 140).replace(/[\uD800-\uDBFF]$/, "")}…`
      : summary;

  const navSpec =
    latestReceipt && latestReceipt.target !== "plugin_command"
      ? adoptNavButtonOf(latestReceipt.target, t, deliverable.kind === "archive_batch" ? latestReceipt.targetKeys[0] : undefined)
      : undefined;
  const openLabel = t("Open Canvas");

  return (
    <article className="dm-att-card" data-deliverable-id={deliverable.id}>
      {firstImage ? (
        <figure className="dm-att-thumb dm-att-hero">
          <ArticleImage className="dm-img dm-att-hero-img" blob={firstImage} alt={firstImage.alt ?? deliverable.title} useFile={useFile} />
        </figure>
      ) : null}

      <button type="button" className="dm-att-hit" onClick={onOpenCanvas}>
        <span className="dm-att-icon" aria-hidden="true">
          {deliverable.kind === "archive_batch" ? (
            <AppBadge app="archive" plugins={plugins} shellApps={shellApps} size="lg" />
          ) : deliverable.kind === "bulletin_notice" ? (
            <AppBadge app="bulletin" plugins={plugins} shellApps={shellApps} size="lg" />
          ) : (
            <DrawerIcon icon="page" />
          )}
        </span>
        <span className="dm-att-body">
          <span className="dm-att-title" dir="auto">
            {deliverable.title}
          </span>
          <span className="dm-att-meta">
            <span>{deliverableKindLabel(deliverable.kind, t)}</span>
            {latestReceipt ? (
              <>
                <span>·</span>
                <span className="dm-att-ok">{t("Signed Off")}</span>
              </>
            ) : null}
          </span>
          {subtitle ? (
            <span className="dm-att-sub" dir="auto">
              {subtitle}
            </span>
          ) : null}
        </span>
        <span className="dm-att-chev" aria-hidden="true">
          ›
        </span>
      </button>

      {surface ? (
        <div className="dm-visual">
          <GeneratedSurface
            surface={surface}
            onSelect={(e) => cards?.change({ job, surface: deliverable.id, phase: "selected", choice: e.action.context.selection })}
          />
        </div>
      ) : null}
      <div className="dm-att-foot">
        <div className="dm-acts">
          {latestReceipt ? <Unsent pending={latestReceipt.pending} /> : null}
          <button type="button" className="dm-mini-link" onClick={onOpenCanvas}>
            {openLabel}
          </button>
        </div>

        <div className="dm-acts">
          {navSpec ? (
            <button type="button" className="dm-pill-btn" onClick={() => go(navSpec.route)}>
              {navSpec.label}
            </button>
          ) : null}

          {deliverable.kind === "post_article" ? (
            <button type="button" className="dm-pill-btn dm-pill-primary" disabled={busy} onClick={() => void handleAdopt("post_draft")}>
              {t("Save Draft")}
            </button>
          ) : null}

          {(deliverable.kind === "archive_batch" || deliverable.kind === "report") && !cityClosed && !missing ? (
            <button type="button" className="dm-pill-btn dm-pill-primary" disabled={busy} onClick={() => void handleAdopt("archive_item")}>
              {t("Sign to Archive")}
            </button>
          ) : null}

          {deliverable.kind === "bulletin_notice" ? (
            canManageCity && !cityClosed ? (
              <button
                type="button"
                className="dm-pill-btn dm-pill-primary"
                disabled={busy}
                onClick={() => void handleAdopt("bulletin_notice")}
              >
                {t("Post to Notices")}
              </button>
            ) : (
              <button
                type="button"
                className="dm-pill-btn"
                disabled={busy}
                onClick={() => void handleAdopt(defaultTargetFor("post_article"))}
              >
                {t("Save Draft")}
              </button>
            )
          ) : null}
        </div>
      </div>
    </article>
  );
}

export { InlinePluginActionsCard };

type TimelineItem = ChatRow | { readonly notice: EventNotice };

interface BubbleMeta {
  readonly attachments: readonly string[];
  readonly localContext: boolean;
}

interface CommittedTimelineProps {
  readonly timeline: readonly TimelineItem[];
  readonly history: ReturnType<typeof publishedPrompts>;
  readonly activeForCurrentBot: DemosTaskDetail | undefined;
  readonly snap: DemosSnapshot;
  readonly shellApps: readonly ShellAppLike[] | undefined;
  readonly requests: DemosFace["requests"] | undefined;
  readonly workApi: DemosProps["work"] | undefined;
  readonly cards: DemosFace["cards"] | undefined;
  readonly names: import("@pol/ui/helpers").NamesSnapshot;
  readonly cityName: string;
  readonly context: HomeContext | undefined;
  readonly telegram: ReactNode;
  readonly uiDraftRef: RefObject<{ readonly draft: string; readonly bindings: readonly Binding[] | undefined }>;
  readonly uiActions: DemosUiActions;
  readonly composerInputRef: RefObject<HTMLTextAreaElement | null>;
  readonly useFile: DemosProps["useFile"];
  readonly mentionEntities: ReturnType<typeof buildMentionEntityMap>;
  readonly latestMessage: DemosHomeTurn | undefined;
  readonly followUp: boolean;
  readonly inputs: ReturnType<typeof pendingInputs>;
  readonly timingReplyRef: RefObject<HTMLDivElement | null>;
  readonly revertingSkillSlug: string;
  readonly onRevertSkill: (botId: string, diff: DemosTurnSkillDiff) => Promise<void>;
  readonly onRetryActive: () => Promise<void>;
  readonly configure: DemosFace["configure"];
  readonly runRoutine: DemosFace["runRoutine"];
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly runAction: DemosFace["runAction"];
  readonly adopt: DemosFace["adopt"];
  readonly resume: DemosFace["resume"];
  readonly stop: DemosFace["stop"];
  readonly onOpenTask: (job: string, bot: string) => void;
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
  readonly renderNotice: (notice: EventNotice) => ReactNode;
  readonly taskErrorText: (message: string) => string;
  readonly userBubble: (text: string, turn: BubbleMeta, messageKey?: string) => ReactNode;
}

const CommittedTimeline = memo(function CommittedTimeline({
  timeline,
  history,
  activeForCurrentBot,
  snap,
  shellApps,
  requests,
  workApi,
  cards,
  names,
  cityName,
  context,
  telegram,
  uiDraftRef,
  uiActions,
  composerInputRef,
  useFile,
  mentionEntities,
  latestMessage,
  followUp,
  inputs,
  timingReplyRef,
  revertingSkillSlug,
  onRevertSkill,
  onRetryActive,
  configure,
  runRoutine,
  saveRoutine,
  runAction,
  adopt,
  resume,
  stop,
  onOpenTask,
  go,
  toast,
  t,
  renderNotice,
  taskErrorText,
  userBubble,
}: CommittedTimelineProps): ReactNode {
  return (
    <>
      {timeline.map((row, idx) => {
        if ("notice" in row) return renderNotice(row.notice);
        const { turn, task, key: messageKey } = row;
        if (turn.kind === "checkpoint") return null;
        const current = task.job === activeForCurrentBot?.job;
        const actions = {
          t,
          toast,
          onReply: (text: string) => {
            uiActions.setReplyQuote(draftOwner(snap), text);
            composerInputRef.current?.focus();
          },
        };
        const previous = timeline[idx - 1];
        const previousAt = previous && ("turn" in previous ? previous.turn.at : previous.notice.at);
        const showTimestamp = turn.at > 0 && (!previousAt || previousAt <= 0 || Math.abs(turn.at - previousAt) >= 600_000);
        const clockLabel = showTimestamp ? (context ? chatTime(turn.at) : formatTurnClock(turn.at)) : "";

        if (turn.kind === "service")
          return requests &&
            snap.city &&
            snap.me &&
            snap.scope === "self" &&
            !snap.activeBot.restored &&
            task.bot === snap.activeBot.id &&
            task.owner === snap.me &&
            !telegram ? (
            <ServiceReply key={messageKey} job={task.job} id={turn.ticket} cityId={snap.city} bot={task.bot} api={requests} t={t} go={go} />
          ) : null;
        if (turn.kind === "collaboration")
          return (
            <PeerExchange
              key={messageKey}
              turn={turn}
              parent={task.job}
              stop={stop}
              snap={snap}
              t={t}
              onContinue={(peer, rounds) => {
                const peerName = botTitleOf(peer, t);
                const latest =
                  rounds
                    .findLast((r) => r.answer.trim())
                    ?.answer.replace(/\s+/g, " ")
                    .trim() ||
                  rounds
                    .findLast((r) => r.request.trim())
                    ?.request.replace(/\s+/g, " ")
                    .trim() ||
                  "";
                const summary = latest.length > 140 ? `${latest.slice(0, 139).trimEnd()}…` : latest;
                const merged = mergeContinueTogetherDraft({
                  existingDraft: uiDraftRef.current.draft,
                  existingBindings: uiDraftRef.current.bindings,
                  peerId: peer.id,
                  peerName,
                  summary,
                  canBind: snap.canManageCity && !snap.cityClosed,
                });
                uiActions.setDraft(draftOwner(snap), merged.draft, merged.bindings);
                const el = composerInputRef.current;
                if (el) {
                  el.focus();
                  el.setSelectionRange(merged.draft.length, merged.draft.length);
                }
              }}
            />
          );
        if (turn.kind === "routine") {
          if (turn.manual && !turn.routineId) return null;
          return (
            <Fragment key={messageKey}>
              <div className="dm-provenance-block">
                <div className="dm-provenance-line">
                  <span>
                    {t("From Routine")} ·{" "}
                    {turn.recapEventTitle !== undefined
                      ? [t("Prepare Recap"), turn.recapEventTitle].filter(Boolean).join(" · ")
                      : turn.name}
                  </span>
                  {clockLabel ? <span>· {clockLabel}</span> : null}
                </div>
              </div>
            </Fragment>
          );
        }

        if (turn.kind === "user") {
          const userText = turn.resumed ? t("Resume") : turn.text;
          return (
            <Fragment key={messageKey}>
              <div className="dm-user-wrap" data-user-seq={turn.seq}>
                {clockLabel ? <div className="dm-time-divider">{clockLabel}</div> : null}
                <Message kind="user" text={userText || turn.attachments.join("\n") || t("Local Plugin Data")} {...actions}>
                  {userBubble(userText, turn, messageKey)}
                </Message>
              </div>
            </Fragment>
          );
        }

        if (turn.kind === "ask_card") {
          if (turn.ready) return <AccessCard key={messageKey} ready items={turn.ready} snap={snap} shellApps={shellApps} t={t} />;
          if (turn.expired) {
            return (
              <section key={messageKey} className="dm-skipped" data-control="ask" data-committed="true" data-status="expired">
                <span dir="auto">{turn.prompt}</span>
                <span className="dm-badge" data-tone="warn">
                  {t("Not Confirmed")}
                </span>
                <span className="dm-muted">{t("No parked question or approval request was found.")}</span>
              </section>
            );
          }
          if (turn.skipped) {
            return (
              <section key={messageKey} className="dm-skipped" data-control="ask" data-committed="true">
                <span dir="auto">{turn.prompt}</span>
                <span className="dm-badge">{t("Skipped")}</span>
              </section>
            );
          }
          if (turn.responses)
            return (
              <GeneratedCard key={messageKey} kind="receipt" state="ready" data-control="ask" data-committed="true">
                <h3 className="dm-prompt-title" dir="auto">
                  {turn.prompt}
                </h3>
                <dl className="ui-question-receipt">
                  {turn.responses.map((item) => (
                    <div key={item.prompt}>
                      <dt dir="auto">{item.prompt}</dt>
                      <dd dir="auto">{item.answer}</dd>
                    </div>
                  ))}
                </dl>
              </GeneratedCard>
            );
          const hasAnswerInOptions = turn.options.includes(turn.answer);
          return (
            <section key={messageKey} className="dm-prompt-card dm-control-committed" data-control="ask" data-committed="true">
              {turn.prompt ? (
                <h3 className="dm-prompt-title" dir="auto">
                  {turn.prompt}
                </h3>
              ) : null}
              <div className="dm-option-list">
                {turn.options.map((opt, optIdx) => {
                  const chosen = opt === turn.answer;
                  return (
                    <div key={opt} className="dm-option-row dm-option-static" data-chosen={chosen ? "true" : "false"}>
                      <span className="dm-option-key" aria-hidden="true">
                        {chosen ? "✓" : (OPTION_LETTERS[optIdx] ?? String(optIdx + 1))}
                      </span>
                      <span className="dm-option-label" dir="auto">
                        {opt}
                      </span>
                    </div>
                  );
                })}
                {!hasAnswerInOptions ? (
                  <div className="dm-option-row dm-option-static" data-chosen="true">
                    <span className="dm-option-key" aria-hidden="true">
                      ✓
                    </span>
                    <span className="dm-option-label" dir="auto">
                      {turn.answer}
                    </span>
                  </div>
                ) : null}
              </div>
            </section>
          );
        }

        if (turn.kind === "permission_card") {
          if (turn.variant === "connector") {
            const appId = turn.app ?? turn.title;
            if (current && inputs?.apps.includes(appId)) return null;
            const appLabel = pluginTitleOf(
              appId,
              snap.plugins.find((item) => item.app === appId)?.title,
              shellApps?.find((item) => item.name === appId)?.title,
              t,
            );
            const { connected: isEnabledNow, device, available, grantBot } = appAccess(snap, appId);
            return (
              <section
                key={messageKey}
                className="dm-control-card"
                data-control="connector"
                data-plugin-app={appId}
                data-committed={isEnabledNow ? "true" : "false"}
              >
                <div className="dm-control-row">
                  <span className="dm-drawer-glyph" aria-hidden="true">
                    <AppBadge app={appId} plugins={snap.plugins} shellApps={shellApps} size="lg" />
                  </span>
                  <div className="dm-work-main">
                    <strong className="dm-work-title">{appLabel}</strong>
                    {!isEnabledNow && device ? <span className="dm-work-sub">{t("Bots on This Device")}</span> : null}
                  </div>
                  {isEnabledNow ? (
                    <span className="dm-badge" data-tone="ok">
                      ✓ {t("Connected")}
                    </span>
                  ) : (
                    <div className="dm-acts">
                      {device && available && !grantBot ? (
                        <Button
                          variant="primary"
                          aria-label={t("Connect {app}", { app: appLabel })}
                          disabled={snap.busy || snap.cityClosed}
                          onClick={() =>
                            void configure({
                              disabledPlugins: snap.disabledPlugins.filter((p) => p !== appId),
                            }).then((r) => {
                              if (!r.ok) toast(t(outcomeErrorMessage(r, "Couldn’t save Agent settings. Try again.")), true);
                            })
                          }
                        >
                          {t("Connect")}
                        </Button>
                      ) : available ? (
                        <Button variant="ghost" onClick={() => uiActions.setConnectorsOpen(true)}>
                          {t("Connect Apps")}
                        </Button>
                      ) : (
                        <span className="dm-badge" data-tone="warn">
                          {t("Unavailable")}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </section>
            );
          }
          return (
            <ActionReceipt
              key={messageKey}
              turn={turn}
              city={snap.city}
              cityName={cityName}
              revertingSkill={Boolean(turn.skillDiff && revertingSkillSlug === (turn.skillDiff.slug || turn.skillDiff.after.name))}
              onRevertSkill={turn.skillDiff && workApi && snap.me && snap.city ? () => onRevertSkill(task.bot, turn.skillDiff!) : undefined}
              t={t}
            />
          );
        }

        if (turn.kind === "routine_card") {
          const liveRt = snap.routines.find((r) => r.id === turn.routineId);
          if (recapDelay(turn.schedule) !== undefined || draftSchedule(liveRt?.schedule ?? turn.schedule)) return null;
          const currentEnabled = liveRt ? liveRt.enabled : turn.enabled;
          const subtitle = formatRoutineSubtitle(liveRt ?? turn, t);
          return (
            <section key={messageKey} className="dm-control-card" data-control="routine" data-routine-card-id={turn.routineId}>
              <div className="dm-control-row">
                <span className="dm-drawer-glyph" aria-hidden="true">
                  <DrawerIcon icon="routine" />
                </span>
                <div className="dm-work-main">
                  <strong className="dm-work-title" dir="auto">
                    {liveRt?.name ?? turn.name}
                  </strong>
                  <span className="dm-work-sub">{subtitle}</span>
                </div>
                <div className="dm-acts">
                  <button
                    type="button"
                    className="dm-pill-btn"
                    disabled={snap.busy || snap.mode !== "agent"}
                    onClick={() => void runRoutine({ id: turn.routineId, bot: turn.bot })}
                  >
                    {t("Run Now")}
                  </button>
                  <button
                    type="button"
                    role="switch"
                    className="dm-switch"
                    aria-checked={currentEnabled}
                    aria-label={liveRt?.name ?? turn.name}
                    disabled={snap.busy || snap.mode !== "agent"}
                    onClick={() =>
                      void saveRoutine({
                        id: turn.routineId,
                        bot: turn.bot,
                        name: liveRt?.name ?? turn.name,
                        prompt: liveRt?.prompt ?? (turn.prompt || turn.name),
                        enabled: !currentEnabled,
                        ...((liveRt?.schedule ?? turn.schedule) ? { schedule: liveRt?.schedule ?? turn.schedule } : {}),
                        ...((liveRt?.eventType ?? turn.eventType) ? { eventType: liveRt?.eventType ?? turn.eventType } : {}),
                      })
                    }
                  >
                    <span className="dm-switch-thumb" />
                  </button>
                </div>
              </div>
            </section>
          );
        }

        if (turn.kind === "assistant") {
          const text = history.get(idx)?.visible ?? turn.text;
          if (!text && history.has(idx)) return null;
          const taskActions =
            current && turn === latestMessage && !turn.streaming && activeForCurrentBot?.state === "done"
              ? {
                  followUp,
                  disabled: snap.busy || snap.mode === "none",
                  onRetry: () => void onRetryActive(),
                }
              : undefined;
          return (
            <div key={messageKey} className="dm-turn-group">
              {clockLabel ? <div className="dm-time-divider">{clockLabel}</div> : null}
              <Message kind="assistant" text={text} {...actions} {...(taskActions ? { taskActions } : {})}>
                <div
                  ref={current && turn === latestMessage ? timingReplyRef : undefined}
                  className="dm-bot-bubble"
                  data-chat-message={messageKey}
                >
                  <Markdown text={text} citations={turn.citations} entities={mentionEntities} onNavigate={go} t={t} />
                </div>
              </Message>

              {turn.citations.length > 0 ? (
                <div className="dm-sources-row">
                  {turn.citations.map((cite) => (
                    <a key={cite.url} className="dm-source-card" href={cite.url} target="_blank" rel="noreferrer">
                      <span>[{cite.index}]</span>
                      <strong>{cite.site}</strong>
                      <span>· {cite.title}</span>
                    </a>
                  ))}
                </div>
              ) : null}
            </div>
          );
        }

        if (turn.kind === "deliverable") {
          if (recapPath(task) && parseBodyJson(turn.deliverable.body)?.workKind !== "article") {
            const articles = task.deliverables.filter(
              (entry) => entry.kind === "post_article" && parseBodyJson(entry.body)?.edition !== "manuscript",
            );
            const primary = articles[0];
            if (!primary || turn.deliverable.id !== primary.id) return null;
            const langLabels = articles.flatMap((entry) => {
              const lang = parseBodyJson(entry.body)?.lang;
              return lang === "zh-Hans" || lang === "zh" ? ["中文"] : lang === "en" ? ["English"] : [];
            });
            const meta = langLabels.length > 0 ? `${langLabels.join(" · ")} · ${t("Draft")}` : `${t("Recap")} · ${t("Draft")}`;
            return (
              <Message kind="file" key={messageKey} fileName={primary.title} text={deliverableToMarkdown(primary)} {...actions}>
                <ArticleCard
                  draft={primary}
                  useFile={useFile}
                  pair
                  label={t("Open Article")}
                  open={() => uiActions.openCanvas({ job: task.job, deliverableId: primary.id })}
                >
                  {meta}
                </ArticleCard>
              </Message>
            );
          }
          if (turn.deliverable.kind === "plugin_actions") {
            const parsed = previewDeliverable(turn.deliverable);
            if (parsed.kind === "plugin_actions") {
              const past = history.get(idx - 1);
              return (
                <InlinePluginActionsCard
                  go={go}
                  promptHistory={
                    past && (
                      <div data-chat-message={past.visible ? `${past.key}:prompt` : past.key} dir="auto">
                        <UserText text={past.prompt} entities={mentionEntities} />
                      </div>
                    )
                  }
                  people={
                    parsed.actions.some((a) =>
                      Object.values(
                        readInteraction(snap.plugins.find((p) => p.app === a.app)?.commands[a.command]?.args)?.fields ?? {},
                      ).some((h) => h.control === "people"),
                    )
                      ? (snap.residents ?? []).map((did) => {
                          const h = names.handle(did);
                          return { value: did, label: names.of(did), ...(h ? { detail: `@${h.replace(/^@+/, "")}` } : {}) };
                        })
                      : []
                  }
                  cards={cards}
                  key={messageKey}
                  job={task.job}
                  deliverable={turn.deliverable}
                  preview={parsed}
                  plugins={snap.plugins}
                  shellApps={shellApps}
                  receipts={snap.receipts}
                  cityClosed={snap.cityClosed}
                  busy={snap.busy}
                  runAction={runAction}
                  onOpenCanvas={
                    hasGardenPreview(turn.deliverable)
                      ? () => uiActions.openCanvas({ job: task.job, deliverableId: turn.deliverable.id })
                      : undefined
                  }
                  t={t}
                />
              );
            }
          }
          if (isGardenSite(turn.deliverable)) {
            const hasGardenActions = task.deliverables.some((entry) => {
              if (entry.kind !== "plugin_actions") return false;
              const parsedActions = previewDeliverable(entry);
              return (
                parsedActions.kind === "plugin_actions" &&
                parsedActions.actions.some((act) => act.app === "garden" && GARDEN_SITE_ACTION_COMMANDS.has(act.command))
              );
            });
            if (hasGardenActions) return null;
          }
          return (
            <Message
              key={messageKey}
              kind="file"
              fileName={turn.deliverable.title}
              text={() => deliverableToMarkdown(turn.deliverable)}
              {...actions}
            >
              <DeliverableAttachmentCard
                cards={cards}
                useFile={useFile}
                job={task.job}
                task={task}
                deliverable={turn.deliverable}
                plugins={snap.plugins}
                shellApps={shellApps}
                receipts={snap.receipts}
                canManageCity={snap.canManageCity}
                cityClosed={snap.cityClosed}
                busy={snap.busy}
                adopt={adopt}
                onOpenCanvas={() => uiActions.openCanvas({ job: task.job, deliverableId: turn.deliverable.id })}
                go={go}
                toast={toast}
                t={t}
              />
            </Message>
          );
        }

        return (
          <RecoveryCard
            key={messageKey}
            task={task}
            turn={turn}
            snap={snap}
            resume={resume}
            onRetry={current ? onRetryActive : async () => onOpenTask(task.job, task.bot)}
            onFollowUp={() => (current ? composerInputRef.current?.focus() : onOpenTask(task.job, task.bot))}
            message={taskErrorText}
            t={t}
          />
        );
      })}
    </>
  );
});

interface LiveStreamRegionProps {
  readonly useLive: DemosProps["useLive"] | undefined;
  readonly activeForCurrentBot: DemosTaskDetail | undefined;
  readonly runningChild: DemosTaskDetail | undefined;
  readonly committedTurns: readonly DemosHomeTurn[];
  readonly committedRequestIds: ReadonlySet<string>;
  readonly optimisticSubmissions: readonly DemosPendingSubmission[];
  readonly snap: DemosSnapshot;
  readonly activeTone: string;
  readonly shellApps: readonly ShellAppLike[] | undefined;
  readonly knownAppIds: ReadonlySet<string>;
  readonly appLabelOf: (app: string) => string;
  readonly mentionEntities: ReturnType<typeof buildMentionEntityMap>;
  readonly uiActions: DemosUiActions;
  readonly composerInputRef: RefObject<HTMLTextAreaElement | null>;
  readonly reportLiveFrame: (node: HTMLDivElement | null, liveTurn: DemosAssistantTurn | undefined) => (() => void) | undefined;
  readonly userBubble: (text: string, turn: BubbleMeta, messageKey?: string) => ReactNode;
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
  readonly children: ReactNode;
}

function LiveStreamRegion({
  useLive = useEmptyLive,
  activeForCurrentBot,
  runningChild,
  committedTurns,
  committedRequestIds,
  optimisticSubmissions,
  snap,
  activeTone,
  shellApps,
  knownAppIds,
  appLabelOf,
  mentionEntities,
  uiActions,
  composerInputRef,
  reportLiveFrame,
  userBubble,
  go,
  toast,
  t,
  children,
}: LiveStreamRegionProps): ReactNode {
  const activeJob = activeForCurrentBot?.job;
  const isRunning = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  const childJob = !isRunning ? runningChild?.job : undefined;
  const liveSnap = useLive((map) => (activeJob ? map.get(activeJob) : undefined));
  const childLiveSnap = useLive((map) => (childJob ? map.get(childJob) : undefined));
  const liveReplyRef = useRef<HTMLDivElement>(null);
  const activityTask = isRunning ? activeForCurrentBot : runningChild;
  const candidateLiveTurn = isRunning ? (liveSnap ? liveSnap.liveTurn : liveTurnForTask(activeForCurrentBot)) : undefined;
  const liveTurn =
    candidateLiveTurn &&
    !committedTurns.some(
      (turn) => turn.kind === "assistant" && (turn.id === candidateLiveTurn.id || (turn.streaming && turn.text === candidateLiveTurn.text)),
    )
      ? candidateLiveTurn
      : undefined;

  useLayoutEffect(() => reportLiveFrame(liveReplyRef.current, liveTurn), [reportLiveFrame, liveTurn]);

  const rawQueued = liveSnap?.queued ?? activeForCurrentBot?.queued ?? [];
  const visibleQueued = rawQueued.filter((item) => !item.requestId || !committedRequestIds.has(item.requestId));
  const queuedRequestIds = new Set(visibleQueued.map((item) => item.requestId).filter((id): id is string => Boolean(id)));
  const visibleOptimistic = optimisticSubmissions.filter((sub) => !queuedRequestIds.has(sub.requestId));

  const committedStreaming = committedTurns.some((turn) => turn.kind === "assistant" && turn.streaming);
  const hasStreamingAssistant = Boolean(liveTurn) || committedStreaming;
  const liveActivity: LiveActivityStatus | undefined =
    isRunning && activeForCurrentBot
      ? resolveLiveActivityStatus(activeForCurrentBot, committedTurns, knownAppIds, liveSnap)
      : runningChild
        ? resolveLiveActivityStatus(runningChild, projectHomeTurns(runningChild), knownAppIds, childLiveSnap)
        : undefined;
  const idleLabel = liveActivity?.labelKey === "Thinking carefully";
  const activeStep = liveActivity && liveActivity.visual === "bot" && !liveActivity.participants?.length ? liveActivity : undefined;
  const heldActivity = useHeld(activeStep, Boolean(activityTask && !hasStreamingAssistant), activityTask?.job ?? "");
  const shownActivity = idleLabel && !hasStreamingAssistant && heldActivity ? heldActivity : liveActivity;
  const liveApp = shownActivity?.app;
  const liveVisual = shownActivity?.visual;
  const liveLabel =
    idleLabel && hasStreamingAssistant
      ? t("Replying")
      : (shownActivity?.labelText ?? liveActivityLabel(shownActivity?.labelKey, t, liveApp && appLabelOf(liveApp)));

  const working =
    liveActivity?.participants?.flatMap((id) =>
      snap.bots.filter((b) => b.scope === "self" && b.id === id && id !== snap.activeBot.id && !b.restored && !b.pending),
    ) ?? [];
  const workingNames =
    working.length > 1
      ? new Intl.ListFormat(globalThis.document?.documentElement.lang || undefined, { type: "conjunction" }).format(
          working.map((b) => botTitleOf(b, t)),
        )
      : "";
  const progress =
    working.length && working.length === liveActivity?.participants?.length ? (
      <div role="status" className="dm-participants" data-working-count={working.length}>
        {working.length > 1 ? (
          <>
            {working.map((b) => (
              <BotAvatar key={b.id} bot={b} className="dm-participant-avatar" state="working" />
            ))}
            <span className="dm-shimmer-text" dir="auto">
              {t("{names} are working…", { names: workingNames })}
            </span>
          </>
        ) : (
          <>
            {working.map((b) => (
              <span className="dm-participant" key={b.id}>
                <BotAvatar bot={b} className="dm-participant-avatar" state="working" />
                <bdi>{botTitleOf(b, t)}</bdi>
              </span>
            ))}
            <span className="dm-shimmer-text">{t("Working…")}</span>
          </>
        )}
      </div>
    ) : shownActivity ? (
      <div
        className="dm-thinking-row"
        data-tone={activeTone}
        data-visual={liveVisual}
        data-state={activityTask?.state}
        data-activity-app={liveApp}
        aria-live="polite"
      >
        <BotAvatar bot={snap.activeBot} state={liveVisual === "bot" ? "working" : "thinking"} className="dm-thinking-bot" />
        {liveApp ? <AppBadge app={liveApp} plugins={snap.plugins} shellApps={shellApps} size="sm" /> : null}
        <span className="dm-shimmer-text" dir="auto">
          {liveLabel}
        </span>
      </div>
    ) : null;

  const actions = {
    t,
    toast,
    onReply: (text: string) => {
      uiActions.setReplyQuote(draftOwner(snap), text);
      composerInputRef.current?.focus();
    },
  };

  const hasPendingBubbles = visibleQueued.length > 0 || visibleOptimistic.length > 0;

  return (
    <>
      {liveTurn ? (
        <div key={liveTurn.id} className="dm-turn-group">
          <Message kind="assistant" text={liveTurn.text} {...actions}>
            <div
              ref={liveReplyRef}
              className="dm-bot-bubble"
              data-chat-message={activeForCurrentBot ? `${activeForCurrentBot.job}:${liveTurn.id}` : liveTurn.id}
            >
              <Markdown text={liveTurn.text} citations={liveTurn.citations} entities={mentionEntities} onNavigate={go} t={t} />
            </div>
          </Message>
          {liveTurn.citations.length > 0 ? (
            <div className="dm-sources-row">
              {liveTurn.citations.map((cite) => (
                <a key={cite.url} className="dm-source-card" href={cite.url} target="_blank" rel="noreferrer">
                  <span>[{cite.index}]</span>
                  <strong>{cite.site}</strong>
                  <span>· {cite.title}</span>
                </a>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      {hasPendingBubbles ? null : progress}
      {children}
      {visibleQueued.map((item) => (
        <div key={String(item.submissionId)} className="dm-user-wrap" aria-busy="true">
          {userBubble(item.text ?? "", { attachments: [], localContext: false })}
        </div>
      ))}
      {visibleOptimistic.map((sub) => (
        <div key={sub.requestId} className="dm-user-wrap" aria-busy="true">
          {userBubble(sub.text ?? "", { attachments: sub.attachments ?? [], localContext: sub.localContext === true })}
        </div>
      ))}
      {hasPendingBubbles ? progress : null}
    </>
  );
}

interface HomeChatStageProps {
  readonly requests?: DemosFace["requests"];
  readonly work?: DemosProps["work"];
  readonly roomContextId?: string | undefined;
  readonly cards?: DemosFace["cards"];
  readonly useLive?: DemosProps["useLive"];
  readonly loadEarlier?: DemosFace["loadEarlier"];
  readonly names: import("@pol/ui/helpers").NamesSnapshot;
  readonly telegram?: ReactNode;
  readonly handoffs?: ReactNode;
  readonly saveBot?: DemosFace["saveBot"] | undefined;
  readonly onTelegram?: ((text: string, bound?: boolean) => Promise<boolean | "busy">) | undefined;
  readonly cityName: string;
  readonly find: RefObject<(() => void) | null>;
  readonly target: { readonly key: string } | undefined;
  readonly gardenDraft?: DemosFace["gardenDraft"] | undefined;
  readonly gardenSeats?: DemosFace["gardenSeats"] | undefined;
  readonly fromGarden?: boolean | undefined;
  readonly fromGardenSeat?: string | undefined;
  readonly onAttachVisa?: ((handle: string | undefined) => void) | undefined;
  readonly context: HomeContext | undefined;
  readonly composerInputRef: RefObject<HTMLTextAreaElement | null>;
  readonly useFile: DemosProps["useFile"];
  readonly snap: DemosSnapshot;
  readonly activeChatLoading?: boolean;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly activeForCurrentBot?: DemosTaskDetail;
  readonly ui: ChatUiState;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly dispatch: DemosFace["dispatch"];
  readonly answer: DemosFace["answer"];
  readonly resume: DemosFace["resume"];
  readonly steer: DemosFace["steer"];
  readonly retrySubmission?: DemosFace["retrySubmission"];
  readonly dismissSubmission?: DemosFace["dismissSubmission"];
  readonly uploadAttachment?: DemosFace["uploadAttachment"];
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly toggleDrafts: ToggleDrafts;
  readonly runRoutine: DemosFace["runRoutine"];
  readonly onOpenTask: (job: string, bot: string) => void;
  readonly runAction: DemosFace["runAction"];
  readonly adopt: DemosFace["adopt"];
  readonly stop: DemosFace["stop"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function HomeChatStage({
  requests,
  work: workApi,
  roomContextId,
  cards,
  useLive,
  loadEarlier,
  names,
  telegram,
  handoffs,
  saveBot,
  onTelegram,
  cityName,
  find,
  target,
  gardenDraft,
  gardenSeats,
  fromGarden,
  fromGardenSeat,
  onAttachVisa,
  context,
  composerInputRef,
  useFile,
  snap,
  activeChatLoading = snap.activeChatLoading === true,
  shellApps,
  activeForCurrentBot,
  ui,
  uiActions,
  configure,
  dispatch,
  answer,
  resume,
  steer,
  retrySubmission,
  dismissSubmission,
  uploadAttachment,
  saveRoutine,
  toggleDrafts,
  runRoutine,
  onOpenTask,
  runAction,
  adopt,
  stop,
  go,
  toast,
  t,
}: HomeChatStageProps): ReactNode {
  const attachmentInput = useChatAttachments(snap, ui, uiActions, t);
  const fileInput = useRef<HTMLInputElement>(null);
  const feed = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const [seenReplies, setSeenReplies] = useState<number>();
  const following = useRef(true);
  const settledHeight = useRef<number | undefined>(undefined);
  const finding = useRef(false);
  const loadingEarlier = useRef(false);
  const uiDraftRef = useRef<{ readonly draft: string; readonly bindings: readonly Binding[] | undefined }>({
    draft: ui.draft,
    bindings: ui.bindings,
  });
  uiDraftRef.current = { draft: ui.draft, bindings: ui.bindings };
  const lastSent = activeForCurrentBot?.entries?.length
    ? activeForCurrentBot.entries.findLast((entry) => entry.kind === "user")?.entryId
    : activeForCurrentBot?.events.findLast((event) => event.kind === "user" || event.kind === "steer")?.seq;
  const thread = JSON.stringify([snap.city, snap.me, draftOwner(snap), activeForCurrentBot?.job, lastSent]);
  const isRunning = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  const [skipped, setSkipped] = useState<string>();

  const activeTone = agentToneOf(snap.activeBot);

  const activeErrorText =
    activeForCurrentBot?.state === "failed"
      ? activeForCurrentBot.error ||
        extractErrorEventText(activeForCurrentBot.events) ||
        activeForCurrentBot.entries?.findLast((e) => e.kind === "status" && e.mode === "failed")?.text
      : undefined;
  const taskErrorText = (message: string): string => {
    switch (cloudSetupIssue(message)) {
      case "key":
        return t("Add an exe.dev key in Embassy to start the cloud computer.");
      case "url":
        return t("Set a public HTTPS address for this city.");
    }
    if (message === "The assistant took too long to connect. Try again." || /^sandbox timed out after \d+ms$/.test(message)) {
      return t("The assistant took too long to connect. Try again.");
    }
    if (message === "The assistant's cloud computer has no pi agent installed.") {
      return t("The cloud computer needs pi. Contact a coordinator.");
    }
    if (message === "Couldn’t start the cloud computer. Try again.") return t("Couldn’t start the cloud computer. Try again.");
    if (message === "No cloud computer became available. Please try again later.") {
      return t("No cloud computer became available. Please try again later.");
    }
    if (message === "Publication was not confirmed. Check the destination before trying again.") {
      return t("Publication was not confirmed. Check the destination before trying again.");
    }
    for (const prefix of [
      "The requested drafts have not all been delivered.",
      "An illustrated draft is missing its image.",
      "A draft is missing its source reference.",
      "The requested list is missing verifiable sources.",
    ]) {
      if (message.startsWith(`${prefix} `)) return `${t(prefix)} ${t(message.slice(prefix.length + 1))}`;
    }
    return t(message);
  };
  const currentError = snap.error ?? activeErrorText;
  const showSetupBanner =
    snap.connection === "setup" || !!cloudSetupIssue(currentError) || isAiQuotaText(currentError) || isMissingAiKeyText(currentError);

  const question = activeForCurrentBot?.state === "waiting_approval" ? activeForCurrentBot.question : undefined;
  const inputs = pendingInputs(activeForCurrentBot);
  const callKey = question ? JSON.stringify([snap.city, snap.me, snap.activeBot.id, activeForCurrentBot?.job, question.callId]) : undefined;
  const skipQuestion = Boolean(
    (callKey && skipped === callKey) || ui.attachments.length || ui.includeLocalContext || ui.replyQuote || ui.eventQuestion,
  );

  const pendingTool = activeForCurrentBot?.pending?.tool;
  const rawPendingReview = activeForCurrentBot?.pending && parseEventJson(activeForCurrentBot.pending.input);
  const pendingReview =
    pendingTool === "propose_draft" &&
    isPlainRecord(rawPendingReview) &&
    typeof rawPendingReview.type === "string" &&
    typeof rawPendingReview.key === "string" &&
    "draft" in rawPendingReview
      ? Object.fromEntries(Object.entries(rawPendingReview).filter(([key]) => key !== "draft"))
      : rawPendingReview;
  const steps =
    question &&
    activeForCurrentBot?.scope === "self" &&
    activeForCurrentBot.owner === snap.me &&
    pendingTool === "ask_owner" &&
    activeForCurrentBot.pending?.callId === question.callId &&
    pendingReview?.prompt === question.prompt &&
    !question.options.length
      ? readQuestionSteps(pendingReview)
      : undefined;
  const questionKey = steps
    ? JSON.stringify([
        "ask_owner",
        draftOwner(snap),
        callKey,
        activeForCurrentBot?.entries?.length
          ? activeForCurrentBot.entries.findLast((e) => e.kind === "question" || e.kind === "approval")?.entryId
          : activeForCurrentBot?.events.findLast((e) => e.kind === "approval_req")?.seq,
        steps,
      ])
    : "";
  const session = useActionDraft(questionKey, !!steps, false);
  const [savedAnswer, saveAnswer] = session.field("question");
  const isMemory = pendingTool === "personal_memory";
  const isProposeDraft = pendingTool === "propose_draft" && isPlainRecord(rawPendingReview);
  const isSkillPending = (pendingTool === "pol_skill_save" || pendingTool === "skill_save") && isPlainRecord(rawPendingReview);
  const effectiveRoomId = useMemo(() => resolveTaskRoomId(activeForCurrentBot, roomContextId), [activeForCurrentBot, roomContextId]);
  const [revertingSkillSlug, setRevertingSkillSlug] = useState("");
  const revertTurnSkill = async (botId: string, diff: DemosTurnSkillDiff): Promise<void> => {
    if (!workApi || !snap.me || !snap.city || revertingSkillSlug) return;
    setRevertingSkillSlug(diff.slug || diff.after.name);
    try {
      let slug = diff.slug;
      let revision = diff.revision ?? "";
      if (!slug || !revision) {
        const cached = workApi.peekBotSkills?.({ owner: snap.me, cityId: snap.city, cityBot: false, bot: botId });
        const matchedCached = cached?.find((item) => (slug ? item.slug === slug : item.name === diff.after.name));
        if (matchedCached) {
          slug = matchedCached.slug;
          revision = matchedCached.revision;
        } else {
          const loaded = await workApi.botSkills({ owner: snap.me, cityId: snap.city, cityBot: false, bot: botId });
          if (!loaded.ok) {
            toast(t(loaded.error.messageKey), true);
            return;
          }
          const matched = loaded.data.skills.find((item) => (slug ? item.slug === slug : item.name === diff.after.name));
          if (!matched || !matched.canRestore) return;
          slug = matched.slug;
          revision = matched.revision;
        }
      }
      const res = await workApi.editBotSkill({
        owner: snap.me,
        cityId: snap.city,
        bot: botId,
        cityBot: false,
        slug,
        revision,
        action: "restore",
        confirmed: true,
      });
      if (!res.ok) toast(t(res.error.messageKey), true);
    } finally {
      setRevertingSkillSlug("");
    }
  };
  const memory = isMemory ? memoryReview(pendingReview, t) : undefined;
  const pendingSkillPreview = useMemo(() => {
    if (!isSkillPending || !isPlainRecord(rawPendingReview)) return undefined;
    const name = typeof rawPendingReview.name === "string" ? rawPendingReview.name.trim() : "";
    if (!name) return undefined;
    const summary = typeof rawPendingReview.summary === "string" ? rawPendingReview.summary.trim() : "";
    const stepsList = Array.isArray(rawPendingReview.steps) ? rawPendingReview.steps.filter((s): s is string => typeof s === "string") : [];
    const slug = typeof rawPendingReview.slug === "string" ? rawPendingReview.slug.trim() : "";
    const existing =
      snap.me && snap.city
        ? workApi
            ?.peekBotSkills?.({ owner: snap.me, cityId: snap.city, cityBot: false, bot: snap.activeBot.id })
            ?.find((item) => (slug ? item.slug === slug : item.name === name))
        : undefined;
    const prevRaw = isPlainRecord(rawPendingReview.previous) ? rawPendingReview.previous : undefined;
    const before = prevRaw
      ? {
          ...(typeof prevRaw.name === "string" ? { name: prevRaw.name } : {}),
          ...(typeof prevRaw.summary === "string" ? { summary: prevRaw.summary } : {}),
          ...(Array.isArray(prevRaw.steps) ? { steps: prevRaw.steps.filter((s): s is string => typeof s === "string") } : {}),
        }
      : existing;
    return <SkillDiffPreview before={before} after={{ name, summary, steps: stepsList }} t={t} />;
  }, [isSkillPending, rawPendingReview, snap.me, snap.city, snap.activeBot.id, workApi, t]);
  const review = isMemory ? memory?.content : (pendingSkillPreview ?? (pendingReview && <ReviewValue value={pendingReview} t={t} />));
  const deciding = useRef(false);
  const decide = async (allow: boolean, scope: ApprovalScope = "once", choiceOverride?: string): Promise<boolean> => {
    if (deciding.current || !activeForCurrentBot?.pending || snap.busy || snap.mode !== "agent" || (allow && !review && !isProposeDraft))
      return false;
    deciding.current = true;
    try {
      const base = resumeAgentInput(activeForCurrentBot, {
        threadId: activeForCurrentBot.job,
        resume: [{ interruptId: activeForCurrentBot.pending.callId, status: "resolved", payload: { allow } }],
      });
      if (!base) return false;
      const res = await answer({
        ...base,
        ...(choiceOverride ? { choice: choiceOverride } : {}),
        ...(allow && scope !== "once" ? { approvalScope: scope } : {}),
        ...(allow && scope === "room" && effectiveRoomId ? { roomId: effectiveRoomId } : {}),
      });
      if (!res.ok) toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t send answer. Try again."))), true);
      return res.ok;
    } finally {
      deciding.current = false;
    }
  };
  const { turns, rows } = useMemo(
    () => projectCommittedChat(activeForCurrentBot, snap.libraryTasks, { owner: snap.me, bot: snap.activeBot.id }),
    [activeForCurrentBot, snap.libraryTasks, snap.me, snap.activeBot.id],
  );
  const primary =
    context && snap.activeBot.id === "demos" && !snap.activeBot.custom && !snap.cityClosed && !showSetupBanner && snap.mode !== "none";
  const inbox = primary ? context.reminders.inbox : undefined;
  const idle = !snap.busy && !snap.error && (!activeForCurrentBot || activeForCurrentBot.state === "done");
  const delivered = useMemo(() => {
    if (!context || !inbox) return inbox;
    const assigned = new Set<string>();
    for (const task of new Set(rows.map((row) => row.task))) {
      if (task.owner !== snap.me || task.state === "failed" || task.state === "stopped") continue;
      const event = editorialEvent(task);
      if (event) assigned.add(event);
    }
    return deliverEvent(inbox, context.calendar, rows.at(-1)?.key, idle, assigned);
  }, [context, inbox, rows, idle, snap.me]);
  useEffect(() => {
    if (delivered && delivered !== inbox) uiActions.setEventInbox(delivered);
  }, [delivered, inbox, uiActions]);
  const messages = delivered?.messages ?? [];
  const newest = messages.at(-1);
  const prefs = delivered?.prefs;
  const previousPrefs = useRef(prefs);
  useLayoutEffect(() => {
    const requested =
      previousPrefs.current && prefs && (previousPrefs.current.focus !== prefs.focus || previousPrefs.current.topic !== prefs.topic);
    previousPrefs.current = prefs;
    const el = feed.current;
    if (finding.current || !el || !newest || (!newest.after && !requested) || (!requested && !following.current)) return;
    if (requested) {
      following.current = true;
      setSeenReplies(undefined);
    }
    el.scrollTop = el.scrollHeight;
  }, [newest, prefs]);
  const timeline = useMemo(
    () => promptsBeforeActions(delivered?.messages.length ? chatWithEvents(rows, delivered.messages) : rows),
    [rows, delivered?.messages],
  );
  const history = useMemo(
    () => publishedPrompts(timeline, { me: snap.me, scope: snap.scope, activeBot: snap.activeBot, receipts: snap.receipts }),
    [timeline, snap.me, snap.scope, snap.activeBot, snap.receipts],
  );
  const replies = messages.length + rows.reduce((count, { turn }) => count + Number(turn.kind === "assistant" && !turn.streaming), 0);
  const unread = seenReplies === undefined ? 0 : replies - seenReplies;

  const followUp =
    (activeForCurrentBot && activeForCurrentBot.state !== "done" && recoveryFor(activeForCurrentBot).kind !== "retry") ||
    turns.filter((turn) => turn.kind === "user").length > 1;
  const latestMessage = turns.findLast((turn) => turn.kind === "assistant" || turn.kind === "user");
  const { committedRequestIds, visibleTaskMap } = useMemo(() => {
    const visible = new Map<string, DemosTaskDetail>();
    if (activeForCurrentBot) visible.set(activeForCurrentBot.job, activeForCurrentBot);
    for (const row of rows) visible.set(row.task.job, row.task);
    const ids = new Set<string>();
    for (const task of visible.values()) {
      if (task.entries) {
        for (const entry of task.entries) {
          if (entry.requestId) ids.add(entry.requestId);
        }
      }
      for (const ev of task.events) {
        if (ev.requestId) ids.add(ev.requestId);
      }
    }
    return { committedRequestIds: ids, visibleTaskMap: visible };
  }, [activeForCurrentBot, rows]);

  const optimisticSubmissions = useMemo(
    () =>
      (snap.pendingSubmissions ?? []).filter((sub) => {
        if (sub.operation !== "demos.send" && sub.operation !== "agent.start" && sub.operation !== "agent.say") return false;
        if (sub.delivery !== "sending" && !(sub.delivery === "accepted" && sub.execution === "running")) return false;
        if (sub.bot !== snap.activeBot.id) return false;
        if (sub.job && activeForCurrentBot && sub.job !== activeForCurrentBot.job) return false;
        if (!sub.text && !(sub.attachments && sub.attachments.length > 0) && !sub.localContext) return false;
        if (committedRequestIds.has(sub.requestId)) return false;
        return true;
      }),
    [snap.pendingSubmissions, snap.activeBot.id, activeForCurrentBot, committedRequestIds],
  );

  const uncertainSubmissions = useMemo(
    () =>
      (snap.pendingSubmissions ?? []).filter((sub) => {
        if (sub.operation !== "demos.send" && sub.operation !== "agent.start" && sub.operation !== "agent.say") return false;
        if (sub.delivery !== "unknown" && !(sub.delivery === "unsent" && (!sub.errorCode || sub.errorCode === "not_delivered")))
          return false;
        if (!sub.text && !(sub.attachments && sub.attachments.length > 0)) return false;
        if (committedRequestIds.has(sub.requestId)) return false;
        const isNewThreadSend = sub.operation === "agent.start" || (sub.operation === "demos.send" && !sub.job);
        if (isNewThreadSend && (visibleTaskMap.has(sub.requestId) || (sub.job !== undefined && visibleTaskMap.has(sub.job)))) {
          return false;
        }
        const isFollowUpSend = sub.operation === "agent.say" || (sub.operation === "demos.send" && Boolean(sub.job));
        if (isFollowUpSend && sub.delivery === "unknown" && sub.job && sub.afterSeq !== undefined) {
          const targetTask = visibleTaskMap.get(sub.job);
          const afterSeq = sub.afterSeq;
          if (targetTask) {
            const entries = targetTask.entries ?? [];
            if (
              entries.some(
                (entry) =>
                  !entry.requestId &&
                  entry.entryId > afterSeq &&
                  entry.kind === "user" &&
                  (entry.text === sub.text || (entry.data ? parseEventJson(entry.data)?.text === sub.text : false)),
              )
            ) {
              return false;
            }
          }
        }
        return true;
      }),
    [snap.pendingSubmissions, committedRequestIds, visibleTaskMap],
  );

  const followKey = optimisticSubmissions.at(-1)?.requestId ?? (activeForCurrentBot ? thread : undefined);
  useLayoutEffect(() => {
    const el = feed.current;
    const list = content.current;
    if (!finding.current) {
      following.current = true;
      setSeenReplies(undefined);
    }
    if (!el || !list || !followKey) return;
    const follow = () => {
      if (finding.current || !following.current || !el.clientHeight) return;
      const selection = globalThis.getSelection?.();
      if (selection && !selection.isCollapsed && list.contains(selection.anchorNode)) return;
      el.scrollTop = el.scrollHeight;
      settledHeight.current = el.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(list);
    observer.observe(el);
    return () => observer.disconnect();
  }, [followKey]);

  const timing = useTurnTiming(activeForCurrentBot, latestMessage, dispatch, steer);
  const startMessage = timing.dispatch;
  const continueMessage = timing.steer;
  const onRetryActive = async (): Promise<void> => {
    if (!activeForCurrentBot || snap.busy || snap.mode === "none") return;
    if (followUp) {
      composerInputRef.current?.focus();
      return;
    }
    const latestCheckpoint = snap.mode === "agent" ? activeForCurrentBot.checkpoints.at(-1) : undefined;
    const res = await startMessage({
      ask: activeForCurrentBot.ask,
      keepSelection: true,
      bot: activeForCurrentBot.bot,
      ...(latestCheckpoint ? { fromJob: activeForCurrentBot.job, fromCheckpoint: latestCheckpoint.seq, continueBot: false } : {}),
    });
    if (!res.ok) {
      toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again."))), true);
    }
  };

  const onAnswerOption = async (choice: string): Promise<boolean> => {
    if (!activeForCurrentBot || !question || snap.busy || snap.mode !== "agent" || deciding.current) return false;
    const input = resumeAgentInput(activeForCurrentBot, {
      threadId: activeForCurrentBot.job,
      resume: [{ interruptId: activeForCurrentBot.question?.callId, status: "resolved", payload: { choice } }],
    });
    if (!input) return false;
    deciding.current = true;
    try {
      const res = await answer(input);
      if (!res.ok) toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t send answer. Try again."))), true);
      return res.ok;
    } finally {
      deciding.current = false;
    }
  };

  const runningChild = useMemo(() => {
    if (isRunning || !activeForCurrentBot) return undefined;
    const linked = [...delegatedJobs(activeForCurrentBot)].reverse();
    if (!linked.length) return undefined;
    for (const id of linked) {
      const child = snap.libraryTasks.find(
        (task) =>
          task.job === id &&
          task.owner === activeForCurrentBot.owner &&
          task.bot === activeForCurrentBot.bot &&
          task.scope === activeForCurrentBot.scope &&
          !task.accessError &&
          (task.state === "queued" || task.state === "running"),
      );
      if (!child) continue;
      const latestRoutine = child.recapProvenance?.triggerJson ?? child.entries?.findLast((event) => event.kind === "routine")?.data;
      const trigger = latestRoutine ? parseEventJson(latestRoutine) : undefined;
      if (isPlainRecord(trigger?.peerWork) || turns.some((turn) => turn.kind === "collaboration" && turn.child === child.job)) continue;
      if (child.state === "queued" && isPlainRecord(trigger?.waitingFor)) continue;
      return child;
    }
    return undefined;
  }, [isRunning, activeForCurrentBot, snap.libraryTasks, turns]);
  const knownAppIds = useMemo(
    () => new Set([...snap.plugins.map((p) => p.app), ...(shellApps?.map((a) => a.name) ?? [])]),
    [snap.plugins, shellApps],
  );
  const appLabelOf = useCallback(
    (app: string) =>
      pluginTitleOf(app, snap.plugins.find((item) => item.app === app)?.title, shellApps?.find((item) => item.name === app)?.title, t),
    [snap.plugins, shellApps, t],
  );
  const mentionEntities = useMemo(
    () =>
      buildMentionEntityMap({
        bots: snap.bots,
        routines: snap.routines,
        plugins: snap.plugins,
        shellApps,
        includeTelegram: Boolean(onTelegram || snap.imChannels?.length),
        t,
      }),
    [snap.bots, snap.routines, snap.plugins, shellApps, onTelegram, snap.imChannels, t],
  );

  const calendarEvents = context?.calendar.events;
  const eventLinks = useMemo(
    () =>
      calendarEvents &&
      new Map(calendarEvents.flatMap((e) => (e.archive ? [[e.href, e] as const, [e.archive, e] as const] : [[e.href, e] as const]))),
    [calendarEvents],
  );
  const userBubble = useCallback(
    (text: string, turn: BubbleMeta, messageKey?: string) => {
      const linked = linkedMessage(text, eventLinks);
      return (
        <div className="dm-user-pill" data-chat-message={messageKey} dir="auto">
          {linked.text ? <UserText text={linked.text} entities={mentionEntities} /> : null}
          {linked.event && (
            <button type="button" className="dm-event-source" onClick={() => linked.event && go(linked.event.href)}>
              <DrawerIcon icon="open" />
              {linked.event.title}
            </button>
          )}
          {turn.attachments.length > 0 || turn.localContext ? (
            <div className="dm-user-chips">
              {turn.attachments.map((att) => (
                <span key={att} className="dm-user-chip">
                  {att === "Selected-draft.md" ? t("Draft") : att}
                </span>
              ))}
              {turn.localContext ? <span className="dm-user-chip">{t("Local Plugin Data")}</span> : null}
            </div>
          ) : null}
        </div>
      );
    },
    [eventLinks, mentionEntities, go, t],
  );
  const sendingEvent = useRef(false);
  const sendEvent = async (e: EventRow, notice: EventNotice, action: MaterialAction) => {
    const availability = context?.materials.get(e.ref);
    if (
      !context ||
      !e.archive ||
      !idle ||
      sendingEvent.current ||
      !availability ||
      availability.sources === "empty" ||
      (action === "create" && availability.sources !== "pair") ||
      (action === "replay" && (availability.hasReplay || (availability.sources !== "pair" && !availability.canPairReplay))) ||
      (action === "intro" && availability.sources !== "article")
    )
      return;
    sendingEvent.current = true;
    const text = [materialRequest(action, t), e.archive].join("\n");
    try {
      const result =
        activeForCurrentBot && snap.mode === "agent"
          ? await continueMessage({ job: activeForCurrentBot.job, text })
          : await startMessage({
              ask: text,
              bot: snap.activeBot.id,
              web: snap.webEnabled,
              continueBot: !activeForCurrentBot,
              keepSelection: true,
            });
      if (!result.ok) toast(outcomeErrorMessage(result, t("Couldn’t send message. Try again.")), true);
      else {
        if (ui.eventRef === e.ref) uiActions.selectEvent(draftOwner(snap), "");
        if (action !== "check") uiActions.respondToEvent(context.reminders.inbox.owner, notice.key, "accept");
      }
    } finally {
      sendingEvent.current = false;
    }
  };
  const renderNotice = (notice: EventNotice) => {
    const e = calendarEvents?.find((item) => item.ref === notice.ref);
    if (!context || !e) return null;
    return (
      <EventMessage
        key={notice.key}
        context={context}
        event={e}
        notice={notice}
        go={go}
        useFile={useFile}
        t={t}
        disabled={!idle || ui.readingFiles}
        send={(action) => void sendEvent(e, notice, action)}
        link={(question) => {
          uiActions.selectEvent(draftOwner(snap), e.ref, question);
          composerInputRef.current?.focus();
        }}
      />
    );
  };
  return (
    <main className="dm-stage" {...attachmentInput.drop}>
      <ChatFind
        opener={find}
        feed={feed}
        composer={composerInputRef}
        finding={finding}
        following={following}
        syncing={snap.syncingHistory === true}
        rows={rows}
        target={target}
        t={t}
      />
      <div
        className="dm-chat-scroll"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!el.clientHeight) return;
          const resized = settledHeight.current !== undefined && settledHeight.current !== el.scrollHeight;
          settledHeight.current = el.scrollHeight;
          const atEnd = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          following.current = atEnd || (following.current && resized);
          setSeenReplies(following.current ? undefined : (previous) => previous ?? replies);
          if (el.scrollTop < 80 && activeForCurrentBot?.hasMoreBefore && loadEarlier && !loadingEarlier.current) {
            const job = activeForCurrentBot.job;
            const prevHeight = el.scrollHeight;
            const prevTop = el.scrollTop;
            loadingEarlier.current = true;
            void loadEarlier(job)
              .then((loaded) => {
                if (loaded && feed.current === el) {
                  requestAnimationFrame(() => {
                    if (feed.current === el) {
                      el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
                      settledHeight.current = el.scrollHeight;
                    }
                  });
                }
              })
              .finally(() => {
                loadingEarlier.current = false;
              });
          }
        }}
      >
        <div className="dm-chat-track" ref={content}>
          {showSetupBanner ? (
            <div className="dm-alert-banner" role="alert">
              <p className="dm-alert-text" dir="auto">
                {currentError ? taskErrorText(currentError) : t("Check the model and cloud computer in Embassy.")}
              </p>
              <div className="dm-acts">
                <Button type="button" variant="primary" onClick={() => go("/embassy/capabilities")}>
                  {t("Embassy")}
                </Button>
              </div>
            </div>
          ) : snap.error && snap.error !== activeErrorText ? (
            <p className="dm-alert" role="alert">
              {taskErrorText(snap.error)}
            </p>
          ) : null}

          {!activeForCurrentBot && !rows.length ? (
            telegram ? null : messages.length ? (
              messages.map(renderNotice)
            ) : optimisticSubmissions.length > 0 || uncertainSubmissions.length > 0 || handoffs ? null : activeChatLoading ? (
              <div className="dm-stream-loading" role="status" aria-busy="true">
                <BotAvatar bot={snap.activeBot} state="thinking" className="dm-greeting-bot" />
              </div>
            ) : (
              <div className="dm-stream-intro">
                <div className="dm-time-divider">{t("Today")}</div>
                <BotAvatar bot={snap.activeBot} state="idle" className="dm-greeting-bot" />
                <p className="dm-greeting" dir="auto">
                  {t("How can I help?")}
                </p>
              </div>
            )
          ) : (
            <>
              {(() => {
                const earlierTask =
                  rows.find((r) => r.task.hasMoreBefore)?.task ?? (activeForCurrentBot?.hasMoreBefore ? activeForCurrentBot : undefined);
                if (!earlierTask || !loadEarlier) return null;
                return (
                  <div className="dm-load-earlier">
                    <Button
                      type="button"
                      variant="ghost"
                      data-load-earlier=""
                      onClick={() => {
                        if (loadingEarlier.current) return;
                        const el = feed.current;
                        const prevHeight = el?.scrollHeight ?? 0;
                        const prevTop = el?.scrollTop ?? 0;
                        loadingEarlier.current = true;
                        void loadEarlier(earlierTask.job)
                          .then((loaded) => {
                            if (loaded && el && feed.current === el) {
                              requestAnimationFrame(() => {
                                if (feed.current === el) {
                                  el.scrollTop = prevTop + (el.scrollHeight - prevHeight);
                                  settledHeight.current = el.scrollHeight;
                                }
                              });
                            }
                          })
                          .finally(() => {
                            loadingEarlier.current = false;
                          });
                      }}
                    >
                      {t("Earlier")}
                    </Button>
                  </div>
                );
              })()}
              <CommittedTimeline
                timeline={timeline}
                history={history}
                activeForCurrentBot={activeForCurrentBot}
                snap={snap}
                shellApps={shellApps}
                requests={requests}
                workApi={workApi}
                cards={cards}
                names={names}
                cityName={cityName}
                context={context}
                telegram={telegram}
                uiDraftRef={uiDraftRef}
                uiActions={uiActions}
                composerInputRef={composerInputRef}
                useFile={useFile}
                mentionEntities={mentionEntities}
                latestMessage={latestMessage}
                followUp={followUp}
                inputs={inputs}
                timingReplyRef={timing.reply}
                revertingSkillSlug={revertingSkillSlug}
                onRevertSkill={revertTurnSkill}
                onRetryActive={onRetryActive}
                configure={configure}
                runRoutine={runRoutine}
                saveRoutine={saveRoutine}
                runAction={runAction}
                adopt={adopt}
                resume={resume}
                stop={stop}
                onOpenTask={onOpenTask}
                go={go}
                toast={toast}
                t={t}
                renderNotice={renderNotice}
                taskErrorText={taskErrorText}
                userBubble={userBubble}
              />
            </>
          )}

          <LiveStreamRegion
            useLive={useLive}
            activeForCurrentBot={activeForCurrentBot}
            runningChild={runningChild}
            committedTurns={turns}
            committedRequestIds={committedRequestIds}
            optimisticSubmissions={optimisticSubmissions}
            snap={snap}
            activeTone={activeTone}
            shellApps={shellApps}
            knownAppIds={knownAppIds}
            appLabelOf={appLabelOf}
            mentionEntities={mentionEntities}
            uiActions={uiActions}
            composerInputRef={composerInputRef}
            reportLiveFrame={timing.reportLiveFrame}
            userBubble={userBubble}
            go={go}
            toast={toast}
            t={t}
          >
            {activeForCurrentBot || rows.length > 0 ? (
              <>
                {snap.libraryTasks
                  .filter(
                    (item) =>
                      item.job !== activeForCurrentBot?.job &&
                      item.state === "waiting_approval" &&
                      rows.some((row) => row.task.job === item.job),
                  )
                  .map((item) => (
                    <button type="button" className="dm-pill-btn" key={item.job} onClick={() => onOpenTask(item.job, item.bot)}>
                      {item.question?.prompt || t("Needs Your Input")}
                    </button>
                  ))}

                {inputs ? (
                  <AccessCard
                    key={inputs.callId}
                    ready={false}
                    items={inputs}
                    roomId={effectiveRoomId}
                    snap={snap}
                    shellApps={shellApps}
                    configure={configure}
                    answer={answer}
                    attach={() => fileInput.current?.click()}
                    reload={() => onOpenTask(inputs.job, snap.activeBot.id)}
                    t={t}
                  />
                ) : question ? (
                  <GeneratedCard kind="inputs" className="dm-prompt-card" aria-label={t("Needs Your Input")}>
                    <div className="dm-question-head">
                      <h3 className="dm-prompt-title" dir="auto">
                        {question.prompt}
                      </h3>
                      <button
                        type="button"
                        className="dm-skip-question"
                        disabled={snap.busy}
                        onClick={() => {
                          setSkipped(skipped === callKey ? undefined : callKey);
                          composerInputRef.current?.focus();
                        }}
                      >
                        {skipped === callKey ? t("Answer") : t("Skip")}
                      </button>
                    </div>
                    {steps ? (
                      <div hidden={skipped === callKey}>
                        <GeneratedQuestions
                          key={questionKey}
                          initial={savedAnswer}
                          onDraft={saveAnswer}
                          steps={steps}
                          disabled={snap.busy || snap.mode !== "agent"}
                          t={t}
                          submit={async (values) => {
                            const sent = await onAnswerOption(steps.map(({ prompt }, i) => prompt + " " + values[i]).join("\n"));
                            if (sent) session.clear();
                            return sent;
                          }}
                        />
                      </div>
                    ) : skipped !== callKey && question.options.length > 0 ? (
                      <div className="dm-option-list">
                        {question.options.map((opt, idx) => (
                          <button
                            key={opt}
                            type="button"
                            className="dm-option-row"
                            disabled={snap.busy || snap.mode !== "agent"}
                            onClick={() => void onAnswerOption(opt)}
                          >
                            <span className="dm-option-key" aria-hidden="true">
                              {OPTION_LETTERS[idx] ?? String(idx + 1)}
                            </span>
                            <span className="dm-option-label" dir="auto">
                              {opt}
                            </span>
                          </button>
                        ))}
                      </div>
                    ) : null}
                  </GeneratedCard>
                ) : null}

                {activeForCurrentBot?.state === "waiting_approval" &&
                !question &&
                activeForCurrentBot.pending &&
                pendingTool !== "ask_owner" ? (
                  isProposeDraft && isPlainRecord(rawPendingReview) ? (
                    (() => {
                      const extracted = extractProposalDraft(rawPendingReview);
                      const approveDraft = async (editedText: string) => {
                        const override =
                          editedText !== extracted.initialText
                            ? JSON.stringify(applyEditedProposal(rawPendingReview, editedText))
                            : undefined;
                        return decide(true, "once", override);
                      };
                      return (
                        <DraftDiffCard
                          key={activeForCurrentBot.pending.callId}
                          draftKey={`propose:${activeForCurrentBot.job}:${activeForCurrentBot.pending.callId}`}
                          title={extracted.title || t("Save a draft")}
                          badge={t("Needs Your Input")}
                          beforeText={extracted.beforeText}
                          initialText={extracted.initialText}
                          disabled={snap.busy || snap.mode !== "agent"}
                          onApply={approveDraft}
                          onSaveDraft={approveDraft}
                          onDiscard={() => decide(false)}
                          t={t}
                        />
                      );
                    })()
                  ) : (
                    <ActionCard
                      tool={activeForCurrentBot.pending.tool}
                      title={memory?.title}
                      badge={memory?.badge ?? t("Needs Your Input")}
                      city={snap.city}
                      cityName={cityName}
                      t={t}
                    >
                      {review ?? <p role="alert">{t("This action couldn’t be displayed. Ask the Bot to prepare it again.")}</p>}
                      {isMemory ? (
                        <div className="dm-acts">
                          {review ? (
                            <Button
                              type="button"
                              variant={memory?.remove ? "danger" : "primary"}
                              disabled={snap.busy || snap.mode !== "agent"}
                              onClick={() => void decide(true)}
                            >
                              {memory?.remove ? t("Remove") : t("Save")}
                            </Button>
                          ) : null}
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={snap.busy || snap.mode !== "agent"}
                            onClick={() => void decide(false)}
                          >
                            {t("Cancel")}
                          </Button>
                        </div>
                      ) : canScopeToolApproval(activeForCurrentBot.pending.tool, rawPendingReview ?? activeForCurrentBot.pending.input) ? (
                        <ScopedApprovalActions
                          disabled={snap.busy || snap.mode !== "agent"}
                          canApprove={Boolean(review)}
                          roomId={effectiveRoomId}
                          onApprove={(scope) => void decide(true, scope)}
                          onDeny={() => void decide(false)}
                          t={t}
                        />
                      ) : (
                        <div className="dm-acts">
                          <Button
                            type="button"
                            variant="primary"
                            disabled={snap.busy || snap.mode !== "agent" || !review}
                            onClick={() => void decide(true, "once")}
                          >
                            {t("Approve")}
                          </Button>
                          <Button
                            type="button"
                            variant="ghost"
                            disabled={snap.busy || snap.mode !== "agent"}
                            onClick={() => void decide(false)}
                          >
                            {t("Deny")}
                          </Button>
                        </div>
                      )}
                    </ActionCard>
                  )
                ) : null}
              </>
            ) : null}
            {handoffs}
            {uncertainSubmissions.map((sub) => (
              <div key={sub.requestId} className="dm-user-wrap" data-delivery={sub.delivery}>
                {userBubble(sub.text ?? "", { attachments: sub.attachments ?? [], localContext: sub.localContext === true })}
                <div className="dm-acts">
                  <span role="status" className="dm-work-sub">
                    {t(deliveryStatusCopy(sub, snap.readiness))}
                  </span>
                  <button
                    type="button"
                    className="dm-mini-link"
                    disabled={snap.busy || snap.mode === "none"}
                    onClick={() => {
                      if (retrySubmission) {
                        void retrySubmission(sub.requestId).then((res) => {
                          if (!res.ok && res.error.code !== "outcome_unknown") {
                            toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t send message. Try again."))), true);
                          }
                        });
                        return;
                      }
                      if ((sub.operation === "demos.send" || sub.operation === "agent.say") && sub.job) {
                        void steer({ job: sub.job, text: sub.text ?? "", idempotencyKey: sub.requestId });
                      } else {
                        void dispatch({
                          ask: sub.text ?? "",
                          bot: sub.bot,
                          idempotencyKey: sub.requestId,
                          keepSelection: true,
                        });
                      }
                    }}
                  >
                    {t("Retry")}
                  </button>
                  {dismissSubmission ? (
                    <button
                      type="button"
                      className="dm-mini-link"
                      disabled={snap.busy}
                      onClick={() => {
                        void dismissSubmission(sub.requestId);
                      }}
                    >
                      {t("Dismiss")}
                    </button>
                  ) : null}
                </div>
              </div>
            ))}
          </LiveStreamRegion>
          {telegram}
        </div>
      </div>

      {seenReplies !== undefined ? (
        <button
          type="button"
          aria-label={unread > 0 ? t("Jump to Latest ({count})", { count: String(unread) }) : t("Jump to Latest")}
          className="dm-jump"
          onClick={() => {
            const el = feed.current;
            if (!el) return;
            following.current = true;
            el.scrollTop = el.scrollHeight;
            setSeenReplies(undefined);
          }}
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 20 20"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <path d="M10 4v12m-5-5 5 5 5-5" />
          </svg>
          {unread > 0 ? <span className="dm-jump-count">{unread}</span> : null}
        </button>
      ) : null}
      {!snap.cityClosed ? (
        <>
          <TasksPeek
            snap={snap}
            activeForCurrentBot={activeForCurrentBot}
            turns={turns}
            rows={rows}
            knownAppIds={knownAppIds}
            appLabelOf={appLabelOf}
            steer={steer}
            toast={toast}
            t={t}
          />
          <HomeComposer
            runRoutine={runRoutine}
            saveBot={saveBot}
            onTelegram={onTelegram}
            chatFileInput={fileInput}
            attachmentInput={attachmentInput}
            toggleDrafts={toggleDrafts}
            gardenDraft={gardenDraft}
            gardenSeats={gardenSeats}
            fromGarden={fromGarden}
            fromGardenSeat={fromGardenSeat}
            onAttachVisa={onAttachVisa}
            context={context}
            rows={rows}
            skipQuestion={skipQuestion}
            snap={snap}
            shellApps={shellApps}
            {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
            ui={ui}
            uiActions={uiActions}
            configure={configure}
            dispatch={startMessage}
            answer={answer}
            steer={continueMessage}
            uploadAttachment={uploadAttachment}
            resume={resume}
            stop={stop}
            toast={toast}
            t={t}
            externalTextareaRef={composerInputRef}
          />
        </>
      ) : null}
      {context?.reminders.opened && <ReminderOptions context={context} t={t} go={go} />}
    </main>
  );
}
