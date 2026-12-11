import type { ActionOutcome, AppCommandSummary } from "@pol/app-kit";
import type { MainProps, Source, SourceHook } from "@pol/ui";
import { Button } from "@pol/ui-kit/button";
import { PageBar } from "@pol/ui-kit/page-bar";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import { Textarea } from "@pol/ui-kit/textarea";
import { Unsent } from "@pol/ui-kit/unsent";
import type { FieldDescription } from "@pol/zu";
import { type ChangeEvent, type FormEvent, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";
import type { AdoptResult } from "../adopt.ts";
import type { DispatchOptions, DispatchResult, RunPluginActionInput, RunPluginActionResult, SaveBotInput } from "../commands.ts";
import {
  type AdoptTarget,
  type AgentRoleId,
  blobUrlOf,
  DEMOS_ROLES,
  type DemosAttachment,
  type DemosBot,
  type DemosDeliverable,
  type DemosPluginActionItem,
  type DemosPluginActionsPreview,
  type DemosReceipt,
  type DemosScope,
  type DemosSnapshot,
  extractErrorEventText,
  extractStoppedReason,
  isAiQuotaText,
  isMissingAiKeyText,
  previewDeliverable,
  SYSTEM_PLUGIN_APPS,
  stripStandingInstructionsPrefix,
} from "../model.ts";
import type { BotEditorDraft, DemosStoreProps, DemosUiState, LibraryFilter } from "./store.ts";
import "@pol/ui-kit/kiln.css";
import "./demos.css";

export interface DemosFace {
  readonly hooks: { readonly demos: Source<DemosSnapshot> };
  configure(input: {
    readonly bot?: string;
    readonly scope?: DemosScope;
    readonly role?: AgentRoleId;
    readonly clearActive?: boolean;
    readonly refresh?: boolean;
  }): Promise<ActionOutcome<{ readonly activeBot: string; readonly scope: DemosScope; readonly activeRole: AgentRoleId }>>;
  saveBot(input: SaveBotInput): Promise<ActionOutcome<{ readonly bot: DemosBot; readonly removed?: boolean }>>;
  open(job: string): Promise<ActionOutcome<{ readonly job: string }>>;
  dispatch(input: DispatchOptions): Promise<ActionOutcome<DispatchResult>>;
  answer(input: {
    readonly choice?: string;
    readonly job?: string;
    readonly callId?: string;
    readonly allow?: boolean;
  }): Promise<ActionOutcome<{ readonly job: string; readonly callId: string; readonly allow: boolean; readonly state: string }>>;
  steer(input: { readonly text: string; readonly job?: string }): Promise<ActionOutcome<{ readonly sent: boolean; readonly job: string }>>;
  restore(input: {
    readonly seq: number;
    readonly ask?: string;
    readonly job?: string;
  }): Promise<ActionOutcome<{ readonly job: string; readonly restoredSeq: number; readonly state: string }>>;
  runAction(input: RunPluginActionInput): Promise<ActionOutcome<RunPluginActionResult>>;
  adopt(input: {
    readonly deliverableId: string;
    readonly target?: AdoptTarget;
    readonly job?: string;
  }): Promise<ActionOutcome<AdoptResult>>;
  stop(job?: string): Promise<ActionOutcome<{ readonly stopped: boolean; readonly job: string }>>;
  remove(job: string): Promise<ActionOutcome<{ readonly removed: boolean; readonly job: string }>>;
}

type DemosProps = MainProps<DemosFace, "demos"> & DemosStoreProps;
type T = DemosProps["t"];

const MAX_TEXT_FILE_BYTES = 180_000;
const MAX_BINARY_FILE_BYTES = 1_200_000;
const TEXT_EXT = /\.(?:txt|md|markdown|json|csv|tsv|yaml|yml|html|xml|log)$/i;
const BOT_ICONS = ["📝", "📓", "🏛️", "✒️", "🗂️", "📅", "⚡"] as const;
const FALLBACK_PLUGIN_NAMES = ["archive", "bulletin", "curate", "events", "notes", "poap", "post", "role", "spaces", "who"] as const;

function isTextFile(file: File): boolean {
  if (file.type.startsWith("text/")) return true;
  if (file.type === "application/json" || file.type === "application/xml") return true;
  return TEXT_EXT.test(file.name);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export async function readBrowserFileAttachment(
  file: File,
): Promise<{ readonly ok: true; readonly attachment: DemosAttachment } | { readonly ok: false; readonly fileName: string }> {
  const mime = file.type || (TEXT_EXT.test(file.name) ? "text/plain" : "application/octet-stream");
  if (isTextFile(file)) {
    if (file.size > MAX_TEXT_FILE_BYTES) return { ok: false, fileName: file.name };
    const text = await file.text();
    return {
      ok: true,
      attachment: { name: file.name.slice(0, 200), mime: mime.slice(0, 120), text: text.slice(0, MAX_TEXT_FILE_BYTES) },
    };
  }
  if (file.size > MAX_BINARY_FILE_BYTES) return { ok: false, fileName: file.name };
  const buf = await file.arrayBuffer();
  const base64 = bytesToBase64(new Uint8Array(buf));
  return {
    ok: true,
    attachment: { name: file.name.slice(0, 200), mime: mime.slice(0, 120), base64 },
  };
}

function botTitleOf(bot: DemosBot, t: T): string {
  if (bot.custom) return bot.name;
  if (bot.name === "Editorial Writer") return t("Editorial Writer");
  if (bot.name === "Personal Assistant") return t("Personal Assistant");
  if (bot.name === "Events & Spaces Steward") return t("Events & Spaces Steward");
  if (bot.name === "City Editorial Lead") return t("City Editorial Lead");
  if (bot.name === "Archive Curator") return t("Archive Curator");
  return bot.name;
}

function botSummaryOf(bot: DemosBot, t: T): string {
  if (bot.custom && bot.prompt.trim() !== "") return bot.prompt;
  if (bot.id === "my-writer") return t("Turn personal notes, transcripts, and references into structured illustrated pages.");
  if (bot.id === "my-assistant") return t("Organize personal schedules, room bookings, and private notes.");
  if (bot.id === "city-ops") return t("Check space availability, schedule community events without conflicts, and draft notices.");
  if (bot.id === "city-editor") return t("Prepare official community articles, recaps, and illustrated pages.");
  if (bot.id === "city-curator") return t("Curate transcripts, recordings, links, and session notes into Archive materials.");
  return bot.prompt || roleLabel(bot.role, t);
}

function pluginTitleOf(app: string, summaryTitle: string | undefined, shellTitle: string | undefined, t: T): string {
  if (app === "archive") return t("Archive");
  if (app === "bulletin") return t("Notices");
  if (app === "card") return t("Profile Card");
  if (app === "clock") return t("Clock");
  if (app === "curate") return t("Curation");
  if (app === "echo") return t("Echo");
  if (app === "embassy") return t("Embassy");
  if (app === "events") return t("Events");
  if (app === "garden") return t("Garden");
  if (app === "live") return t("Live");
  if (app === "local") return t("Nearby");
  if (app === "notes") return t("Notes");
  if (app === "plaza") return t("Plaza");
  if (app === "poap") return t("POAP");
  if (app === "podcast") return t("Podcast");
  if (app === "podcast-r2") return t("Podcast Hosting");
  if (app === "post") return t("Post");
  if (app === "role") return t("Role Groups");
  if (app === "sola") return t("Social Layer");
  if (app === "spaces") return t("Spaces", { $ctx: "plugin.name" });
  if (app === "who") return t("Directory");
  if (app === "zutalk") return t("ZuTalk");
  if (shellTitle && shellTitle.trim() !== "" && shellTitle !== app && shellTitle !== "Bulletin") return shellTitle.trim();
  if (summaryTitle && summaryTitle.trim() !== "" && summaryTitle !== "Bulletin") return summaryTitle.trim();
  return app.charAt(0).toUpperCase() + app.slice(1);
}

function outcomeErrorMessage(res: { readonly error: { readonly messageKey: string } }, fallback: string): string {
  const msg = res.error.messageKey.trim();
  return msg !== "" ? msg : fallback;
}

function roleLabel(role: AgentRoleId, t: T): string {
  if (role === "editor") return t("Editorial Lead");
  if (role === "curator") return t("Archive Curator");
  if (role === "clerk") return t("Operations Clerk");
  return t("General Studio");
}

function stateLabel(state: string, t: T): string {
  if (state === "queued") return t("Queued");
  if (state === "running") return t("Running");
  if (state === "waiting_approval") return t("Needs Your Input");
  if (state === "done") return t("Done");
  if (state === "stopped") return t("Stopped");
  if (state === "failed") return t("Failed");
  return state;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function parseUserEventMeta(raw: string): {
  readonly text: string;
  readonly attachments: readonly string[];
  readonly localContext: boolean;
} {
  try {
    const parsed = JSON.parse(raw) as { text?: unknown; ask?: unknown; attachments?: unknown; localContext?: unknown };
    const rawText = typeof parsed.text === "string" ? parsed.text : typeof parsed.ask === "string" ? parsed.ask : "";
    const text = stripStandingInstructionsPrefix(rawText);
    const attachments = Array.isArray(parsed.attachments)
      ? parsed.attachments.filter((a): a is string => typeof a === "string" && a.trim() !== "")
      : [];
    return { text, attachments, localContext: parsed.localContext === true };
  } catch {
    return { text: "", attachments: [], localContext: false };
  }
}

function parseToolEventName(raw: string): string | undefined {
  try {
    const parsed = JSON.parse(raw) as { tool?: unknown; name?: unknown };
    if (typeof parsed.tool === "string" && parsed.tool.trim()) return parsed.tool.trim();
    if (typeof parsed.name === "string" && parsed.name.trim()) return parsed.name.trim();
    return undefined;
  } catch {
    return undefined;
  }
}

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

function InlinePageCard({
  job,
  deliverable,
  receipts,
  cityClosed,
  busy,
  adopt,
  onOpenReader,
  toast,
  t,
}: {
  readonly job: string;
  readonly deliverable: DemosDeliverable;
  readonly receipts: readonly DemosReceipt[];
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly adopt: DemosFace["adopt"];
  readonly onOpenReader: () => void;
  readonly toast: DemosProps["toast"];
  readonly t: T;
}): ReactNode {
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "post_article" && preview.kind !== "report") return null;

  const matchingReceipts = receipts.filter((r) => r.job === job && r.deliverableId === deliverable.id);
  const latestReceipt = matchingReceipts[0];

  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  const headings =
    preview.kind === "post_article"
      ? preview.blocks.filter((b) => b.kind === "heading" && b.text).map((b) => ({ id: b.id, text: b.text ?? "" }))
      : [];
  const firstImage =
    preview.kind === "post_article"
      ? preview.blocks.find((b) => b.kind === "image" && b.blob)?.blob
      : deliverable.blobs.find((b) => b.mime.startsWith("image/"));
  const excerpt = preview.kind === "post_article" ? preview.lead : preview.text.slice(0, 220);

  return (
    <article className="dm-page-card" data-deliverable-id={deliverable.id}>
      <div className="dm-page-body">
        <h3 className="dm-page-title" dir="auto">
          {preview.title}
        </h3>
        {excerpt ? (
          <p className="dm-page-excerpt" dir="auto">
            {excerpt}
          </p>
        ) : null}
        {firstImage ? (
          <figure className="dm-figure">
            <img className="dm-img" src={blobUrlOf(firstImage.cid)} alt={firstImage.alt ?? preview.title} loading="lazy" />
          </figure>
        ) : null}
        {headings.length > 0 ? (
          <div className="dm-mini-outline">
            <strong>{t("On This Page")}</strong>
            {headings.slice(0, 5).map((h) => (
              <span key={h.id} dir="auto">
                {h.text}
              </span>
            ))}
          </div>
        ) : null}
      </div>

      <div className="dm-page-foot">
        <span className="dm-page-foot-meta">
          <span aria-hidden="true">📄</span>
          <span className="dm-page-foot-title" dir="auto">
            {preview.title}
          </span>
          <span>· {t("Page")}</span>
          {latestReceipt ? (
            <>
              <span className="dm-badge" data-tone="ok">
                {t("Signed Off")}
              </span>
              <Unsent pending={latestReceipt.pending} />
            </>
          ) : null}
        </span>

        <div className="dm-acts">
          <Button type="button" variant="ghost" onClick={onOpenReader}>
            {t("Read Page")}
          </Button>
          {deliverable.kind === "post_article" ? (
            <>
              <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("post_draft")}>
                {t("Save to Post Drafts")}
              </Button>
              {!cityClosed ? (
                <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleAdopt("post_note")}>
                  {t("Publish Note")}
                </Button>
              ) : null}
            </>
          ) : (
            <>
              {!cityClosed ? (
                <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("archive_item")}>
                  {t("Sign to Archive")}
                </Button>
              ) : null}
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleAdopt("post_draft")}>
                {t("Save to Post Drafts")}
              </Button>
            </>
          )}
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
  readonly t: T;
}): ReactNode {
  const pluginMap = new Map(plugins.map((p) => [p.app, p]));
  const matchingReceipts = receipts.filter((r) => r.job === job && r.deliverableId === deliverable.id);
  const latestReceipt = matchingReceipts[0];

  const [selectedIds, setSelectedIds] = useState<Readonly<Record<string, boolean>>>(() =>
    Object.fromEntries(preview.actions.map((act) => [act.id, true])),
  );
  const [selectedChoiceByAction, setSelectedChoiceByAction] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      preview.actions.filter((act) => act.choices && act.choices.length > 0).map((act) => [act.id, act.choices?.[0]?.id ?? ""]),
    ),
  );
  const [editedArgsByAction, setEditedArgsByAction] = useState<Readonly<Record<string, Readonly<Record<string, unknown>>>>>({});
  const [localDone, setLocalDone] = useState(false);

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

  const checkedActions = preview.actions.filter((act) => selectedIds[act.id] !== false);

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
    }
    setLocalDone(true);
  };

  const isSignedOff = localDone || latestReceipt !== undefined;
  const combinedChip = preview.actions.map((a) => `${a.app}.${a.command}`).join(" + ");

  return (
    <section className="dm-action-box" data-deliverable-id={deliverable.id} aria-label={preview.title}>
      <div className="dm-action-head">
        <h3 className="dm-action-title" dir="auto">
          {preview.title}
        </h3>
        {isSignedOff ? (
          <span className="dm-acts">
            <span className="dm-badge" data-tone="ok">
              {t("Signed Off")}
            </span>
            {latestReceipt ? <Unsent pending={latestReceipt.pending} /> : null}
          </span>
        ) : null}
      </div>

      {preview.summary ? (
        <p className="dm-page-excerpt" dir="auto">
          {preview.summary}
        </p>
      ) : null}

      {preview.actions.map((act) => {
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
                  checked={selectedIds[act.id] !== false}
                  onChange={(e) => setSelectedIds((prev) => ({ ...prev, [act.id]: e.target.checked }))}
                />
                <span dir="auto">{act.label}</span>
              </label>
              <span className="dm-code-chip">
                {act.app}.{act.command}
              </span>
            </div>

            {act.choices && act.choices.length > 0 ? (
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

            {fieldNames.length > 0 ? (
              <div className="dm-schema-fields">
                {fieldNames.map((fieldName) => {
                  const fieldDesc = schemaFields[fieldName];
                  const val = currentArgs[fieldName];
                  const enumChoices = extractEnumChoices(fieldDesc);
                  const isBool = fieldDesc?.type === "boolean" || typeof val === "boolean";
                  const isNum = fieldDesc?.type === "integer" || typeof val === "number";
                  const isComplex = fieldDesc?.type === "list" || fieldDesc?.type === "map" || (typeof val === "object" && val !== null);
                  const wide = !isBool && !isNum && enumChoices.length === 0;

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

                  const displayValue = isComplex ? JSON.stringify(val) : val === undefined || val === null ? "" : String(val);
                  return (
                    <label key={fieldName} className="dm-schema-field" data-wide={wide ? "true" : undefined}>
                      <span>
                        {fieldName} ({act.app}.{act.command})
                      </span>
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
        {!cityClosed ? (
          <Button type="button" variant="primary" disabled={busy || checkedActions.length === 0} onClick={() => void handleSignAndRun()}>
            {t("Sign & Run")}
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function InlineRecordDeliverableCard({
  job,
  deliverable,
  receipts,
  canManageCity,
  cityClosed,
  busy,
  adopt,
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
  readonly toast: DemosProps["toast"];
  readonly t: T;
}): ReactNode {
  const preview = previewDeliverable(deliverable);
  if (preview.kind !== "archive_batch" && preview.kind !== "bulletin_notice") return null;

  const matchingReceipts = receipts.filter((r) => r.job === job && r.deliverableId === deliverable.id);
  const latestReceipt = matchingReceipts[0];

  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
    }
  };

  return (
    <section className="dm-action-box" data-deliverable-id={deliverable.id} aria-label={deliverable.title}>
      <div className="dm-action-head">
        <h3 className="dm-action-title" dir="auto">
          {deliverable.title}
        </h3>
        {latestReceipt ? (
          <span className="dm-acts">
            <span className="dm-badge" data-tone="ok">
              {t("Signed Off")}
            </span>
            <Unsent pending={latestReceipt.pending} />
          </span>
        ) : null}
      </div>

      {preview.kind === "archive_batch" ? (
        <ul className="dm-batch">
          {preview.items.map((item) => (
            <li key={item.id} className="dm-batch-item">
              <strong dir="auto">{item.title}</strong>
              {item.url ? (
                <a className="dm-link" href={item.url} target="_blank" rel="noreferrer">
                  {item.url}
                </a>
              ) : null}
              {item.text ? (
                <p className="dm-article-p" dir="auto">
                  {item.text}
                </p>
              ) : null}
              {item.tags.length > 0 ? (
                <div className="dm-acts">
                  {item.tags.map((tag) => (
                    <span key={tag} className="dm-badge">
                      #{tag}
                    </span>
                  ))}
                </div>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      {preview.kind === "bulletin_notice" ? (
        <div className="dm-article">
          {preview.title ? (
            <h4 className="dm-article-h" dir="auto">
              {preview.title}
            </h4>
          ) : null}
          <p className="dm-article-p" dir="auto">
            {preview.text}
          </p>
        </div>
      ) : null}

      <div className="dm-acts">
        {deliverable.kind === "archive_batch" && !cityClosed ? (
          <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("archive_item")}>
            {t("Sign to Archive")}
          </Button>
        ) : null}
        {deliverable.kind === "bulletin_notice" ? (
          <>
            {canManageCity && !cityClosed ? (
              <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("bulletin_notice")}>
                {t("Post to Notices")}
              </Button>
            ) : null}
            <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleAdopt("post_draft")}>
              {t("Save to Post Drafts")}
            </Button>
          </>
        ) : null}
      </div>
    </section>
  );
}

function ArticleReaderSheet({
  job,
  deliverable,
  cityClosed,
  busy,
  adopt,
  onClose,
  toast,
  t,
}: {
  readonly job: string;
  readonly deliverable: DemosDeliverable;
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly adopt: DemosFace["adopt"];
  readonly onClose: () => void;
  readonly toast: DemosProps["toast"];
  readonly t: T;
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);
  const preview = previewDeliverable(deliverable);
  const handleAdopt = async (target: AdoptTarget): Promise<void> => {
    const res = await adopt({ job, deliverableId: deliverable.id, target });
    if (!res.ok) toast(outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")), true);
  };

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={dialogRef}
        className="dm-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={deliverable.title}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-sheet-head">
          <span className="dm-badge">{t("Page")}</span>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
        </div>

        <div className="dm-sheet-body">
          {preview.kind === "post_article" ? (
            <div className="dm-article">
              <h2 className="dm-article-title" dir="auto">
                {preview.title}
              </h2>
              {preview.lead ? (
                <p className="dm-article-lead" dir="auto">
                  {preview.lead}
                </p>
              ) : null}
              {preview.blocks.map((block) => {
                if (block.kind === "divider") return <hr key={block.id} className="dm-hr" />;
                if (block.kind === "heading") {
                  return (
                    <h3 key={block.id} className="dm-article-h" dir="auto">
                      {block.text}
                    </h3>
                  );
                }
                if (block.kind === "quote") {
                  return (
                    <blockquote key={block.id} className="dm-quote" dir="auto">
                      {block.text}
                      {block.cite ? <cite className="dm-cite">{block.cite}</cite> : null}
                    </blockquote>
                  );
                }
                if (block.kind === "image" && block.blob) {
                  return (
                    <figure key={block.id} className="dm-figure">
                      <img
                        className="dm-img"
                        src={blobUrlOf(block.blob.cid)}
                        alt={block.caption ?? block.blob.alt ?? preview.title}
                        loading="lazy"
                      />
                      {block.caption ? <figcaption className="dm-caption">{block.caption}</figcaption> : null}
                    </figure>
                  );
                }
                return (
                  <p key={block.id} className="dm-article-p" dir="auto">
                    {block.text}
                  </p>
                );
              })}
            </div>
          ) : null}

          {preview.kind === "report" ? (
            <div className="dm-article">
              <h2 className="dm-article-title" dir="auto">
                {preview.title}
              </h2>
              <p className="dm-article-p" dir="auto">
                {preview.text}
              </p>
            </div>
          ) : null}
        </div>

        <div className="dm-sheet-foot">
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
          <div className="dm-acts">
            <Button type="button" variant="primary" disabled={busy} onClick={() => void handleAdopt("post_draft")}>
              {t("Save to Post Drafts")}
            </Button>
            {!cityClosed && deliverable.kind === "post_article" ? (
              <Button type="button" variant="ghost" disabled={busy} onClick={() => void handleAdopt("post_note")}>
                {t("Publish Note")}
              </Button>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}

function BotEditorSheet({
  editor,
  canManageCity,
  availablePlugins,
  shellAppTitles,
  busy,
  onPatch,
  onSave,
  onClose,
  t,
}: {
  readonly editor: BotEditorDraft;
  readonly canManageCity: boolean;
  readonly availablePlugins: readonly AppCommandSummary[];
  readonly shellAppTitles: ReadonlyMap<string, string>;
  readonly busy: boolean;
  readonly onPatch: (patch: Partial<BotEditorDraft>) => void;
  readonly onSave: (remove?: boolean) => void;
  readonly onClose: () => void;
  readonly t: T;
}): ReactNode {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const filteredAvailable = availablePlugins.filter((p) => !SYSTEM_PLUGIN_APPS.has(p.app));
  const pluginNames =
    filteredAvailable.length > 0
      ? filteredAvailable.map((p) => ({
          app: p.app,
          label: pluginTitleOf(p.app, p.title, shellAppTitles.get(p.app), t),
        }))
      : FALLBACK_PLUGIN_NAMES.map((name) => ({
          app: name,
          label: pluginTitleOf(name, undefined, shellAppTitles.get(name), t),
        }));

  const togglePlugin = (appName: string): void => {
    const has = editor.plugins.includes(appName);
    const next = has ? editor.plugins.filter((p) => p !== appName) : [...editor.plugins, appName];
    onPatch({ plugins: next });
  };

  return (
    <div className="dm-modal-backdrop">
      <button type="button" className="dm-backdrop-close" aria-label={t("Close")} tabIndex={-1} onClick={onClose} />
      <div
        ref={dialogRef}
        className="dm-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={editor.mode === "create" ? t("New Demos") : t("Demos Settings")}
        tabIndex={-1}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="dm-sheet-head">
          <h2 className="dm-action-title">{editor.mode === "create" ? t("New Demos") : t("Demos Settings")}</h2>
          <Button type="button" variant="ghost" onClick={onClose}>
            {t("Close")}
          </Button>
        </div>

        <div className="dm-sheet-body">
          {canManageCity ? (
            <nav className="dm-filter-pills" aria-label={t("Scope")}>
              <button
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.scope === "self"}
                onClick={() => onPatch({ scope: "self" })}
              >
                {t("My Demos")}
              </button>
              <button
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.scope === "city"}
                onClick={() => onPatch({ scope: "city" })}
              >
                {t("City Demos")}
              </button>
            </nav>
          ) : null}

          <div className="dm-filter-pills">
            {BOT_ICONS.map((ic) => (
              <button
                key={ic}
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.icon === ic}
                onClick={() => onPatch({ icon: ic })}
              >
                {ic}
              </button>
            ))}
          </div>

          <label className="dm-schema-field">
            <span>{t("Name")}</span>
            <input
              className="dm-input"
              type="text"
              value={editor.name}
              placeholder={t("Name your Demos…")}
              onChange={(e) => onPatch({ name: e.target.value })}
            />
          </label>

          <nav className="dm-filter-pills" aria-label={t("Roles")}>
            {DEMOS_ROLES.map((r) => (
              <button
                key={r.id}
                type="button"
                className="dm-filter-pill"
                aria-pressed={editor.role === r.id}
                onClick={() => onPatch({ role: r.id })}
              >
                {roleLabel(r.id, t)}
              </button>
            ))}
          </nav>

          <div className="dm-schema-field">
            <label htmlFor="dm-bot-instructions">
              <span>{t("Instructions")}</span>
            </label>
            <Textarea
              id="dm-bot-instructions"
              value={editor.prompt}
              rows={3}
              placeholder={t("Standing instructions for how this Demos works…")}
              onChange={(e) => onPatch({ prompt: e.target.value })}
            />
          </div>

          <div className="dm-schema-field">
            <span>{t("Connected Plugins")}</span>
            <div className="dm-plugin-grid">
              {pluginNames.map((entry) => (
                <label key={entry.app} className="dm-plugin-toggle">
                  <input type="checkbox" checked={editor.plugins.includes(entry.app)} onChange={() => togglePlugin(entry.app)} />
                  <span>{entry.label}</span>
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="dm-sheet-foot">
          {editor.mode === "edit" && editor.custom ? (
            <Button type="button" variant="ghost" disabled={busy} onClick={() => onSave(true)}>
              {t("Remove")}
            </Button>
          ) : (
            <span />
          )}
          <div className="dm-acts">
            <Button type="button" variant="ghost" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="button" variant="primary" disabled={busy || editor.name.trim() === ""} onClick={() => onSave(false)}>
              {t("Save Demos")}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function DemosPage({
  useDemos,
  useApps,
  useStore,
  actions,
  renderFactorySlot,
  go,
  toast,
  t,
  configure,
  saveBot,
  open,
  dispatch,
  answer,
  steer,
  restore,
  runAction,
  adopt,
  stop,
  remove,
}: DemosProps): ReactNode {
  const allShellApps = useApps((apps) => apps);
  const title = allShellApps.find((a) => a.name === "demos")?.title ?? t("Demos");
  const shellAppTitles = new Map(allShellApps.map((a) => [a.name, a.title]));
  const snap = useDemos((s) => s);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [fallbackState, setFallbackState] = useState<DemosUiState>({
    draft: "",
    customAnswer: "",
    attachments: [],
    includeLocalContext: false,
    plusOpen: false,
    fileError: "",
    libraryOpen: false,
    libraryFilter: "all",
    mobileRailOpen: false,
    restoreSeq: null,
    restoreJob: null,
    restoreAsk: "",
    confirmRemoveJob: null,
    readingDeliverableId: null,
    readingJobId: null,
    botEditor: null,
  });

  const fallbackHook: SourceHook<DemosUiState> = (select) => select(fallbackState);
  const readStore = useStore ?? fallbackHook;
  const ui = readStore((s) => s);

  const uiActions = actions ?? {
    setDraft: (draft: string) => setFallbackState((p) => ({ ...p, draft })),
    setCustomAnswer: (customAnswer: string) => setFallbackState((p) => ({ ...p, customAnswer })),
    addAttachments: (items: readonly DemosAttachment[]) =>
      setFallbackState((p) => {
        const byName = new Map(p.attachments.map((a) => [a.name, a]));
        for (const item of items) byName.set(item.name, item);
        return { ...p, attachments: [...byName.values()].slice(0, 20), fileError: "", plusOpen: false };
      }),
    removeAttachment: (name: string) => setFallbackState((p) => ({ ...p, attachments: p.attachments.filter((a) => a.name !== name) })),
    clearAttachments: () => setFallbackState((p) => ({ ...p, attachments: [], fileError: "" })),
    setIncludeLocalContext: (includeLocalContext: boolean) => setFallbackState((p) => ({ ...p, includeLocalContext })),
    setPlusOpen: (plusOpen: boolean) => setFallbackState((p) => ({ ...p, plusOpen })),
    setFileError: (fileError: string) => setFallbackState((p) => ({ ...p, fileError })),
    setLibraryOpen: (libraryOpen: boolean) =>
      setFallbackState((p) => ({ ...p, libraryOpen, ...(libraryOpen ? { mobileRailOpen: false } : {}) })),
    setLibraryFilter: (libraryFilter: LibraryFilter) => setFallbackState((p) => ({ ...p, libraryFilter })),
    setMobileRailOpen: (mobileRailOpen: boolean) =>
      setFallbackState((p) => ({ ...p, mobileRailOpen, ...(mobileRailOpen ? { libraryOpen: false } : {}) })),
    openRestore: (target: { readonly job: string; readonly seq: number } | null) =>
      setFallbackState((p) => ({
        ...p,
        restoreJob: target ? target.job : null,
        restoreSeq: target ? target.seq : null,
        restoreAsk: "",
      })),
    setRestoreAsk: (restoreAsk: string) => setFallbackState((p) => ({ ...p, restoreAsk })),
    askRemove: (confirmRemoveJob: string | null) => setFallbackState((p) => ({ ...p, confirmRemoveJob })),
    openReader: (target: { readonly job: string; readonly deliverableId: string } | null) =>
      setFallbackState((p) => ({
        ...p,
        readingJobId: target ? target.job : null,
        readingDeliverableId: target ? target.deliverableId : null,
      })),
    openCreateBot: (defaultScope: DemosScope) =>
      setFallbackState((p) => ({
        ...p,
        botEditor: {
          mode: "create",
          name: "",
          icon: defaultScope === "city" ? "🏛️" : "📝",
          scope: defaultScope,
          role: defaultScope === "city" ? "clerk" : "editor",
          prompt: "",
          plugins: defaultScope === "city" ? ["events", "spaces", "bulletin"] : ["post", "archive", "notes"],
        },
      })),
    openEditBot: (bot: DemosBot, localizedName: string) =>
      setFallbackState((p) => ({
        ...p,
        botEditor: {
          mode: "edit",
          id: bot.id,
          name: bot.custom ? bot.name : localizedName,
          icon: bot.icon,
          scope: bot.scope,
          role: bot.role,
          prompt: bot.prompt,
          plugins: [...bot.plugins],
          ...(bot.custom ? { custom: true } : {}),
        },
      })),
    patchBotEditor: (patch: Partial<BotEditorDraft>) =>
      setFallbackState((p) => (p.botEditor ? { ...p, botEditor: { ...p.botEditor, ...patch } } : p)),
    closeBotEditor: () => setFallbackState((p) => ({ ...p, botEditor: null })),
  };

  const active = snap.active;
  const activeBotTitle = botTitleOf(snap.activeBot, t);
  const isRunning = active?.state === "queued" || active?.state === "running";
  const isWaiting = active?.state === "waiting_approval";
  const activeForCurrentBot = active && active.bot === snap.activeBot.id ? active : undefined;
  const isWaitingQuestion = Boolean(
    activeForCurrentBot &&
      activeForCurrentBot.state === "waiting_approval" &&
      (activeForCurrentBot.question !== undefined || activeForCurrentBot.pending?.tool === "ask_owner"),
  );
  const isPendingToolApproval = Boolean(
    activeForCurrentBot &&
      activeForCurrentBot.state === "waiting_approval" &&
      !isWaitingQuestion &&
      activeForCurrentBot.pending !== undefined,
  );

  const barActions = (
    <div className="dm-acts dm-bar-acts">
      {active ? (
        <Button type="button" variant="ghost" onClick={() => void configure({ clearActive: true })}>
          {t("New Chat")}
        </Button>
      ) : null}
      <Button type="button" variant="ghost" onClick={() => uiActions.setLibraryOpen(!ui.libraryOpen)}>
        {t("Library")}
      </Button>
      <Button type="button" variant="ghost" onClick={() => uiActions.openEditBot(snap.activeBot, activeBotTitle)}>
        {t("Settings")}
      </Button>
    </div>
  );

  const backTarget = { label: t("Home"), go: () => go("/") };
  const plain = <PageBar title={title} picture={null} back={backTarget} actions={barActions} />;
  const bar =
    renderFactorySlot(
      "city.bar",
      {
        title,
        picture: { app: { icon: "p-grammateus", color: "clay" } },
        actions: barActions,
      },
      { fallback: plain },
    ) ?? plain;
  const line = renderFactorySlot("city.line", {});

  const onFilesSelected = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    e.target.value = "";
    const parsed: DemosAttachment[] = [];
    for (const file of files) {
      const res = await readBrowserFileAttachment(file);
      if (!res.ok) {
        uiActions.setFileError(t("Couldn’t attach {name}. Choose a smaller file.", { name: res.fileName }));
        return;
      }
      parsed.push(res.attachment);
    }
    if (parsed.length > 0) uiActions.addAttachments(parsed);
  };

  const submitComposer = async (): Promise<void> => {
    const text = ui.draft.trim();
    if (!text || snap.busy || snap.mode === "none" || isPendingToolApproval) return;

    if (isWaitingQuestion && activeForCurrentBot) {
      const callId = activeForCurrentBot.question?.callId ?? activeForCurrentBot.pending?.callId;
      const res = await answer({
        job: activeForCurrentBot.job,
        choice: text,
        ...(callId !== undefined ? { callId } : {}),
        allow: true,
      });
      if (res.ok) {
        uiActions.setDraft("");
        uiActions.setPlusOpen(false);
      } else {
        toast(outcomeErrorMessage(res, t("Couldn’t send answer. Try again.")), true);
      }
      return;
    }

    if (activeForCurrentBot && snap.mode === "agent" && ui.attachments.length === 0 && !ui.includeLocalContext) {
      const res = await steer({ job: activeForCurrentBot.job, text });
      if (res.ok) {
        uiActions.setDraft("");
        uiActions.setPlusOpen(false);
      } else {
        toast(outcomeErrorMessage(res, t("Couldn’t send message. Try again.")), true);
      }
      return;
    }

    const res = await dispatch({
      ask: text,
      bot: snap.activeBot.id,
      ...(ui.includeLocalContext ? { includeLocalPluginContext: true } : {}),
      ...(ui.attachments.length > 0 ? { attachments: ui.attachments } : {}),
    });
    if (res.ok) {
      uiActions.setDraft("");
      uiActions.clearAttachments();
      uiActions.setIncludeLocalContext(false);
      uiActions.setPlusOpen(false);
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again.")), true);
    }
  };

  const onSendMessage = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    await submitComposer();
  };

  const onComposerKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void submitComposer();
    }
  };

  const onRetryActive = async (): Promise<void> => {
    if (!active || snap.busy || snap.mode === "none") return;
    const latestCheckpoint = snap.mode === "agent" ? active.checkpoints.at(-1) : undefined;
    const res = await dispatch({
      ask: active.ask,
      bot: active.bot,
      role: active.role,
      scope: active.scope,
      ...(latestCheckpoint ? { fromJob: active.job, fromCheckpoint: latestCheckpoint.seq } : {}),
    });
    if (!res.ok) {
      toast(outcomeErrorMessage(res, t("Couldn’t dispatch task. Try again.")), true);
    }
  };

  const onAnswerOption = async (choice: string): Promise<void> => {
    if (!active) return;
    const res = await answer({
      job: active.job,
      choice,
      ...(active.question ? { callId: active.question.callId } : {}),
      allow: true,
    });
    if (res.ok) uiActions.setCustomAnswer("");
    else toast(outcomeErrorMessage(res, t("Couldn’t send answer. Try again.")), true);
  };

  const onRestoreConfirm = async (): Promise<void> => {
    const job = ui.restoreJob ?? active?.job;
    const seq = ui.restoreSeq;
    if (!job || seq === null) return;
    const ask = ui.restoreAsk.trim();
    const res = await restore({
      job,
      seq,
      ...(ask ? { ask } : {}),
    });
    if (res.ok) uiActions.openRestore(null);
    else toast(outcomeErrorMessage(res, t("Couldn’t restore checkpoint. Try again.")), true);
  };

  const onSaveBotEditor = async (removeBot = false): Promise<void> => {
    const ed = ui.botEditor;
    if (!ed) return;
    const res = await saveBot({
      ...(ed.id ? { id: ed.id } : {}),
      name: ed.name.trim() || "Demos",
      icon: ed.icon,
      scope: ed.scope,
      role: ed.role,
      prompt: ed.prompt,
      plugins: ed.plugins,
      ...(removeBot ? { remove: true } : {}),
    });
    if (res.ok) {
      uiActions.closeBotEditor();
    } else {
      toast(outcomeErrorMessage(res, t("Couldn’t save Demos settings. Try again.")), true);
    }
  };

  const cityBots = snap.canManageCity ? snap.bots.filter((b) => b.scope === "city") : [];
  const personalBots = snap.bots.filter((b) => b.scope === "self");

  const botLiveTone = (botId: string): "ok" | "warn" | undefined => {
    const tasksForBot = snap.tasks.filter((tk) => tk.bot === botId);
    if (tasksForBot.some((tk) => tk.state === "waiting_approval")) return "warn";
    if (tasksForBot.some((tk) => tk.state === "queued" || tk.state === "running")) return "ok";
    return undefined;
  };

  const firstUserEvent = active?.events.find((ev) => ev.kind === "user");
  const firstUserMeta = firstUserEvent ? parseUserEventMeta(firstUserEvent.data) : { text: "", attachments: [], localContext: false };
  const followUpMessages =
    active?.events
      .filter((ev) => ev.kind === "steer")
      .map((ev) => ({ key: `steer-${ev.seq}-${ev.at}`, text: parseUserEventMeta(ev.data).text }))
      .filter((m) => m.text !== "") ?? [];
  const toolTraces = [
    ...new Set(
      (active?.events ?? [])
        .filter((ev) => ev.kind === "tool_call")
        .map((ev) => parseToolEventName(ev.data))
        .filter((n): n is string => Boolean(n)),
    ),
  ];

  const doneSteps = active ? active.plan.filter((st) => st.status === "done").length : 0;
  const activeStep = active?.plan.find((st) => st.status === "in_progress") ?? active?.plan.at(-1);
  const activeStopReason = active ? extractStoppedReason(active.events) : undefined;
  const activeErrorText =
    active && (active.state === "failed" || Boolean(active.error)) ? active.error || extractErrorEventText(active.events) : undefined;
  const isActiveFailed = Boolean(active && (active.state === "failed" || Boolean(active.error)));
  const isActiveStopped = Boolean(active && !isActiveFailed && active.state === "stopped");
  const quotaOrSetupError =
    !snap.personalAi &&
    (isAiQuotaText(snap.error) || isAiQuotaText(activeErrorText) || isMissingAiKeyText(snap.error) || isMissingAiKeyText(activeErrorText))
      ? (snap.error ?? activeErrorText)
      : undefined;
  const showSetupBanner = snap.mode === "none" || quotaOrSetupError !== undefined;

  const botTasks = snap.tasks.filter((tk) => tk.bot === snap.activeBot.id);
  const activeDeliverables = active && active.bot === snap.activeBot.id ? active.deliverables : [];
  const activeCheckpoints = active && active.bot === snap.activeBot.id ? active.checkpoints : [];

  const readingDeliverable =
    ui.readingDeliverableId && active ? active.deliverables.find((d) => d.id === ui.readingDeliverableId) : undefined;

  return (
    <div className="frame dm-root">
      {bar}
      {line}
      {!snap.ready ? (
        <main className="dm-skeleton-wrap">
          <SectionSkeleton variant="cards" rows={2} label={title} />
        </main>
      ) : (
        <>
          <div className="dm-mobile-bar">
            <Button type="button" variant="ghost" onClick={() => uiActions.setMobileRailOpen(!ui.mobileRailOpen)}>
              {t("Demos List")}
            </Button>
            <span className="dm-mobile-title">{activeBotTitle}</span>
            <Button type="button" variant="ghost" onClick={() => uiActions.setLibraryOpen(!ui.libraryOpen)}>
              {t("Library")}
            </Button>
          </div>

          <div className="dm-shell" data-drawer={ui.libraryOpen ? "open" : "closed"} data-mob-rail={ui.mobileRailOpen ? "true" : "false"}>
            <aside className="dm-rail" aria-label={t("Demos List")}>
              <div className="dm-rail-top">
                {snap.canManageCity && cityBots.length > 0 ? (
                  <nav className="dm-bot-section" aria-label={t("City Demos")}>
                    <div className="dm-section-head">
                      <span>{t("City Demos")}</span>
                    </div>
                    {cityBots.map((bot) => {
                      const tone = botLiveTone(bot.id);
                      const isCurrent = snap.activeBot.id === bot.id;
                      return (
                        <button
                          key={bot.id}
                          type="button"
                          className="dm-bot-btn"
                          data-bot-id={bot.id}
                          aria-current={isCurrent ? "true" : "false"}
                          onClick={() => {
                            uiActions.setMobileRailOpen(false);
                            void configure({ bot: bot.id });
                          }}
                        >
                          <span className="dm-bot-avatar">
                            <span aria-hidden="true">{bot.icon}</span>
                            {tone ? <span className="dm-status-dot" data-tone={tone} /> : null}
                          </span>
                          <span className="dm-bot-label">{botTitleOf(bot, t)}</span>
                        </button>
                      );
                    })}
                  </nav>
                ) : null}

                <nav className="dm-bot-section" aria-label={t("My Demos")}>
                  <div className="dm-section-head">
                    <span>{t("My Demos")}</span>
                  </div>
                  {personalBots.map((bot) => {
                    const tone = botLiveTone(bot.id);
                    const isCurrent = snap.activeBot.id === bot.id;
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        className="dm-bot-btn"
                        data-bot-id={bot.id}
                        aria-current={isCurrent ? "true" : "false"}
                        onClick={() => {
                          uiActions.setMobileRailOpen(false);
                          void configure({ bot: bot.id });
                        }}
                      >
                        <span className="dm-bot-avatar">
                          <span aria-hidden="true">{bot.icon}</span>
                          {tone ? <span className="dm-status-dot" data-tone={tone} /> : null}
                        </span>
                        <span className="dm-bot-label">{botTitleOf(bot, t)}</span>
                      </button>
                    );
                  })}
                </nav>
              </div>

              <div className="dm-rail-foot">
                <button
                  type="button"
                  className="dm-new-bot-btn"
                  onClick={() => uiActions.openCreateBot(snap.canManageCity && snap.scope === "city" ? "city" : "self")}
                >
                  <span aria-hidden="true">+</span>
                  <span>{t("New Demos")}</span>
                </button>
              </div>
            </aside>

            <main className="dm-stage">
              <div className="dm-stage-top">
                <div className="dm-active-bot-pill">
                  <span aria-hidden="true">{snap.activeBot.icon}</span>
                  <span>{activeBotTitle}</span>
                </div>

                <div className="dm-stage-meta">
                  {snap.activeBot.plugins.slice(0, 4).map((p) => (
                    <span key={p} className="dm-code-chip">
                      {pluginTitleOf(p, undefined, shellAppTitles.get(p), t)}
                    </span>
                  ))}
                </div>
              </div>

              <div className="dm-chat-scroll">
                <div className="dm-chat-track">
                  {showSetupBanner ? (
                    <div className="dm-alert-banner" role="alert">
                      <p className="dm-alert-text" dir="auto">
                        {quotaOrSetupError ??
                          snap.error ??
                          t("AI isn’t set up on this device yet. Turn on Personal AI in AI Settings to continue.")}
                      </p>
                      <div className="dm-acts">
                        <Button type="button" variant="primary" onClick={() => go("/settings")}>
                          {t("AI Settings")}
                        </Button>
                        {snap.canManageCity ? (
                          <Button type="button" variant="ghost" onClick={() => go("/embassy/capabilities")}>
                            {t("Embassy")}
                          </Button>
                        ) : null}
                      </div>
                    </div>
                  ) : snap.error && snap.error !== activeErrorText ? (
                    <p className="dm-alert" role="alert">
                      {snap.error}
                    </p>
                  ) : null}

                  {ui.fileError ? (
                    <p className="dm-alert" role="alert">
                      {ui.fileError}
                    </p>
                  ) : null}

                  {!active ? (
                    <div className="dm-welcome">
                      <span className="dm-welcome-avatar" aria-hidden="true">
                        {snap.activeBot.icon}
                      </span>
                      <h2 className="dm-welcome-title">{activeBotTitle}</h2>
                      <p className="dm-welcome-prompt">{botSummaryOf(snap.activeBot, t)}</p>
                      {snap.activeBot.plugins.length > 0 ? (
                        <div className="dm-acts">
                          {snap.activeBot.plugins.map((p) => (
                            <span key={p} className="dm-code-chip">
                              {pluginTitleOf(p, undefined, shellAppTitles.get(p), t)}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <>
                      <div className="dm-user-pill" dir="auto">
                        <span>{active.ask}</span>
                        {firstUserMeta.attachments.length > 0 || firstUserMeta.localContext ? (
                          <div className="dm-user-chips">
                            {firstUserMeta.attachments.map((att) => (
                              <span key={att} className="dm-user-chip">
                                {att}
                              </span>
                            ))}
                            {firstUserMeta.localContext ? <span className="dm-user-chip">{t("Local Plugin Data")}</span> : null}
                          </div>
                        ) : null}
                      </div>

                      {active.plan.length > 0 || toolTraces.length > 0 || isRunning ? (
                        <div className="dm-trace">
                          <span
                            className="dm-badge"
                            data-tone={
                              active.state === "done" ? "ok" : isActiveFailed ? "danger" : isWaiting || isActiveStopped ? "warn" : undefined
                            }
                          >
                            {stateLabel(active.state, t)}
                          </span>
                          {activeStep ? (
                            <span dir="auto">
                              {doneSteps}/{active.plan.length} · {activeStep.title}
                            </span>
                          ) : null}
                          {toolTraces.map((toolName) => (
                            <span key={toolName} className="dm-code-chip">
                              {toolName}
                            </span>
                          ))}
                        </div>
                      ) : null}

                      {active.text ? (
                        <div className="dm-bot-bubble" dir="auto">
                          {active.text}
                        </div>
                      ) : null}

                      {followUpMessages.map((msg) => (
                        <div key={msg.key} className="dm-user-pill" dir="auto">
                          <span>{msg.text}</span>
                        </div>
                      ))}

                      {isActiveFailed || isActiveStopped ? (
                        <section
                          className="dm-action-box dm-status-card"
                          data-status={isActiveFailed ? "failed" : "stopped"}
                          role={isActiveFailed ? "alert" : "status"}
                          aria-label={isActiveFailed ? t("Failed") : t("Stopped")}
                        >
                          <div className="dm-action-head">
                            <span className="dm-badge" data-tone={isActiveFailed ? "danger" : "warn"}>
                              {isActiveFailed ? t("Failed") : t("Stopped")}
                            </span>
                          </div>
                          <p className="dm-article-p" dir="auto">
                            {isActiveFailed ? (activeErrorText ?? t("Task failed.")) : (activeStopReason ?? t("Task stopped."))}
                          </p>
                          {!snap.cityClosed ? (
                            <div className="dm-acts">
                              <Button
                                type="button"
                                variant="primary"
                                disabled={snap.busy || snap.mode === "none"}
                                onClick={() => void onRetryActive()}
                              >
                                {t("Retry")}
                              </Button>
                            </div>
                          ) : null}
                        </section>
                      ) : null}

                      {active.question ? (
                        <section className="dm-action-box" aria-label={t("Needs Your Input")}>
                          <div className="dm-action-head">
                            <h3 className="dm-action-title">{t("Needs Your Input")}</h3>
                            <span className="dm-badge" data-tone="warn">
                              {t("Needs Your Input")}
                            </span>
                          </div>
                          <p className="dm-article-p" dir="auto">
                            {active.question.prompt}
                          </p>
                          {active.question.options.length > 0 ? (
                            <div className="dm-lib-list">
                              {active.question.options.map((opt) => (
                                <button
                                  key={opt}
                                  type="button"
                                  className="dm-choice-row"
                                  disabled={snap.busy || snap.mode !== "agent"}
                                  onClick={() => void onAnswerOption(opt)}
                                >
                                  <span dir="auto">{opt}</span>
                                </button>
                              ))}
                            </div>
                          ) : null}
                          <div className="dm-question-row">
                            <Textarea
                              className="dm-textarea-compact"
                              rows={1}
                              value={ui.customAnswer}
                              onChange={(e) => uiActions.setCustomAnswer(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                  e.preventDefault();
                                  if (!snap.busy && snap.mode === "agent" && ui.customAnswer.trim() !== "") {
                                    void onAnswerOption(ui.customAnswer.trim());
                                  }
                                }
                              }}
                              placeholder={t("Or write a custom answer…")}
                            />
                            <Button
                              type="button"
                              variant="primary"
                              disabled={snap.busy || snap.mode !== "agent" || ui.customAnswer.trim() === ""}
                              onClick={() => void onAnswerOption(ui.customAnswer.trim())}
                            >
                              {t("Send Answer")}
                            </Button>
                          </div>
                        </section>
                      ) : null}

                      {!active.question && active.pending ? (
                        <section className="dm-action-box" aria-label={t("Needs Your Input")}>
                          <div className="dm-action-head">
                            <h3 className="dm-action-title">{t("Needs Your Input")}</h3>
                            <span className="dm-code-chip">{active.pending.tool}</span>
                          </div>
                          <pre className="dm-code">{active.pending.input}</pre>
                          <div className="dm-acts">
                            <Button
                              type="button"
                              variant="primary"
                              disabled={snap.busy || snap.mode !== "agent"}
                              onClick={() =>
                                void answer({
                                  job: active.job,
                                  callId: active.pending?.callId ?? "",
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
                                  job: active.job,
                                  callId: active.pending?.callId ?? "",
                                  choice: "",
                                  allow: false,
                                })
                              }
                            >
                              {t("Reject")}
                            </Button>
                          </div>
                        </section>
                      ) : null}

                      {active.deliverables.map((deliv) => {
                        if (deliv.kind === "post_article" || deliv.kind === "report") {
                          return (
                            <InlinePageCard
                              key={deliv.id}
                              job={active.job}
                              deliverable={deliv}
                              receipts={snap.receipts}
                              cityClosed={snap.cityClosed}
                              busy={snap.busy}
                              adopt={adopt}
                              onOpenReader={() => uiActions.openReader({ job: active.job, deliverableId: deliv.id })}
                              toast={toast}
                              t={t}
                            />
                          );
                        }
                        if (deliv.kind === "plugin_actions") {
                          const parsedPreview = previewDeliverable(deliv);
                          if (parsedPreview.kind === "plugin_actions") {
                            return (
                              <InlinePluginActionsCard
                                key={deliv.id}
                                job={active.job}
                                deliverable={deliv}
                                preview={parsedPreview}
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
                          <InlineRecordDeliverableCard
                            key={deliv.id}
                            job={active.job}
                            deliverable={deliv}
                            receipts={snap.receipts}
                            canManageCity={snap.canManageCity}
                            cityClosed={snap.cityClosed}
                            busy={snap.busy}
                            adopt={adopt}
                            toast={toast}
                            t={t}
                          />
                        );
                      })}

                      {active.checkpoints.length > 0 ? (
                        <div className="dm-cp-strip">
                          <div className="dm-cp-pills">
                            {active.checkpoints.map((cp) => (
                              <button
                                key={cp.seq}
                                type="button"
                                className="dm-cp-pill"
                                data-checkpoint-seq={cp.seq}
                                disabled={snap.busy || snap.mode !== "agent"}
                                onClick={() =>
                                  uiActions.openRestore(
                                    ui.restoreSeq === cp.seq && ui.restoreJob === active.job ? null : { job: active.job, seq: cp.seq },
                                  )
                                }
                              >
                                <span>
                                  #{cp.seq} · {cp.label} ({formatBytes(cp.bytes)})
                                </span>
                              </button>
                            ))}
                          </div>

                          {ui.restoreSeq !== null && (ui.restoreJob === null || ui.restoreJob === active.job) ? (
                            <div className="dm-action-box">
                              <div className="dm-row">
                                <strong>
                                  {t("Continue from Here")} · #{ui.restoreSeq}
                                </strong>
                              </div>
                              <Textarea
                                className="dm-textarea-compact"
                                rows={2}
                                value={ui.restoreAsk}
                                onChange={(e) => uiActions.setRestoreAsk(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                                    e.preventDefault();
                                    if (!snap.busy) {
                                      void onRestoreConfirm();
                                    }
                                  }
                                }}
                                placeholder={t("Optional instruction after restoring…")}
                              />
                              <div className="dm-acts">
                                <Button type="button" variant="primary" disabled={snap.busy} onClick={() => void onRestoreConfirm()}>
                                  {t("Restore")}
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

              {!snap.cityClosed ? (
                <form className="dm-composer-wrap" onSubmit={(e) => void onSendMessage(e)}>
                  <input ref={fileInputRef} className="dm-file-input" type="file" multiple onChange={(e) => void onFilesSelected(e)} />

                  {ui.plusOpen ? (
                    <div className="dm-plus-tray">
                      <Button type="button" variant="ghost" onClick={() => fileInputRef.current?.click()}>
                        {t("Attach Files")}
                      </Button>
                      <button
                        type="button"
                        className="dm-filter-pill"
                        aria-pressed={ui.includeLocalContext}
                        onClick={() => uiActions.setIncludeLocalContext(!ui.includeLocalContext)}
                      >
                        {t("Include Local Plugin Data")}
                      </button>
                    </div>
                  ) : null}

                  {ui.attachments.length > 0 || ui.includeLocalContext ? (
                    <div className="dm-files">
                      {ui.attachments.map((att) => (
                        <span key={att.name} className="dm-file-chip">
                          <span className="dm-file-name">{att.name}</span>
                          <button
                            type="button"
                            className="dm-file-rm"
                            aria-label={t("Remove")}
                            onClick={() => uiActions.removeAttachment(att.name)}
                          >
                            ×
                          </button>
                        </span>
                      ))}
                      {ui.includeLocalContext ? (
                        <span className="dm-file-chip">
                          <span className="dm-file-name">{t("Local Plugin Data")}</span>
                          <button
                            type="button"
                            className="dm-file-rm"
                            aria-label={t("Remove")}
                            onClick={() => uiActions.setIncludeLocalContext(false)}
                          >
                            ×
                          </button>
                        </span>
                      ) : null}
                    </div>
                  ) : null}

                  <div className="dm-capsule">
                    <button
                      type="button"
                      className="dm-plus-btn"
                      aria-label={t("Attach Files")}
                      onClick={() => uiActions.setPlusOpen(!ui.plusOpen)}
                    >
                      +
                    </button>
                    <Textarea
                      className="dm-capsule-input"
                      rows={1}
                      value={ui.draft}
                      disabled={isPendingToolApproval}
                      onChange={(e) => uiActions.setDraft(e.target.value)}
                      onKeyDown={onComposerKeyDown}
                      placeholder={
                        isPendingToolApproval
                          ? t("Approve or deny the pending action above…")
                          : t("Message {name}…", { name: activeBotTitle })
                      }
                    />
                    {active && (isRunning || isWaiting) ? (
                      <Button type="button" variant="ghost" disabled={snap.busy} onClick={() => void stop(active.job)}>
                        {t("Stop")}
                      </Button>
                    ) : null}
                    <button
                      type="submit"
                      className="dm-send-btn"
                      disabled={snap.busy || snap.mode === "none" || isPendingToolApproval || ui.draft.trim() === ""}
                    >
                      {t("Send")}
                    </button>
                  </div>
                </form>
              ) : null}
            </main>

            <aside className="dm-drawer" aria-label={t("Library")}>
              <div className="dm-drawer-head">
                <strong className="dm-drawer-title">{t("Library")}</strong>
                <Button type="button" variant="ghost" aria-label={t("Close Library")} onClick={() => uiActions.setLibraryOpen(false)}>
                  ✕
                </Button>
              </div>

              <div className="dm-lib-profile">
                <span className="dm-lib-avatar" aria-hidden="true">
                  {snap.activeBot.icon}
                </span>
                <strong>{activeBotTitle}</strong>
                <span className="dm-badge">{t("Library")}</span>
              </div>

              <nav className="dm-filter-pills" aria-label={t("Library")}>
                {(["all", "pages", "actions", "checkpoints"] as const).map((flt) => (
                  <button
                    key={flt}
                    type="button"
                    className="dm-filter-pill"
                    aria-pressed={ui.libraryFilter === flt}
                    onClick={() => uiActions.setLibraryFilter(flt)}
                  >
                    {flt === "all" ? t("All") : flt === "pages" ? t("Pages") : flt === "actions" ? t("Actions") : t("Checkpoints")}
                  </button>
                ))}
              </nav>

              <div className="dm-lib-list">
                {(ui.libraryFilter === "all" || ui.libraryFilter === "pages") &&
                  activeDeliverables
                    .filter((d) => d.kind === "post_article" || d.kind === "report")
                    .map((d) => (
                      <div key={d.id} className="dm-lib-item">
                        <div className="dm-lib-item-main">
                          <span className="dm-lib-item-title" dir="auto">
                            📄 {d.title}
                          </span>
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => active && uiActions.openReader({ job: active.job, deliverableId: d.id })}
                        >
                          {t("Read Page")}
                        </Button>
                      </div>
                    ))}

                {(ui.libraryFilter === "all" || ui.libraryFilter === "actions") &&
                  activeDeliverables
                    .filter((d) => d.kind === "plugin_actions" || d.kind === "archive_batch" || d.kind === "bulletin_notice")
                    .map((d) => (
                      <div key={d.id} className="dm-lib-item">
                        <div className="dm-lib-item-main">
                          <span className="dm-lib-item-title" dir="auto">
                            ⚡ {d.title}
                          </span>
                        </div>
                        <span className="dm-badge">{t("Actions")}</span>
                      </div>
                    ))}

                {(ui.libraryFilter === "all" || ui.libraryFilter === "checkpoints") &&
                  activeCheckpoints.map((cp) => (
                    <div key={cp.seq} className="dm-lib-item">
                      <div className="dm-lib-item-main">
                        <span className="dm-lib-item-title" dir="auto">
                          ⏱️ #{cp.seq} · {cp.label}
                        </span>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={snap.busy || snap.mode !== "agent"}
                        onClick={() => active && uiActions.openRestore({ job: active.job, seq: cp.seq })}
                      >
                        {t("Restore")}
                      </Button>
                    </div>
                  ))}

                {ui.libraryFilter === "all" &&
                  botTasks.map((tk) => (
                    <div key={tk.job} className="dm-lib-item">
                      <button
                        type="button"
                        className="dm-bot-btn"
                        aria-current={active?.job === tk.job ? "true" : "false"}
                        onClick={() => void open(tk.job)}
                      >
                        <span className="dm-bot-label" dir="auto">
                          {tk.ask}
                        </span>
                      </button>
                      {ui.confirmRemoveJob === tk.job ? (
                        <div className="dm-acts" role="alertdialog" aria-label={t("Remove this task?")}>
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              uiActions.askRemove(null);
                              void remove(tk.job);
                            }}
                          >
                            {t("Remove")}
                          </Button>
                          <Button type="button" variant="ghost" onClick={() => uiActions.askRemove(null)}>
                            {t("Cancel")}
                          </Button>
                        </div>
                      ) : (
                        <Button type="button" variant="ghost" onClick={() => uiActions.askRemove(tk.job)}>
                          {t("Remove")}
                        </Button>
                      )}
                    </div>
                  ))}

                {activeDeliverables.length === 0 && activeCheckpoints.length === 0 && botTasks.length === 0 ? (
                  <p className="dm-empty">{t("No items in Library yet.")}</p>
                ) : null}
              </div>
            </aside>
          </div>

          {readingDeliverable && active ? (
            <ArticleReaderSheet
              job={active.job}
              deliverable={readingDeliverable}
              cityClosed={snap.cityClosed}
              busy={snap.busy}
              adopt={adopt}
              onClose={() => uiActions.openReader(null)}
              toast={toast}
              t={t}
            />
          ) : null}

          {ui.botEditor ? (
            <BotEditorSheet
              editor={ui.botEditor}
              canManageCity={snap.canManageCity}
              availablePlugins={snap.plugins}
              shellAppTitles={shellAppTitles}
              busy={snap.busy}
              onPatch={(patch) => uiActions.patchBotEditor(patch)}
              onSave={(removeBot) => void onSaveBotEditor(removeBot)}
              onClose={() => uiActions.closeBotEditor()}
              t={t}
            />
          ) : null}
        </>
      )}
    </div>
  );
}
