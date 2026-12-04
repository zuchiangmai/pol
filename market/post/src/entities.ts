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

/** Which accounts the page is about: all of them, the person's own, or one entity's (by its key). */
export type PostScope = "" | "me" | `entity:${string}`;

/** An entity as the page shows it: the accounts of it the person may use, and what waits on them. */
export interface EntityView {
  readonly entity: PostEntity;
  readonly scope: PostScope;
  readonly accounts: readonly SocialAccount[];
  /** Replies not yet answered, and drafts whose sending stopped, on its accounts. */
  readonly waiting: number;
  /** Whether one of its accounts must be connected again. */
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

/** The entities with at least one account the person may use, in the city's order, with what waits on each. */
export function entityViews(
  entities: readonly PostEntity[] | undefined,
  platforms: readonly PlatformStatus[],
  drafts: readonly PostDraft[],
  replies: readonly ReplyEntry[],
): readonly EntityView[] {
  if (!entities || entities.length === 0) return [];
  const cityAccounts = platforms.flatMap((p) => p.accounts.filter((a) => a.owner === "city"));
  const out: EntityView[] = [];
  for (const entity of entities) {
    const accounts = cityAccounts.filter((a) => inEntity(entity, a));
    if (accounts.length === 0) continue;
    const unanswered = replies.filter((r) => replyWaiting(r) && replyIn(accounts, r)).length;
    const stopped = drafts.filter((d) => (d.outcomes ?? []).some((o) => targetIn(platforms, accounts, o))).length;
    out.push({ entity, scope: `entity:${entity.key}`, accounts, waiting: unanswered + stopped, broken: accounts.some((a) => a.broken) });
  }
  return out;
}

/** The scope the page can show now: an entity no longer listed falls back to all. */
export function liveScope(scope: string, views: readonly EntityView[]): PostScope {
  if (scope === "me") return "me";
  const found = views.find((v) => v.scope === scope);
  return found ? found.scope : "";
}

/** What waits on the person's own accounts: replies not yet answered, and drafts whose sending stopped. */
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
  if (scope === "") return undefined;
  if (scope === "me") return platforms.flatMap((p) => p.accounts.filter((a) => a.owner === "me"));
  return views.find((v) => v.scope === scope)?.accounts ?? [];
}

/** The drafts of a scope: those going to one of its accounts; for the person's own, also those going nowhere yet. */
export function scopeDrafts(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
  drafts: readonly PostDraft[],
): readonly PostDraft[] {
  if (scope === "") return drafts;
  if (scope === "me") return drafts.filter((d) => d.targets.length === 0 || d.targets.some((tg) => tg.owner === "me"));
  const accounts = scopeAccounts(scope, views, platforms) ?? [];
  return drafts.filter((d) => d.targets.some((tg) => targetIn(platforms, accounts, tg)));
}

/** The replies of a scope: those that came to one of its accounts. */
export function scopeReplies(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
  replies: readonly ReplyEntry[],
): readonly ReplyEntry[] {
  if (scope === "") return replies;
  if (scope === "me") return replies.filter((r) => r.owner === undefined || r.owner === "me");
  const accounts = scopeAccounts(scope, views, platforms) ?? [];
  return replies.filter((r) => replyIn(accounts, r));
}

/** The person's sent posts of a scope: those that went out from one of its accounts. */
export function scopeNotes(
  scope: PostScope,
  views: readonly EntityView[],
  platforms: readonly PlatformStatus[],
  notes: readonly PublishedNote[],
): readonly PublishedNote[] {
  if (scope === "") return notes;
  if (scope === "me")
    return notes.filter((n) => n.receipts.length === 0 || n.receipts.some((r) => r.owner === undefined || r.owner === "me"));
  const accounts = scopeAccounts(scope, views, platforms) ?? [];
  return notes.filter((n) =>
    n.receipts.some(
      (r) => r.owner === "city" && accounts.some((a) => a.platform === r.platform && r.handle !== undefined && a.handle === r.handle),
    ),
  );
}

/** The accounts a new draft of a scope goes to: every usable account of an entity; undefined for the default. */
export function scopeTargets(scope: PostScope, views: readonly EntityView[]): readonly DraftTarget[] | undefined {
  if (scope === "" || scope === "me") return undefined;
  const view = views.find((v) => v.scope === scope);
  if (!view) return undefined;
  return view.accounts.filter((a) => !a.broken).map((a) => ({ platform: a.platform, owner: a.owner, account: a.id }));
}
