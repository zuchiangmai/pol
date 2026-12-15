import {
  type Infer,
  local,
  RECAP_BOT,
  RECAP_TASK_PREFIX,
  type RecapArticleItem,
  type RecapSource,
  recapArticles,
  recapDelay,
  recapSource,
  s,
} from "@pol/app-kit";
import type { ArticleBlock, PostDraft } from "./model.ts";
import { cleanDraft, DraftStore, hydrateDraft, storedDraft } from "./pod-store.ts";
import type { PostCtx } from "./studio.ts";

const JOB_LIMIT = 100;
const REFRESH_MS = 30_000;
const Trigger = s.object({ manual: s.boolean() });
const Receipt = s.object({
  recap: s.text(64),
  job: s.text(160),
  city: s.text(600),
  viewer: s.text(600),
  owner: s.optional(s.text(600)),
  pending: s.optional(s.boolean()),
  retries: s.optional(s.array(s.text(160), JOB_LIMIT)),
});
const Imports = local("post/slot", Receipt);
type Receipt = Infer<typeof Receipt>;
type View = ReturnType<PostCtx["city"]["now"]>;

export async function recapReceipts(data: PostCtx["data"]) {
  return new Map((await Imports.list(data)).map(({ value }) => [value.recap, value]));
}

function visible(r: Receipt, view: View): boolean {
  return (
    !r.pending &&
    r.viewer === view.me &&
    r.city === view.did &&
    (r.owner === view.me || ((r.owner ?? r.city) === view.did && view.roles.includes("coordinator")))
  );
}

export function visibleDrafts(drafts: readonly PostDraft[], receipts: ReadonlyMap<string, Receipt>, view: View) {
  const allowed = drafts.filter((d) => {
    const id = /^recap-([0-9a-f]{32})(?:-[A-Za-z0-9-]+)?$/.exec(d.id)?.[1];
    if (!id) return true;
    const receipt = receipts.get(id);
    return !!receipt && visible(receipt, view);
  });
  return allowed.length === drafts.length ? drafts : allowed;
}

function manualSource(data: string, pol: boolean) {
  const source = recapSource(data);
  if (!source || pol) return source;
  const payload: unknown = JSON.parse(data);
  return Trigger.is(payload) && payload.manual ? source : undefined;
}

interface Expected {
  readonly owner?: string;
  readonly bot?: string;
  readonly id?: string;
  readonly at?: number;
}

function recapDraft(source: RecapSource, article: RecapArticleItem, seed: PostDraft, at: number): PostDraft {
  const suffix = article.lang || article.edition || "article";
  const id = `recap-${source.id}-${suffix}`;
  const slideRef = source.from[1] ?? source.from[0];
  const blocks = article.blocks.map((b, i): ArticleBlock => {
    const p =
      b.kind === "image"
        ? (source.pictures.find((item) => item.cid === b.cid && (b.slide === undefined || item.slide === b.slide)) ??
          source.pictures.find((item) => item.cid === b.cid))
        : undefined;
    const promoted = b.kind === "image" && !p && b.cid ? article.blobs?.find((item) => item.cid === b.cid) : undefined;
    const promotedAlt = b.caption || promoted?.alt;
    const media = p
      ? { cid: p.cid, mime: p.mime, size: p.size, origin: "archive" as const, fromRef: p.ref, ...(b.caption ? { alt: b.caption } : {}) }
      : promoted
        ? {
            cid: promoted.cid,
            mime: promoted.mime,
            ...(promoted.size !== undefined ? { size: Number(promoted.size) } : {}),
            origin: "archive" as const,
            ...(slideRef ? { fromRef: slideRef } : {}),
            ...(promotedAlt ? { alt: promotedAlt } : {}),
          }
        : b.kind === "image" && b.cid && b.mime
          ? {
              cid: b.cid,
              mime: b.mime,
              ...(b.size !== undefined ? { size: b.size } : {}),
              origin: "archive" as const,
              ...(slideRef ? { fromRef: slideRef } : {}),
              ...(b.caption ? { alt: b.caption } : {}),
            }
          : undefined;
    return {
      id: `block-${i}`,
      kind: b.kind,
      ...(b.kind === "image" && b.cover !== undefined ? { cover: b.cover } : {}),
      ...(b.text ? { text: b.text } : {}),
      ...(b.caption ? { caption: b.caption } : {}),
      ...(b.timeLabel ? { timeLabel: b.timeLabel } : {}),
      ...(b.level ? { level: b.level } : {}),
      ...(b.cite ? { cite: b.cite } : {}),
      ...(p?.slide ? { slide: p.slide } : b.slide ? { slide: b.slide } : {}),
      ...(media ? { media } : {}),
    };
  });
  const draft: PostDraft = {
    ...seed,
    id,
    format: "article",
    lang: article.lang,
    title: article.title,
    ...(article.lead ? { lead: article.lead } : {}),
    blocks,
    event: source.event,
    from: source.from,
    segments: [],
    targets: [],
    updatedAt: at,
  };
  return cleanDraft(draft, at);
}

export function recapInbox(
  ctx: PostCtx,
  opts: {
    ready: Promise<void>;
    active: () => boolean;
    seed: (at: number) => PostDraft;
    drafts: () => readonly PostDraft[];
    receipts: () => ReadonlyMap<string, Receipt>;
    accept: (drafts: readonly PostDraft[], receipt: Receipt) => void;
  },
) {
  let checked: { key: string; until: number } | undefined;
  let unrelated = new Map<string, number>();
  let pending = false;
  let queued: string | undefined;

  const receive = async (requested?: string) => {
    const view = ctx.city.now();
    const viewer = view.me,
      city = view.did;
    const agent = ctx["svc.agent"];
    if (!agent || !viewer || !city) return;
    const coordinator = view.roles.includes("coordinator");
    const current = () => {
      const v = ctx.city.now();
      return opts.active() && v.me === viewer && v.did === city && coordinator === v.roles.includes("coordinator");
    };
    const key = JSON.stringify([viewer, city, coordinator]);
    const scan = checked?.key !== key || checked.until <= ctx.clock.now();
    if (!scan && !requested) return;
    const known = new Set<string>();
    const wanted = new Map<string, Expected>();
    for (const r of opts.receipts().values()) {
      if (r.city !== city || r.viewer !== viewer) continue;
      if (r.pending && (r.owner === viewer || coordinator)) wanted.set(r.job, { id: r.recap, owner: r.owner ?? city });
      else {
        known.add(r.job);
        for (const job of r.retries ?? []) known.add(job);
      }
    }
    if (requested && !known.has(requested) && !wanted.has(requested)) wanted.set(requested, {});

    if (scan) {
      const scopes = coordinator ? [viewer, city] : [viewer];
      const [lists, state] = await Promise.all([
        Promise.all(
          scopes.map(async (owner) => ({
            owner,
            result: await agent.call("list", { owner, limit: JOB_LIMIT }).catch(() => undefined),
          })),
        ),
        coordinator ? agent.call("routine-list", { owner: city, bot: RECAP_BOT }).catch(() => undefined) : undefined,
      ]);
      if (!current()) return;
      const unchanged = new Map<string, number>();
      const routine = state?.routines?.find((r) => r.owner === city && r.bot === RECAP_BOT && recapDelay(r.schedule) !== undefined);
      const last = routine?.lastStatus === "done" ? routine.lastJob : undefined;
      if (last && !known.has(last)) wanted.set(last, { owner: city, bot: RECAP_BOT, at: Number(routine?.lastRunAt ?? ctx.clock.now()) });
      for (const { owner, result } of lists) {
        for (const summary of result?.jobs ?? []) {
          if (
            summary.owner !== owner ||
            !summary.bot ||
            summary.state !== "done" ||
            summary.profile !== "writing" ||
            !summary.deliverableCount ||
            summary.deliverableCount < 1 ||
            wanted.get(summary.job)?.id ||
            known.has(summary.job)
          )
            continue;
          const at = Number(summary.updatedAt);
          if (checked?.key === key && unrelated.get(summary.job) === at) {
            unchanged.set(summary.job, at);
            continue;
          }
          const id = summary.ask.startsWith(RECAP_TASK_PREFIX) ? summary.ask.slice(RECAP_TASK_PREFIX.length).split("]", 1)[0] : undefined;
          wanted.set(summary.job, { owner, bot: summary.bot, at, ...(id ? { id } : {}) });
        }
      }
      unrelated = unchanged;
      if (lists.every(({ result }) => result)) checked = { key, until: ctx.clock.now() + REFRESH_MS };
    }
    for (const [job, expected] of wanted) {
      if (!current()) return;
      const result = await agent.call("get", { job }).catch(() => undefined);
      if (!current()) return;
      if (!result) {
        checked = undefined;
        continue;
      }
      const owner = result.owner;
      if (
        result.job !== job ||
        !result.bot ||
        (owner !== viewer && !(owner === city && coordinator)) ||
        (expected.owner && owner !== expected.owner) ||
        (expected.bot && result.bot !== expected.bot) ||
        result.state !== "done" ||
        result.tainted !== false ||
        result.profile !== "writing"
      )
        continue;
      const source = manualSource(
        result.events.findLast((e) => e.kind === "routine")?.data ?? "",
        owner === city && result.bot === RECAP_BOT,
      );
      if (!source && expected.at !== undefined) unrelated.set(job, expected.at);
      if (!source || (expected.id && source.id !== expected.id)) continue;
      const articles = recapArticles(result.deliverables ?? [], source);
      if (!articles?.length) continue;
      const slot = `recap-${source.id}`;
      const previous = opts.receipts().get(source.id);
      if (previous && (previous.viewer !== viewer || previous.city !== city || (previous.pending && previous.job !== job))) continue;
      if (previous && !previous.pending) {
        if (!visible(previous, view)) continue;
        const linked = { ...previous, retries: [...(previous.retries ?? []), job].slice(-JOB_LIMIT) };
        await Imports.put(ctx.data, slot, linked);
        if (current()) opts.accept([], linked);
        continue;
      }
      const receipt = { recap: source.id, city, viewer, job, owner };
      const at = expected.at ?? ctx.clock.now();
      const existing = new Map((await DraftStore.list(ctx.data)).map((d) => [d.key, d.value]));
      if (!current()) return;
      const staging = { ...receipt, pending: true };
      await Imports.put(ctx.data, slot, staging);
      if (!current()) return;
      opts.accept([], staging);
      const fresh: PostDraft[] = [];
      for (const article of articles) {
        if (!current()) return;
        const draft = recapDraft(source, article, opts.seed(at), at);
        const stored = existing.get(draft.id);
        if (!stored) await DraftStore.put(ctx.data, draft.id, storedDraft(draft));
        fresh.push(stored ? hydrateDraft(stored) : draft);
      }
      if (!current()) return;
      await Imports.put(ctx.data, slot, receipt);
      if (!current()) return;
      opts.accept(fresh, receipt);
    }
  };

  const start = (job?: string) => {
    if (!opts.active()) return;
    if (pending) {
      if (job) queued = job;
      return;
    }
    pending = true;
    void receive(job)
      .catch(() => {
        checked = undefined;
      })
      .finally(() => {
        pending = false;
        if (!queued) return;
        const next = queued;
        queued = undefined;
        start(next);
      });
  };
  return async (job?: string, edition?: string): Promise<{ draftId?: string }> => {
    await opts.ready;
    if (!opts.active()) return {};
    const view = ctx.city.now();
    const match = job && [...opts.receipts().values()].find((r) => visible(r, view) && (r.job === job || r.retries?.includes(job)));
    start(match ? undefined : job);
    if (!match) return {};
    const prefix = `recap-${match.recap}-`;
    const draft = (suffix: string) => opts.drafts().find((d) => d.id === `${prefix}${suffix}` && !d.withdrawn);
    const anyMatch = opts.drafts().find((d) => d.id.startsWith(prefix) && !d.withdrawn);
    const draftId = (edition ? draft(edition) : (draft("zh-Hans") ?? draft("en") ?? draft("story") ?? anyMatch))?.id;
    return draftId ? { draftId } : {};
  };
}
