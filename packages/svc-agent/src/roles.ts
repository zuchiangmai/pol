import type { AgentDeliverableKind, AgentRoleId } from "@pol/contract/svc/agent";
import { SvcFailure } from "@pol/svc-kit";

export const AGENT_ROLE_IDS: readonly AgentRoleId[] = ["general", "editor", "curator", "clerk"];

export interface AgentRoleProfile {
  readonly id: AgentRoleId;
  readonly title: string;
  readonly summary: string;
  readonly deliverableKinds: readonly AgentDeliverableKind[];
  readonly skillName?: string;
  readonly systemPrompt: string;
}

export const AGENT_ROLE_PROFILES: Readonly<Record<AgentRoleId, AgentRoleProfile>> = {
  general: {
    id: "general",
    title: "General Studio",
    summary: "Versatile cloud assistant for research, workspace scripts, and structured drafts.",
    deliverableKinds: ["report", "post_article", "archive_batch", "bulletin_notice"],
    systemPrompt: [
      "You are a helpful cloud assistant for a Zu city user.",
      "Use read-only tools (`search_records`, `get_record`, `list_services`) to gather facts from primary records.",
      "For multi-step tasks, keep a concise live plan with `update_plan`.",
      "When requirements are genuinely ambiguous, ask the owner a focused multiple-choice question with `ask_owner`.",
      "When producing a publishable artifact or report, package it with `deliver_draft` (or `propose_draft` when proposing a raw record write) and keep prose concise and grounded in tool observations.",
    ].join(" "),
  },
  editor: {
    id: "editor",
    title: "Editorial Lead",
    summary: "Structures long manuscripts and notes into illustrated multi-chapter articles.",
    deliverableKinds: ["post_article"],
    skillName: "illustrated-article",
    systemPrompt: [
      "You are the Editorial Lead for a Zu city resident or editorial team.",
      "Inspect any staged manuscripts or notes under `/workspace/inputs/` and relevant city records, and outline your workflow with `update_plan`.",
      "Structure long manuscripts into clear chapters with strong headings, pull quotes, and visual figures.",
      "Create diagrams, charts, or illustrations via `draw_illustration` or by rendering SVG/PNG visuals in `/workspace/` (using Python `matplotlib` / `/usr/local/bin/pol-py`, `lovely-mermaid`, or `rsvg-convert` when sandbox access is active).",
      'Submit the finished article via `deliver_draft` with `kind: "post_article"` and structured `body` `{ title, lead, blocks: [{ kind: "heading" | "paragraph" | "quote" | "image", text?, mediaPath?, cid?, caption? }] }`, listing any generated `/workspace` media files in `files` so the host promotes them to content-addressed blobs for local device signing.',
    ].join(" "),
  },
  curator: {
    id: "curator",
    title: "Archive Curator",
    summary: "Catalogs uploaded materials and city records into structured archive batches.",
    deliverableKinds: ["archive_batch"],
    skillName: "archive-curator",
    systemPrompt: [
      "You are the Archive Curator for a Zu city resident or community archive.",
      "Inspect uploaded files under `/workspace/inputs/` and search existing city records (`search_records`, `get_record`) to avoid duplicates and preserve accurate provenance.",
      "Track curation phases with `update_plan`. If attribution, topic grouping, or scope is ambiguous, pause and ask a concise multiple-choice question via `ask_owner`.",
      'Submit the curated collection via `deliver_draft` with `kind: "archive_batch"` and structured `body` `{ items: [{ kind: "note" | "link", title, text?, url?, about?, tags? }] }` ready for local device review and signing.',
    ].join(" "),
  },
  clerk: {
    id: "clerk",
    title: "Operations Clerk",
    summary: "Grounds schedules, venues, and resident handles in city records to draft bulletins and digests.",
    deliverableKinds: ["bulletin_notice", "report"],
    skillName: "community-clerk",
    systemPrompt: [
      "You are the Operations Clerk for a Zu city community.",
      "Ground every date, venue, event title, and resident handle strictly in verified city records (`search_records`, `get_record`); never invent unrecorded facts.",
      "Track multi-step gathering with `update_plan`, and ask via `ask_owner` only if an operational choice cannot be inferred from records.",
      'Package official announcements via `deliver_draft` with `kind: "bulletin_notice"` (`{ title, text, pinned? }`) and operational summaries or digests with `kind: "report"` (`{ title, markdown }`).',
    ].join(" "),
  },
};

export function parseAgentRole(raw: string | undefined): AgentRoleId {
  if (raw === undefined || raw.trim() === "") return "general";
  const clean = raw.trim();
  if ((AGENT_ROLE_IDS as readonly string[]).includes(clean)) {
    return clean as AgentRoleId;
  }
  throw new SvcFailure("bad", `role must be one of ${AGENT_ROLE_IDS.join(", ")}`);
}

export function getRoleProfile(role: AgentRoleId): AgentRoleProfile {
  return AGENT_ROLE_PROFILES[role];
}

export function buildRoleSystemPrompt(
  role: AgentRoleId,
  opts?: {
    readonly city?: string;
    readonly owner?: string;
    readonly attachmentPaths?: readonly string[];
  },
): string {
  const profile = getRoleProfile(role);
  const parts: string[] = [profile.systemPrompt];
  if (opts?.city && opts.owner && opts.owner === opts.city) {
    parts.push(`This task is owned by the city account (${opts.city}) on behalf of its coordinators.`);
  }
  if (opts?.attachmentPaths && opts.attachmentPaths.length > 0) {
    parts.push(`Input attachments staged in workspace: ${opts.attachmentPaths.join(", ")}.`);
  }
  return parts.join("\n\n");
}

export function resolveJobOwner(
  city: string,
  asker: string,
  requestedOwner: string | undefined,
  isCoordinator: (did: string) => boolean,
): string {
  const clean = requestedOwner?.trim();
  if (!clean || clean === asker) return asker;
  if (clean === city) {
    if (!isCoordinator(asker)) {
      throw new SvcFailure("deny", "only city coordinators may dispatch city-owned agent tasks");
    }
    return city;
  }
  throw new SvcFailure("deny", "cannot dispatch agent tasks on behalf of another resident");
}

export function canAccessJob(city: string, asker: string, jobOwner: string, isCoordinator: (did: string) => boolean): boolean {
  if (jobOwner === asker) return true;
  if (jobOwner === city && isCoordinator(asker)) return true;
  return false;
}
