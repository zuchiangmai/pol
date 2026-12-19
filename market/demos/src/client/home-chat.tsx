import { type AppCommandSummary, draftSchedule, RECAP_BOT, recapDelay } from "@pol/app-kit";
import { Button } from "@pol/ui-kit/button";
import { Unsent } from "@pol/ui-kit/unsent";
import type { FieldDescription } from "@pol/zu";
import { type ReactNode, type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { appAccess, pendingInputs, projectChat } from "../chat.ts";
import { isGardenSite } from "../garden.ts";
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
  parseBodyJson,
  previewDeliverable,
} from "../model.ts";
import { recoveryFor } from "../recovery.ts";
import { parseEventJson, resolveLiveActivityStatus } from "../turns.ts";
import { AccessCard } from "./access-card.tsx";
import { ActionCard, ActionReceipt, actionName, fieldNameOf, ReviewValue } from "./action-review.tsx";
import { ArticleImage } from "./article-image.tsx";
import { useChatAttachments } from "./attachment-input.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { ChatFind } from "./chat-find.tsx";
import { HomeComposer } from "./composer.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import type { ToggleDrafts } from "./event-drafts.tsx";
import { type HomeContext, ReminderOptions } from "./event-home.tsx";
import { chatTime, EventMessage, type MaterialAction, materialRequest } from "./event-message.tsx";
import { chatWithEvents, deliverEvent, type EventNotice, type EventRow, linkedMessage } from "./event-rules.ts";
import { Handoff, type HandoffTarget } from "./handoff.tsx";
import { Markdown } from "./markdown.tsx";
import { memoryReview } from "./memory-review.tsx";
import { Message, UserText } from "./message-actions.tsx";
import { RecoveryCard } from "./recovery-card.tsx";
import {
  adoptNavButtonOf,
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
import { useTurnTiming } from "./turn-timing.ts";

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
  job,
  task,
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
  readonly task?: DemosTaskDetail | undefined;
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
  const subtitle = preview.kind === "bulletin_notice" || preview.kind === "report" ? preview.text.slice(0, 140) : deliverable.summary;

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
          📄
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

export function InlinePluginActionsCard({
  job,
  deliverable,
  preview,
  plugins,
  receipts,
  cityClosed,
  busy,
  runAction,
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

  const [selectedIds, setSelectedIds] = useState<Readonly<Record<string, boolean>>>({});
  const selected = (id: string) => (Object.hasOwn(selectedIds, id) ? selectedIds[id] === true : preview.actions.length === 1);
  const [running, setRunning] = useState(false);
  const [failure, setFailure] = useState<string>();
  const locked = busy || running || cityClosed;
  const [selectedChoiceByAction, setSelectedChoiceByAction] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      preview.actions.filter((act) => act.choices && act.choices.length > 0).map((act) => [act.id, act.choices?.[0]?.id ?? ""]),
    ),
  );
  const [editedArgsByAction, setEditedArgsByAction] = useState<Readonly<Record<string, Readonly<Record<string, unknown>>>>>({});

  const ids = new Set(preview.actions.map((act) => act.id));
  if (
    !ids.size ||
    ids.size !== preview.actions.length ||
    preview.actions.some((act) => act.choices && new Set(act.choices.map((c) => c.id)).size !== act.choices.length)
  ) {
    return (
      <section className="dm-action-box" role="alert" data-deliverable-id={deliverable.id}>
        {t("This action couldn’t be displayed. Ask the Bot to prepare it again.")}
      </section>
    );
  }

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

  const checkedActions = preview.actions.filter((act) => !signed(act) && selected(act.id));

  const handleSignAndRun = async (): Promise<void> => {
    if (locked || checkedActions.length === 0) return;
    setRunning(true);
    setFailure(undefined);
    try {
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
          setFailure(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")));
          return;
        }
        setSignedHere((previous) => new Set([...previous, act.id]));
      }
    } catch {
      setFailure(t("Couldn’t sign off deliverable. Try again."));
    } finally {
      setRunning(false);
    }
  };

  const isSignedOff = preview.actions.length > 0 && preview.actions.every(signed);
  return (
    <section
      className="dm-action-box"
      data-control="actions"
      data-committed={isSignedOff ? "true" : "false"}
      data-deliverable-id={deliverable.id}
      tabIndex={-1}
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
          <fieldset key={act.id} disabled={locked} className="dm-action-item" data-action-id={act.id} aria-label={act.label}>
            <div className="dm-row">
              <label className="dm-check-label">
                <input
                  type="checkbox"
                  disabled={done || locked}
                  checked={done || selected(act.id)}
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
                {pluginTitleOf(act.app, pluginMap.get(act.app)?.title, undefined, t)} · {actionName(act.command, t)}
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

                  const fieldLabel = fieldNameOf(fieldName, t);
                  if (isComplex && (Array.isArray(val) || (typeof val === "object" && val !== null))) {
                    return (
                      <div key={fieldName} className="dm-schema-field" data-wide="true">
                        <span>{fieldLabel}</span>
                        <ReviewValue
                          value={val}
                          label={fieldLabel}
                          t={t}
                          change={
                            done
                              ? undefined
                              : (next) =>
                                  setEditedArgsByAction((previous) => ({
                                    ...previous,
                                    [act.id]: { ...previous[act.id], [fieldName]: next },
                                  }))
                          }
                        />
                      </div>
                    );
                  }
                  const displayValue = val === undefined || val === null ? "" : String(val);
                  if (done) {
                    return (
                      <div key={fieldName} className="dm-committed-kv">
                        <span className="dm-committed-k">{fieldLabel}</span>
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
                        <span>{fieldLabel}</span>
                      </label>
                    );
                  }

                  if (enumChoices.length > 0) {
                    return (
                      <label key={fieldName} className="dm-schema-field">
                        <span>{fieldLabel}</span>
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
                      <span>{fieldLabel}</span>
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
          </fieldset>
        );
      })}

      {failure && !isSignedOff ? <div role="alert">{failure}</div> : null}
      {!cityClosed && !isSignedOff ? (
        <div className="dm-acts">
          <Button type="button" variant="primary" disabled={locked || checkedActions.length === 0} onClick={() => void handleSignAndRun()}>
            {running ? t("Signing…") : t("Sign & Run")}
          </Button>
          {preview.actions.length > 1 ? (
            <span className="dm-badge" role="status">
              {t("{count} selected", { count: checkedActions.length })}
            </span>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

interface HomeChatStageProps {
  readonly cityName: string;
  readonly find: RefObject<(() => void) | null>;
  readonly target: { readonly key: string } | undefined;
  readonly gardenDraft?: DemosFace["gardenDraft"] | undefined;
  readonly gardenSeats?: DemosFace["gardenSeats"] | undefined;
  readonly fromGarden?: boolean | undefined;
  readonly fromGardenSeat?: string | undefined;
  readonly onAttachVisa?: ((handle: string | undefined) => void) | undefined;
  readonly context: HomeContext | undefined;
  readonly isWebLocked: boolean;
  readonly composerInputRef: RefObject<HTMLTextAreaElement | null>;
  readonly useFile: DemosProps["useFile"];
  readonly snap: DemosSnapshot;
  readonly activeForCurrentBot?: DemosTaskDetail;
  readonly ui: ChatUiState;
  readonly uiActions: DemosUiActions;
  readonly configure: DemosFace["configure"];
  readonly dispatch: DemosFace["dispatch"];
  readonly answer: DemosFace["answer"];
  readonly resume: DemosFace["resume"];
  readonly steer: DemosFace["steer"];
  readonly learning?: DemosFace["learning"];
  readonly saveRoutine: DemosFace["saveRoutine"];
  readonly toggleDrafts: ToggleDrafts;
  readonly runRoutine: DemosFace["runRoutine"];
  readonly handoffBot: DemosFace["handoffBot"];
  readonly onOpenHandoff: (target: HandoffTarget) => void;
  readonly runAction: DemosFace["runAction"];
  readonly adopt: DemosFace["adopt"];
  readonly stop: DemosFace["stop"];
  readonly go: DemosProps["go"];
  readonly toast: DemosProps["toast"];
  readonly t: DemosTranslator;
}

export function HomeChatStage({
  cityName,
  find,
  target,
  gardenDraft,
  gardenSeats,
  fromGarden,
  fromGardenSeat,
  onAttachVisa,
  context,
  isWebLocked,
  composerInputRef,
  useFile,
  snap,
  activeForCurrentBot,
  ui,
  uiActions,
  configure,
  dispatch,
  answer,
  resume,
  steer,
  learning,
  saveRoutine,
  toggleDrafts,
  runRoutine,
  handoffBot,
  onOpenHandoff,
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
  const finding = useRef(false);
  const lastSent = activeForCurrentBot?.events.findLast(
    (event) =>
      event.kind === "user" || event.kind === "steer" || (event.kind === "handoff" && parseEventJson(event.data)?.phase === "sent"),
  )?.seq;
  const followKey = activeForCurrentBot ? `${activeForCurrentBot.job}:${lastSent ?? 0}` : undefined;
  const [skipped, setSkipped] = useState<string>();
  const [activityNowMs, setActivityNowMs] = useState<number>(() => Date.now());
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
    };
    follow();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(follow);
    observer.observe(list);
    observer.observe(el);
    return () => observer.disconnect();
  }, [followKey]);

  const activeTone = agentToneOf(snap.activeBot);

  const activeErrorText =
    activeForCurrentBot?.state === "failed" ? activeForCurrentBot.error || extractErrorEventText(activeForCurrentBot.events) : undefined;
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
  const callKey = question ? JSON.stringify([activeForCurrentBot?.job, question.callId]) : undefined;
  const skipQuestion = Boolean(
    (callKey && skipped === callKey) || ui.attachments.length || ui.includeLocalContext || ui.replyQuote || ui.eventQuestion,
  );

  const pendingTool = activeForCurrentBot?.pending?.tool;
  const pendingReview = activeForCurrentBot?.pending && parseEventJson(activeForCurrentBot.pending.input);
  const isMemory = pendingTool === "personal_memory";
  const memory = isMemory ? memoryReview(pendingReview, t) : undefined;
  const review = isMemory ? memory?.content : pendingReview && <ReviewValue value={pendingReview} t={t} />;
  const deciding = useRef(false);
  const decide = async (allow: boolean) => {
    if (deciding.current || !activeForCurrentBot?.pending || snap.busy || snap.mode !== "agent" || (allow && !review)) return;
    deciding.current = true;
    try {
      const res = await answer({ job: activeForCurrentBot.job, callId: activeForCurrentBot.pending.callId, choice: "", allow });
      if (!res.ok) toast(taskErrorText(outcomeErrorMessage(res, t("Couldn’t send answer. Try again."))), true);
    } finally {
      deciding.current = false;
    }
  };
  const { turns, rows } = useMemo(() => projectChat(activeForCurrentBot, snap.libraryTasks), [activeForCurrentBot, snap.libraryTasks]);
  const primary =
    context && snap.activeBot.id === RECAP_BOT && !snap.activeBot.custom && !snap.cityClosed && !showSetupBanner && snap.mode !== "none";
  const inbox = primary ? context.reminders.inbox : undefined;
  const idle = !snap.busy && !snap.error && (!activeForCurrentBot || activeForCurrentBot.state === "done");
  const delivered = context && inbox ? deliverEvent(inbox, context.calendar, rows.at(-1)?.key, idle) : inbox;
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
  const timeline = messages.length ? chatWithEvents(rows, messages) : rows;
  const replies = messages.length + rows.reduce((count, { turn }) => count + Number(turn.kind === "assistant" && !turn.streaming), 0);
  const unread = seenReplies === undefined ? 0 : replies - seenReplies;
  const otherBots = snap.bots.filter((b) => b.id !== snap.activeBot.id);

  const followUp =
    (activeForCurrentBot && activeForCurrentBot.state !== "done" && recoveryFor(activeForCurrentBot).kind !== "retry") ||
    turns.filter((turn) => turn.kind === "user").length > 1;
  const latestMessage = turns.findLast((turn) => turn.kind === "assistant" || turn.kind === "user");

  const timing = useTurnTiming(activeForCurrentBot, latestMessage, dispatch, steer);
  const onRetryActive = async (): Promise<void> => {
    if (!activeForCurrentBot || snap.busy || snap.mode === "none") return;
    if (followUp) {
      composerInputRef.current?.focus();
      return;
    }
    const latestCheckpoint = snap.mode === "agent" ? activeForCurrentBot.checkpoints.at(-1) : undefined;
    const res = await timing.dispatch({
      ask: activeForCurrentBot.ask,
      keepSelection: true,
      bot: activeForCurrentBot.bot,
      scope: activeForCurrentBot.scope,
      ...(latestCheckpoint ? { fromJob: activeForCurrentBot.job, fromCheckpoint: latestCheckpoint.seq, continueBot: false } : {}),
    });
    if (!res.ok) {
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

  const isRunning = activeForCurrentBot?.state === "queued" || activeForCurrentBot?.state === "running";
  const hasStreamingAssistant = turns.some((turn) => turn.kind === "assistant" && turn.streaming);
  const liveActivity = useMemo(
    () =>
      isRunning && (activeForCurrentBot.state === "queued" || (!activeForCurrentBot.draftText && !hasStreamingAssistant))
        ? resolveLiveActivityStatus(activeForCurrentBot, turns, activityNowMs)
        : undefined,
    [isRunning, activeForCurrentBot, hasStreamingAssistant, turns, activityNowMs],
  );

  const progress = liveActivity ? (
    <span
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
    </span>
  ) : null;

  useEffect(() => {
    if (!isRunning) return;
    setActivityNowMs(Date.now());
    const timer = setInterval(() => {
      setActivityNowMs(Date.now());
    }, 10_000);
    return () => clearInterval(timer);
  }, [isRunning]);

  const calendarEvents = context?.calendar.events;
  const eventLinks = useMemo(
    () =>
      calendarEvents &&
      new Map(calendarEvents.flatMap((e) => (e.archive ? [[e.href, e] as const, [e.archive, e] as const] : [[e.href, e] as const]))),
    [calendarEvents],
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
          ? await steer({ job: activeForCurrentBot.job, text })
          : await dispatch({
              ask: text,
              bot: snap.activeBot.id,
              web: snap.webEnabled && !isWebLocked,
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
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 32;
          setSeenReplies(following.current ? undefined : (previous) => previous ?? replies);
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

          {!activeForCurrentBot ? (
            messages.length ? (
              messages.map(renderNotice)
            ) : (
              <div className="dm-stream-intro">
                <div className="dm-time-divider">{t("Today")}</div>
                <p className="dm-greeting" dir="auto">
                  {t("How can I help?")}
                </p>
              </div>
            )
          ) : (
            <>
              {timeline.map((row, idx) => {
                if ("notice" in row) return renderNotice(row.notice);
                const { turn, task, key: messageKey } = row;
                if (turn.kind === "checkpoint") return null;
                const current = task.job === activeForCurrentBot.job;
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

                if (turn.kind === "routine") {
                  if (turn.manual && !turn.routineId) return null;
                  return (
                    <div key={messageKey} className="dm-provenance-block">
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
                  return <Handoff key={messageKey} turn={turn} bots={otherBots} clock={clockLabel} onOpen={onOpenHandoff} t={t} />;
                }

                if (turn.kind === "user") {
                  const userText = turn.resumed ? t("Resume") : turn.text;
                  const linked = linkedMessage(userText, eventLinks);
                  return (
                    <div key={messageKey} className="dm-user-wrap" data-user-seq={turn.seq}>
                      {clockLabel ? <div className="dm-time-divider">{clockLabel}</div> : null}
                      <Message kind="user" text={userText || turn.attachments.join("\n") || t("Local Plugin Data")} {...actions}>
                        <div className="dm-user-pill" data-chat-message={messageKey} dir="auto">
                          {linked.text ? <UserText text={linked.text} /> : null}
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
                      </Message>
                    </div>
                  );
                }

                if (turn.kind === "ask_card") {
                  if (turn.ready) return <AccessCard key={messageKey} ready items={turn.ready} snap={snap} t={t} />;
                  if (turn.skipped) {
                    return (
                      <section key={messageKey} className="dm-skipped" data-control="ask" data-committed="true">
                        <span dir="auto">{turn.prompt}</span>
                        <span className="dm-badge">{t("Skipped")}</span>
                      </section>
                    );
                  }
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
                    const appLabel = pluginTitleOf(appId, undefined, undefined, t);
                    const { connected: isEnabledNow, device, available, grantBot } = appAccess(snap, appId);
                    return (
                      <section
                        key={messageKey}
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
                  return <ActionReceipt key={messageKey} turn={turn} city={snap.city} cityName={cityName} t={t} />;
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

                if (turn.kind === "assistant") {
                  const taskActions =
                    current && turn === latestMessage && !turn.streaming && activeForCurrentBot.state === "done"
                      ? {
                          followUp,
                          disabled: snap.busy || snap.mode === "none",
                          onRetry: () => void onRetryActive(),
                          ...(otherBots.length
                            ? { onHandoff: () => uiActions.openHandoff(activeForCurrentBot.job, otherBots[0]?.id ?? "") }
                            : {}),
                        }
                      : undefined;
                  return (
                    <div key={messageKey} className="dm-turn-group">
                      {clockLabel ? <div className="dm-time-divider">{clockLabel}</div> : null}
                      <Message kind="assistant" text={turn.text} {...actions} {...(taskActions ? { taskActions } : {})}>
                        <div
                          ref={current && turn === latestMessage ? timing.reply : undefined}
                          className="dm-bot-bubble"
                          data-chat-message={messageKey}
                        >
                          <Markdown text={turn.text} citations={turn.citations} streaming={turn.streaming} onNavigate={go} t={t} />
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
                      return (
                        <InlinePluginActionsCard
                          key={messageKey}
                          job={task.job}
                          deliverable={turn.deliverable}
                          preview={parsed}
                          plugins={snap.plugins}
                          receipts={snap.receipts}
                          cityClosed={snap.cityClosed}
                          busy={snap.busy}
                          runAction={runAction}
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
                        job={task.job}
                        task={task}
                        deliverable={turn.deliverable}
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
                    onRetry={current ? onRetryActive : async () => onOpenHandoff({ job: task.job, bot: task.bot })}
                    onFollowUp={() => (current ? composerInputRef.current?.focus() : onOpenHandoff({ job: task.job, bot: task.bot }))}
                    message={taskErrorText}
                    t={t}
                  />
                );
              })}

              {snap.libraryTasks
                .filter(
                  (item) =>
                    item.job !== activeForCurrentBot.job &&
                    item.state === "waiting_approval" &&
                    rows.some((row) => row.task.job === item.job),
                )
                .map((item) => (
                  <button
                    type="button"
                    className="dm-pill-btn"
                    key={item.job}
                    onClick={() => onOpenHandoff({ job: item.job, bot: item.bot })}
                  >
                    {item.question?.prompt || t("Needs Your Input")}
                  </button>
                ))}
              {progress}

              {inputs ? (
                <AccessCard
                  key={inputs.callId}
                  ready={false}
                  items={inputs}
                  snap={snap}
                  configure={configure}
                  answer={answer}
                  attach={() => fileInput.current?.click()}
                  reload={() => onOpenHandoff({ job: inputs.job, bot: activeForCurrentBot.bot })}
                  t={t}
                />
              ) : question ? (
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
                <ActionCard
                  tool={activeForCurrentBot.pending.tool}
                  title={memory?.title}
                  badge={memory?.badge ?? t("Needs Your Input")}
                  city={snap.city}
                  cityName={cityName}
                  t={t}
                >
                  {review ?? <p role="alert">{t("This action couldn’t be displayed. Ask the Bot to prepare it again.")}</p>}
                  <div className="dm-acts">
                    <Button
                      type="button"
                      variant={memory?.remove ? "danger" : "primary"}
                      disabled={snap.busy || snap.mode !== "agent" || !review}
                      onClick={() => void decide(true)}
                    >
                      {isMemory ? (memory?.remove ? t("Remove") : t("Save")) : t("Approve")}
                    </Button>
                    <Button type="button" variant="ghost" disabled={snap.busy || snap.mode !== "agent"} onClick={() => void decide(false)}>
                      {isMemory ? t("Cancel") : t("Deny")}
                    </Button>
                  </div>
                </ActionCard>
              ) : null}
            </>
          )}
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
        <HomeComposer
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
          isWebLocked={isWebLocked}
          snap={snap}
          {...(activeForCurrentBot ? { activeForCurrentBot } : {})}
          ui={ui}
          uiActions={uiActions}
          configure={configure}
          dispatch={timing.dispatch}
          answer={answer}
          steer={timing.steer}
          learning={learning}
          resume={resume}
          handoffBot={handoffBot}
          stop={stop}
          toast={toast}
          t={t}
          externalTextareaRef={composerInputRef}
        />
      ) : null}
      {context?.reminders.opened && <ReminderOptions context={context} t={t} go={go} />}
    </main>
  );
}
