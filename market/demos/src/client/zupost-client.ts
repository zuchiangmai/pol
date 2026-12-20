import { useEffect, useMemo, useState } from "react";
import { type DemosAttachment, type DemosDraftRef, isPlainRecord } from "../model.ts";

const BRIDGE_CHANNEL = "zupost-city-bridge";

interface ZuPostDomAudit {
  readonly url: string;
  readonly titleText: string;
  readonly bodyChars: number;
  readonly imageCount: number;
  readonly hasRichBlocks: boolean;
  readonly warningText?: string;
}

interface ZuPostInspectionView {
  readonly channel: string;
  readonly accountId: string;
  readonly activeHandle?: string;
  readonly status: "draft-ready" | "stopped";
  readonly reason?: string;
  readonly capturedAt: number;
  readonly screenshotDataUrl?: string;
  readonly domAudit: ZuPostDomAudit;
}

interface ZuPostPublishedView {
  readonly channel: string;
  readonly accountId: string;
  readonly activeHandle?: string;
  readonly publishedUrl: string;
}

interface ZuPostDraftStatus {
  readonly runId?: string;
  readonly readyCount: number;
  readonly inspections: readonly ZuPostInspectionView[];
  readonly published: readonly ZuPostPublishedView[];
}

export interface ZuPostVerifyInput {
  readonly text: string;
  readonly draftRef: DemosDraftRef;
  readonly attachments: readonly DemosAttachment[];
}

const EMPTY_DRAFT_STATUS: ZuPostDraftStatus = {
  readyCount: 0,
  inspections: [],
  published: [],
};

const CHANNEL_LABELS: Readonly<Record<string, string>> = {
  x: "X",
  "x-post": "X",
  "x-article": "X Article",
  substack: "Substack",
  medium: "Medium",
  linkedin: "LinkedIn",
  "linkedin-article": "LinkedIn Article",
  threads: "Threads",
  bsky: "Bluesky",
  bluesky: "Bluesky",
  instagram: "Instagram",
  reddit: "Reddit",
  farcaster: "Farcaster",
};

function channelDisplayLabel(channel: string): string {
  return CHANNEL_LABELS[channel] ?? channel;
}

export function channelRows<T extends { readonly channel: string }>(items: readonly T[]) {
  const counts = new Map<string, number>();
  const rows = items.map((item) => {
    const name = channelDisplayLabel(item.channel);
    const position = (counts.get(name) ?? 0) + 1;
    counts.set(name, position);
    return { item, name, position };
  });
  return rows.map(({ item, name, position }) =>
    counts.get(name) === 1 ? { item, label: name, suffix: "" } : { item, label: `${name} #${position}`, suffix: `-${position}` },
  );
}

function hasZuPostExtension(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.documentElement?.dataset?.zupostExtension);
}

export function useZuPostExtension(): boolean {
  const [present, setPresent] = useState<boolean>(() => hasZuPostExtension());

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return undefined;
    const sync = (): void => setPresent(hasZuPostExtension());
    sync();
    window.addEventListener("zupost:ready", sync);
    const root = document.documentElement;
    const observer = typeof MutationObserver !== "undefined" && root ? new MutationObserver(() => sync()) : undefined;
    observer?.observe(root, { attributes: true, attributeFilter: ["data-zupost-extension"] });
    return () => {
      window.removeEventListener("zupost:ready", sync);
      observer?.disconnect();
    };
  }, []);

  return present;
}

export function openZuPostSidePanel(options?: { readonly draftId?: string; readonly eventId?: string }): void {
  if (typeof window === "undefined" || typeof window.postMessage !== "function") return;
  window.postMessage(
    {
      channel: BRIDGE_CHANNEL,
      direction: "from-city",
      type: "ZUPOST_OPEN_SIDEPANEL",
      ...(options?.draftId ? { draftId: options.draftId } : {}),
      ...(options?.eventId ? { eventId: options.eventId } : {}),
    },
    window.location.origin,
  );
}

function parseDomAudit(raw: unknown, fallbackUrl: string): ZuPostDomAudit | undefined {
  if (!isPlainRecord(raw)) return undefined;
  const url = typeof raw.url === "string" && raw.url ? raw.url : fallbackUrl;
  const titleText = typeof raw.titleText === "string" ? raw.titleText : "";
  const bodyChars = typeof raw.bodyChars === "number" && Number.isFinite(raw.bodyChars) ? Math.max(0, Math.round(raw.bodyChars)) : 0;
  const imageCount = typeof raw.imageCount === "number" && Number.isFinite(raw.imageCount) ? Math.max(0, Math.round(raw.imageCount)) : 0;
  const hasRichBlocks = raw.hasRichBlocks === true;
  const warningText = typeof raw.warningText === "string" && raw.warningText.trim() ? raw.warningText.trim() : undefined;
  return {
    url,
    titleText,
    bodyChars,
    imageCount,
    hasRichBlocks,
    ...(warningText !== undefined ? { warningText } : {}),
  };
}

function targetChannelsOf(job: Readonly<Record<string, unknown>>): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  if (!Array.isArray(job.targets)) return map;
  for (const target of job.targets) {
    if (!isPlainRecord(target)) continue;
    if (typeof target.id === "string" && target.id && typeof target.channel === "string" && target.channel) {
      map.set(target.id, target.channel);
    }
  }
  return map;
}

function editionStates(
  job: Readonly<Record<string, unknown>>,
  states: Readonly<Record<string, unknown>>,
  draftId: string,
  requested?: string,
) {
  const targets = new Map<string, string>();
  const languages = new Map<string, string>();
  const editions = new Set<string>();
  if (Array.isArray(job.targets)) {
    for (const target of job.targets) {
      if (!isPlainRecord(target) || typeof target.id !== "string" || !isPlainRecord(target.edition)) continue;
      const source = target.edition.draftId;
      const language = target.edition.lang;
      if (source === draftId && typeof language === "string" && language.trim()) {
        const tag = language.trim().toLowerCase();
        languages.set(target.id, tag);
        editions.add(tag);
      }
      targets.set(target.id, typeof source === "string" && !targets.has(target.id) ? source : "");
    }
  }
  const selected = requested?.trim().toLowerCase();
  if (!selected && editions.size > 1) return {};
  return Object.fromEntries(
    Object.entries(states).filter(([id, entry]) => {
      if (!isPlainRecord(entry)) return false;
      const assigned = targets.get(id);
      if (editions.size && selected && languages.get(id) !== selected) return false;
      const observed = isPlainRecord(entry.inspection) ? entry.inspection.draftId : undefined;
      if (assigned !== undefined && observed !== undefined && assigned !== observed) return false;
      return (assigned ?? observed ?? (targets.size ? undefined : job.draftId)) === draftId;
    }),
  );
}

export function selectZuPostDraftStatus(rawRuns: unknown, draftId: string | undefined, lang?: string): ZuPostDraftStatus {
  if (!draftId || !Array.isArray(rawRuns)) return EMPTY_DRAFT_STATUS;

  let latestRun: Readonly<Record<string, unknown>> | undefined;
  let latestStates: Readonly<Record<string, unknown>> | undefined;
  let latestAt = -1;
  for (const item of rawRuns) {
    if (!isPlainRecord(item) || !isPlainRecord(item.job)) continue;
    const states = isPlainRecord(item.states) ? item.states : isPlainRecord(item.channels) ? item.channels : undefined;
    if (!states) continue;
    const relevant = editionStates(item.job, states, draftId, lang);
    if (!Object.keys(relevant).length) continue;
    const stamp =
      typeof item.startedAt === "number" && Number.isFinite(item.startedAt)
        ? item.startedAt
        : typeof item.updatedAt === "number" && Number.isFinite(item.updatedAt)
          ? item.updatedAt
          : 0;
    if (!latestRun || stamp >= latestAt) {
      latestRun = item;
      latestStates = relevant;
      latestAt = stamp;
    }
  }

  if (!latestRun || !latestStates || !isPlainRecord(latestRun.job)) return EMPTY_DRAFT_STATUS;

  const targetChannelById = targetChannelsOf(latestRun.job);
  let readyCount = 0;
  const inspections: ZuPostInspectionView[] = [];
  const published: ZuPostPublishedView[] = [];

  for (const [targetId, entry] of Object.entries(latestStates)) {
    if (!isPlainRecord(entry)) continue;
    const inspectionRecord = isPlainRecord(entry.inspection) ? entry.inspection : undefined;
    const channel =
      targetChannelById.get(targetId) ??
      (typeof inspectionRecord?.channel === "string" && inspectionRecord.channel.trim() ? inspectionRecord.channel.trim() : undefined) ??
      (typeof entry.channel === "string" && entry.channel.trim()
        ? entry.channel.trim()
        : Object.hasOwn(CHANNEL_LABELS, targetId)
          ? targetId
          : "ZuPost");
    const activeHandle = typeof entry.activeHandle === "string" ? entry.activeHandle.trim() : "";
    const accountId = activeHandle || (typeof entry.accountId === "string" && entry.accountId.trim() ? entry.accountId.trim() : targetId);
    const status = typeof entry.state === "string" ? entry.state : entry.status;

    if (status === "draft-ready") {
      readyCount += 1;
    }

    if (status === "published" && typeof entry.publishedUrl === "string" && entry.publishedUrl.trim()) {
      published.push({
        channel,
        accountId,
        ...(activeHandle ? { activeHandle } : {}),
        publishedUrl: entry.publishedUrl.trim(),
      });
    }

    if ((status === "draft-ready" || status === "stopped") && inspectionRecord) {
      const draftUrl =
        typeof inspectionRecord.draftUrl === "string"
          ? inspectionRecord.draftUrl
          : typeof entry.draftUrl === "string"
            ? entry.draftUrl
            : "";
      const domAudit = parseDomAudit(inspectionRecord.domAudit, draftUrl);
      if (!domAudit) continue;
      const capturedAt =
        typeof inspectionRecord.capturedAt === "number" && Number.isFinite(inspectionRecord.capturedAt) ? inspectionRecord.capturedAt : 0;
      const screenshotDataUrl =
        typeof inspectionRecord.screenshotDataUrl === "string" && inspectionRecord.screenshotDataUrl.startsWith("data:image/")
          ? inspectionRecord.screenshotDataUrl
          : undefined;
      const reason =
        typeof entry.detail === "string" && entry.detail.trim()
          ? entry.detail.trim()
          : typeof entry.reason === "string" && entry.reason.trim()
            ? entry.reason.trim()
            : undefined;
      inspections.push({
        channel,
        accountId,
        ...(activeHandle ? { activeHandle } : {}),
        status,
        capturedAt,
        domAudit,
        ...(reason !== undefined ? { reason } : {}),
        ...(screenshotDataUrl !== undefined ? { screenshotDataUrl } : {}),
      });
    }
  }

  const jobId = typeof latestRun.job.jobId === "string" && latestRun.job.jobId.trim() ? latestRun.job.jobId.trim() : undefined;
  const runId = jobId ?? (typeof latestRun.runId === "string" && latestRun.runId.trim() ? latestRun.runId.trim() : undefined);
  return {
    ...(runId !== undefined ? { runId } : {}),
    readyCount,
    inspections,
    published,
  };
}

export function useZuPostDraftStatus(draftId: string | undefined, lang?: string): ZuPostDraftStatus {
  const [rawRuns, setRawRuns] = useState<unknown>([]);

  useEffect(() => {
    if (typeof window === "undefined") return undefined;
    const onMessage = (event: MessageEvent<unknown>): void => {
      if (event.origin !== window.location.origin) return;
      if (!isPlainRecord(event.data)) return;
      if (event.data.channel !== BRIDGE_CHANNEL || event.data.direction !== "from-extension") return;
      if (event.data.type !== "ZUPOST_DELIVERY_STATUS" || !isPlainRecord(event.data.payload)) return;
      setRawRuns(event.data.payload.runs);
    };
    window.addEventListener("message", onMessage);
    return () => {
      window.removeEventListener("message", onMessage);
    };
  }, []);

  return useMemo(() => selectZuPostDraftStatus(rawRuns, draftId, lang), [rawRuns, draftId, lang]);
}

function parseDataUrlImageAttachment(nameStem: string, dataUrl: string): DemosAttachment | undefined {
  const match = /^data:(image\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl.trim());
  if (!match?.[1] || !match[2]) return undefined;
  const mime = match[1].toLowerCase();
  const base64 = match[2].replace(/\s+/g, "");
  if (!base64) return undefined;
  const ext = mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg";
  const safeStem = nameStem.replace(/[^a-zA-Z0-9._-]+/g, "-").replace(/^-+|-+$/g, "") || "draft";
  return {
    name: `${safeStem}.${ext}`,
    mime,
    base64,
  };
}

export function buildZuPostVerifyInput(input: {
  readonly job: string;
  readonly deliverableId: string;
  readonly title: string;
  readonly inspections: readonly ZuPostInspectionView[];
}): ZuPostVerifyInput {
  const attachments: DemosAttachment[] = [];
  const lines: string[] = [];

  for (const { item, label, suffix } of channelRows(input.inspections)) {
    if (item.screenshotDataUrl) {
      const attachment = parseDataUrlImageAttachment(`${item.channel}-composer${suffix}`, item.screenshotDataUrl);
      if (attachment) attachments.push(attachment);
    }
    const parts = [
      `${label} (${item.status})`,
      `title=${JSON.stringify(item.domAudit.titleText)}`,
      `bodyChars=${item.domAudit.bodyChars}`,
      `images=${item.domAudit.imageCount}`,
      `richBlocks=${item.domAudit.hasRichBlocks}`,
    ];
    if (item.domAudit.warningText) parts.push(`warning=${JSON.stringify(item.domAudit.warningText)}`);
    if (item.reason) parts.push(`note=${JSON.stringify(item.reason)}`);
    lines.push(`- ${parts.join(", ")}`);
  }

  const header = `Inspect the filled ZuPost composer state for draft ${JSON.stringify(input.title)}:`;
  const footer =
    attachments.length > 0
      ? "Review the attached composer screenshot(s) and DOM metrics against the draft. Flag any missing images, truncation, formatting issues, or platform warnings, and update the draft if anything needs fixing."
      : "Review the composer DOM metrics against the draft. Flag any missing images, truncation, formatting issues, or platform warnings, and update the draft if anything needs fixing.";

  return {
    text: [header, ...lines, footer].join("\n"),
    draftRef: { job: input.job, deliverableId: input.deliverableId },
    attachments,
  };
}
