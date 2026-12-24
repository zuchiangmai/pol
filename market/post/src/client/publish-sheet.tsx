import { Sheet } from "@pol/ui-kit/sheet";
import { CalendarClock, ExternalLink, Globe, Send } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { DraftTarget, MaterialItem, PlatformStatus, PostDraft, SocialAccount, SocialPlatform } from "../model.ts";
import { sameTarget, targetKey } from "../model.ts";
import { languageName } from "./edition-sheet.tsx";
import type { PostTranslate } from "./loupe.tsx";
import type { ZuPostExtensionChannel } from "./zupost-bridge.ts";
import "./publish-sheet.css";

type PublishMode = "browser" | "schedule" | "api";

export interface PublishEditionOption {
  readonly id: string;
  readonly lang: string;
  readonly title: string;
  readonly draft?: PostDraft | undefined;
  readonly source?: MaterialItem | undefined;
}

export interface PublishSelection {
  readonly id: string;
  readonly source: "api" | "browser";
  readonly target?: DraftTarget | undefined;
  readonly browserChannelId?: string | undefined;
  readonly lang: string;
  readonly editionId: string;
  readonly format?: "article" | "short" | undefined;
  readonly customNote?: string | undefined;
}

const MULTI_FORMAT_CHANNELS = new Set(["x", "x-article", "linkedin", "linkedin-article"]);

const ZUPOST_STORE_URL = "https://chromewebstore.google.com/detail/zupost/mjbnpdpglidodmhpfkealfefkohbkobc";
const LONG_FORM_BROWSER_CHANNELS = new Set(["x-article", "x", "substack", "medium", "linkedin-article"]);

const PLATFORM_NAMES: Readonly<Record<SocialPlatform, string>> = {
  x: "X",
  ins: "Instagram",
  fb: "Facebook",
  threads: "Threads",
  bsky: "Bluesky",
  farcaster: "Farcaster",
};

const BROWSER_CHANNEL_LABELS: Readonly<Record<string, string>> = {
  x: "X",
  "x-article": "X Article",
  substack: "Substack",
  "substack-note": "Substack Notes",
  medium: "Medium",
  linkedin: "LinkedIn",
  "linkedin-article": "LinkedIn Article",
  bsky: "Bluesky",
  bluesky: "Bluesky",
  threads: "Threads",
  ins: "Instagram",
  instagram: "Instagram",
  fb: "Facebook",
  facebook: "Facebook",
  reddit: "Reddit",
  farcaster: "Farcaster",
};

function toLocalDatetimeValue(ms: number): string {
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())}T${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

function nextSlotTimestamp(now: number, hhmm: string): number {
  const [hStr = "12", mStr = "00"] = hhmm.split(":");
  const h = Number.parseInt(hStr, 10);
  const m = Number.parseInt(mStr, 10);
  const dt = new Date(now);
  dt.setHours(Number.isFinite(h) ? h : 12, Number.isFinite(m) ? m : 0, 0, 0);
  if (dt.getTime() <= now) dt.setDate(dt.getDate() + 1);
  return dt.getTime();
}

interface TargetOption {
  readonly id: string;
  readonly source: "api" | "browser";
  readonly channelKey: string;
  readonly platformLabel: string;
  readonly handle: string;
  readonly target?: DraftTarget;
  readonly browserChannelId?: string;
}

interface PublishSheetProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly draft: PostDraft;
  readonly editions: readonly PublishEditionOption[];
  readonly isRecap: boolean;
  readonly isArticle: boolean;
  readonly audioDraft: boolean;
  readonly installed: boolean;
  readonly platforms: readonly PlatformStatus[];
  readonly accounts: readonly SocialAccount[];
  readonly browserChannels: readonly ZuPostExtensionChannel[];
  readonly slotTimes: readonly string[];
  readonly now: number;
  readonly busy: boolean;
  readonly hasEditionSheet: boolean;
  readonly canSaveXDrafts?: boolean;
  readonly supportsApiPlatform: (platform: SocialPlatform) => boolean;
  readonly t: PostTranslate;
  readonly onManageAccounts: () => void;
  readonly onOpenEditions?: () => void;
  readonly onPrepareBrowser: (selections: readonly PublishSelection[]) => Promise<void> | void;
  readonly onScheduleCloud: (runAt: number, selections: readonly PublishSelection[]) => Promise<void>;
  readonly onPublishApi: (selections: readonly PublishSelection[], opts?: { readonly draftOnly?: boolean }) => Promise<void>;
}

export function PublishSheet(props: PublishSheetProps): ReactNode {
  const {
    open,
    onOpenChange,
    draft,
    editions,
    isRecap,
    isArticle,
    audioDraft,
    installed,
    platforms,
    accounts,
    browserChannels,
    slotTimes,
    now,
    busy,
    hasEditionSheet,
    canSaveXDrafts = true,
    supportsApiPlatform,
    t,
    onManageAccounts,
    onOpenEditions,
    onPrepareBrowser,
    onScheduleCloud,
    onPublishApi,
  } = props;

  const usableApiAccounts = useMemo(
    () => accounts.filter((a) => !a.broken && supportsApiPlatform(a.platform)),
    [accounts, supportsApiPlatform],
  );
  const xApiAccounts = useMemo(() => usableApiAccounts.filter((a) => a.platform === "x"), [usableApiAccounts]);
  const eligibleDirectAccounts = isArticle ? xApiAccounts : usableApiAccounts;
  const canSchedule = !audioDraft && eligibleDirectAccounts.length > 0;
  const canApiNow = !audioDraft;

  const [mode, setMode] = useState<PublishMode>("browser");
  const [draftOnly, setDraftOnly] = useState(false);
  const [schedInput, setSchedInput] = useState(() => toLocalDatetimeValue(now + 3_600_000));
  const [selectedIds, setSelectedIds] = useState<ReadonlySet<string>>(() => new Set());
  const [langByOption, setLangByOption] = useState<Readonly<Record<string, string>>>({});
  const [formatByOption, setFormatByOption] = useState<Readonly<Record<string, "article" | "short">>>({});
  const [noteByOption, setNoteByOption] = useState<Readonly<Record<string, string>>>({});
  const [editingNoteId, setEditingNoteId] = useState("");

  const apiOptions = useMemo(
    (): readonly TargetOption[] =>
      usableApiAccounts.map((acc) => {
        const target: DraftTarget = {
          platform: acc.platform,
          owner: acc.owner,
          account: acc.id,
          ...(acc.holder ? { holder: acc.holder } : {}),
        };
        const label = isRecap && acc.platform === "x" ? "X Article" : PLATFORM_NAMES[acc.platform];
        return {
          id: `api:${targetKey(target)}`,
          source: "api",
          channelKey: acc.platform,
          platformLabel: label,
          handle: `@${acc.handle.replace(/^@/, "")}`,
          target,
        };
      }),
    [isRecap, usableApiAccounts],
  );

  const directApiOptions = useMemo(
    (): readonly TargetOption[] =>
      eligibleDirectAccounts.map((acc) => {
        const target: DraftTarget = {
          platform: acc.platform,
          owner: acc.owner,
          account: acc.id,
          ...(acc.holder ? { holder: acc.holder } : {}),
        };
        const label = isArticle && acc.platform === "x" ? "X Article" : PLATFORM_NAMES[acc.platform];
        return {
          id: `api:${targetKey(target)}`,
          source: "api",
          channelKey: acc.platform,
          platformLabel: label,
          handle: `@${acc.handle.replace(/^@/, "")}`,
          target,
        };
      }),
    [eligibleDirectAccounts, isArticle],
  );

  const browserOptions = useMemo((): readonly TargetOption[] => {
    const out: TargetOption[] = [];
    for (const ch of browserChannels) {
      if (ch.source === "city") continue;
      const key = ch.channel.trim().toLowerCase();
      if (isRecap && !LONG_FORM_BROWSER_CHANNELS.has(key)) continue;
      const label = isRecap && key === "x" ? "X Article" : ch.label?.trim() || BROWSER_CHANNEL_LABELS[key] || ch.channel;
      out.push({
        id: `browser:${ch.id}`,
        source: "browser",
        channelKey: key,
        platformLabel: label,
        handle: `@${ch.handle.replace(/^@/, "")}`,
        browserChannelId: ch.id,
      });
    }
    return out;
  }, [browserChannels, isRecap]);

  const visibleOptions = useMemo(
    () => (mode === "browser" ? [...apiOptions, ...browserOptions] : directApiOptions),
    [apiOptions, browserOptions, directApiOptions, mode],
  );

  const activeEditionId = editions.find((e) => e.draft?.id === draft.id)?.id ?? editions[0]?.id ?? draft.id;

  useEffect(() => {
    if (!open) return;
    const defaultMode: PublishMode =
      canApiNow && !installed && directApiOptions.length > 0
        ? "api"
        : installed || browserOptions.length > 0
          ? "browser"
          : canApiNow
            ? "api"
            : "browser";
    setMode(defaultMode);
    setDraftOnly(false);
    setSchedInput(toLocalDatetimeValue(now + 3_600_000));
    setEditingNoteId("");
    setNoteByOption({});
    setFormatByOption({});
    setLangByOption({});
    const preselected = new Set<string>();
    const matchedApi = apiOptions.filter(
      (opt) => opt.target !== undefined && draft.targets.some((tg) => opt.target !== undefined && sameTarget(platforms, tg, opt.target)),
    );
    for (const opt of matchedApi.length > 0 ? matchedApi : apiOptions) preselected.add(opt.id);
    if (isArticle && !matchedApi.some((opt) => opt.channelKey === "x")) {
      for (const opt of directApiOptions) preselected.add(opt.id);
    }
    for (const opt of browserOptions) preselected.add(opt.id);
    setSelectedIds(preselected);
  }, [apiOptions, browserOptions, canApiNow, directApiOptions, draft.targets, installed, isArticle, now, open, platforms]);

  const selectedVisible = visibleOptions.filter((opt) => selectedIds.has(opt.id));
  const selectedCount = selectedVisible.length;
  const parsedRunAt = Date.parse(schedInput);

  const buildSelections = (): PublishSelection[] =>
    selectedVisible.map((opt) => {
      const chosenEditionId = langByOption[opt.id] ?? activeEditionId;
      const chosenEdition = editions.find((e) => e.id === chosenEditionId) ?? editions[0];
      const chosenFormat =
        isRecap || (isArticle && mode !== "browser")
          ? "article"
          : MULTI_FORMAT_CHANNELS.has(opt.channelKey)
            ? (formatByOption[opt.id] ?? (isArticle ? "article" : "short"))
            : undefined;
      const customNote = mode === "api" && isArticle && draftOnly ? undefined : noteByOption[opt.id]?.trim();
      return {
        id: opt.id,
        source: opt.source,
        ...(opt.target ? { target: opt.target } : {}),
        ...(opt.browserChannelId ? { browserChannelId: opt.browserChannelId } : {}),
        editionId: chosenEdition?.id ?? draft.id,
        lang: chosenEdition?.lang ?? draft.lang ?? "und",
        ...(chosenFormat ? { format: chosenFormat } : {}),
        ...(customNote ? { customNote } : {}),
      };
    });

  const toggleOption = (id: string): void => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const savingToXDrafts = mode === "api" && isArticle && draftOnly;

  const submitLabel =
    mode === "browser"
      ? t("Prepare Drafts ({n})", { n: selectedCount })
      : mode === "schedule"
        ? t("Schedule ({n})", { n: selectedCount })
        : savingToXDrafts
          ? selectedCount === 1
            ? t("Save to X Drafts")
            : t("Save {n} to X Drafts", { n: selectedCount })
          : isArticle
            ? selectedCount === 1
              ? t("Publish article")
              : t("Publish {n} articles", { n: selectedCount })
            : selectedCount === 1
              ? t("Publish to 1 Account")
              : t("Publish to {n} Accounts", { n: selectedCount });

  const submitDisabled =
    busy ||
    audioDraft ||
    selectedCount === 0 ||
    (mode === "browser" && !installed) ||
    (mode === "schedule" && (!canSchedule || !Number.isFinite(parsedRunAt))) ||
    (mode === "api" && (!canApiNow || eligibleDirectAccounts.length === 0));

  const handleSubmit = (): void => {
    if (submitDisabled) return;
    const selections = buildSelections();
    if (mode === "browser") {
      void onPrepareBrowser(selections);
      return;
    }
    if (mode === "schedule") {
      void onScheduleCloud(parsedRunAt, selections);
      return;
    }
    void onPublishApi(selections, { draftOnly: savingToXDrafts });
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t("Publish")} closeLabel={t("Close")}>
      <div className="ps-pub-sheet">
        <fieldset className="ps-pub-modes" aria-label={t("Publishing mode")}>
          <button type="button" className="ps-pub-mode" aria-pressed={mode === "browser"} onClick={() => setMode("browser")}>
            <Globe size={16} aria-hidden="true" />
            <strong>{t("Browser (ZuPost)")}</strong>
            {!installed ? <span className="ps-pub-mode-tag">{t("Not installed")}</span> : null}
          </button>

          <button
            type="button"
            className="ps-pub-mode"
            aria-pressed={mode === "schedule"}
            disabled={!canSchedule}
            onClick={() => setMode("schedule")}
          >
            <CalendarClock size={16} aria-hidden="true" />
            <strong>{t("Cloud Schedule")}</strong>
            {audioDraft ? (
              <span className="ps-pub-mode-tag">{t("Short posts only")}</span>
            ) : canSchedule ? (
              <span className="ps-pub-mode-tag is-api">{t("Auto-post")}</span>
            ) : null}
          </button>

          <button type="button" className="ps-pub-mode" aria-pressed={mode === "api"} disabled={!canApiNow} onClick={() => setMode("api")}>
            <Send size={16} aria-hidden="true" />
            <strong>{t("API Now")}</strong>
            {audioDraft ? (
              <span className="ps-pub-mode-tag">{t("Short posts only")}</span>
            ) : canApiNow ? (
              <span className="ps-pub-mode-tag is-api">{t("Direct API")}</span>
            ) : null}
          </button>
        </fieldset>

        {mode === "browser" && !installed ? (
          <div className="ps-pub-banner">
            <span>{t("Install ZuPost to connect browser accounts.")}</span>
            <a className="ps-pub-link" href={ZUPOST_STORE_URL} target="_blank" rel="noopener noreferrer">
              <span>{t("Install ZuPost")}</span>
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          </div>
        ) : null}

        {mode === "schedule" ? (
          <div className="ps-pub-schedule">
            <input
              type="datetime-local"
              className="ps-pub-input"
              value={schedInput}
              onChange={(e) => setSchedInput(e.target.value)}
              aria-label={t("Schedule")}
            />
            {slotTimes.length > 0 ? (
              <div className="ps-pub-slots">
                {slotTimes.map((tm) => (
                  <button
                    key={tm}
                    type="button"
                    className="ps-pub-slot-btn"
                    onClick={() => setSchedInput(toLocalDatetimeValue(nextSlotTimestamp(now, tm)))}
                  >
                    {tm}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}

        {mode === "api" && isArticle && visibleOptions.length > 0 && canSaveXDrafts ? (
          <label className="ps-pub-toggle">
            <input type="checkbox" checked={draftOnly} onChange={(e) => setDraftOnly(e.target.checked)} />
            <span>{t("Save to X Drafts")}</span>
          </label>
        ) : null}

        {mode === "api" && selectedVisible.length > 0 && !savingToXDrafts ? (
          <div className="ps-pub-banner is-warn">
            <span>{t("Publish to {accounts}?", { accounts: selectedVisible.map((opt) => opt.handle).join(", ") })}</span>
          </div>
        ) : null}

        <div className="ps-pub-section">
          <div className="ps-pub-section-head">
            <strong>{t("Target accounts")}</strong>
            {visibleOptions.length > 0 ? (
              <button type="button" className="ps-pub-link" onClick={onManageAccounts}>
                {t("Manage Accounts")}
              </button>
            ) : null}
          </div>
          {visibleOptions.length === 0 ? (
            <div className="ps-pub-empty">
              <span>
                {audioDraft && mode !== "browser"
                  ? t("Short posts only.")
                  : isArticle && mode !== "browser"
                    ? t("Connect an X account to publish articles via API.")
                    : mode !== "browser"
                      ? t(
                          "Connect an API account (X, Bluesky, Threads, Instagram, Facebook, or Farcaster) to publish directly without ZuPost.",
                        )
                      : t("No compatible accounts connected.")}
              </span>
              <button type="button" className="ps-pub-link" onClick={onManageAccounts}>
                {t("Manage Accounts")}
              </button>
            </div>
          ) : (
            <div className="ps-pub-list">
              {visibleOptions.map((opt) => {
                const checked = selectedIds.has(opt.id);
                const chosenEditionId = langByOption[opt.id] ?? activeEditionId;
                const chosenFormat = formatByOption[opt.id] ?? (isArticle ? "article" : "short");
                const noteOpen = editingNoteId === opt.id;
                const noteVal = noteByOption[opt.id] ?? "";
                const showFormatToggle = !isRecap && !(isArticle && mode !== "browser") && MULTI_FORMAT_CHANNELS.has(opt.channelKey);
                return (
                  <div key={opt.id} className="ps-pub-item" data-option-id={opt.id}>
                    <label className="ps-pub-item-row">
                      <input type="checkbox" checked={checked} onChange={() => toggleOption(opt.id)} />
                      <span className="ps-pub-item-main">
                        <strong>{opt.platformLabel}</strong>
                        <span className="ps-pub-item-handle">{opt.handle}</span>
                      </span>
                      <span className={`ps-pub-source is-${opt.source}`}>{opt.source === "browser" ? t("Browser") : t("API")}</span>
                    </label>
                    {checked ? (
                      <div className="ps-pub-item-controls">
                        {editions.length > 1 ? (
                          <select
                            className="ps-pub-select"
                            aria-label={`${t("Language")} ${opt.handle}`}
                            value={chosenEditionId}
                            onChange={(e) => setLangByOption((prev) => ({ ...prev, [opt.id]: e.target.value }))}
                          >
                            {editions.map((ed) => (
                              <option key={ed.id} value={ed.id}>
                                {languageName(ed.lang, t("Original"))}
                              </option>
                            ))}
                          </select>
                        ) : null}
                        {showFormatToggle ? (
                          <button
                            type="button"
                            className="ps-pub-mini-btn"
                            aria-label={`${t("Format")} ${opt.handle}`}
                            aria-pressed={chosenFormat === "article"}
                            onClick={() =>
                              setFormatByOption((prev) => ({ ...prev, [opt.id]: chosenFormat === "article" ? "short" : "article" }))
                            }
                          >
                            {chosenFormat === "article" ? t("Article") : t("Post")}
                          </button>
                        ) : null}
                        {!savingToXDrafts ? (
                          <button
                            type="button"
                            className="ps-pub-mini-btn"
                            aria-pressed={noteOpen || Boolean(noteVal.trim())}
                            onClick={() => setEditingNoteId(noteOpen ? "" : opt.id)}
                          >
                            {t("Edit note")}
                          </button>
                        ) : null}
                        {noteOpen && !savingToXDrafts ? (
                          <input
                            type="text"
                            className="ps-pub-note-input"
                            aria-label={`${t("Custom note")} ${opt.handle}`}
                            placeholder={t("Custom note")}
                            value={noteVal}
                            onChange={(e) => setNoteByOption((prev) => ({ ...prev, [opt.id]: e.target.value }))}
                          />
                        ) : null}
                      </div>
                    ) : null}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="ps-pub-foot">
          {hasEditionSheet && mode === "browser" && onOpenEditions ? (
            <button type="button" className="ps-ghost-btn" onClick={onOpenEditions}>
              {t("Draft Language")}
            </button>
          ) : null}
          <button type="button" className="ps-ghost-btn" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </button>
          <button type="button" className="ps-primary-cta" disabled={submitDisabled} onClick={handleSubmit}>
            {busy ? t("Sending…") : submitLabel}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
