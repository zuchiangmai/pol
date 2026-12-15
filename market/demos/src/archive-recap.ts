import {
  type ActionOutcome,
  compileManuscript,
  type Infer,
  type ManuscriptPara,
  manuscriptMarkdown,
  type RecapArticleItem,
  type RecapEdition,
  type RecapSource,
  readRecapEdition,
  recapArticles,
  recapBlockId,
  recapSource,
  s,
  translationLang,
} from "@pol/app-kit";
import { recordPluginActionReceipt } from "./adopt.ts";
import { coordinatorForbiddenOutcome, type DemosCtx } from "./bus.ts";
import {
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  parseBodyJson,
  previewDeliverable,
  resolveBotConnectedPlugins,
} from "./model.ts";
import { reviewWrite, writeConflict } from "./operations.ts";

export const archiveRecapArgs = s.object({
  job: s.doc(s.text(120), "Completed event-writing task"),
  deliverableId: s.doc(s.text(120), "The reviewed article in that task, not the transcript"),
  lang: s.doc(s.text(35), "Language of the article"),
});
export const archivedRecap = s.object({
  id: s.text(64),
  code: s.text(64),
  channelId: s.text(64),
  href: s.text(512),
  created: s.boolean(),
  pending: s.boolean(),
  articleCreated: s.boolean(),
  lang: s.text(35),
  sections: s.int(),
});
export type ArchiveRecapInput = Infer<typeof archiveRecapArgs>;
export type ArchiveRecapResult = Infer<typeof archivedRecap>;

function timestamp(label: string) {
  if (!/^\d{1,3}(?::[0-5]\d){1,2}$/.test(label)) return;
  return label.split(":").reduce((seconds, part) => seconds * 60 + Number(part), 0) * 1000;
}

function spokenLines(manuscript: RecapEdition) {
  if (!manuscript.verbatim) return;
  const times = manuscript.cueTimes;
  let i = 0;
  const lines: { t: number; d: number; sp: string; text: string }[] = [];
  for (const block of manuscript.blocks) {
    if (block.kind !== "paragraph" || !block.text) continue;
    for (const row of block.text.split("\n")) {
      const match = /^\[([0-9:]+)\](?: \(#\d+\))? (?:(.{1,200}?) · )?(.+)$/.exec(row);
      const last = lines.at(-1);
      if (!match) {
        if (!last) return;
        last.text += row;
        continue;
      }
      const clock = timestamp(match[1] ?? "");
      const t = times ? times[i++] : clock;
      const d = times ? times[i++] : 0;
      if (
        clock === undefined ||
        t === undefined ||
        d === undefined ||
        d < 0 ||
        Math.floor(t / 1000) * 1000 !== clock ||
        (last && t < last.t)
      )
        return;
      const text = match[3]?.trim();
      if (!text) return;
      if (last && last.t === t) last.text += ` ${text}`;
      else lines.push({ t, d, sp: match[2] ?? "", text });
    }
  }
  return lines.length && (!times || i === times.length) ? lines : undefined;
}

function articleCaptions(articles: readonly RecapArticleItem[], maxMs: number | undefined) {
  const withCaptions = articles.find((a) => a.captions?.length);
  if (!withCaptions?.captions?.length) return;
  let prev = 0;
  const out: { t: number; d: number; sp: string; text: string }[] = [];
  for (const line of withCaptions.captions) {
    if (line.t < prev || (maxMs !== undefined && line.t > maxMs)) return null;
    const d = line.d ?? 0;
    if (d < 0 || !line.text.trim()) return null;
    prev = line.t;
    out.push({ t: line.t, d, sp: line.sp ?? "", text: line.text.trim() });
  }
  return out;
}

type Section = { title: string; slide: number; t: number; paragraphs: ManuscriptPara[] };

function archiveArticle(source: RecapSource, story: RecapArticleItem, lang: string) {
  const [recording, slides] = source.from;
  const title = story.title.trim().replace(/\s+/gu, " ");
  const hasSlides = source.pictures.some((p) => p.ref === slides && p.slide) || Boolean(source.presentationFile);
  if (
    !source.recordingParts?.length ||
    !source.presentation ||
    !recording ||
    !slides ||
    !hasSlides ||
    (!source.transcript && !source.audio) ||
    !title ||
    title.length > 200
  )
    return;
  const sections: Section[] = [];
  const photos = new Map<string, string>();
  let cover: string | undefined;
  let lead = story.lead?.trim().replace(/\s+/gu, " ");
  let time = 0;
  const blobCids = new Set((story.blobs ?? []).filter((b) => b.mime.startsWith("image/")).map((b) => b.cid));
  const isSourceUrl = (value: string | undefined) => /^https?:\/\/\S+$/iu.test(value?.trim() ?? "");
  for (const [index, block] of story.blocks.entries()) {
    if (block.kind === "divider") continue;
    const text = block.text?.trim().replace(/\s+/gu, " ");
    if (text && text.length > 4000) return;
    const stamp = block.timeLabel !== undefined ? timestamp(block.timeLabel) : undefined;
    if (block.timeLabel !== undefined && (stamp === undefined || stamp > (source.durationMs ?? Infinity))) return;
    const picture =
      block.kind === "image"
        ? source.pictures.find((p) => p.cid === block.cid && (block.slide === undefined || block.slide === p.slide))
        : undefined;
    const promotedSlide =
      block.kind === "image" && !picture && block.cid && blobCids.has(block.cid) && block.slide !== undefined && block.slide >= 1
        ? block.slide
        : undefined;
    if (block.slide !== undefined && (block.slide < 1 || block.slide > Math.max(2000, source.slideCount ?? 2000))) return;
    if (block.kind === "image" && !picture && promotedSlide === undefined) return;
    if (picture?.slide && picture.ref !== slides) return;
    if (picture && !picture.slide) {
      photos.set(recapBlockId(picture.ref), picture.cid);
      if (block.cover) {
        cover = picture.ref;
        continue;
      }
    }
    if (
      !lead &&
      block.kind === "paragraph" &&
      text &&
      !isSourceUrl(text) &&
      sections.length === 0 &&
      story.blocks
        .slice(index + 1)
        .some((next) => next.kind === "quote" || (next.kind === "paragraph" && Boolean(next.text?.trim()) && !isSourceUrl(next.text)))
    ) {
      lead = text;
      continue;
    }
    let section = sections.at(-1);
    if (block.kind === "heading" && text) {
      if (text.length > 200) return;
      const first = story.blocks.slice(index + 1).find((next) => next.kind !== "image" && next.kind !== "divider");
      const timed = first?.kind === "paragraph" || first?.kind === "quote" ? first : undefined;
      const slide = block.slide ?? timed?.slide;
      const at =
        stamp ??
        (timed?.timeLabel ? timestamp(timed.timeLabel) : undefined) ??
        (slide ? source.flips?.find((f) => f.page === slide)?.t : undefined);
      const before =
        section && sections.length === 1 && section.paragraphs.every((p) => p.kind === "figure") ? sections.pop()?.paragraphs : undefined;
      const isSub = block.level === 3 && Boolean(section);
      if (!isSub && (before || !section || section.paragraphs.some((p) => p.kind !== "figure"))) {
        time = at !== undefined && at >= time ? at : time;
        sections.push({ title: text, slide: slide ?? 0, t: time, paragraphs: before ?? [] });
      } else if (section) {
        section.paragraphs.push({ t: time, kind: "sub", text });
      }
      continue;
    }
    if (!section) {
      time = stamp ?? 0;
      section = { title: lang.startsWith("zh") ? "引言" : "Introduction", slide: block.slide ?? 0, t: time, paragraphs: [] };
      sections.push(section);
    }
    if (stamp !== undefined && stamp >= time) time = stamp;
    if (!section.slide && block.slide) section.slide = block.slide;
    if (picture || promotedSlide !== undefined) {
      const slideNum = picture?.slide ?? promotedSlide;
      if (!section.slide && slideNum) section.slide = slideNum;
      const caption = block.caption?.trim().replace(/\s+/gu, " ") || title;
      if (slideNum) {
        section.paragraphs.push({
          kind: "figure",
          text: caption,
          t: time,
          slide: slideNum,
        });
      } else if (picture) {
        section.paragraphs.push({
          kind: "figure",
          text: caption,
          t: time,
          photo: recapBlockId(picture.ref),
        });
      }
    } else if (text) {
      section.paragraphs.push({
        text,
        t: time,
        ...(block.kind === "quote"
          ? { kind: "quote" as const, ...(block.cite ? { cite: block.cite.trim().replace(/\s+/gu, " ") } : {}) }
          : {}),
      });
    }
  }
  if (!lead || !sections.length || sections.some((sec) => !sec.paragraphs.some((p) => p.kind !== "figure"))) return;
  const markdown = manuscriptMarkdown({ title, lead, sections });
  const check = compileManuscript(markdown);
  if (
    !check ||
    check.sections.length !== sections.length ||
    check.sections.some((sec, i) => sec.paragraphs.length !== sections[i]?.paragraphs.length)
  )
    return;
  return {
    channel: source.event,
    slides,
    recording,
    lang,
    markdown,
    ...(cover ? { cover } : {}),
    expect: {
      slides: source.presentation,
      ...(source.slideCount ? { pages: source.slideCount } : {}),
      ...(source.transcript ? { transcript: source.transcript } : {}),
      ...(source.durationMs ? { durationMs: source.durationMs } : {}),
      parts: source.recordingParts,
      photos: [...photos].map(([id, cid]) => ({ id, cid })),
    },
  };
}

export async function archiveVerifiedRecap(opts: {
  ctx: DemosCtx;
  input: ArchiveRecapInput;
  snapshot: () => DemosSnapshot;
  task: () => DemosTaskDetail | undefined;
  onLocalReceipt: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<ArchiveRecapResult>> {
  const { ctx, input } = opts;
  const task = opts.task();
  const agent = ctx["svc.agent"];
  const bus = ctx.commandBus;
  const { city, me } = opts.snapshot();
  if (!task || task.job !== input.job || task.scope !== "self" || task.owner !== me || task.tainted || task.state !== "done")
    return writeConflict();
  const allowed = () => {
    const state = opts.snapshot();
    const bot = state.bots.find((b) => b.id === task.bot);
    return (
      state.canManageCity &&
      !state.cityClosed &&
      state.me === me &&
      state.city === city &&
      !!bot &&
      bot.scope === "self" &&
      resolveBotConnectedPlugins(bot, state.plugins, state.disabledPlugins).includes("archive")
    );
  };
  if (!allowed()) return coordinatorForbiddenOutcome();
  if (!agent || !bus)
    return { ok: false, error: { code: "unavailable", retryable: true, messageKey: "Connect to the city to add this article." } };
  const remote = await agent.call("get", { job: input.job, after: 0 }).catch(() => undefined);
  if (!remote) return { ok: false, error: { code: "offline", retryable: true, messageKey: "Connect to the city to add this article." } };
  if (
    !allowed() ||
    opts.task() !== task ||
    remote.bot !== task.bot ||
    remote.job !== task.job ||
    remote.owner !== me ||
    remote.profile !== "writing" ||
    remote.tainted !== false ||
    remote.state !== "done"
  )
    return writeConflict();
  const trigger = remote.events.findLast((e) => e.kind === "routine");
  const done = remote.events.findLast((e) => e.kind === "done");
  if (
    !trigger ||
    !done ||
    done.seq <= trigger.seq ||
    parseBodyJson(done.data)?.verified !== true ||
    task.events.findLast((e) => e.kind === "routine")?.data !== trigger.data
  )
    return writeConflict();
  const source = recapSource(trigger.data);
  const items = remote.deliverables ?? [];
  const draft = items.find((i) => i.id === input.deliverableId);
  const articles = source && recapArticles(items, source);
  const matched = articles?.find((a) => a.deliverableId === input.deliverableId);
  if (
    !source ||
    !draft ||
    !articles ||
    !matched ||
    items.some(
      (d) =>
        !task.deliverables.some(
          (t) => t.id === d.id && t.kind === d.kind && t.body === d.body && t.title === d.title && t.summary === d.summary,
        ),
    )
  )
    return writeConflict();
  const lang = translationLang(input.lang);
  const selected = task.deliverables.find((d) => d.id === draft.id);
  const preview = selected && previewDeliverable(selected);
  if (preview?.kind !== "post_article") return writeConflict();
  if (!source.recordingParts?.length || !source.presentation)
    return {
      ok: false,
      error: { code: "conflict", retryable: false, messageKey: "Refresh the event materials before adding this article." },
    };
  const args = archiveArticle(source, { ...matched, title: preview.title, lead: preview.lead }, lang);
  if (!args)
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Check the article, slide numbers and recording times." } };
  const directCaptions = articleCaptions(articles, source.durationMs);
  if (directCaptions === null)
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Check the article, slide numbers and recording times." } };
  let captions = directCaptions;
  if (!captions) {
    const legacyVerbatim = items
      .map((item) => (item.kind === "post_article" ? readRecapEdition(item.body, source, item.blobs) : undefined))
      .find((ed) => ed?.verbatim);
    if (legacyVerbatim) {
      captions = spokenLines(legacyVerbatim);
      if (!captions)
        return {
          ok: false,
          error: { code: "invalid", retryable: false, messageKey: "Check the article, slide numbers and recording times." },
        };
    }
  }
  const outcome = await bus
    .invoke("archive", "composeArticle", { ...args, ...(captions ? { captions } : {}) }, { confirmed: true })
    .catch(() => undefined);
  if (!outcome) return reviewWrite();
  if (!outcome.ok) return outcome;
  const saved = outcome.data;
  if (
    !archivedRecap.is(saved) ||
    saved.channelId !== recapBlockId(source.event) ||
    saved.lang !== lang ||
    saved.sections < 1 ||
    !/^[0-9a-f]{10,64}$/.test(saved.code) ||
    !saved.id.startsWith(saved.code) ||
    saved.href !== `/archive/b/${saved.code}?article=${lang}` ||
    !allowed() ||
    opts.task() !== task
  )
    return reviewWrite();
  if (saved.pending) return { ok: true, data: saved };
  await recordPluginActionReceipt({
    data: ctx.data,
    city: ctx.city.source.getSnapshot(),
    now: ctx.clock.now(),
    job: task.job,
    bot: task.bot,
    role: task.role,
    scope: "self",
    deliverableId: draft.id,
    title: preview.title,
    targetKeys: ["archive.composeArticle", saved.href],
    onLocalReceipt: opts.onLocalReceipt,
  });
  return { ok: true, data: saved };
}
