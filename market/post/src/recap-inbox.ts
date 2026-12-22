import {
  automaticArticle,
  cityArticle,
  hashCommandInput,
  type Infer,
  local,
  RECAP_TASK_PREFIX,
  type RecapArticleItem,
  type RecapSource,
  recapArticles,
  recapBoldHtml,
  recapSource,
  recapSpeakerCredits,
  s,
} from "@pol/app-kit";
import type { ArticleBlock, PostDraft } from "./model.ts";
import { cleanDraft, DraftSchema, DraftStore, hydrateDraft, storedDraft } from "./pod-store.ts";
import type { PostCtx } from "./studio.ts";

const JOB_LIMIT = 100;
const REFRESH_MS = 30_000;
const Verified = s.object({ verified: s.boolean() });
const Trigger = s.object({ manual: s.boolean() });
const SeparateDraft = s.object({ article: s.object({ keepOriginal: s.boolean() }) });
const Fingerprint = s.object({ title: s.text(64), subtitle: s.optional(s.text(64)), lead: s.text(64), blocks: s.array(s.text(64), 360) });
const Receipt = s.object({
  autoBot: s.optional(s.text(100)),
  autoRule: s.optional(s.text(80)),
  identity: s.optional(s.text(64)),
  version: s.optional(s.text(64)),
  recording: s.optional(s.text(600)),
  received: s.optional(s.int()),
  original: s.optional(Fingerprint),
  editorialEdition: s.optional(s.text(64)),
  proposal: s.optional(DraftSchema),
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
  const receipts = await Imports.list(data);
  return new Map(receipts.filter(({ key, value }) => key === `recap-${value.recap}`).map(({ value }) => [value.recap, value]));
}

export async function clearOldDeliveries(
  ctx: PostCtx,
  receipts: ReadonlyMap<string, Receipt>,
  stored?: Awaited<ReturnType<typeof DraftStore.list>>,
) {
  const { me, did } = ctx.city.now();
  let drafts = stored;
  const removed = new Set<string>();
  const cleared = new Set<string>();
  if (!me || !did) return { removed, cleared };
  const active = () => ctx.city.now().me === me && ctx.city.now().did === did;
  for (const r of receipts.values()) {
    if (r.version !== undefined || r.viewer !== me || r.city !== did || !/^[0-9a-f]{32}$/.test(r.recap)) continue;
    if (r.owner && r.owner !== me && r.owner !== did) continue;
    const prefix = `recap-${r.recap}-`;
    let keep = false;
    drafts ??= await DraftStore.list(ctx.data);
    for (const { key, value: draft } of drafts) {
      if (!key.startsWith(prefix) || key !== draft.id) continue;
      if (draft.submitted || draft.withdrawn || draft.outcomes?.some((outcome) => outcome.state === "partial" || outcome.sent)) {
        keep = true;
        continue;
      }
      if (!active()) return { removed, cleared };
      removed.add(draft.id);
      try {
        await ctx.data.remove(DraftStore.type, draft.id);
      } catch {
        keep = true;
      }
    }
    if (!keep && active()) {
      try {
        await ctx.data.remove(Imports.type, `recap-${r.recap}`);
        cleared.add(r.recap);
      } catch {}
    }
  }
  return { removed, cleared };
}

function visible(r: Receipt, view: View): boolean {
  return (
    !r.pending &&
    r.viewer === view.me &&
    r.city === view.did &&
    (r.owner === view.me || ((r.owner ?? r.city) === view.did && view.roles.includes("coordinator")))
  );
}

export function matchesPersonalRecap(
  draft: PostDraft,
  receipts: ReadonlyMap<string, Receipt>,
  view: View,
  job: string,
  version: string,
): boolean {
  const key = /^recap-([0-9a-f]{32})-/.exec(draft.id)?.[1];
  if (!key || !draft.lang || draft.id !== `recap-${key}-${draft.lang}` || draft.withdrawn || draft.format !== "article") return false;
  const receipt = receipts.get(key);
  return (
    !!receipt &&
    visible(receipt, view) &&
    receipt.owner === view.me &&
    receipt.job === job &&
    receipt.version === version &&
    !receipt.proposal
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

function fingerprint(draft: PostDraft) {
  return {
    title: hashCommandInput({ title: draft.title }),
    ...(draft.subtitle ? { subtitle: hashCommandInput({ subtitle: draft.subtitle }) } : {}),
    lead: hashCommandInput({ lead: draft.lead }),
    blocks: (draft.blocks ?? []).map((block) => hashCommandInput({ block })),
  };
}

function editorialEdition(draft: PostDraft) {
  return hashCommandInput({ event: draft.event, from: draft.from, creator: draft.creator, lang: draft.lang, kind: draft.workKind });
}

export function readyForFill(drafts: readonly PostDraft[], receipts: ReadonlyMap<string, Receipt>, view: View) {
  if (!view.me || !view.did || !view.roles.includes("coordinator")) return [];
  return drafts.flatMap((draft) => {
    const id = /^recap-([0-9a-f]{32})-/.exec(draft.id)?.[1];
    const r = id && receipts.get(id);
    if (
      !r ||
      !r.autoBot ||
      !r.autoRule ||
      !r.version ||
      !r.received ||
      !r.original ||
      !r.identity ||
      !draft.event ||
      !draft.from?.[0] ||
      !draft.title?.trim() ||
      (r.editorialEdition && (r.editorialEdition !== editorialEdition(draft) || draft.targets.length > 0)) ||
      draft.submitted ||
      draft.scheduledAt !== undefined ||
      draft.outcomes?.length ||
      !matchesPersonalRecap(draft, receipts, view, r.job, r.version) ||
      hashCommandInput(fingerprint(draft)) !== hashCommandInput(r.original)
    )
      return [];
    return [
      {
        id: draft.id,
        bot: r.autoBot,
        source: r.autoRule,
        received: r.received,
        revision: hashCommandInput({
          job: r.job,
          version: r.version,
          original: r.original,
          updatedAt: draft.updatedAt,
          event: draft.event,
          from: draft.from,
        }),
      },
    ];
  });
}

function mergeArticle(current: PostDraft, next: PostDraft, original: Infer<typeof Fingerprint>) {
  const before = fingerprint(current);
  const incoming = fingerprint(next);
  let conflict = false;
  const takeRevision = (oldHash: string | undefined, localHash: string | undefined, newHash: string | undefined) => {
    if (localHash === oldHash || localHash === newHash) return true;
    if (oldHash === newHash) return false;
    conflict = true;
    return true;
  };
  const blocks =
    before.blocks.length === original.blocks.length && incoming.blocks.length === original.blocks.length
      ? next.blocks?.map((block, i) =>
          takeRevision(original.blocks[i], before.blocks[i], incoming.blocks[i]) ? block : (current.blocks?.[i] ?? block),
        )
      : takeRevision(JSON.stringify(original.blocks), JSON.stringify(before.blocks), JSON.stringify(incoming.blocks))
        ? next.blocks
        : current.blocks;
  const title = takeRevision(original.title, before.title, incoming.title) ? next.title : current.title;
  const subtitle = takeRevision(original.subtitle, before.subtitle, incoming.subtitle) ? next.subtitle : current.subtitle;
  const lead = takeRevision(original.lead, before.lead, incoming.lead) ? next.lead : current.lead;
  const { title: _title, subtitle: _subtitle, lead: _lead, blocks: _blocks, ...rest } = current;
  const merged = {
    ...rest,
    ...(title !== undefined ? { title } : {}),
    ...(subtitle !== undefined ? { subtitle } : {}),
    ...(lead !== undefined ? { lead } : {}),
    ...(blocks ? { blocks } : {}),
    ...(next.from ? { from: next.from } : {}),
    updatedAt: Math.max(current.updatedAt + 1, next.updatedAt),
  };
  return { merged, conflict };
}

export function visibleRecordings(receipts: ReadonlyMap<string, Receipt>, view: View) {
  return [...receipts.values()].flatMap((r) =>
    visible(r, view) && r.recording ? [{ prefix: `recap-${r.recap}-`, ref: r.recording }] : [],
  );
}

export function visibleRevisions(drafts: readonly PostDraft[], receipts: ReadonlyMap<string, Receipt>, view: View) {
  return [...receipts.values()].flatMap((r) => {
    if (!visible(r, view) || !r.proposal) return [];
    const current = drafts.find((d) => d.id === r.proposal?.id);
    return current && !current.withdrawn && !current.submitted && current.scheduledAt === undefined
      ? [{ job: r.job, base: hashCommandInput({ current }), proposed: hydrateDraft(r.proposal) }]
      : [];
  });
}

function manualSource(data: string) {
  const source = recapSource(data);
  if (!source) return undefined;
  const payload: unknown = JSON.parse(data);
  if (Trigger.is(payload) && payload.manual) return { source, keepOriginal: SeparateDraft.is(payload) && payload.article.keepOriginal };
}

interface Expected {
  readonly bot?: string;
  readonly id?: string;
  readonly at?: number;
}

function recapDraft(source: RecapSource, article: RecapArticleItem, seed: PostDraft, at: number, view: View): PostDraft {
  const suffix = article.lang || article.edition || "article";
  const id = `recap-${source.id}-${suffix}`;
  const slideRef = source.from[1] ?? source.from[0];
  const blocks = article.blocks.map((b, i): ArticleBlock => {
    const html = b.kind === "paragraph" && b.text ? recapBoldHtml(b.text, b.marks) : undefined;
    const p =
      b.kind === "image"
        ? ((b.cid
            ? (source.pictures.find((item) => item.cid === b.cid && (b.slide === undefined || item.slide === b.slide)) ??
              source.pictures.find((item) => item.cid === b.cid))
            : undefined) ?? (b.slide !== undefined ? source.pictures.find((item) => item.slide === b.slide) : undefined))
        : undefined;
    const promoted = b.kind === "image" && !p && b.cid ? article.blobs?.find((item) => item.cid === b.cid) : undefined;
    const alt = b.alt?.trim() || b.caption || promoted?.alt;
    const media = p
      ? { cid: p.cid, mime: p.mime, size: p.size, origin: "archive" as const, fromRef: p.ref, ...(alt ? { alt } : {}) }
      : promoted
        ? {
            cid: promoted.cid,
            mime: promoted.mime,
            ...(promoted.size !== undefined ? { size: Number(promoted.size) } : {}),
            origin: "archive" as const,
            ...(slideRef ? { fromRef: slideRef } : {}),
            ...(alt ? { alt } : {}),
          }
        : b.kind === "image" && b.cid
          ? {
              cid: b.cid,
              mime: b.mime ?? "image/jpeg",
              ...(b.size !== undefined ? { size: b.size } : {}),
              origin: "archive" as const,
              ...(slideRef ? { fromRef: slideRef } : {}),
              ...(alt ? { alt } : {}),
            }
          : undefined;
    return {
      id: `block-${i}`,
      kind: b.kind,
      ...(b.kind === "image" && b.cover !== undefined ? { cover: b.cover } : {}),
      ...(b.text ? { text: b.text } : {}),
      ...(html ? { html } : {}),
      ...(b.caption ? { caption: b.caption } : {}),
      ...(b.timeLabel ? { timeLabel: b.timeLabel } : {}),
      ...(b.level ? { level: b.level } : {}),
      ...(b.cite ? { cite: b.cite } : {}),
      ...(p?.slide ? { slide: p.slide } : b.slide ? { slide: b.slide } : {}),
      ...(media ? { media } : {}),
    };
  });
  const creator = article.workKind === "article" ? [] : recapSpeakerCredits(article.speakers, view);
  const draft: PostDraft = {
    ...seed,
    ...(article.workKind ? { workKind: article.workKind } : {}),
    ...(creator.length && !seed.creator?.length ? { creator } : {}),
    id,
    format: "article",
    lang: article.lang,
    title: article.title,
    ...(article.subtitle ? { subtitle: article.subtitle } : {}),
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
    agent?: () => PostCtx["svc.agent"];
    seed: (at: number) => PostDraft;
    drafts: () => readonly PostDraft[];
    receipts: () => ReadonlyMap<string, Receipt>;
    accept: (drafts: readonly PostDraft[], receipt: Receipt) => void;
  },
) {
  let checked: { key: string; until: number } | undefined;
  let unrelated = new Map<string, number>();
  let tail = Promise.resolve();
  const queued = new Map<string, Promise<void>>();

  const receive = async (requested?: string) => {
    const view = ctx.city.now();
    const viewer = view.me,
      city = view.did;
    const agent = opts.agent ? opts.agent() : ctx["svc.agent"];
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
      if (r.city !== city || r.viewer !== viewer || r.owner !== viewer) continue;
      if (r.pending) wanted.set(r.job, { id: r.version ?? r.recap });
      else {
        known.add(r.job);
        for (const job of r.retries ?? []) known.add(job);
      }
    }
    if (requested && !known.has(requested) && !wanted.has(requested)) wanted.set(requested, {});

    if (scan && !requested) {
      const result = await agent.call("list", { owner: viewer, limit: JOB_LIMIT }).catch(() => undefined);
      if (!current()) return;
      const unchanged = new Map<string, number>();
      for (const summary of result?.jobs ?? []) {
        if (
          summary.owner !== viewer ||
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
        wanted.set(summary.job, { bot: summary.bot, at, ...(id ? { id } : {}) });
      }
      unrelated = unchanged;
      if (result) checked = { key, until: ctx.clock.now() + REFRESH_MS };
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
        owner !== viewer ||
        (expected.bot && result.bot !== expected.bot) ||
        result.state !== "done" ||
        result.profile !== "writing"
      )
        continue;
      const trigger = result.events.findLast((e) => e.kind === "routine");
      const editorial = trigger && cityArticle(trigger.data);
      if (editorial && requested !== job) continue;
      const auto: { language: string; signature: string } | undefined = editorial
        ? { language: editorial.language, signature: hashCommandInput({ cityEditorial: true, city, viewer, bot: result.bot }) }
        : trigger && automaticArticle(trigger.data);
      const manual: ReturnType<typeof manualSource> = auto ? undefined : manualSource(trigger?.data ?? "");
      const source: RecapSource | undefined = auto && trigger ? recapSource(trigger.data) : manual?.source;
      if (source?.reviewOnly) {
        const done = result.events.findLast((e) => e.kind === "done");
        if (!coordinator || (!auto && requested !== job) || !done || !trigger || Number(done.seq) <= Number(trigger.seq)) continue;
        const proof: unknown = JSON.parse(done.data);
        if (!Verified.is(proof) || !proof.verified) continue;
      }
      if (!source && expected.at !== undefined) unrelated.set(job, expected.at);
      if (!source || (expected.id && source.id !== expected.id)) continue;
      const articles = recapArticles(result.deliverables ?? [], source);
      if (!articles?.length || (auto && (articles.length !== 1 || articles[0]?.lang !== auto.language))) continue;
      const independent: string | undefined = manual?.keepOriginal ? hashCommandInput({ viewer, city, job }) : undefined;
      const identity: string | undefined =
        articles.length === 1
          ? (independent ??
            hashCommandInput({
              viewer,
              city,
              event: source.event,
              ...(auto ? { bot: result.bot, rule: auto.signature } : {}),
              recording: source.replacement?.original ?? source.from[0],
              lang: articles[0]?.lang,
            }))
          : undefined;
      const firstKey: string = independent?.slice(0, 32) ?? (identity && source.reviewOnly ? identity.slice(0, 32) : source.id);
      const previous: Receipt | undefined =
        (identity && [...opts.receipts().values()].find((r) => r.identity === identity)) || opts.receipts().get(firstKey);
      const at = Number(result.deliverables?.at(-1)?.createdAt ?? expected.at ?? ctx.clock.now());
      const recap = previous?.recap ?? firstKey;
      const slot = `recap-${recap}`;
      if (
        previous &&
        (previous.viewer !== viewer ||
          previous.city !== city ||
          (previous.owner ?? city) !== owner ||
          (previous.pending && previous.job !== job))
      )
        continue;
      const candidate = identity && articles[0] ? recapDraft({ ...source, id: recap }, articles[0], opts.seed(at), at, view) : undefined;
      const changedRequest =
        source.reviewOnly &&
        candidate &&
        previous?.original &&
        hashCommandInput(fingerprint(candidate)) !== hashCommandInput(previous.original);
      const revising =
        previous &&
        !previous.pending &&
        identity &&
        previous.identity === identity &&
        previous.original &&
        (previous.version !== source.id || changedRequest) &&
        (previous.received ?? 0) <= at;
      if (previous && !previous.pending && !revising) {
        if (!visible(previous, view)) continue;
        const linked = { ...previous, retries: [...(previous.retries ?? []), job].slice(-JOB_LIMIT) };
        await Imports.put(ctx.data, slot, linked);
        if (current()) opts.accept([], linked);
        continue;
      }
      const receipt: Receipt = {
        recap,
        city,
        viewer,
        job,
        owner,
        version: source.id,
        ...(auto ? { autoBot: result.bot, autoRule: auto.signature } : {}),
        received: at,
        ...(source.recording ? { recording: source.recording } : {}),
        ...(identity ? { identity } : {}),
        ...(editorial && candidate ? { editorialEdition: editorialEdition(candidate) } : {}),
        ...(previous && previous.job !== job ? { retries: [...(previous.retries ?? []), previous.job].slice(-JOB_LIMIT) } : {}),
      };
      const existing = new Map((await DraftStore.list(ctx.data)).map((d) => [d.key, hydrateDraft(d.value)]));
      if (!current()) return;
      if (source.reviewOnly && identity) {
        const fetched = new Set<string>();
        let complete = true;
        for (const block of articles[0]?.blocks ?? []) {
          if (block.kind !== "image" || !block.cid || fetched.has(block.cid)) continue;
          if (!current()) return;
          const image = await ctx.files.read(block.cid).catch(() => undefined);
          const size = source.pictures.find((p) => p.cid === block.cid)?.size ?? block.size;
          if (!image?.byteLength || (size !== undefined && size !== image.byteLength)) {
            complete = false;
            break;
          }
          fetched.add(block.cid);
        }
        if (!current()) return;
        if (!complete) {
          checked = undefined;
          continue;
        }
      }
      if (!revising) {
        const staging = { ...receipt, pending: true };
        await Imports.put(ctx.data, slot, staging);
        if (!current()) return;
        opts.accept([], staging);
      }
      const fresh: PostDraft[] = [];
      let confirmed = receipt;
      for (const article of articles) {
        const draft = candidate ?? recapDraft({ ...source, id: recap }, article, opts.seed(at), at, view);
        if (identity) confirmed = { ...confirmed, original: fingerprint(draft) };
        const stored = existing.get(draft.id);
        let next = stored ?? draft;
        if (revising && previous?.original) {
          if (!stored || stored.withdrawn || stored.submitted || stored.scheduledAt !== undefined || stored.outcomes?.length) continue;
          const live = opts.drafts().find((d) => d.id === draft.id);
          if (!live || hashCommandInput({ live }) !== hashCommandInput({ live: stored })) throw new Error("Draft changed. Try again.");
          const { merged, conflict } = mergeArticle(stored, draft, previous.original);
          if (conflict || previous.proposal) confirmed = { ...confirmed, proposal: storedDraft(merged) };
          else next = merged;
        }
        if (!current()) return;
        if (next !== stored) await DraftStore.put(ctx.data, next.id, storedDraft(next));
        const saved = (await DraftStore.list(ctx.data)).find((d) => d.key === next.id);
        if (!saved || hashCommandInput(fingerprint(hydrateDraft(saved.value))) !== hashCommandInput(fingerprint(next)))
          throw new Error("Draft readback failed.");
        fresh.push(hydrateDraft(saved.value));
      }
      if (!current()) return;
      if (fresh.length !== articles.length) continue;
      await Imports.put(ctx.data, slot, confirmed);
      if (!current()) return;
      opts.accept(fresh, confirmed);
    }
  };

  const start = (job?: string) => {
    const key = job ?? "";
    const running = queued.get(key);
    if (running) return running;
    const op = tail
      .then(() => (opts.active() ? receive(job) : undefined))
      .catch(() => {
        checked = undefined;
      })
      .finally(() => {
        queued.delete(key);
      });
    queued.set(key, op);
    tail = op;
    return op;
  };
  return async (
    job?: string,
    edition?: string,
    wait = false,
    decision?: { choice: "keep" | "apply"; base: string },
  ): Promise<{ draftId?: string }> => {
    await opts.ready;
    if (!opts.active()) return {};
    const view = ctx.city.now();
    const lookup = () => job && [...opts.receipts().values()].find((r) => visible(r, view) && (r.job === job || r.retries?.includes(job)));
    let match = lookup();
    if (!decision) {
      const pending = match ? undefined : start(job);
      if (wait && job && !match) {
        await pending;
        match = lookup();
      }
    }
    if (!match || !opts.active() || !visible(match, ctx.city.now())) return {};
    if (decision) {
      const { proposal, ...resolved } = match;
      const current = opts.drafts().find((d) => d.id === proposal?.id);
      if (
        !proposal ||
        match.job !== job ||
        !current ||
        current.submitted ||
        current.withdrawn ||
        current.scheduledAt !== undefined ||
        current.outcomes?.length ||
        hashCommandInput({ current }) !== decision.base
      )
        throw new Error("Review the current draft first.");
      const fresh: PostDraft[] = [];
      if (decision.choice === "apply") {
        const draft = hydrateDraft(proposal);
        await DraftStore.put(ctx.data, draft.id, proposal);
        fresh.push(draft);
      }
      if (!opts.active() || !visible(match, ctx.city.now())) return {};
      await Imports.put(ctx.data, `recap-${match.recap}`, resolved);
      if (opts.active() && visible(match, ctx.city.now())) opts.accept(fresh, resolved);
    }
    const prefix = `recap-${match.recap}-`;
    const draft = (suffix: string) => opts.drafts().find((d) => d.id === `${prefix}${suffix}` && !d.withdrawn);
    const anyMatch = opts.drafts().find((d) => d.id.startsWith(prefix) && !d.withdrawn);
    const draftId = (edition ? draft(edition) : (draft("zh-Hans") ?? draft("en") ?? draft("story") ?? anyMatch))?.id;
    return draftId ? { draftId } : {};
  };
}
