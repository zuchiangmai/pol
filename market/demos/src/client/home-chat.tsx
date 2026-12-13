import type { AppCommandSummary } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Textarea } from "@pol/ui-kit/textarea";
import { Unsent } from "@pol/ui-kit/unsent";
import type { FieldDescription } from "@pol/zu";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CONTENT_RECORDING_PPT_STARTER, starterPromptsForBot } from "../bots.ts";
import {
  type AdoptTarget,
  agentToneOf,
  cloudSetupIssue,
  type DemosDeliverable,
  type DemosPluginActionItem,
  type DemosPluginActionsPreview,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  defaultTargetFor,
  deliverableToMarkdown,
  extractErrorEventText,
  isAiQuotaText,
  isMissingAiKeyText,
  previewDeliverable,
} from "../model.ts";
import { type DemosHomeTurn, projectHomeTurns, resolveLiveActivityStatus } from "../turns.ts";
import { ArticleImage } from "./article-image.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { HomeComposer } from "./composer.tsx";
import { Markdown } from "./markdown.tsx";
import { Message, UserText } from "./message-actions.tsx";
import {
  adoptNavButtonOf,
  botDirectQuestionOf,
  botTitleOf,
  copyToClipboardSafe,
  type DemosFace,
  type DemosProps,
  type DemosTranslator,
  deliverableKindLabel,
  formatBytes,
  formatRoutineSubtitle,
  formatTurnClock,
  liveActivityLabel,
  outcomeErrorMessage,
  pluginTitleOf,
  starterPromptLabel,
} from "./shared.ts";
import type { ChatUiState, DemosUiActions } from "./store.ts";

const OPTION_LETTERS = ["A", "B", "C", "D", "E", "F"] as const;

function coerceEditedFieldValue(rawValue: string | boolean, fieldDesc: FieldDescription | undefined, initialValue: unknown): unknown {
  const fieldType =
    fieldDesc?.type ?? (typeof initialValue === "boolean" ? "boolean" : typeof initialValue === "number" ? "integer" : "string");
  if (fieldType === "boolean") return Boolean(rawValue);
  if (typeof rawValue === "boolean") return rawValue;
  if (fieldType === "integer") {
    const parsed = Number.parseInt(rawValue, 10);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof initialValue === "number") {
    const parsed = Number.parseFloat(rawValue);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (fieldType === "list" || fieldType === "map") {
    try {
      return JSON.parse(rawValue);
    } catch {
      return initialValue;
    }
  }
  return rawValue;
}

function extractEnumChoices(fieldDesc: FieldDescription | undefined): readonly string[] {
  if (!fieldDesc || !("enum" in fieldDesc)) return [];
  const rawEnum: unknown = Reflect.get(fieldDesc, "enum");
  if (Array.isArray(rawEnum) && rawEnum.every((v): v is string => typeof v === "string")) {
    return rawEnum;
  }
  return [];
}

function DeliverableAttachmentCard({
  useFile,
  job,
  deliverable,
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
  readonly deliverable: DemosDeliverable;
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
  const matchingReceipts = receipts.filter((r) => r.job === job && r.deliverableId === deliverable.id);
  const latestReceipt = matchingReceipts[0];

  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  const firstImage =
    preview.kind === "post_article"
      ? (preview.blocks.find((b) => b.kind === "image" && b.blob)?.blob ?? deliverable.blobs.find((b) => b.mime.startsWith("image/")))
      : deliverable.blobs.find((b) => b.mime.startsWith("image/"));

  const headings =
    preview.kind === "post_article" ? preview.blocks.filter((b) => b.kind === "heading" && b.text).map((b) => b.text ?? "") : [];
  const slideCount = preview.kind === "post_article" ? preview.blocks.filter((b) => b.kind === "image" && b.blob).length : 0;
  const sectionCount =
    preview.kind === "post_article"
      ? headings.length > 0
        ? headings.length
        : Math.max(1, preview.blocks.filter((b) => b.kind === "paragraph").length)
      : 0;

  const subtitle =
    preview.kind === "post_article"
      ? preview.lead
      : preview.kind === "bulletin_notice"
        ? preview.text.slice(0, 140)
        : preview.kind === "report"
          ? preview.text.slice(0, 140)
          : deliverable.summary;

  const navSpec = latestReceipt && latestReceipt.target !== "plugin_command" ? adoptNavButtonOf(latestReceipt.target, t) : undefined;
  const openLabel = preview.kind === "post_article" ? t("Open Article") : t("Open Canvas");

  return (
    <article className="dm-att-card" data-deliverable-id={deliverable.id}>
      {firstImage ? (
        <figure className="dm-att-thumb dm-att-hero">
          <ArticleImage className="dm-img dm-att-hero-img" blob={firstImage} alt={firstImage.alt ?? deliverable.title} useFile={useFile} />
        </figure>
      ) : null}

      <button type="button" className="dm-att-hit" onClick={onOpenCanvas}>
        <span className="dm-att-icon" aria-hidden="true">
          📄
        </span>
        <span className="dm-att-body">
          <span className="dm-att-title" dir="auto">
            {deliverable.title}
          </span>
          <span className="dm-att-meta">
            <span>{deliverableKindLabel(deliverable.kind, t)}</span>
            {sectionCount > 0 ? (
              <>
                <span>·</span>
                <span>{t("{count} sections", { count: sectionCount })}</span>
              </>
            ) : null}
            {slideCount > 0 ? (
              <>
                <span>·</span>
                <span>{t("{count} slides", { count: slideCount })}</span>
              </>
            ) : null}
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
          {headings.length > 0 ? (
            <span className="dm-att-sub" dir="auto">
              {headings.slice(0, 3).join(" · ")}
            </span>
          ) : null}
        </span>
        <span className="dm-att-chev" aria-hidden="true">
          ›
        </span>
      </button>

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

          {(deliverable.kind === "archive_batch" || deliverable.kind === "report") && !cityClosed ? (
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

function InlinePluginActionsCard({
  job,
  deliverable,
  preview,
  plugins,
  receipts,
  cityClosed,
  busy,
  runAction,
  toast,
  t,
}: {
  readonly job: string;
  readonly deliverable: DemosDeliverable;
  readonly preview: DemosPluginActionsPreview;
  readonly plugins: readonly AppCommandSummary[];
  readonly receipts: readonly DemosReceipt[];
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly runAction: DemosFace["runAction"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}): ReactNode {
  const pluginMap = new Map(plugins.map((p) => [p.app, p]));
  const matchingReceipts = receipts.filter((r) => r.target === "plugin_command" && r.job === job && r.deliverableId === deliverable.id);
  const [signedHere, setSignedHere] = useState<ReadonlySet<string>>(() => new Set());
  const signed = (act: DemosPluginActionItem) =>
    signedHere.has(act.id) ||
    matchingReceipts.some(
      (receipt) =>
        receipt.targetKeys[0] === `${act.app}.${act.command}` &&
        (receipt.targetKeys[1] === act.id || (receipt.targetKeys.length === 1 && preview.actions.length === 1)),
    );

  const [selectedIds, setSelectedIds] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(preview.actions.map((act) => [act.id, true])),
  );
  const [selectedChoiceByAction, setSelectedChoiceByAction] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      preview.actions.filter((act) => act.choices && act.choices.length > 0).map((act) => [act.id, act.choices?.[0]?.id ?? ""]),
    ),
  );
  const [editedArgsByAction, setEditedArgsByAction] = useState<Readonly<Record<string, Readonly<Record<string, unknown>>>>>({});

  const effectiveArgsFor = (act: DemosPluginActionItem): Record<string, unknown> => {
    const chosenId = selectedChoiceByAction[act.id];
    const chosen = act.choices?.find((c) => c.id === chosenId);
    const edits = editedArgsByAction[act.id] ?? {};
    return {
      ...act.args,
      ...(chosen?.args ?? {}),
      ...edits,
    };
  };

  const setField = (act: DemosPluginActionItem, fieldName: string, rawVal: string | boolean, fieldDesc?: FieldDescription): void => {
    const base = effectiveArgsFor(act);
    const coerced = coerceEditedFieldValue(rawVal, fieldDesc, base[fieldName]);
    setEditedArgsByAction((prev) => ({
      ...prev,
      [act.id]: {
        ...(prev[act.id] ?? {}),
        [fieldName]: coerced,
      },
    }));
  };

  const checkedActions = preview.actions.filter((act) => !signed(act) && selectedIds[act.id] !== false);

  const handleSignAndRun = async (): Promise<void> => {
    if (checkedActions.length === 0) return;
    for (const act of checkedActions) {
      const finalArgs = effectiveArgsFor(act);
      const res = await runAction({
        job,
        deliverableId: deliverable.id,
        actionId: act.id,
        app: act.app,
        command: act.command,
        argsJson: JSON.stringify(finalArgs),
      });
      if (!res.ok) {
        toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
        return;
      }
      setSignedHere((previous) => new Set([...previous, act.id]));
    }
  };

  const isSignedOff = preview.actions.length > 0 && preview.actions.every(signed);
  const combinedChip = preview.actions.map((a) => `${a.app}.${a.command}`).join(" + ");

  return (
    <section
      className="dm-action-box"
      data-control="actions"
      data-committed={isSignedOff ? "true" : "false"}
      data-deliverable-id={deliverable.id}
      aria-label={preview.title}
    >
      <div className="dm-action-head">
        <h3 className="dm-action-title" dir="auto">
          {preview.title}
        </h3>
        {isSignedOff ? (
          <span className="dm-acts">
            <span className="dm-badge" data-tone="ok">
              {t("Signed Off")}
            </span>
            <Unsent pending={matchingReceipts.some((receipt) => receipt.pending)} />
          </span>
        ) : null}
      </div>

      {preview.summary ? (
        <p className="dm-page-excerpt" dir="auto">
          {preview.summary}
        </p>
      ) : null}

      {preview.actions.map((act) => {
        const done = signed(act);
        const cmdDesc = pluginMap.get(act.app)?.commands[act.command];
        const schemaFields = cmdDesc?.args.fields ?? {};
        const currentArgs = effectiveArgsFor(act);
        const fieldNames = [...new Set([...Object.keys(schemaFields), ...Object.keys(currentArgs)])].filter(
          (k) => k !== "limit" && k !== "cursor" && k !== "dryRun" && k !== "idempotencyKey",
        );

        return (
          <div key={act.id} className="dm-action-item" data-action-id={act.id}>
            <div className="dm-row">
              <label className="dm-check-label">
                <input
                  type="checkbox"
                  disabled={done || busy}
                  checked={done || selectedIds[act.id] !== false}
                  onChange={(e) => setSelectedIds((prev) => ({ ...prev, [act.id]: e.target.checked }))}
                />
                <span dir="auto">{act.label}</span>
              </label>
              {done && !isSignedOff ? (
                <span className="dm-badge" data-tone="ok">
                  {t("Signed Off")}
                </span>
              ) : null}
              <span className="dm-code-chip">
                {act.app}.{act.command}
              </span>
            </div>

            {!done && act.choices && act.choices.length > 0 ? (
              <div className="dm-lib-list">
                {act.choices.map((choice) => {
                  const isOn = (selectedChoiceByAction[act.id] ?? act.choices?.[0]?.id) === choice.id;
                  return (
                    <button
                      key={choice.id}
                      type="button"
                      className="dm-choice-row"
                      data-on={isOn ? "true" : "false"}
                      onClick={() => setSelectedChoiceByAction((prev) => ({ ...prev, [act.id]: choice.id }))}
                    >
                      <span dir="auto">{choice.label}</span>
                      {choice.badge ? (
                        <span className="dm-badge" data-tone={isOn ? "ok" : undefined}>
                          {choice.badge}
                        </span>
                      ) : null}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {fieldNames.length > 0 && (!done || signedHere.has(act.id)) ? (
              <div className="dm-schema-fields">
                {fieldNames.map((fieldName) => {
                  const fieldDesc = schemaFields[fieldName];
                  const val = currentArgs[fieldName];
                  const enumChoices = extractEnumChoices(fieldDesc);
                  const isBool = fieldDesc?.type === "boolean" || typeof val === "boolean";
                  const isNum = fieldDesc?.type === "integer" || typeof val === "number";
                  const isComplex = fieldDesc?.type === "list" || fieldDesc?.type === "map" || (typeof val === "object" && val !== null);
                  const wide = !isBool && !isNum && enumChoices.length === 0;

                  const displayValue = isComplex ? JSON.stringify(val) : val === undefined || val === null ? "" : String(val);
                  if (done) {
                    return (
                      <div key={fieldName} className="dm-committed-kv">
                        <span className="dm-committed-k">{fieldName}</span>
                        <span className="dm-committed-v">{displayValue || "—"}</span>
                      </div>
                    );
                  }
                  if (isBool) {
                    return (
                      <label key={fieldName} className="dm-check-label">
                        <input
                          type="checkbox"
                          checked={Boolean(val)}
                          onChange={(e) => setField(act, fieldName, e.target.checked, fieldDesc)}
                        />
                        <span>{fieldName}</span>
                      </label>
                    );
                  }

                  if (enumChoices.length > 0) {
                    return (
                      <label key={fieldName} className="dm-schema-field">
                        <span>{fieldName}</span>
                        <select
                          className="dm-select"
                          value={typeof val === "string" ? val : (enumChoices[0] ?? "")}
                          onChange={(e) => setField(act, fieldName, e.target.value, fieldDesc)}
                        >
                          {enumChoices.map((opt) => (
                            <option key={opt} value={opt}>
                              {opt}
                            </option>
                          ))}
                        </select>
                      </label>
                    );
                  }

                  return (
                    <label key={fieldName} className="dm-schema-field" data-wide={wide ? "true" : undefined}>
                      <span>{fieldName}</span>
                      <input
                        className="dm-input"
                        type={isNum ? "number" : "text"}
                        value={displayValue}
                        onChange={(e) => setField(act, fieldName, e.target.value, fieldDesc)}
                      />
                    </label>
                  );
                })}
              </div>
            ) : null}
          </div>
        );
      })}

      <div className="dm-row">
        {combinedChip ? <span className="dm-code-chip">{combinedChip}</span> : <span />}
        {!cityClosed && !isSignedOff ? (
          <Button type="button" variant="primary" disabled={busy || checkedActions.length === 0} onClick={() => void handleSignAndRun()}>
            {t("Sign & Run")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

interface HomeChatStageProps {
  readonly useFile: DemosProps["useFile"];
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot?: DemosTaskDetail;
  readonly ui: ChatUiState;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly dispatch: DemosFace["dispatch"];
  readonly answer: DemosFace["answer"];
  readonly steer: DemosFace["steer"];
  readonly restore: DemosFace["restore"];
  readonly branchCheckpoint: DemosFace["branchCheckpoint"];
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly runRoutine: DemosFace["runRoutine"];
  readonly handoffBot: DemosFace["handoffBot"];
  readonly runAction: DemosFace["runAction"];
  readonly adopt: DemosFace["adopt"];
  readonly stop: DemosFace["stop"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function HomeChatStage({
  useFile,
  snap,
  activeForCurrentBot,
  ui,
  uiActions,
  configure,
  dispatch,
  answer,
  steer,
  restore,
  branchCheckpoint,
  saveRoutine,
  runRoutine,
  handoffBot,
  runAction,
  adopt,
  stop,
  go,
  toast,
  t,
}: HomeChatStageProps): ReactNode {
  const feed = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const share = useRef<HTMLFieldSetElement>(null);
  const [away, setAway] = useState(false);
  const following = useRef(true);
  const [copiedTurnId, setCopiedTurnId] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string>();
  const [activityNowMs, setActivityNowMs] = useState<number>(() => Date.now());
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const composerInputRef = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = feed.current;
    const list = content.current;
    if (!el || !list || !activeForCurrentBot?.job) return;
    following.current = true;
    setAway(false);
    const follow = () => {
      if (!following.current || !el.clientHeight) return;
      const selection = globalThis.getSelection?.();
      if (selection && !selection.isCollapsed && list.contains(selection.anchorNode)) return;
      el.scrollTop = el.scrollHeight;
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(list);
    observer.observe(el);
    return () => observer.disconnect();
  }, [activeForCurrentBot?.job]);

  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const activeTone = agentToneOf(snap.activeBot);

  const isWebLocked = Boolean(activeForCurrentBot?.tainted || snap.botStatuses[snap.activeBot.id]?.tainted) || ui.includeLocalContext;
  const effectiveWebEnabled = snap.webEnabled && !isWebLocked;

  const activeErrorText =
    activeForCurrentBot?.state === "failed" ? activeForCurrentBot.error || extractErrorEventText(activeForCurrentBot.events) : undefined;
  const taskErrorText = (message: string): string => {
    switch (cloudSetupIssue(message)) {
      case "key":
        return t("Add an exe.dev key in Embassy to start the cloud computer.");
      case "url":
        return t("Set a public HTTPS address for this city.");
    }
    if (message === "The assistant's cloud computer has no pi agent installed.") {
      return t("The cloud computer needs pi. Contact a coordinator.");
    }
    if (message === "Couldn’t start the cloud computer. Try again.") return t("Couldn’t start the cloud computer. Try again.");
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
    snap.mode === "none" || !!cloudSetupIssue(currentError) || isAiQuotaText(currentError) || isMissingAiKeyText(currentError);

  const question = activeForCurrentBot?.state === "waiting_approval" ? activeForCurrentBot.question : undefined;
  const callKey = question ? JSON.stringify([activeForCurrentBot?.job, question.callId]) : undefined;
  const skipQuestion = Boolean((callKey && skipped === callKey) || ui.attachments.length || ui.includeLocalContext || ui.replyQuote);
  const pendingTool = activeForCurrentBot?.pending?.tool;
  const destination =
    pendingTool === "publish_city_notice" ? t("Notices") : pendingTool === "publish_city_archive" ? t("Archive") : undefined;
  const turns: readonly DemosHomeTurn[] = projectHomeTurns(activeForCurrentBot);
  const checkpoints = turns
    .flatMap((item) => (item.kind === "checkpoint" ? [item.checkpoint] : []))
    .filter((cp) => cp.label !== "Turn complete" && cp.label !== "Paused: ask_owner");
  const latestDeliverable = activeForCurrentBot?.deliverables.at(-1);
  const otherBots = snap.bots.filter((b) => b.id !== snap.activeBot.id);

  const botNameById = (botId: string): string => {
    const found = snap.bots.find((b) => b.id === botId);
    return found ? botTitleOf(found, t) : botId;
  };

  const followUp =
    activeForCurrentBot?.state === "stopped" ||
    (activeForCurrentBot?.state === "failed" && (activeForCurrentBot.steps > 0 || activeForCurrentBot.tokens > 0)) ||
    turns.filter((turn) => turn.kind === "user").length > 1;
  const retryLabel = followUp ? t("Follow Up") : t("Retry");

  const onRetryActive = async (): Promise<void> => {
    if (!activeForCurrentBot || snap.busy || snap.mode === "none") return;
    if (followUp) {
      composerInputRef.current?.focus();
      return;
    }
    const latestCheckpoint = snap.mode === "agent" ? activeForCurrentBot.checkpoints.at(-1) : undefined;
    const res = await dispatch({
      ask: activeForCurrentBot.ask,
      bot: activeForCurrentBot.bot,
      role: activeForCurrentBot.role,
      scope: activeForCurrentBot.scope,
      ...(latestCheckpoint ? { fromJob: activeForCurrentBot.job, fromCheckpoint: latestCheckpoint.seq, continueBot: false } : {}),
    });
    if (!res.ok) {
      toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again."))), true);
    }
  };

  const onStarterPrompt = async (promptText: string): Promise<void> => {
    if (ui.readingFiles) return;
    if (ui.draft.trim() || ui.replyQuote) {
      const draft = [ui.draft.trimEnd(), starterPromptLabel(promptText, t)].filter(Boolean).join("\n");
      uiActions.setDraft(snap.activeBot.id, draft);
      composerInputRef.current?.focus();
      return;
    }
    if (promptText === CONTENT_RECORDING_PPT_STARTER && ui.attachments.length === 0) {
      uiActions.setDraft(
        snap.activeBot.id,
        t("Synthesize this talk recording and slide deck into an illustrated article. Let’s align on the editorial angle first."),
      );
      fileInputRef.current?.click();
      composerInputRef.current?.focus();
      return;
    }
    const translated = starterPromptLabel(promptText, t);
    if (snap.busy || snap.mode === "none") {
      uiActions.setDraft(snap.activeBot.id, translated);
      return;
    }
    const res = await dispatch({
      ask: translated,
      bot: snap.activeBot.id,
      web: effectiveWebEnabled,
      continueBot: true,
      keepSelection: true,
      ...(ui.includeLocalContext ? { includeLocalPluginContext: true } : {}),
      ...(ui.attachments.length > 0 ? { attachments: ui.attachments } : {}),
    });
    if (res.ok) {
      uiActions.markSent(snap.activeBot.id, ui);
    } else {
      toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again."))), true);
    }
  };

  const onAnswerOption = async (choice: string): Promise<void> => {
    if (!activeForCurrentBot) return;
    const res = await answer({
      job: activeForCurrentBot.job,
      choice,
      ...(activeForCurrentBot.question ? { callId: activeForCurrentBot.question.callId } : {}),
      allow: true,
    });
    if (!res.ok) toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t send answer. Try again."))), true);
  };

  const onRestoreConfirm = async (): Promise<void> => {
    const job = ui.restoreJob ?? activeForCurrentBot?.job;
    const seq = ui.restoreSeq;
    if (!job || seq === null) return;
    const ask = ui.restoreAsk.trim();
    const res = await restore({
      job,
      seq,
      ...(ask ? { ask } : {}),
    });
    if (res.ok) uiActions.openRestore(null);
    else toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t restore checkpoint. Try again."))), true);
  };

  const onBranchConfirm = async (): Promise<void> => {
    const job = ui.restoreJob ?? activeForCurrentBot?.job;
    const seq = ui.restoreSeq;
    if (!job || seq === null) return;
    const ask = ui.restoreAsk.trim() || activeForCurrentBot?.ask || t("Continue from checkpoint");
    const res = await branchCheckpoint({
      job,
      seq,
      ask,
      bot: snap.activeBot.id,
    });
    if (res.ok) uiActions.openRestore(null);
    else toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again."))), true);
  };

  const onShareCopyMarkdown = async (): Promise<void> => {
    const md = latestDeliverable
      ? deliverableToMarkdown(latestDeliverable)
      : turns
          .filter((item) => item.kind === "user" || item.kind === "assistant")
          .map((item) => (item.kind === "user" ? `**You:** ${item.text}` : `**${activeBotTitle}:**\n\n${item.text}`))
          .join("\n\n");
    if (!(await copyToClipboardSafe(md))) toast(t("Couldn’t copy."), true);
    uiActions.setShareMenuOpen(false);
  };

  const onShareSaveDraft = async (): Promise<void> => {
    if (!activeForCurrentBot || !latestDeliverable) return;
    const res = await adopt({
      job: activeForCurrentBot.job,
      deliverableId: latestDeliverable.id,
      target: "post_draft",
    });
    uiActions.setShareMenuOpen(false);
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  const isRunning = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  const starterPrompts = starterPromptsForBot(snap.activeBot);
  const liveActivity =
    isRunning && (activeForCurrentBot.state === "queued" || !activeForCurrentBot.draftText)
      ? resolveLiveActivityStatus(activeForCurrentBot, turns, activityNowMs)
      : undefined;

  let lastUserTurnIdx = -1;
  for (let i = turns.length - 1; i >= 0; i--) {
    if (turns[i]?.kind === "user") {
      lastUserTurnIdx = i;
      break;
    }
  }

  useEffect(() => {
    if (!isRunning) return;
    setActivityNowMs(Date.now());
    const timer = setInterval(() => {
      setActivityNowMs(Date.now());
    }, 10_000);
    return () => clearInterval(timer);
  }, [isRunning]);

  return (
    <main className="dm-stage">
      <div className="dm-stage-float">
        <button
          type="button"
          className="dm-agent-capsule"
          data-tone={activeTone}
          aria-expanded={ui.drawerOpen}
          onClick={() => uiActions.setDrawerOpen(!ui.drawerOpen, ui.drawerTab === "canvas" ? "activity" : ui.drawerTab)}
        >
          <BotAvatar bot={snap.activeBot} className="dm-capsule-bot-svg" />
          <span className="dm-capsule-name">{activeBotTitle}</span>
          {isRunning ? <span className="dm-capsule-dot" data-running="true" /> : null}
          {snap.activeBot.pending ? <Unsent pending={true} /> : null}
          {isWebLocked ? <span className="dm-capsule-lock">{t("Private")}</span> : null}
        </button>

        <div className="dm-float-right">
          {!ui.drawerOpen && activeForCurrentBot ? (
            <fieldset
              aria-label={t("Share")}
              className="dm-share-wrap"
              ref={share}
              onBlur={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget)) uiActions.setShareMenuOpen(false);
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && ui.shareMenuOpen) {
                  uiActions.setShareMenuOpen(false);
                  share.current?.querySelector("button")?.focus();
                }
              }}
            >
              <button
                type="button"
                className="dm-share-pill"
                aria-label={t("Share")}
                aria-expanded={ui.shareMenuOpen}
                onClick={(event) => {
                  event.currentTarget.focus();
                  uiActions.setShareMenuOpen(!ui.shareMenuOpen);
                }}
              >
                <svg
                  width="17"
                  height="17"
                  viewBox="0 0 20 20"
                  aria-hidden="true"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  fill="none"
                >
                  <path d="M10 12V2m-3.5 3.5L10 2l3.5 3.5M4 9H3v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V9h-1" />
                </svg>
                <span>{t("Share")}</span>
              </button>
              {ui.shareMenuOpen ? (
                <div className="dm-share-menu" role="menu">
                  <button type="button" className="dm-popover-item" onClick={() => void onShareCopyMarkdown()}>
                    {t("Copy Markdown")}
                  </button>
                  {latestDeliverable ? (
                    <>
                      <button type="button" className="dm-popover-item" onClick={() => void onShareSaveDraft()}>
                        {t("Save Draft")}
                      </button>
                      <button
                        type="button"
                        className="dm-popover-item"
                        onClick={() => uiActions.openCanvas({ job: activeForCurrentBot.job, deliverableId: latestDeliverable.id })}
                      >
                        {t("Open Canvas")}
                      </button>
                    </>
                  ) : null}
                </div>
              ) : null}
            </fieldset>
          ) : null}
        </div>
      </div>

      <div
        className="dm-chat-scroll"
        ref={feed}
        onScroll={(e) => {
          const el = e.currentTarget;
          if (!el.clientHeight) return;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          setAway(!following.current);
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

          {ui.fileError ? (
            <p className="dm-alert" role="alert">
              {ui.fileError}
            </p>
          ) : null}

          {!activeForCurrentBot ? (
            <div className="dm-stream-intro">
              <div className="dm-time-divider">{t("Today")}</div>
              <p className="dm-greeting" dir="auto">
                {botDirectQuestionOf(snap.activeBot, t)}
              </p>
              <details className="dm-samples" key={snap.activeBot.id}>
                <summary>{t("Sample Tasks")}</summary>
                {(snap.activeBot.id === "content" || snap.activeBot.role === "editor") && !snap.cityClosed ? (
                  <button type="button" className="dm-option-row" onClick={() => fileInputRef.current?.click()}>
                    {t("Attach Recording & PPT")}
                  </button>
                ) : null}
                <div className="dm-option-list">
                  {starterPrompts.map((promptText, idx) => (
                    <button
                      key={promptText}
                      type="button"
                      className="dm-option-row dm-starter-chip"
                      disabled={ui.readingFiles}
                      onClick={() => void onStarterPrompt(promptText)}
                    >
                      <span className="dm-option-key" aria-hidden="true">
                        {OPTION_LETTERS[idx] ?? String(idx + 1)}
                      </span>
                      <span className="dm-option-label" dir="auto">
                        {starterPromptLabel(promptText, t)}
                      </span>
                    </button>
                  ))}
                </div>
              </details>
            </div>
          ) : (
            <>
              {turns.map((turn, idx) => {
                if (turn.kind === "checkpoint") return null;

                const messageKey = `${activeForCurrentBot.job}:${turn.id}`;
                const actions = {
                  job: activeForCurrentBot.job,
                  t,
                  toast,
                  onReply: (text: string) => {
                    uiActions.setReplyQuote(snap.activeBot.id, text);
                    composerInputRef.current?.focus();
                  },
                };
                const prevTurn = idx > 0 ? turns[idx - 1] : undefined;
                const showTimestamp = turn.at > 0 && (!prevTurn || prevTurn.at <= 0 || Math.abs(turn.at - prevTurn.at) >= 600_000);
                const clockLabel = showTimestamp ? formatTurnClock(turn.at) : "";

                if (turn.kind === "routine") {
                  return (
                    <div key={turn.id} className="dm-provenance-block">
                      <div className="dm-provenance-line">
                        <span>
                          {t("From Routine")} · {turn.name}
                        </span>
                        {clockLabel ? <span>· {clockLabel}</span> : null}
                      </div>
                    </div>
                  );
                }

                if (turn.kind === "handoff") {
                  const peerId = turn.direction === "outgoing" ? turn.toBot : turn.fromBot;
                  const peerName = botNameById(peerId);
                  const provLabel =
                    turn.direction === "outgoing" ? `${t("Handed off to")} · ${peerName}` : `${t("Handoff from")} · ${peerName}`;
                  return (
                    <div key={turn.id} className="dm-provenance-block">
                      <div className="dm-provenance-line">
                        {otherBots.some((b) => b.id === peerId) ? (
                          <button
                            type="button"
                            className="dm-mini-link"
                            aria-label={t("Open {name}", { name: peerName })}
                            onClick={() => void configure({ bot: peerId })}
                          >
                            {provLabel}
                          </button>
                        ) : (
                          <span>{provLabel}</span>
                        )}
                        {clockLabel ? <span>· {clockLabel}</span> : null}
                      </div>
                      {turn.summary || turn.ask ? (
                        <div className="dm-bot-bubble" dir="auto">
                          {turn.summary ? <p className="dm-md-p">{turn.summary}</p> : null}
                          {turn.ask && turn.ask !== turn.summary ? <p className="dm-md-p dm-muted-line">{turn.ask}</p> : null}
                        </div>
                      ) : null}
                    </div>
                  );
                }

                if (turn.kind === "user") {
                  return (
                    <div key={messageKey} className="dm-user-wrap" data-user-seq={turn.seq}>
                      {clockLabel ? <div className="dm-time-divider">{clockLabel}</div> : null}
                      <Message kind="user" text={turn.text || turn.attachments.join("\n") || t("Local Plugin Data")} {...actions}>
                        <div className="dm-user-pill" data-tone={activeTone} dir="auto">
                          {turn.text ? <UserText text={turn.text} /> : null}
                          {turn.attachments.length > 0 || turn.localContext ? (
                            <div className="dm-user-chips">
                              {turn.attachments.map((att) => (
                                <span key={att} className="dm-user-chip">
                                  {att}
                                </span>
                              ))}
                              {turn.localContext ? <span className="dm-user-chip">{t("Local Plugin Data")}</span> : null}
                            </div>
                          ) : null}
                        </div>
                      </Message>
                    </div>
                  );
                }

                if (turn.kind === "tools") {
                  if (isRunning && idx > lastUserTurnIdx) return null;
                  return (
                    <div key={turn.id} className="dm-trace-stack">
                      {turn.traces.map((tr) => (
                        <details key={tr.id} className="dm-trace-details">
                          <summary className="dm-trace-pill">
                            <span className="dm-trace-dot" data-ok={tr.ok ? "true" : "false"} />
                            <span className="dm-trace-name">{tr.tool}</span>
                            {tr.outputSummary || tr.inputSummary ? (
                              <span className="dm-trace-summary" dir="auto">
                                · {tr.outputSummary || tr.inputSummary}
                              </span>
                            ) : null}
                          </summary>
                          <div className="dm-trace-panel">
                            {tr.inputJson && tr.inputJson !== "{}" ? <pre className="dm-code">{tr.inputJson}</pre> : null}
                            {tr.outputJson && tr.outputJson !== "{}" ? <pre className="dm-code">{tr.outputJson}</pre> : null}
                          </div>
                        </details>
                      ))}
                    </div>
                  );
                }

                if (turn.kind === "ask_card") {
                  if (turn.skipped) {
                    return (
                      <section key={turn.id} className="dm-skipped" data-control="ask" data-committed="true">
                        <span dir="auto">{turn.prompt}</span>
                        <span className="dm-badge">{t("Skipped")}</span>
                      </section>
                    );
                  }
                  const hasAnswerInOptions = turn.options.includes(turn.answer);
                  return (
                    <section key={turn.id} className="dm-prompt-card dm-control-committed" data-control="ask" data-committed="true">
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
                    const appLabel = pluginTitleOf(appId, undefined, undefined, t);
                    const isEnabledNow = !snap.disabledPlugins.includes(appId);
                    return (
                      <section
                        key={turn.id}
                        className="dm-control-card"
                        data-control="connector"
                        data-committed={isEnabledNow ? "true" : "false"}
                      >
                        <div className="dm-control-row">
                          <span className="dm-drawer-glyph" aria-hidden="true">
                            ⚯
                          </span>
                          <div className="dm-work-main">
                            <strong className="dm-work-title">{appLabel}</strong>
                            <span className="dm-work-sub">{isEnabledNow ? t("Connected") : t("Plugin connector is muted")}</span>
                          </div>
                          {isEnabledNow ? (
                            <span className="dm-badge" data-tone="ok">
                              ✓ {t("Connected")}
                            </span>
                          ) : (
                            <div className="dm-acts">
                              <button
                                type="button"
                                className="dm-pill-btn dm-pill-primary"
                                disabled={snap.busy}
                                onClick={() =>
                                  void configure({
                                    disabledPlugins: snap.disabledPlugins.filter((p) => p !== appId),
                                  })
                                }
                              >
                                {t("Enable")}
                              </button>
                              <button type="button" className="dm-pill-btn" onClick={() => uiActions.setConnectorsOpen(true)}>
                                {t("Connect Apps")}
                              </button>
                            </div>
                          )}
                        </div>
                      </section>
                    );
                  }
                  return (
                    <section key={turn.id} className="dm-control-card" data-control="permission" data-committed="true">
                      <div className="dm-control-row">
                        <div className="dm-work-main">
                          <strong className="dm-work-title" dir="auto">
                            {turn.title}
                          </strong>
                          {turn.summary ? <span className="dm-work-sub">{turn.summary}</span> : null}
                        </div>
                        <span className="dm-badge" data-tone={turn.status === "approved" ? "ok" : "warn"}>
                          {turn.status === "approved" ? `✓ ${t("Approved")}` : t("Denied")}
                        </span>
                      </div>
                    </section>
                  );
                }

                if (turn.kind === "routine_card") {
                  const liveRt = snap.routines.find((r) => r.id === turn.routineId);
                  const currentEnabled = liveRt ? liveRt.enabled : turn.enabled;
                  const subtitle = formatRoutineSubtitle(
                    liveRt ?? {
                      id: turn.routineId,
                      bot: turn.bot,
                      owner: snap.city ?? "",
                      role: snap.activeBot.role,
                      name: turn.name,
                      prompt: turn.prompt,
                      enabled: currentEnabled,
                      triggerKind: turn.triggerKind,
                      ...(turn.schedule ? { schedule: turn.schedule } : {}),
                      ...(turn.eventType ? { eventType: turn.eventType } : {}),
                      createdAt: turn.at,
                      updatedAt: turn.at,
                    },
                    t,
                  );
                  return (
                    <section key={turn.id} className="dm-control-card" data-control="routine" data-routine-card-id={turn.routineId}>
                      <div className="dm-control-row">
                        <span className="dm-drawer-glyph" aria-hidden="true">
                          ◷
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

                if (turn.kind === "skill_card") {
                  return (
                    <section key={turn.id} className="dm-control-card" data-control="skill" data-skill-card-id={turn.skillId}>
                      <div className="dm-control-row">
                        <span className="dm-drawer-glyph" aria-hidden="true">
                          ✦
                        </span>
                        <div className="dm-work-main">
                          <strong className="dm-work-title" dir="auto">
                            {turn.name}
                          </strong>
                          {turn.summary ? (
                            <span className="dm-work-sub" dir="auto">
                              {turn.summary}
                            </span>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          className="dm-pill-btn"
                          onClick={() => {
                            uiActions.setDraft(snap.activeBot.id, t("Use skill “{name}”: ", { name: turn.name }));
                            composerInputRef.current?.focus();
                          }}
                        >
                          {t("Use Skill")}
                        </button>
                      </div>
                      {turn.steps.length > 0 ? (
                        <ol className="dm-skill-steps">
                          {turn.steps.map((st) => (
                            <li key={st} dir="auto">
                              {st}
                            </li>
                          ))}
                        </ol>
                      ) : null}
                    </section>
                  );
                }

                if (turn.kind === "assistant") {
                  const isCopied = copiedTurnId === messageKey;
                  return (
                    <div key={messageKey} className="dm-turn-group">
                      {clockLabel ? <div className="dm-time-divider">{clockLabel}</div> : null}
                      <Message kind="assistant" text={turn.text} {...actions}>
                        <div className="dm-bot-bubble">
                          <Markdown text={turn.text} citations={turn.citations} streaming={turn.streaming} t={t} />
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

                      {!turn.streaming ? (
                        <div className="dm-turn-actions">
                          <button
                            type="button"
                            className="dm-hover-act"
                            onClick={async () => {
                              if (await copyToClipboardSafe(turn.text)) setCopiedTurnId(messageKey);
                              else {
                                setCopiedTurnId(null);
                                toast(t("Couldn’t copy."), true);
                              }
                            }}
                          >
                            {isCopied ? t("Copied") : t("Copy")}
                          </button>
                          <button
                            type="button"
                            className="dm-hover-act"
                            disabled={snap.busy || snap.mode === "none"}
                            onClick={() => void onRetryActive()}
                          >
                            {retryLabel}
                          </button>
                          {otherBots.length > 0 ? (
                            <button type="button" className="dm-hover-act" onClick={() => uiActions.openHandoff(otherBots[0]?.id ?? "")}>
                              {t("Handoff")}
                            </button>
                          ) : null}
                        </div>
                      ) : null}
                    </div>
                  );
                }

                if (turn.kind === "deliverable") {
                  if (turn.deliverable.kind === "plugin_actions") {
                    const parsed = previewDeliverable(turn.deliverable);
                    if (parsed.kind === "plugin_actions") {
                      return (
                        <InlinePluginActionsCard
                          key={turn.id}
                          job={activeForCurrentBot.job}
                          deliverable={turn.deliverable}
                          preview={parsed}
                          plugins={snap.plugins}
                          receipts={snap.receipts}
                          cityClosed={snap.cityClosed}
                          busy={snap.busy}
                          runAction={runAction}
                          toast={toast}
                          t={t}
                        />
                      );
                    }
                  }
                  return (
                    <Message
                      kind="file"
                      key={messageKey}
                      fileName={turn.deliverable.title}
                      text={deliverableToMarkdown(turn.deliverable)}
                      {...actions}
                    >
                      <DeliverableAttachmentCard
                        useFile={useFile}
                        job={activeForCurrentBot.job}
                        deliverable={turn.deliverable}
                        receipts={snap.receipts}
                        canManageCity={snap.canManageCity}
                        cityClosed={snap.cityClosed}
                        busy={snap.busy}
                        adopt={adopt}
                        onOpenCanvas={() => uiActions.openCanvas({ job: activeForCurrentBot.job, deliverableId: turn.deliverable.id })}
                        go={go}
                        toast={toast}
                        t={t}
                      />
                    </Message>
                  );
                }

                return (
                  <section
                    key={turn.id}
                    className="dm-action-box dm-status-card"
                    data-status={turn.status}
                    role={turn.status === "failed" ? "alert" : "status"}
                    aria-label={turn.status === "failed" ? t("Failed") : t("Stopped")}
                  >
                    <div className="dm-action-head">
                      <span className="dm-badge" data-tone={turn.status === "failed" ? "danger" : "warn"}>
                        {turn.status === "failed" ? t("Failed") : t("Stopped")}
                      </span>
                    </div>
                    <p className="dm-article-p" dir="auto">
                      {turn.message ? taskErrorText(turn.message) : turn.status === "failed" ? t("Task failed.") : t("Task stopped.")}
                    </p>
                    {!snap.cityClosed ? (
                      <div className="dm-acts">
                        <Button
                          type="button"
                          variant="primary"
                          disabled={snap.busy || snap.mode === "none"}
                          onClick={() => void onRetryActive()}
                        >
                          {retryLabel}
                        </Button>
                      </div>
                    ) : null}
                  </section>
                );
              })}

              {liveActivity ? (
                <div
                  className="dm-thinking-row"
                  data-tone={activeTone}
                  data-visual={liveActivity.visual}
                  data-state={activeForCurrentBot?.state}
                  aria-live="polite"
                >
                  {liveActivity.visual === "bot" ? (
                    <span className="dm-thinking-seal" aria-hidden="true">
                      <BotAvatar bot={snap.activeBot} className="dm-thinking-seal-svg" />
                    </span>
                  ) : (
                    <span className="dm-thinking-dots" aria-hidden="true">
                      <span className="dm-thinking-dot" />
                      <span className="dm-thinking-dot" />
                      <span className="dm-thinking-dot" />
                    </span>
                  )}
                  <span className="dm-shimmer-text" dir="auto">
                    {liveActivity.labelText ?? liveActivityLabel(liveActivity.labelKey, t)}
                    {liveActivity.elapsedMinutes >= 1 ? (
                      <>
                        {" "}
                        <span className="dm-thinking-elapsed">{`· ${liveActivity.elapsedMinutes} ${t("min")}`}</span>
                      </>
                    ) : null}
                  </span>
                </div>
              ) : null}

              {question ? (
                <section className="dm-prompt-card" aria-label={t("Needs Your Input")}>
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
                  {skipped !== callKey && question.options.length > 0 ? (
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
                </section>
              ) : null}

              {activeForCurrentBot.state === "waiting_approval" &&
              !question &&
              activeForCurrentBot.pending &&
              pendingTool !== "ask_owner" ? (
                <section className="dm-action-box" data-control="permission" aria-label={t("Needs Your Input")}>
                  <div className="dm-action-head">
                    <h3 className="dm-action-title">{t("Needs Your Input")}</h3>
                    <span className="dm-code-chip">{destination ?? pendingTool}</span>
                  </div>
                  {destination ? (
                    <div className="dm-work-title" dir="auto">
                      {snap.city}
                    </div>
                  ) : null}
                  <details className="dm-trace-details" open={destination !== undefined}>
                    <summary className="dm-trace-pill">{t("Parameters")}</summary>
                    <div className="dm-trace-panel">
                      <pre className="dm-code">{activeForCurrentBot.pending.input}</pre>
                    </div>
                  </details>
                  <div className="dm-acts">
                    <Button
                      type="button"
                      variant="primary"
                      disabled={snap.busy || snap.mode !== "agent"}
                      onClick={() =>
                        void answer({
                          job: activeForCurrentBot.job,
                          callId: activeForCurrentBot.pending?.callId ?? "",
                          choice: "",
                          allow: true,
                        })
                      }
                    >
                      {t("Approve")}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={snap.busy || snap.mode !== "agent"}
                      onClick={() =>
                        void answer({
                          job: activeForCurrentBot.job,
                          callId: activeForCurrentBot.pending?.callId ?? "",
                          choice: "",
                          allow: false,
                        })
                      }
                    >
                      {t("Deny")}
                    </Button>
                  </div>
                </section>
              ) : null}

              {checkpoints.length > 0 ? (
                <div className="dm-cp-strip">
                  <div className="dm-cp-pills">
                    {checkpoints.map((cp) => (
                      <button
                        key={cp.seq}
                        type="button"
                        className="dm-cp-pill"
                        data-checkpoint-seq={cp.seq}
                        disabled={snap.busy || snap.mode !== "agent"}
                        onClick={() =>
                          uiActions.openRestore(
                            ui.restoreSeq === cp.seq && ui.restoreJob === activeForCurrentBot.job
                              ? null
                              : { job: activeForCurrentBot.job, seq: cp.seq },
                          )
                        }
                      >
                        <span>
                          #{cp.seq} · {cp.label} ({formatBytes(cp.bytes)})
                        </span>
                      </button>
                    ))}
                  </div>

                  {ui.restoreSeq !== null && (ui.restoreJob === null || ui.restoreJob === activeForCurrentBot.job) ? (
                    <div className="dm-action-box">
                      <div className="dm-row">
                        <strong>
                          {t("Checkpoint")} · #{ui.restoreSeq}
                        </strong>
                      </div>
                      <Textarea
                        className="dm-textarea-compact"
                        rows={2}
                        value={ui.restoreAsk}
                        onChange={(e) => uiActions.setRestoreAsk(e.target.value)}
                        placeholder={t("Optional instruction after restoring or branching…")}
                      />
                      <div className="dm-acts">
                        <Button type="button" variant="primary" disabled={snap.busy} onClick={() => void onRestoreConfirm()}>
                          {t("Restore")}
                        </Button>
                        <Button type="button" variant="ghost" disabled={snap.busy} onClick={() => void onBranchConfirm()}>
                          {t("Branch")}
                        </Button>
                        <Button type="button" variant="ghost" onClick={() => uiActions.openRestore(null)}>
                          {t("Cancel")}
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </>
          )}
        </div>
      </div>

      {away ? (
        <button
          type="button"
          aria-label={t("Jump to Latest")}
          className="dm-jump"
          onClick={() => {
            const el = feed.current;
            if (!el) return;
            following.current = true;
            el.scrollTop = el.scrollHeight;
            setAway(false);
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
        </button>
      ) : null}
      {!snap.cityClosed ? (
        <HomeComposer
          skipQuestion={skipQuestion}
          snap={snap}
          {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
          ui={ui}
          uiActions={uiActions}
          configure={configure}
          dispatch={dispatch}
          answer={answer}
          steer={steer}
          handoffBot={handoffBot}
          stop={stop}
          toast={toast}
          t={t}
          externalFileInputRef={fileInputRef}
          externalTextareaRef={composerInputRef}
        />
      ) : null}
    </main>
  );
}
