import {
  local,
  RECAP_BOT,
  RECAP_TASK_PREFIX,
  type RecapEdition,
  type RecapSource,
  recapDelay,
  recapEditions,
  recapSource,
  s,
} from "@pol/app-kit";
import { articleToThreadSegments } from "./article.ts";
import type { ArticleBlock, PostDraft } from "./model.ts";
import { cleanDraft, DraftStore, hydrateDraft, storedDraft } from "./pod-store.ts";
import type { PostCtx } from "./studio.ts";

const Imports = local("post/slot", s.object({ recap: s.text(64), job: s.text(160), city: s.text(600), viewer: s.text(600) }));

function recapDraft(source: RecapSource, edition: RecapEdition & { title: string }, seed: PostDraft, at: number): PostDraft {
  const id = `recap-${source.id}-${edition.edition}`;
  const blocks = edition.blocks.map((b, i): ArticleBlock => {
    const p = b.kind === "image" ? source.pictures.find((p) => p.cid === b.cid) : undefined;
    return {
      id: `block-${i}`,
      kind: b.kind,
      ...(b.text ? { text: b.text } : {}),
      ...(b.caption ? { caption: b.caption } : {}),
      ...(b.timeLabel ? { timeLabel: b.timeLabel } : {}),
      ...(b.level ? { level: b.level } : {}),
      ...(b.cite ? { cite: b.cite } : {}),
      ...(p?.slide ? { slide: p.slide } : b.slide ? { slide: b.slide } : {}),
      ...(p
        ? { media: { cid: p.cid, mime: p.mime, size: p.size, origin: "archive", fromRef: p.ref, ...(b.caption ? { alt: b.caption } : {}) } }
        : {}),
    };
  });
  const draft: PostDraft = {
    ...seed,
    id,
    format: "article",
    title: edition.title,
    ...(edition.lead ? { lead: edition.lead } : {}),
    blocks,
    event: source.event,
    from: source.from,
    targets: [],
    updatedAt: at,
  };
  return cleanDraft({ ...draft, segments: articleToThreadSegments(draft, at) }, at);
}

export function recapInbox(
  ctx: PostCtx,
  opts: {
    ready: Promise<void>;
    active: () => boolean;
    seed: (at: number) => PostDraft;
    drafts: () => readonly PostDraft[];
    accept: (drafts: readonly PostDraft[]) => void;
  },
) {
  let pending: Promise<number> | undefined;
  let checked = "";
  const receive = async () => {
    const view = ctx.city.now();
    const viewer = view.me,
      city = view.did;
    const agent = ctx["svc.agent"];
    if (!agent || !viewer || !city || !view.roles.includes("coordinator")) return 0;
    const current = () => {
      const v = ctx.city.now();
      return opts.active() && v.me === viewer && v.did === city && v.roles.includes("coordinator");
    };
    await opts.ready;
    if (!current()) return 0;
    const scope = { owner: city, bot: RECAP_BOT };
    const state = await agent.call("routine-list", scope).catch(() => undefined);
    if (!current()) return 0;
    const routine = state?.routines?.find((r) => r.owner === city && r.bot === RECAP_BOT && recapDelay(r.schedule) !== undefined);
    const last = routine?.lastStatus === "done" ? routine.lastJob : undefined;
    const imports = (await Imports.list(ctx.data)).filter((i) => i.value.city === city && i.value.viewer === viewer);
    const key = JSON.stringify([viewer, city, routine?.id, last]);
    if (!current() || (state?.routines && checked === key && (!last || imports.some((i) => i.value.job === last)))) return 0;
    const { jobs } = await agent.call("list", { ...scope, limit: 100 });
    const seen = new Set(imports.map((i) => i.value.recap));
    const wanted = new Map<string, string | undefined>();
    if (last && !imports.some((i) => i.value.job === last)) wanted.set(last, undefined);
    for (const summary of jobs) {
      if (
        summary.owner !== city ||
        summary.bot !== RECAP_BOT ||
        summary.state !== "done" ||
        summary.profile !== "writing" ||
        summary.deliverableCount !== 2 ||
        !summary.ask.startsWith(RECAP_TASK_PREFIX)
      )
        continue;
      const id = summary.ask.slice(RECAP_TASK_PREFIX.length).split("]", 1)[0];
      if (id && !seen.has(id)) wanted.set(summary.job, id);
    }
    let added = 0;
    let complete = true;
    for (const [job, id] of wanted) {
      if (!current()) return added;
      const result = await agent.call("get", { job }).catch(() => undefined);
      if (!result) {
        complete = false;
        continue;
      }
      if (!current()) return added;
      if (
        result.job !== job ||
        result.owner !== city ||
        result.bot !== RECAP_BOT ||
        result.state !== "done" ||
        result.tainted !== false ||
        result.profile !== "writing"
      )
        continue;
      const source = recapSource(result.events.find((e) => e.kind === "routine")?.data ?? "");
      if (!source || (id && source.id !== id) || seen.has(source.id)) continue;
      const pair = recapEditions(result.deliverables ?? [], source);
      if (!pair) continue;
      const at = Number(jobs.find((j) => j.job === job)?.updatedAt ?? routine?.lastRunAt ?? ctx.clock.now());
      const existing = new Map((await DraftStore.list(ctx.data)).map((d) => [d.key, d.value]));
      const fresh: PostDraft[] = [];
      for (const edition of [pair.story, pair.manuscript]) {
        if (!current()) return added;
        const draft = recapDraft(source, edition, opts.seed(at), at);
        if (opts.drafts().some((saved) => saved.id === draft.id)) continue;
        const stored = existing.get(draft.id);
        if (!stored) await DraftStore.put(ctx.data, draft.id, storedDraft(draft));
        fresh.push(stored ? hydrateDraft(stored) : draft);
      }
      if (!current()) return added;
      await Imports.put(ctx.data, `recap-${source.id}`, { recap: source.id, city, viewer, job });
      if (!current()) return added;
      if (fresh.length) opts.accept(fresh);
      seen.add(source.id);
      added += fresh.length;
    }
    if (complete && current()) checked = key;
    return added;
  };
  return async (job?: string): Promise<{ draftId?: string }> => {
    pending ??= receive().finally(() => {
      pending = undefined;
    });
    void pending.catch(() => {});
    if (!job || !opts.active()) return {};
    const rows = await Imports.list(ctx.data);
    const view = ctx.city.now();
    if (!opts.active() || !view.roles.includes("coordinator")) return {};
    const match = rows.find((i) => i.value.job === job && i.value.city === view.did && i.value.viewer === view.me);
    if (!match) return {};
    const prefix = `recap-${match.value.recap}-`;
    const draftId = [`${prefix}story`, `${prefix}manuscript`].find((k) => opts.drafts().some((d) => d.id === k && !d.withdrawn));
    return draftId ? { draftId } : {};
  };
}
