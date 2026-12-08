import {
  accountOf,
  type DraftTarget,
  type PlatformStatus,
  type PostDraft,
  type PostEntity,
  type PublishedNote,
  type ReplyEntry,
  replyWaiting,
  type SocialAccount,
} from "./model.ts";

export type PostScope = "" | "all" | "me" | "city" | `entity:${string}`;

export interface EntityView {
  readonly entity: PostEntity;
  readonly scope: PostScope;
  readonly accounts: readonly SocialAccount[];
  readonly waiting: number;
  readonly broken: boolean;
}

const inEntity = (entity: PostEntity, account: SocialAccount): boolean =>
  account.owner === "city" && entity.accounts.some((x) => x.platform === account.platform && x.account === account.id);

const targetIn = (platforms: readonly PlatformStatus[], accounts: readonly SocialAccount[], target: DraftTarget): boolean => {
  if (target.owner !== "city") return false;
  const account = accountOf(platforms, target);
  return account !== undefined && accounts.some((a) => a.platform === account.platform && a.id === account.id);
};

const replyIn = (accounts: readonly SocialAccount[], reply: ReplyEntry): boolean =>
  reply.owner === "city" && accounts.some((a) => a.platform === reply.platform && (!reply.account || a.id === reply.account));

export function cityAccounts(platforms: readonly PlatformStatus[]): readonly SocialAccount[] {
  return platforms.flatMap((p) => p.accounts.filter((a) => a.owner === "city"));
}

export function cityWaiting(platforms: readonly PlatformStatus[], drafts: readonly PostDraft[], replies: readonly ReplyEntry[]): number {
  const accounts = cityAccounts(platforms);
  const unanswered = replies.filter((r) => replyWaiting(r) && (accounts.length === 0 ? r.owner === "city" : replyIn(accounts, r))).length;
  const stopped = drafts.filter((d) =>
    (d.outcomes ?? []).some((o) => (accounts.length === 0 ? o.owner === "city" : targetIn(platforms, accounts, o))),
  ).length;
  return unanswered + stopped;
}

export function entityViews(
  entities: readonly PostEntity[] | undefined,
  platforms: readonly PlatformStatus[],
  drafts: readonly PostDraft[],
  replies: readonly ReplyEntry[],
): readonly EntityView[] {
  if (!entities || entities.length === 0) return [];
  const allCity = cityAccounts(platforms);
  const out: EntityView[] = [];
  for (const entity of entities) {
    const accounts = allCity.filter((a) => inEntity(entity, a));
    if (accounts.length === 0) continue;
    const unanswered = replies.filter((r) => replyWaiting(r) && replyIn(accounts, r)).length;
    const stopped = drafts.filter((d) => (d.outcomes ?? []).some((o) => targetIn(platforms, accounts, o))).length;
    out.push({ entity, scope: `entity:${entity.key}`, accounts, waiting: unanswered + stopped, broken: accounts.some((a) => a.broken) });
  }
  return out;
}

export function liveScope(scope: string, views: readonly EntityView[], allowCity = false): PostScope {
  if (scope === "me") return "me";
  if (scope === "all") return "all";
  if (scope === "city" && (allowCity || views.length > 0)) return "city";
  const found = views.find((v) => v.scope === scope);
  return found ? found.scope : "";
}

export function mineWaiting(platforms: readonly PlatformStatus[], drafts: readonly PostDraft[], replies: readonly ReplyEntry[]): number {
  const unanswered = replies.filter((r) => replyWaiting(r) && (r.owner === undefined || r.owner === "me")).length;
  const stopped = drafts.filter((d) => (d.outcomes ?? []).some((o) => o.owner === "me" && accountOf(platforms, o) !== undefined)).length;
  return unanswered + stopped;
}

function scopeAccounts(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
): readonly SocialAccount[] | undefined {
  if (scope === "" || scope === "all") return undefined;
  if (scope === "me") return platforms.flatMap((p) => p.accounts.filter((a) => a.owner === "me"));
  if (scope === "city") return cityAccounts(platforms);
  return views.find((v) => v.scope === scope)?.accounts ?? [];
}

export function scopeDrafts(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
  drafts: readonly PostDraft[],
): readonly PostDraft[] {
  if (scope === "" || scope === "all") return drafts;
  if (scope === "me") return drafts.filter((d) => d.targets.length === 0 || d.targets.some((tg) => tg.owner === "me"));
  if (scope === "city") {
    const accounts = cityAccounts(platforms);
    if (accounts.length === 0) return drafts.filter((d) => d.targets.length === 0 || d.targets.some((tg) => tg.owner === "city"));
    return drafts.filter((d) => d.targets.some((tg) => tg.owner === "city" || targetIn(platforms, accounts, tg)));
  }
  const accounts = scopeAccounts(scope, views, platforms) ?? [];
  return drafts.filter((d) => d.targets.some((tg) => targetIn(platforms, accounts, tg)));
}

export function scopeReplies(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
  replies: readonly ReplyEntry[],
): readonly ReplyEntry[] {
  if (scope === "" || scope === "all") return replies;
  if (scope === "me") return replies.filter((r) => r.owner === undefined || r.owner === "me");
  if (scope === "city") {
    const accounts = cityAccounts(platforms);
    if (accounts.length === 0) return replies.filter((r) => r.owner === "city");
    return replies.filter((r) => r.owner === "city" || replyIn(accounts, r));
  }
  const accounts = scopeAccounts(scope, views, platforms) ?? [];
  return replies.filter((r) => replyIn(accounts, r));
}

export function scopeNotes(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
  notes: readonly PublishedNote[],
): readonly PublishedNote[] {
  if (scope === "" || scope === "all") return notes;
  if (scope === "me")
    return notes.filter((n) => n.receipts.length === 0 || n.receipts.some((r) => r.owner === undefined || r.owner === "me"));
  if (scope === "city") return notes.filter((n) => n.receipts.some((r) => r.owner === "city"));
  const accounts = scopeAccounts(scope, views, platforms) ?? [];
  return notes.filter((n) =>
    n.receipts.some(
      (r) => r.owner === "city" && accounts.some((a) => a.platform === r.platform && r.handle !== undefined && a.handle === r.handle),
    ),
  );
}

export function scopeTargets(
  scope: PostScope,
  views: readonly EntityView[],
  platforms?: readonly PlatformStatus[],
): readonly DraftTarget[] | undefined {
  if (scope === "" || scope === "all" || scope === "me") return undefined;
  if (scope === "city") {
    if (!platforms) return undefined;
    const targets = cityAccounts(platforms)
      .filter((a) => !a.broken)
      .map((a) => ({ platform: a.platform, owner: a.owner, account: a.id }));
    return targets.length > 0 ? targets : undefined;
  }
  const view = views.find((v) => v.scope === scope);
  if (!view) return undefined;
  return view.accounts.filter((a) => !a.broken).map((a) => ({ platform: a.platform, owner: a.owner, account: a.id }));
}
