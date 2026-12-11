import type { AppCommandSummary, Model, Source } from "@pol/app-kit";
import type { AgentDeliverableKind, AgentRoleId } from "@pol/contract/svc/agent";
import type { DemosCommands } from "./commands.ts";

export type { AgentDeliverableKind, AgentRoleId };

export type DemosMode = "agent" | "ai" | "none";
export type DemosScope = "self" | "city";
export type AdoptTarget = "post_draft" | "post_note" | "archive_item" | "bulletin_notice";
type DemosReceiptTarget = AdoptTarget | "plugin_command";
export type DemosPlanStatus = "pending" | "in_progress" | "done" | "skipped";

export const SYSTEM_PLUGIN_APPS: ReadonlySet<string> = new Set([
  "agent",
  "demos",
  "hall",
  "identity",
  "log",
  "passport",
  "push",
  "services",
  "upgrade",
  "vault",
  "workshop",
]);

export interface DemosBot {
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly updatedAt: number;
  readonly custom?: boolean;
}

export const DEFAULT_PERSONAL_BOTS: readonly DemosBot[] = [
  {
    id: "my-writer",
    name: "Editorial Writer",
    icon: "📝",
    scope: "self",
    role: "editor",
    prompt: "Turn personal notes, transcripts, and references into structured illustrated pages.",
    plugins: ["post", "archive", "notes"],
    updatedAt: 0,
  },
  {
    id: "my-assistant",
    name: "Personal Assistant",
    icon: "📓",
    scope: "self",
    role: "general",
    prompt: "Organize personal schedules, room bookings, and private notes.",
    plugins: ["events", "spaces", "notes"],
    updatedAt: 0,
  },
] as const;

export const DEFAULT_CITY_BOTS: readonly DemosBot[] = [
  {
    id: "city-ops",
    name: "Events & Spaces Steward",
    icon: "🏛️",
    scope: "city",
    role: "clerk",
    prompt: "Check space availability, schedule community events without conflicts, and draft notices.",
    plugins: ["events", "spaces", "bulletin", "who"],
    updatedAt: 0,
  },
  {
    id: "city-editor",
    name: "City Editorial Lead",
    icon: "✒️",
    scope: "city",
    role: "editor",
    prompt: "Prepare official community articles, recaps, and illustrated pages.",
    plugins: ["post", "archive", "events"],
    updatedAt: 0,
  },
  {
    id: "city-curator",
    name: "Archive Curator",
    icon: "🗂️",
    scope: "city",
    role: "curator",
    prompt: "Curate transcripts, recordings, links, and session notes into Archive materials.",
    plugins: ["archive", "events"],
    updatedAt: 0,
  },
] as const;

interface DemosRoleSpec {
  readonly id: AgentRoleId;
  readonly title: string;
  readonly summary: string;
  readonly defaultDeliverable: AgentDeliverableKind;
}

export const DEMOS_ROLES: readonly DemosRoleSpec[] = [
  {
    id: "editor",
    title: "Editorial Lead",
    summary: "Turn manuscripts, transcripts, and notes into structured illustrated articles.",
    defaultDeliverable: "post_article",
  },
  {
    id: "curator",
    title: "Archive Curator",
    summary: "Organize transcripts, PDFs, links, and raw notes into tagged Archive items.",
    defaultDeliverable: "archive_batch",
  },
  {
    id: "clerk",
    title: "Operations Clerk",
    summary: "Draft weekly digests, event briefings, announcements, and notices.",
    defaultDeliverable: "bulletin_notice",
  },
  {
    id: "general",
    title: "General Studio",
    summary: "Run data scripts, file conversions, and custom reports in a cloud workspace.",
    defaultDeliverable: "report",
  },
] as const;

export function isAgentRole(value: unknown): value is AgentRoleId {
  return value === "editor" || value === "curator" || value === "clerk" || value === "general";
}

export function isDemosScope(value: unknown): value is DemosScope {
  return value === "self" || value === "city";
}

export function isDeliverableKind(value: unknown): value is AgentDeliverableKind {
  return (
    value === "post_article" || value === "archive_batch" || value === "bulletin_notice" || value === "report" || value === "plugin_actions"
  );
}

export function isAdoptTarget(value: unknown): value is AdoptTarget {
  return value === "post_draft" || value === "post_note" || value === "archive_item" || value === "bulletin_notice";
}

export function isDemosReceiptTarget(value: unknown): value is DemosReceiptTarget {
  return isAdoptTarget(value) || value === "plugin_command";
}

export function defaultTargetFor(kind: AgentDeliverableKind): AdoptTarget {
  if (kind === "post_article") return "post_draft";
  if (kind === "archive_batch") return "archive_item";
  if (kind === "bulletin_notice") return "bulletin_notice";
  if (kind === "plugin_actions") return "post_draft";
  return "archive_item";
}

export function isAiQuotaText(text: string | undefined): boolean {
  if (!text) return false;
  return /allowance for this period is used up|usage limit/i.test(text);
}

export function isMissingAiKeyText(text: string | undefined): boolean {
  if (!text) return false;
  return /no .+ key is configured|missing .*key|api key .*not configured/i.test(text);
}

export function stripStandingInstructionsPrefix(raw: string): string {
  if (!raw.startsWith("[Standing instructions:")) return raw;
  const end = raw.indexOf("]\n\n");
  return end >= 0 ? raw.slice(end + 3) : raw;
}

export interface DemosAttachment {
  readonly name: string;
  readonly mime: string;
  readonly text?: string;
  readonly base64?: string;
  readonly cid?: string;
}

export interface DemosPlanStep {
  readonly title: string;
  readonly status: DemosPlanStatus;
}

export interface DemosCheckpoint {
  readonly seq: number;
  readonly label: string;
  readonly createdAt: number;
  readonly bytes: number;
}

export interface DemosBlobItem {
  readonly path: string;
  readonly cid: string;
  readonly mime: string;
  readonly size: number;
  readonly alt?: string;
}

export interface DemosDeliverable {
  readonly id: string;
  readonly kind: AgentDeliverableKind;
  readonly title: string;
  readonly summary: string;
  readonly body: string;
  readonly createdAt: number;
  readonly blobs: readonly DemosBlobItem[];
}

export interface DemosQuestion {
  readonly callId: string;
  readonly prompt: string;
  readonly options: readonly string[];
}

export interface DemosPending {
  readonly callId: string;
  readonly tool: string;
  readonly input: string;
}

export interface DemosEventItem {
  readonly seq: number;
  readonly kind: string;
  readonly at: number;
  readonly data: string;
}

export interface DemosReceipt {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly job: string;
  readonly deliverableId: string;
  readonly bot?: string;
  readonly role: AgentRoleId;
  readonly scope: DemosScope;
  readonly kind: AgentDeliverableKind;
  readonly target: DemosReceiptTarget;
  readonly title: string;
  readonly targetKeys: readonly string[];
}

export interface DemosCityBotRecord {
  readonly key: string;
  readonly cid: string;
  readonly by: string;
  readonly at: number;
  readonly pending: boolean;
  readonly id: string;
  readonly name: string;
  readonly icon: string;
  readonly role: AgentRoleId;
  readonly prompt: string;
  readonly plugins: readonly string[];
  readonly removed: boolean;
}

export interface DemosTaskSummary {
  readonly job: string;
  readonly bot: string;
  readonly owner: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly state: string;
  readonly ask: string;
  readonly steps: number;
  readonly tokens: number;
  readonly deliverableCount: number;
  readonly checkpointCount: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface DemosTaskDetail {
  readonly job: string;
  readonly bot: string;
  readonly owner: string;
  readonly scope: DemosScope;
  readonly role: AgentRoleId;
  readonly state: string;
  readonly ask: string;
  readonly steps: number;
  readonly tokens: number;
  readonly text?: string;
  readonly error?: string;
  readonly pending?: DemosPending;
  readonly question?: DemosQuestion;
  readonly plan: readonly DemosPlanStep[];
  readonly checkpoints: readonly DemosCheckpoint[];
  readonly deliverables: readonly DemosDeliverable[];
  readonly events: readonly DemosEventItem[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

interface DemosArticlePreviewBlock {
  readonly id: string;
  readonly kind: "heading" | "paragraph" | "quote" | "image" | "divider";
  readonly text?: string;
  readonly level?: 2 | 3;
  readonly cite?: string;
  readonly caption?: string;
  readonly width?: "column" | "wide";
  readonly blob?: DemosBlobItem;
}

export interface DemosArticlePreview {
  readonly kind: "post_article";
  readonly title: string;
  readonly lead: string;
  readonly blocks: readonly DemosArticlePreviewBlock[];
}

interface DemosArchivePreviewItem {
  readonly id: string;
  readonly itemKind: "link" | "note";
  readonly title: string;
  readonly url?: string;
  readonly text?: string;
  readonly about?: string;
  readonly desc?: string;
  readonly tags: readonly string[];
}

interface DemosArchivePreview {
  readonly kind: "archive_batch";
  readonly items: readonly DemosArchivePreviewItem[];
}

interface DemosNoticePreview {
  readonly kind: "bulletin_notice";
  readonly title?: string;
  readonly text: string;
  readonly pinned: boolean;
}

interface DemosReportPreview {
  readonly kind: "report";
  readonly title: string;
  readonly text: string;
  readonly tags: readonly string[];
}

interface DemosPluginActionChoice {
  readonly id: string;
  readonly label: string;
  readonly badge?: string;
  readonly args?: Readonly<Record<string, unknown>>;
}

export interface DemosPluginActionItem {
  readonly id: string;
  readonly app: string;
  readonly command: string;
  readonly label: string;
  readonly args: Readonly<Record<string, unknown>>;
  readonly choices?: readonly DemosPluginActionChoice[];
}

export interface DemosPluginActionsPreview {
  readonly kind: "plugin_actions";
  readonly title: string;
  readonly summary: string;
  readonly actions: readonly DemosPluginActionItem[];
}

type DemosDeliverablePreview =
  | DemosArticlePreview
  | DemosArchivePreview
  | DemosNoticePreview
  | DemosReportPreview
  | DemosPluginActionsPreview;

function parseBodyJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    if (Array.isArray(parsed)) {
      return { actions: parsed };
    }
    return undefined;
  } catch {
    return undefined;
  }
}

function findBlobRef(raw: Record<string, unknown>, blobs: readonly DemosBlobItem[]): DemosBlobItem | undefined {
  const media =
    raw.media !== null && typeof raw.media === "object" && !Array.isArray(raw.media) ? (raw.media as Record<string, unknown>) : undefined;
  const cid = typeof raw.cid === "string" ? raw.cid.trim() : typeof media?.cid === "string" ? media.cid.trim() : "";
  const path = typeof raw.path === "string" ? raw.path.trim() : "";
  if (cid !== "") {
    const matched = blobs.find((b) => b.cid === cid);
    if (matched) return matched;
    const mime = typeof raw.mime === "string" ? raw.mime : typeof media?.mime === "string" ? media.mime : "image/png";
    const size = typeof raw.size === "number" ? raw.size : typeof media?.size === "number" ? media.size : 0;
    const alt = typeof raw.alt === "string" ? raw.alt : typeof media?.alt === "string" ? media.alt : undefined;
    return { path: path || cid, cid, mime, size, ...(alt ? { alt } : {}) };
  }
  if (path !== "") {
    return blobs.find((b) => b.path === path || b.path.endsWith(`/${path}`));
  }
  return undefined;
}

function paragraphsToBlocks(text: string): DemosArticlePreviewBlock[] {
  const out: DemosArticlePreviewBlock[] = [];
  for (const rawChunk of text.split(/\n{2,}/)) {
    const chunk = rawChunk.trim();
    if (!chunk) continue;
    const id = `p-${out.length}`;
    if (chunk.startsWith("### ")) {
      out.push({ id, kind: "heading", level: 3, text: chunk.slice(4).trim() });
    } else if (chunk.startsWith("## ")) {
      out.push({ id, kind: "heading", level: 2, text: chunk.slice(3).trim() });
    } else if (chunk.startsWith("# ")) {
      out.push({ id, kind: "heading", level: 2, text: chunk.slice(2).trim() });
    } else if (chunk.startsWith("> ")) {
      out.push({ id, kind: "quote", text: chunk.replace(/^>\s?/gm, "").trim() });
    } else {
      out.push({ id, kind: "paragraph", text: chunk });
    }
  }
  return out;
}

function parseArgsObject(raw: unknown): Readonly<Record<string, unknown>> {
  if (typeof raw === "string") {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  if (raw !== null && typeof raw === "object" && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  return {};
}

function parsePluginChoices(raw: unknown): readonly DemosPluginActionChoice[] {
  if (!Array.isArray(raw)) return [];
  const out: DemosPluginActionChoice[] = [];
  for (const item of raw) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item as Record<string, unknown>;
    const label = typeof rec.label === "string" ? rec.label.trim() : "";
    if (!label) continue;
    const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `choice-${out.length}`;
    const badge = typeof rec.badge === "string" && rec.badge.trim() ? rec.badge.trim() : undefined;
    const args = rec.args !== undefined ? parseArgsObject(rec.args) : undefined;
    out.push({
      id,
      label,
      ...(badge ? { badge } : {}),
      ...(args ? { args } : {}),
    });
  }
  return out;
}

export function blobUrlOf(cid: string): string {
  return `/.well-known/zu-blob/${encodeURIComponent(cid)}`;
}

export function previewDeliverable(d: DemosDeliverable): DemosDeliverablePreview {
  const parsed = parseBodyJson(d.body);

  if (d.kind === "plugin_actions") {
    const rawList = Array.isArray(parsed?.actions)
      ? parsed.actions
      : Array.isArray(parsed?.items)
        ? parsed.items
        : parsed && (typeof parsed.app === "string" || typeof parsed.tool === "string" || typeof parsed.name === "string")
          ? [parsed]
          : [];
    const actions: DemosPluginActionItem[] = [];
    for (const item of rawList) {
      if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as Record<string, unknown>;
      let app = typeof rec.app === "string" ? rec.app.trim() : "";
      let command = typeof rec.command === "string" ? rec.command.trim() : "";
      const compound = typeof rec.tool === "string" ? rec.tool.trim() : typeof rec.name === "string" ? rec.name.trim() : "";
      if ((!app || !command) && compound.includes(".")) {
        const dot = compound.indexOf(".");
        app = app || compound.slice(0, dot).trim();
        command = command || compound.slice(dot + 1).trim();
      }
      if (!app || !command) continue;
      const id = typeof rec.id === "string" && rec.id.trim() ? rec.id.trim() : `${d.id}-act-${actions.length}`;
      const label =
        typeof rec.label === "string" && rec.label.trim()
          ? rec.label.trim()
          : typeof rec.title === "string" && rec.title.trim()
            ? rec.title.trim()
            : `${app}.${command}`;
      const args = parseArgsObject(rec.args ?? rec.arguments ?? rec.input);
      const choices = parsePluginChoices(rec.choices);
      actions.push({
        id,
        app,
        command,
        label,
        args,
        ...(choices.length > 0 ? { choices } : {}),
      });
    }
    return {
      kind: "plugin_actions",
      title: (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 200),
      summary: (typeof parsed?.summary === "string" && parsed.summary.trim() ? parsed.summary.trim() : d.summary).slice(0, 400),
      actions,
    };
  }

  if (d.kind === "post_article") {
    const title = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 300);
    const lead = (typeof parsed?.lead === "string" && parsed.lead.trim() ? parsed.lead.trim() : d.summary).slice(0, 1000);
    const blocks: DemosArticlePreviewBlock[] = [];
    const usedCids = new Set<string>();

    if (Array.isArray(parsed?.blocks)) {
      for (const item of parsed.blocks) {
        if (item === null || typeof item !== "object" || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        const kind = rec.kind;
        if (kind === "divider") {
          blocks.push({ id: `${d.id}-b-${blocks.length}`, kind: "divider" });
          continue;
        }
        if (kind === "image") {
          const blob = findBlobRef(rec, d.blobs);
          const caption = typeof rec.caption === "string" && rec.caption.trim() ? rec.caption.trim() : blob?.alt;
          const width = rec.width === "wide" ? "wide" : "column";
          if (blob) usedCids.add(blob.cid);
          blocks.push({
            id: `${d.id}-b-${blocks.length}`,
            kind: "image",
            width,
            ...(caption ? { caption } : {}),
            ...(blob ? { blob } : {}),
          });
          continue;
        }
        if (kind === "heading" || kind === "paragraph" || kind === "quote") {
          const text = typeof rec.text === "string" ? rec.text.trim() : "";
          if (!text) continue;
          const level = rec.level === 3 ? 3 : 2;
          const cite = typeof rec.cite === "string" && rec.cite.trim() ? rec.cite.trim() : undefined;
          blocks.push({
            id: `${d.id}-b-${blocks.length}`,
            kind,
            text,
            ...(kind === "heading" ? { level } : {}),
            ...(kind === "quote" && cite ? { cite } : {}),
          });
        }
      }
    } else if (typeof parsed?.text === "string" && parsed.text.trim()) {
      blocks.push(...paragraphsToBlocks(parsed.text));
    } else if (d.body.trim() && !parsed) {
      blocks.push(...paragraphsToBlocks(d.body));
    }

    for (const blob of d.blobs) {
      if (!usedCids.has(blob.cid) && blob.mime.startsWith("image/")) {
        blocks.push({
          id: `${d.id}-b-${blocks.length}`,
          kind: "image",
          width: "column",
          blob,
          ...(blob.alt ? { caption: blob.alt } : {}),
        });
      }
    }

    if (blocks.length === 0 && d.summary.trim()) {
      blocks.push({ id: `${d.id}-b-0`, kind: "paragraph", text: d.summary.trim() });
    }

    return { kind: "post_article", title, lead, blocks };
  }

  if (d.kind === "archive_batch") {
    const items: DemosArchivePreviewItem[] = [];
    const rawItems = Array.isArray(parsed?.items) ? parsed.items : parsed ? [parsed] : [];
    for (const entry of rawItems) {
      if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
      const rec = entry as Record<string, unknown>;
      const url = typeof rec.url === "string" && /^https?:\/\//i.test(rec.url.trim()) ? rec.url.trim() : undefined;
      const itemKind: "link" | "note" = rec.kind === "link" || url !== undefined ? "link" : "note";
      const title = (typeof rec.title === "string" && rec.title.trim() ? rec.title.trim() : d.title).slice(0, 120);
      const text = typeof rec.text === "string" && rec.text.trim() ? rec.text.trim() : undefined;
      const about = typeof rec.about === "string" && rec.about.trim() ? rec.about.trim() : undefined;
      const desc = typeof rec.desc === "string" && rec.desc.trim() ? rec.desc.trim() : undefined;
      const tags = Array.isArray(rec.tags)
        ? rec.tags
            .filter((t): t is string => typeof t === "string" && t.trim() !== "")
            .map((t) => t.trim().slice(0, 40))
            .slice(0, 12)
        : [];
      items.push({
        id: `${d.id}-item-${items.length}`,
        itemKind,
        title,
        ...(url ? { url } : {}),
        ...(text ? { text } : {}),
        ...(about ? { about } : {}),
        ...(desc ? { desc } : {}),
        tags,
      });
    }
    if (items.length === 0) {
      items.push({
        id: `${d.id}-item-0`,
        itemKind: "note",
        title: d.title.slice(0, 120) || "Untitled Note",
        text: (d.body.trim() || d.summary).slice(0, 20_000),
        tags: [],
      });
    }
    return { kind: "archive_batch", items };
  }

  if (d.kind === "bulletin_notice") {
    const rawTitle = typeof parsed?.title === "string" ? parsed.title.trim() : d.title.trim();
    const text = (
      typeof parsed?.text === "string" && parsed.text.trim()
        ? parsed.text.trim()
        : !parsed && d.body.trim()
          ? d.body.trim()
          : d.summary.trim()
    ).slice(0, 4000);
    const pinned = parsed?.pinned === true;
    return {
      kind: "bulletin_notice",
      ...(rawTitle ? { title: rawTitle.slice(0, 80) } : {}),
      text: text || rawTitle || "Notice",
      pinned,
    };
  }

  const reportTitle = (typeof parsed?.title === "string" && parsed.title.trim() ? parsed.title.trim() : d.title).slice(0, 120);
  const reportText = (
    typeof parsed?.text === "string" && parsed.text.trim()
      ? parsed.text.trim()
      : typeof parsed?.markdown === "string" && parsed.markdown.trim()
        ? parsed.markdown.trim()
        : !parsed && d.body.trim()
          ? d.body.trim()
          : d.summary.trim()
  ).slice(0, 20_000);
  const reportTags = Array.isArray(parsed?.tags)
    ? parsed.tags
        .filter((t): t is string => typeof t === "string" && t.trim() !== "")
        .map((t) => t.trim().slice(0, 40))
        .slice(0, 12)
    : [];
  return {
    kind: "report",
    title: reportTitle || "Report",
    text: reportText || reportTitle || "Report",
    tags: reportTags,
  };
}

export function extractStoppedReason(events: readonly DemosEventItem[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.kind !== "stopped") continue;
    try {
      const parsed = JSON.parse(ev.data) as { reason?: unknown };
      if (typeof parsed.reason === "string" && parsed.reason.trim() !== "") {
        return parsed.reason.trim();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function extractErrorEventText(events: readonly DemosEventItem[]): string | undefined {
  for (let i = events.length - 1; i >= 0; i--) {
    const ev = events[i];
    if (ev?.kind !== "error") continue;
    try {
      const parsed = JSON.parse(ev.data) as { error?: unknown; message?: unknown };
      if (typeof parsed.error === "string" && parsed.error.trim() !== "") {
        return parsed.error.trim();
      }
      if (typeof parsed.message === "string" && parsed.message.trim() !== "") {
        return parsed.message.trim();
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export interface DemosSnapshot {
  readonly ready: boolean;
  readonly mode: DemosMode;
  readonly personalAi: boolean;
  readonly busy: boolean;
  readonly me: string;
  readonly city: string | null;
  readonly cityClosed: boolean;
  readonly canManageCity: boolean;
  readonly scope: DemosScope;
  readonly activeRole: AgentRoleId;
  readonly activeBot: DemosBot;
  readonly bots: readonly DemosBot[];
  readonly plugins: readonly AppCommandSummary[];
  readonly tasks: readonly DemosTaskSummary[];
  readonly receipts: readonly DemosReceipt[];
  readonly active?: DemosTaskDetail;
  readonly error?: string;
}

export interface DemosModel extends Model {
  readonly sources: {
    readonly state: Source<DemosSnapshot>;
  };
  readonly commands: DemosCommands;
}

declare module "cordis" {
  interface Context {
    "model.demos": DemosModel;
  }
}
