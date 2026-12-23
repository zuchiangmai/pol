import type { ReactElement, ReactNode } from "react";
import type { GroupChat } from "../group-chat.ts";
import { endsName, mentionStart } from "../mention-bindings.ts";
import { type DemosBot, type DemosRoutineItem, SYSTEM_PLUGIN_APPS } from "../model.ts";
import { AppBadge, type PluginAppLike, resolveAppBadgeMeta, type ShellAppLike, TELEGRAM_APP_ID } from "./app-badge.tsx";
import { BotAvatar } from "./bot-avatar.tsx";
import { DrawerIcon } from "./drawer-icon.tsx";
import { botTitleOf, type DemosTranslator } from "./shared.ts";
import "./mention-capsule.css";

export interface MentionSkillInput {
  readonly id?: string | undefined;
  readonly slug?: string | undefined;
  readonly name: string;
  readonly summary?: string | undefined;
}

export interface NormalizedMentionSkill {
  readonly id: string;
  readonly name: string;
  readonly summary: string;
}

const MAX_CACHED_SKILL_SCOPES_ITEMS = 32;
const installedSkillsByScope = new Map<string, readonly NormalizedMentionSkill[]>();
let latestSkillScope = "";

export function normalizeMentionSkills(items: readonly MentionSkillInput[] | undefined): readonly NormalizedMentionSkill[] {
  if (!items?.length) return [];
  const seen = new Set<string>();
  const out: NormalizedMentionSkill[] = [];
  for (const raw of items) {
    const name = raw.name.trim();
    if (!name) continue;
    const lower = name.toLocaleLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    const id = (raw.slug?.trim() || raw.id?.trim() || lower).slice(0, 80);
    const summary = (raw.summary?.trim() ?? "").slice(0, 240);
    out.push({ id, name, summary });
  }
  return out;
}

export function rememberInstalledMentionSkills(scope: string, items: readonly MentionSkillInput[]): readonly NormalizedMentionSkill[] {
  const normalized = normalizeMentionSkills(items);
  if (!scope) return normalized;
  installedSkillsByScope.delete(scope);
  installedSkillsByScope.set(scope, normalized);
  latestSkillScope = scope;
  while (installedSkillsByScope.size > MAX_CACHED_SKILL_SCOPES_ITEMS) {
    const oldest = installedSkillsByScope.keys().next().value;
    if (oldest === undefined) break;
    installedSkillsByScope.delete(oldest);
  }
  return normalized;
}

export function peekInstalledMentionSkills(scope?: string): readonly NormalizedMentionSkill[] {
  if (scope !== undefined) return installedSkillsByScope.get(scope) ?? [];
  if (latestSkillScope && installedSkillsByScope.has(latestSkillScope)) {
    return installedSkillsByScope.get(latestSkillScope) ?? [];
  }
  const merged: MentionSkillInput[] = [];
  for (const list of installedSkillsByScope.values()) merged.push(...list);
  return normalizeMentionSkills(merged);
}

export function clearInstalledMentionSkills(): void {
  installedSkillsByScope.clear();
  latestSkillScope = "";
}

type MentionEntity =
  | { readonly kind: "bot"; readonly id: string; readonly name: string; readonly bot: DemosBot }
  | { readonly kind: "all"; readonly id: "all"; readonly name: string }
  | { readonly kind: "group"; readonly id: string; readonly name: string }
  | { readonly kind: "routine"; readonly id: string; readonly name: string }
  | { readonly kind: "skill"; readonly id: string; readonly name: string }
  | {
      readonly kind: "app";
      readonly id: string;
      readonly name: string;
      readonly icon?: string | undefined;
      readonly color?: string | undefined;
    };

export interface MentionEntityMap {
  readonly sorted: readonly MentionEntity[];
}

const EMPTY_MENTION_ENTITIES: MentionEntityMap = { sorted: [] };

export function buildMentionEntityMap({
  bots = [],
  groups = [],
  routines = [],
  plugins = [],
  shellApps = [],
  skills,
  includeTelegram = false,
  includeAll,
  t,
}: {
  readonly bots?: readonly DemosBot[] | undefined;
  readonly groups?: readonly Pick<GroupChat, "id" | "title">[] | undefined;
  readonly routines?: readonly Pick<DemosRoutineItem, "id" | "name">[] | undefined;
  readonly plugins?: readonly PluginAppLike[] | undefined;
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly skills?: readonly MentionSkillInput[] | undefined;
  readonly includeTelegram?: boolean | undefined;
  readonly includeAll?: boolean | undefined;
  readonly t: DemosTranslator;
}): MentionEntityMap {
  const byLowerName = new Map<string, MentionEntity>();
  const register = (entity: MentionEntity): void => {
    const clean = entity.name.trim();
    if (!clean) return;
    const key = clean.toLocaleLowerCase();
    if (!byLowerName.has(key)) {
      byLowerName.set(key, clean === entity.name ? entity : { ...entity, name: clean });
    }
  };

  for (const bot of bots) {
    if (bot.restored) continue;
    register({ kind: "bot", id: bot.id, name: botTitleOf(bot, t), bot });
    if (bot.name.trim() && bot.name.trim() !== botTitleOf(bot, t)) {
      register({ kind: "bot", id: bot.id, name: bot.name.trim(), bot });
    }
  }

  if (includeAll ?? bots.some((b) => !b.restored)) {
    register({ kind: "all", id: "all", name: "all" });
  }

  for (const group of groups) {
    register({ kind: "group", id: group.id, name: group.title });
  }

  if (includeTelegram) {
    register({ kind: "app", id: TELEGRAM_APP_ID, name: "Telegram" });
  }

  const appIds = new Set<string>();
  for (const plugin of plugins) {
    if (!SYSTEM_PLUGIN_APPS.has(plugin.app) && /^[a-z][a-z0-9-]{0,63}$/.test(plugin.app)) {
      appIds.add(plugin.app);
    }
  }
  for (const shell of shellApps) {
    if (!SYSTEM_PLUGIN_APPS.has(shell.name) && /^[a-z][a-z0-9-]{0,63}$/.test(shell.name)) {
      appIds.add(shell.name);
    }
  }
  for (const appId of appIds) {
    const meta = resolveAppBadgeMeta({ app: appId, plugins, shellApps, t });
    register({
      kind: "app",
      id: appId,
      name: meta.title,
      icon: meta.mark?.icon,
      color: meta.mark?.color,
    });
  }

  const resolvedSkills = skills !== undefined ? normalizeMentionSkills(skills) : peekInstalledMentionSkills();
  for (const skill of resolvedSkills) {
    register({ kind: "skill", id: skill.id, name: skill.name });
  }

  for (const routine of routines) {
    register({ kind: "routine", id: routine.id, name: routine.name });
  }

  const sorted = [...byLowerName.values()].sort((a, b) => b.name.length - a.name.length || a.name.localeCompare(b.name));
  return sorted.length > 0 ? { sorted } : EMPTY_MENTION_ENTITIES;
}

function MentionCapsule({ entity, label }: { readonly entity: MentionEntity; readonly label?: string | undefined }): ReactElement {
  return (
    <span className="dm-mention-pill" data-mention-kind={entity.kind} data-mention-id={entity.id}>
      <span className="dm-mention-pill-icon" aria-hidden="true">
        {entity.kind === "bot" ? (
          <BotAvatar bot={entity.bot} className="dm-mention-pill-avatar" />
        ) : entity.kind === "app" ? (
          <AppBadge app={entity.id} icon={entity.icon} color={entity.color} size="xs" />
        ) : (
          <DrawerIcon icon={entity.kind === "group" || entity.kind === "all" ? "group" : entity.kind === "skill" ? "skill" : "routine"} />
        )}
      </span>
      <span className="dm-mention-pill-name" dir="auto">
        {label ?? `@${entity.name}`}
      </span>
    </span>
  );
}

const PROTECTED_SPAN_RE = /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`+[^`\n]+`+|https?:\/\/[^\s<>")]+|www\.[^\s<>")]+/giu;

function renderPlainSegmentWithMentions(
  segment: string,
  fullText: string,
  segmentOffset: number,
  entities: MentionEntityMap,
  keyPrefix: string,
): readonly ReactNode[] {
  if (!segment || entities.sorted.length === 0 || (!segment.includes("@") && !segment.includes("＠"))) {
    return segment ? [segment] : [];
  }
  const out: ReactNode[] = [];
  let cursor = 0;
  let tokenIndex = 0;
  while (cursor < segment.length) {
    let nextAt = -1;
    for (let i = cursor; i < segment.length; i++) {
      const ch = segment[i];
      if (ch === "@" || ch === "＠") {
        nextAt = i;
        break;
      }
    }
    if (nextAt < 0) break;
    const globalAt = segmentOffset + nextAt;
    if (!mentionStart(fullText.slice(0, globalAt))) {
      cursor = nextAt + 1;
      continue;
    }
    const tail = segment.slice(nextAt + 1);
    let matched: MentionEntity | undefined;
    for (const entity of entities.sorted) {
      if (tail.length < entity.name.length) continue;
      const candidate = tail.slice(0, entity.name.length);
      if (candidate.toLocaleLowerCase() !== entity.name.toLocaleLowerCase()) continue;
      const after = fullText.slice(globalAt + 1 + entity.name.length);
      if (!endsName(entity.name, after)) continue;
      matched = entity;
      break;
    }
    if (!matched) {
      cursor = nextAt + 1;
      continue;
    }
    if (nextAt > cursor) {
      out.push(segment.slice(cursor, nextAt));
    }
    const rawToken = segment.slice(nextAt, nextAt + 1 + matched.name.length);
    out.push(<MentionCapsule key={`${keyPrefix}-m${tokenIndex++}`} entity={matched} label={rawToken} />);
    cursor = nextAt + 1 + matched.name.length;
  }
  if (out.length === 0) return [segment];
  if (cursor < segment.length) {
    out.push(segment.slice(cursor));
  }
  return out;
}

export function renderTextWithMentions(text: string, entities: MentionEntityMap | undefined, keyPrefix = "mt"): readonly ReactNode[] {
  if (!text || !entities || entities.sorted.length === 0 || (!text.includes("@") && !text.includes("＠"))) {
    return text ? [text] : [];
  }
  const out: ReactNode[] = [];
  let lastIdx = 0;
  let partIdx = 0;
  for (const match of text.matchAll(PROTECTED_SPAN_RE)) {
    const idx = match.index ?? 0;
    if (idx > lastIdx) {
      out.push(...renderPlainSegmentWithMentions(text.slice(lastIdx, idx), text, lastIdx, entities, `${keyPrefix}-${partIdx++}`));
    }
    out.push(match[0]);
    lastIdx = idx + match[0].length;
  }
  if (lastIdx < text.length) {
    out.push(...renderPlainSegmentWithMentions(text.slice(lastIdx), text, lastIdx, entities, `${keyPrefix}-${partIdx}`));
  }
  return out;
}

export function BotAvatarStack({
  bots,
  max = 3,
}: {
  readonly bots: readonly Pick<DemosBot, "id" | "icon">[];
  readonly max?: number | undefined;
}): ReactNode {
  const shown = bots.slice(0, max);
  if (shown.length === 0) return null;
  return (
    <span className="dm-avatar-stack" aria-hidden="true">
      {shown.map((bot) => (
        <BotAvatar key={bot.id} bot={bot} className="dm-avatar-stack-item" />
      ))}
    </span>
  );
}
