import { isRecapDraft, recapEdition, supportsDraft } from "./bridge-pairs.ts";
import { type AccountOwner, type DraftTarget, type PostDraft, type PostSnapshot, targetKey } from "./model.ts";

export interface TargetEdition extends DraftTarget {
  readonly handle?: string;
  readonly draftId: string;
  readonly lang: string;
  readonly updatedAt: number;
}

export interface EditionRequest {
  readonly entityId?: string;
  readonly id: string;
  readonly updatedAt: number;
  readonly targetEditions: readonly TargetEdition[];
}

export interface EditionPlan {
  readonly entityId?: string;
  readonly owner?: AccountOwner;
  readonly editionIds: readonly string[];
  readonly targetEditions: readonly TargetEdition[];
  readonly drafts: readonly PostDraft[];
}

export function targetEntities(snap: PostSnapshot, target: DraftTarget): string[] {
  if (target.owner === "me") return snap.me ? [`me:${snap.me}`] : [];
  if (target.owner === "delegated") return target.holder ? [`delegated:${target.holder}`] : [];
  if (!snap.entities?.length) return ["city:main"];
  return snap.entities
    .filter((ent) => ent.accounts.some((r) => r.platform === target.platform && r.account === target.account))
    .map((ent) => `entity:${ent.key}`);
}

export function draftEntity(snap: PostSnapshot, targets: readonly DraftTarget[], preferred?: string) {
  const first = targets[0];
  if (!first || !snap.me) return;
  let candidates = targetEntities(snap, first);
  for (const target of targets) {
    if (target.owner !== first.owner || !target.account) return;
    const matches = snap.platforms
      .find((p) => p.platform === target.platform)
      ?.accounts.filter(
        (a) =>
          a.platform === target.platform && a.id === target.account && a.owner === target.owner && a.holder === target.holder && !a.broken,
      );
    if (matches?.length !== 1) return;
    const ids = targetEntities(snap, target);
    candidates = candidates.filter((id) => ids.includes(id));
  }
  const entityId = preferred ? candidates.find((id) => id === preferred) : candidates.length === 1 ? candidates[0] : undefined;
  return entityId ? { entityId, owner: first.owner } : undefined;
}

export function draftLanguage(draft: PostDraft): string {
  return draft.lang?.trim() || recapEdition(draft).lang || "und";
}

function editionKey(draft: PostDraft): string | undefined {
  if (draft.format !== "article" || draftLanguage(draft) === "und" || recapEdition(draft).edition) return;
  const recap = isRecapDraft(draft);
  const source = draft.editionSource;
  if (source && draft.from?.includes(source) && (recap || draft.workKind === "article")) {
    return JSON.stringify(["source", recap, source, draft.event]);
  }
  const prefix = /^(recap-[0-9a-fA-F]+)-[A-Za-z][A-Za-z0-9-]*$/.exec(draft.id)?.[1];
  if (recap && prefix && draft.event && draft.from?.[0]) return JSON.stringify(["recap", prefix, draft.event, draft.from[0]]);
  return;
}

function isAvailable(draft: PostDraft): boolean {
  return (
    !draft.withdrawn &&
    !draft.submitted &&
    !draft.scheduledAt &&
    Boolean(
      draft.format === "article"
        ? draft.blocks?.some((b) => b.text?.trim() || b.media || b.gallery?.length)
        : draft.segments.some((s) => s.text.trim() || s.media.length),
    )
  );
}

export function editionCandidates(active: PostDraft, drafts: Iterable<PostDraft>): PostDraft[] {
  const key = editionKey(active);
  const choices = [active];
  if (!key) return choices;
  for (const d of drafts) {
    if (d.id !== active.id && isAvailable(d) && editionKey(d) === key) choices.push(d);
  }
  return choices;
}

export function eligibleEditions(active: PostDraft, snap: PostSnapshot, preferred?: string) {
  const entity = draftEntity(snap, active.targets, preferred);
  return editionCandidates(active, snap.drafts).filter((d) => {
    if (snap.revisions?.some((r) => r.proposed.id === d.id)) return false;
    if (d.id === active.id || !d.targets.length) return true;
    if (!entity) return false;
    const other = draftEntity(snap, d.targets, entity.entityId);
    return other?.owner === entity.owner;
  });
}

export function prepareEditions(active: PostDraft, snap: PostSnapshot, request: EditionRequest): EditionPlan {
  if (!snap.me || active.updatedAt !== request.updatedAt || !isAvailable(active)) throw new Error("The draft changed. Review it again.");
  const review =
    request.entityId && request.targetEditions.length
      ? {
          ...active,
          targets: request.targetEditions.map(({ platform, owner, account, holder }) => ({
            platform,
            owner,
            account,
            ...(holder ? { holder } : {}),
          })),
        }
      : active;
  const candidates = eligibleEditions(review, snap, request.entityId);
  if (candidates[0]?.id !== active.id) throw new Error("The draft changed. Review it again.");
  const selected = new Set<string>();
  const targetEditions = request.targetEditions.map((choice): TargetEdition => {
    const { platform, owner, account, holder } = choice;
    if (!/^[a-zA-Z][a-zA-Z0-9-]{0,34}$/.test(choice.lang)) throw new Error("The draft changed. Review it again.");
    const key = targetKey(choice);
    const status = snap.platforms.find((p) => p.platform === platform);
    const matches = status?.accounts.filter((a) => a.platform === platform && a.id === account && a.owner === owner && a.holder === holder);
    const bound = matches?.length === 1 ? matches[0] : undefined;
    if (
      selected.has(key) ||
      !account ||
      (owner === "delegated" && !holder) ||
      (!request.entityId && !active.targets.some((t) => targetKey(t) === key)) ||
      !status?.known ||
      !status.available ||
      !status.connected ||
      status.trouble ||
      !bound ||
      bound.broken ||
      (choice.handle !== undefined && choice.handle !== bound.handle)
    )
      throw new Error("Check the connected accounts and try again.");
    selected.add(key);
    const draft = candidates.find((d) => d.id === choice.draftId);
    if (!draft || draft.updatedAt !== choice.updatedAt || draftLanguage(draft) !== choice.lang || !supportsDraft(draft, platform))
      throw new Error("The draft changed. Review it again.");
    return {
      platform,
      owner,
      account,
      ...(holder ? { holder } : {}),
      ...(bound.handle ? { handle: bound.handle } : {}),
      draftId: draft.id,
      lang: draftLanguage(draft),
      updatedAt: draft.updatedAt,
    };
  });
  const entity = draftEntity(snap, targetEditions, request.entityId);
  if (targetEditions.length && !entity) throw new Error("Choose accounts from one workspace at a time.");
  return structuredClone({ ...entity, editionIds: candidates.map((d) => d.id), targetEditions, drafts: candidates });
}
