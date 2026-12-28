import {
  type ActionOutcome,
  type AppCommandBus,
  type AppServices,
  hashCommandInput,
  type ReliableOutbox,
  recapSource,
  record,
  s,
} from "@pol/app-kit";
import type { CityView } from "@pol/contract/city";
import { blobRef, type ValueMap } from "@pol/zu";
import { draftAgentCredit } from "./archive-recap.ts";
import {
  type AdoptTarget,
  archiveDeckCid,
  archiveEntries,
  type DemosDeliverable,
  type DemosReceipt,
  type DemosScope,
  type DemosTaskDetail,
  defaultTargetFor,
  deliverableLangOf,
  deliverableToCleanArticleText,
  deliverableWorkOf,
  isAdoptTarget,
  isAgentRole,
  isDeliverableKind,
  isDemosReceiptTarget,
  isPlainRecord,
  parseBodyJson,
  previewDeliverable,
  workEditionsOf,
} from "./model.ts";
import { type DemosOutboxMeta, reviewWrite, submitDeviceWrite, writeConflict } from "./outbox-sync.ts";
import { savedTimeoutDraft } from "./recovery.ts";
import { HISTORY_VERSION, LOCAL_RECEIPTS_STORE_TYPE } from "./storage.ts";
import { actionReceiptKey, Receipts, receiptKeyOf } from "./units.ts";

export { LOCAL_RECEIPTS_STORE_TYPE } from "./storage.ts";

type SlideJpeg = { readonly bytes: Uint8Array; readonly width: number; readonly height: number };
interface SlideDeck {
  readonly count: number;
  renderSlideJpeg(page: number, width: number): Promise<SlideJpeg | undefined>;
  close(): void;
}

export interface SlideSource {
  readonly read: (cid: string) => Promise<Uint8Array | undefined>;
  readonly open: (bytes: Uint8Array) => Promise<SlideDeck | undefined>;
  readonly store: (image: SlideJpeg) => Promise<unknown>;
}

interface RenderedSlideFigure {
  readonly slide: number;
  readonly cid: string;
  readonly type: string;
  readonly size: number;
  readonly w: number;
  readonly h: number;
  readonly bytes: Uint8Array;
}

const InspectedArchiveResponse = s.object({
  inspection: s.object({
    standalone: s.boolean(),
    targetCount: s.int(),
    slidePages: s.array(s.int(), 80),
  }),
});

const InspectedPostResponse = s.object({
  inspection: s.object({
    standalone: s.boolean(),
    slot: s.optional(s.string(80)),
    slidePages: s.array(s.int(), 80),
  }),
});

const AdoptedDestinationResponse = s.object({
  keys: s.array(s.text(200), 80),
  standalone: s.boolean(),
});

const BulletinNoticeBodySchema = s.object({
  title: s.optional(s.text(80)),
  text: s.string(4000),
  pinned: s.optional(s.boolean()),
});

const BulletinNotices = record("notice/post", BulletinNoticeBodySchema);

export interface AdoptResult {
  readonly adopted: true;
  readonly job: string;
  readonly deliverableId: string;
  readonly target: AdoptTarget;
  readonly keys: readonly string[];
  readonly receiptKey?: string;
}

function serializeLocalReceipt(receipt: DemosReceipt, cityDid: string): ValueMap {
  return {
    historyVersion: HISTORY_VERSION,
    cityDid,
    key: receipt.key,
    cid: receipt.cid,
    by: receipt.by,
    at: receipt.at,
    job: receipt.job,
    deliverableId: receipt.deliverableId,
    ...(receipt.bot !== undefined ? { bot: receipt.bot } : {}),
    role: receipt.role,
    scope: receipt.scope,
    kind: receipt.kind,
    target: receipt.target,
    title: receipt.title,
    ...(receipt.outcome ? { outcome: receipt.outcome } : {}),
    targetKeys: [...receipt.targetKeys],
  };
}

export function parseStoredLocalReceipt(key: string, value: ValueMap): DemosReceipt | undefined {
  if (key.startsWith("operation.") || typeof value.requestId === "string") return undefined;
  const recKey = typeof value.key === "string" && value.key.trim() ? value.key.trim() : key;
  const job = typeof value.job === "string" && value.job.trim() ? value.job.trim() : "";
  const deliverableId = typeof value.deliverableId === "string" && value.deliverableId.trim() ? value.deliverableId.trim() : "";
  if (!recKey || !job || !deliverableId) return undefined;
  const role = isAgentRole(value.role) ? value.role : "general";
  const kind = isDeliverableKind(value.kind) ? value.kind : "report";
  const target = isDemosReceiptTarget(value.target) ? value.target : "post_draft";
  const targetKeys = Array.isArray(value.targetKeys)
    ? value.targetKeys.filter((k): k is string => typeof k === "string" && k.trim() !== "").slice(0, 80)
    : [];
  const bot = typeof value.bot === "string" && value.bot.trim() ? value.bot.trim() : undefined;
  const scope: DemosScope = value.scope === "self" ? "self" : "city";
  return {
    key: recKey,
    cid: typeof value.cid === "string" && value.cid.trim() ? value.cid.trim() : `local:${recKey}`,
    by: typeof value.by === "string" ? value.by : "",
    at: Number(value.at ?? 0),
    pending: false,
    job,
    deliverableId,
    ...(bot !== undefined ? { bot } : {}),
    role,
    scope,
    kind,
    target,
    title: typeof value.title === "string" && value.title.trim() ? value.title : "Deliverable",
    ...(value.outcome === "partial" || value.outcome === "waiting" || value.outcome === "declined" ? { outcome: value.outcome } : {}),
    targetKeys,
  };
}

function savedArchiveText(task: DemosTaskDetail, draft: DemosDeliverable, expectedSource: DemosDeliverable = draft) {
  if (draft.kind !== "archive_batch" || savedTimeoutDraft(task)?.id !== expectedSource.id) return false;
  const body = parseBodyJson(draft.body);
  if (!body || !Object.keys(body).every((key) => ["title", "lead", "lang", "markdown", "items"].includes(key))) return false;
  const items = archiveEntries(body);
  const item = items?.[0];
  return (
    items?.length === 1 &&
    isPlainRecord(item) &&
    item.kind === "text" &&
    Object.keys(item).every((key) => ["kind", "text", "title"].includes(key)) &&
    (item.title === undefined || item.title === draft.title) &&
    draft.title.length <= 120 &&
    typeof item.text === "string" &&
    !!item.text.trim()
  );
}

function prepareBulletinNotice(deliverable: DemosDeliverable) {
  const preview = previewDeliverable(deliverable);
  const original = parseBodyJson(deliverable.body);
  if (!original) return undefined;
  if (preview.kind === "bulletin_notice" || preview.kind === "report") {
    const source = original.text ?? original.markdown;
    if (typeof source !== "string" || !source.trim() || source.trim() !== preview.text) return undefined;
    if (typeof original.title === "string" && original.title.trim() && original.title.trim() !== preview.title) return undefined;
  }
  const text =
    preview.kind === "plugin_actions"
      ? preview.actions.map((action) => `${action.app}.${action.command} ${JSON.stringify(action.args)}`).join("\n")
      : preview.kind === "archive_batch"
        ? preview.items.map((item) => [item.title, item.url, item.text].filter(Boolean).join("\n")).join("\n\n")
        : deliverableToCleanArticleText(deliverable);
  if (!text.trim()) return undefined;
  const title = preview.kind === "bulletin_notice" ? preview.title : deliverable.title.trim();
  const body = {
    ...(title ? { title } : {}),
    text: preview.kind === "bulletin_notice" || preview.kind === "report" ? preview.text : text,
    ...(preview.kind === "bulletin_notice" && preview.pinned ? { pinned: true } : {}),
  };
  return BulletinNotices.fits(body) ? { body, digest: hashCommandInput({ body }) } : undefined;
}

async function renderSlideFigures(
  draft: DemosDeliverable,
  pages: readonly number[],
  source: SlideSource | undefined,
  allowed: () => boolean,
): Promise<RenderedSlideFigure[] | undefined> {
  if (!pages.length) return [];
  const cid = archiveDeckCid(draft);
  if (!source || !cid || !allowed()) return undefined;
  const bytes = await source.read(cid);
  if (!bytes || !allowed()) return undefined;
  const deck = await source.open(bytes);
  if (!deck) return undefined;
  try {
    if (pages.some((n) => !Number.isSafeInteger(n) || n < 1 || n > deck.count)) return undefined;
    const figures: RenderedSlideFigure[] = [];
    for (const slide of pages) {
      if (!allowed()) return undefined;
      const image = await deck.renderSlideJpeg(slide, 1600);
      if (!image?.bytes.length || !allowed()) return undefined;
      const type = "image/jpeg";
      const blob = blobRef(image.bytes, type);
      const stored = await source.store(image);
      if (!isPlainRecord(stored) || stored.cid !== blob.ref.toString() || stored.mime !== type || stored.size !== blob.size || !allowed())
        return undefined;
      figures.push({ slide, cid: stored.cid, type, size: image.bytes.length, w: image.width, h: image.height, bytes: image.bytes });
    }
    return figures;
  } finally {
    deck.close();
  }
}

function bundleWorkEditionsForArchive(
  task: DemosTaskDetail,
  deliverable: DemosDeliverable,
  expectedSource: DemosDeliverable,
): {
  readonly archiveDeliverable: DemosDeliverable;
  readonly bundledEditions: readonly DemosDeliverable[];
} {
  if (deliverable.kind !== "post_article") {
    return { archiveDeliverable: deliverable, bundledEditions: [deliverable] };
  }
  const parsedPrimary = parseBodyJson(deliverable.body);
  if (!parsedPrimary || Array.isArray(parsedPrimary.editions)) {
    return { archiveDeliverable: deliverable, bundledEditions: [deliverable] };
  }
  const override = expectedSource !== deliverable ? { id: expectedSource.id, deliverable } : undefined;
  const sameWork = workEditionsOf(task.deliverables, deliverable, override);
  if (sameWork.length < 2) {
    return { archiveDeliverable: deliverable, bundledEditions: [deliverable] };
  }
  const sharedWork = deliverableWorkOf(deliverable);
  if (!sharedWork) {
    return { archiveDeliverable: deliverable, bundledEditions: [deliverable] };
  }

  let sharedWorkKind: "recap" | "article" | undefined =
    parsedPrimary.workKind === "recap" || parsedPrimary.workKind === "article" ? parsedPrimary.workKind : undefined;
  let sharedEventRef =
    (typeof parsedPrimary.eventRef === "string" && parsedPrimary.eventRef.trim()) ||
    (typeof parsedPrimary.event === "string" && parsedPrimary.event.trim()) ||
    undefined;
  let sharedSpeakers: unknown = parsedPrimary.speakers ?? parsedPrimary.speaker;

  const mergedBlobs: NonNullable<DemosDeliverable["blobs"]>[number][] = [];
  const seenBlobs = new Set<string>();
  const editionsPayload: Record<string, unknown>[] = [];

  for (const ed of sameWork) {
    const edParsed = parseBodyJson(ed.body) ?? {};
    const { editions: _nested, ...rest } = edParsed;
    if (!sharedWorkKind && (rest.workKind === "recap" || rest.workKind === "article")) {
      sharedWorkKind = rest.workKind;
    }
    if (!sharedEventRef) {
      const candidate =
        (typeof rest.eventRef === "string" && rest.eventRef.trim()) || (typeof rest.event === "string" && rest.event.trim()) || undefined;
      if (candidate) sharedEventRef = candidate;
    }
    if (sharedSpeakers === undefined && (rest.speakers !== undefined || rest.speaker !== undefined)) {
      sharedSpeakers = rest.speakers ?? rest.speaker;
    }
    const edBlobs = ed.blobs ?? [];
    for (const blob of edBlobs) {
      const key = `${blob.cid}\0${blob.path}`;
      if (seenBlobs.has(key)) continue;
      seenBlobs.add(key);
      mergedBlobs.push(blob);
    }
    const edTitle = typeof rest.title === "string" && rest.title.trim() ? rest.title.trim() : ed.title;
    const edLang = typeof rest.lang === "string" && rest.lang.trim() ? rest.lang.trim() : deliverableLangOf(ed);
    editionsPayload.push({
      ...rest,
      work: sharedWork,
      title: edTitle,
      lang: edLang,
      ...(ed.summary ? { summary: ed.summary } : {}),
      ...(edBlobs.length > 0 ? { blobs: edBlobs } : {}),
    });
  }

  const archiveDeliverable: DemosDeliverable = {
    ...deliverable,
    body: JSON.stringify({
      ...(sharedWorkKind ? { workKind: sharedWorkKind } : {}),
      work: sharedWork,
      ...(sharedEventRef ? { eventRef: sharedEventRef } : {}),
      ...(sharedSpeakers !== undefined ? { speakers: sharedSpeakers } : {}),
      editions: editionsPayload,
    }),
    ...(mergedBlobs.length > 0 ? { blobs: mergedBlobs } : {}),
  };

  return { archiveDeliverable, bundledEditions: sameWork };
}

export async function adoptDeliverable(input: {
  readonly store: AppServices["store"];
  readonly data: AppServices["data"];
  readonly outbox?: ReliableOutbox<DemosOutboxMeta> | undefined;
  readonly files?: AppServices["files"];
  readonly commandBus?: AppCommandBus;
  readonly city: CityView;
  readonly now: number;
  readonly task: DemosTaskDetail;
  readonly deliverable: DemosDeliverable;
  readonly expectedSource?: DemosDeliverable;
  readonly slides?: SlideSource;
  readonly canUseAssistant?: boolean;
  readonly stillAllowed?: () => boolean;
  readonly target?: AdoptTarget;
  readonly onLocalReceipt?: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<AdoptResult>> {
  const { store, data, city, task, deliverable } = input;
  if (input.target !== undefined && !isAdoptTarget(input.target)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "target",
        retryable: false,
        messageKey: "Choose a valid deliverable and destination.",
      },
    };
  }
  if (deliverable.kind === "plugin_actions" && input.target === undefined) {
    return {
      ok: false,
      error: {
        code: "invalid",
        field: "target",
        retryable: false,
        messageKey: "Run proposed plugin actions via runAction, or choose Post drafts or Archive.",
      },
    };
  }

  const target: AdoptTarget = input.target ?? defaultTargetFor(deliverable.kind);
  const me = city.me ?? "";
  const cityDid = city.did;
  const cityClosed = city.closed !== undefined;
  const isCoordinator = me !== "" && city.holders.coordinator.includes(me);
  const canUseAssistant = isCoordinator || input.canUseAssistant === true;

  if (!me || !cityDid) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Sign in to use Assistant.",
      },
    };
  }
  if (target === "bulletin_notice" && !isCoordinator) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Only coordinators can post to Notices.",
      },
    };
  }
  if (!canUseAssistant || task.scope !== "self" || task.owner !== me) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "Only coordinators can use Assistant.",
      },
    };
  }
  if (target !== "post_draft" && cityClosed) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: "This city is closed to new records.",
        nextStep: "Save to Post drafts locally instead.",
      },
    };
  }
  const hasRoutineRecap =
    Boolean(task.recapProvenance?.triggerJson && parseBodyJson(task.recapProvenance.triggerJson)?.recap) ||
    (task.entries?.some((e) => e.kind === "routine" && !!parseBodyJson(e.data ?? "")?.recap) ?? false) ||
    task.events.some((e) => e.kind === "routine" && !!parseBodyJson(e.data)?.recap);
  if (target === "archive_item" && deliverable.kind === "post_article" && hasRoutineRecap) {
    return {
      ok: false,
      error: {
        code: "invalid",
        retryable: false,
        messageKey: "Open the Recap and choose Add to Archive.",
        nextStep: "Review the Recap with demos.open, then confirm demos.archiveRecap.",
      },
    };
  }

  const expectedSource = input.expectedSource ?? deliverable;
  const recovered = task.state === "stopped" && input.target === "archive_item" && savedArchiveText(task, deliverable, expectedSource);
  if (target !== "post_draft" && task.state !== "done" && !recovered) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }

  const preparedNotice = target === "bulletin_notice" ? prepareBulletinNotice(deliverable) : undefined;
  if (target === "bulletin_notice" && !preparedNotice) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
  }

  const bus = input.commandBus;
  if (target !== "bulletin_notice" && !bus) {
    return { ok: false, error: { code: "unavailable", retryable: true, messageKey: "Destination plugin is unavailable." } };
  }

  const { archiveDeliverable, bundledEditions } =
    target === "archive_item"
      ? bundleWorkEditionsForArchive(task, deliverable, expectedSource)
      : { archiveDeliverable: deliverable, bundledEditions: [deliverable] };

  let standaloneArchive = false;
  let slidePages: readonly number[] = [];
  let postArticleSlot: string | undefined;
  let expectedTargetCount = 1;

  if (target === "archive_item") {
    const res = await bus!.invoke("archive", "inspectDeliverable", { deliverable: archiveDeliverable });
    if (!res.ok) return res;
    if (!InspectedArchiveResponse.is(res.data)) return reviewWrite();
    standaloneArchive = res.data.inspection.standalone;
    slidePages = res.data.inspection.slidePages;
    expectedTargetCount = res.data.inspection.targetCount;
  } else if (target === "post_draft" || target === "post_note") {
    const res = await bus!.invoke("post", "inspectDeliverable", { target, deliverable });
    if (!res.ok) return res;
    if (!InspectedPostResponse.is(res.data)) return reviewWrite();
    standaloneArchive = res.data.inspection.standalone;
    slidePages = res.data.inspection.slidePages;
    postArticleSlot = res.data.inspection.slot;
  }

  const source = task.deliverables.find((d) => d.id === expectedSource.id);
  if (!source || hashCommandInput({ source }) !== hashCommandInput({ source: expectedSource })) return writeConflict();

  const receiptKey = receiptKeyOf(task.job, deliverable.id, standaloneArchive ? `${target}-layout` : target);
  const success = (keys: readonly string[]): ActionOutcome<AdoptResult> => ({
    ok: true,
    data: { adopted: true, job: task.job, deliverableId: deliverable.id, target, keys, receiptKey },
  });

  return submitDeviceWrite<AdoptResult>({
    data,
    outbox: input.outbox,
    cityDid,
    me,
    now: input.now,
    identity: {
      cityDid,
      me,
      job: task.job,
      deliverableId: deliverable.id,
      target,
      ...(bundledEditions.length > 1 ? { editionIds: bundledEditions.map((ed) => ed.id).sort() } : {}),
      ...(standaloneArchive ? { publication: 2 } : {}),
      ...(target === "post_draft" && deliverable.kind === "archive_batch" && typeof parseBodyJson(deliverable.body)?.markdown === "string"
        ? { archiveMarkdown: true }
        : {}),
    },
    content: { deliverable: target === "archive_item" ? archiveDeliverable : deliverable },
    keys: (result) => result.keys,
    replay: success,
    async run({ key, at: now, recovering }) {
      const prefix = `demos-${key.slice(-32)}`;
      if (input.stillAllowed?.() === false) return writeConflict();
      const allowed = () => input.stillAllowed?.() !== false;
      const needsSlides = standaloneArchive && (target === "post_draft" || deliverable.kind !== "post_article");
      const figures = needsSlides ? await renderSlideFigures(deliverable, slidePages, input.slides, allowed).catch(() => undefined) : [];
      if (!allowed()) return writeConflict();
      if (!figures) {
        return {
          ok: false,
          error: {
            code: "invalid",
            retryable: true,
            messageKey: "Couldn’t save all the illustrations. Check the attached PDF and try again.",
          },
        };
      }

      let keys: string[] = [];
      if (target === "post_draft") {
        const routineData =
          task.recapProvenance?.triggerJson ??
          task.entries?.findLast((e) => e.kind === "routine")?.data ??
          task.events.findLast((e) => e.kind === "routine")?.data;
        const parsedRoutine = routineData ? recapSource(routineData) : undefined;
        const adopted = await bus!.invoke("post", "adoptDeliverable", {
          target: "post_draft",
          job: task.job,
          prefix,
          ...(postArticleSlot !== undefined ? { slot: postArticleSlot } : {}),
          now,
          ...(recovering ? { recovering: true } : {}),
          ...(parsedRoutine ? { hasRoutineRecap: true, routineSource: JSON.stringify({ recap: parsedRoutine }) } : {}),
          deliverable,
          ...(figures.length ? { slideFigures: figures.map(({ bytes: _bytes, ...fig }) => fig) } : {}),
          ...(deliverable.kind === "post_article" ? { agent: [draftAgentCredit(task, deliverable, cityDid)] } : {}),
        });
        if (!adopted.ok) return adopted;
        if (!AdoptedDestinationResponse.is(adopted.data)) return reviewWrite();
        keys = [...adopted.data.keys];
      } else {
        const existing = await store.query({ type: Receipts.type, by: me, key: receiptKey, to: cityDid, limit: 2 });
        const prior = existing[0] ? Receipts.parse(existing[0])?.body : undefined;
        if (
          existing.length &&
          (!prior ||
            existing.length > 1 ||
            prior.scope !== "self" ||
            prior.job !== task.job ||
            prior.deliverableId !== deliverable.id ||
            prior.kind !== deliverable.kind ||
            prior.target !== target ||
            prior.targetKeys.length !== expectedTargetCount)
        )
          return writeConflict();

        if (!recovering && !prior && input.stillAllowed?.() === false) return writeConflict();

        if (target === "bulletin_notice") {
          if (!preparedNotice)
            return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Review the complete draft before publishing." } };
          const recordKey = prior?.targetKeys[0] ?? prefix;
          const held = await store.query({ type: BulletinNotices.type, by: me, key: recordKey, to: cityDid, limit: 2 });
          if (held.length) {
            if (held.length !== 1 || hashCommandInput({ body: held[0]?.body }) !== preparedNotice.digest) return reviewWrite();
          } else {
            if (recovering || prior) return reviewWrite();
            if (input.stillAllowed?.() === false) return writeConflict();
            await BulletinNotices.put(store, { key: recordKey, to: cityDid, body: preparedNotice.body });
          }
          keys = [recordKey];
        } else if (target === "post_note") {
          const adopted = await bus!.invoke("post", "adoptDeliverable", {
            target: "post_note",
            job: task.job,
            prefix,
            ...(recovering ? { recovering: true } : {}),
            ...(prior ? { hasPrior: true, priorKeys: [...prior.targetKeys] } : {}),
            deliverable,
          });
          if (!adopted.ok) return adopted;
          if (!AdoptedDestinationResponse.is(adopted.data)) return reviewWrite();
          keys = [...adopted.data.keys];
        } else {
          const adopted = await bus!.invoke("archive", "adoptDeliverable", {
            prefix,
            ...(recovering ? { recovering: true } : {}),
            ...(prior ? { hasPrior: true, priorKeys: [...prior.targetKeys] } : {}),
            deliverable: archiveDeliverable,
            ...(figures.length ? { slideFigures: figures } : {}),
            agent: [draftAgentCredit(task, deliverable, cityDid)],
          });
          if (!adopted.ok) return adopted;
          if (!AdoptedDestinationResponse.is(adopted.data)) return reviewWrite();
          keys = [...adopted.data.keys];
        }
        if (prior) return success(keys);
      }

      const receiptTitle = (deliverable.title || task.ask || "Deliverable").slice(0, 300);
      const receiptTargetKeys = keys.map((k) => k.slice(0, 200)).slice(0, 80);
      if (input.stillAllowed?.() === false) return reviewWrite();
      const localReceipt: DemosReceipt = {
        key: receiptKey,
        cid: `local:${receiptKey}`,
        by: me,
        at: now,
        pending: false,
        job: task.job.slice(0, 120),
        deliverableId: deliverable.id.slice(0, 120),
        ...(task.bot ? { bot: task.bot.slice(0, 80) } : {}),
        role: task.role,
        scope: task.scope,
        kind: deliverable.kind,
        target,
        title: receiptTitle,
        targetKeys: receiptTargetKeys,
      };
      await data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, serializeLocalReceipt(localReceipt, cityDid));
      input.onLocalReceipt?.(localReceipt);

      if (target === "archive_item" && bundledEditions.length > 1) {
        const receiptSuffix = standaloneArchive ? `${target}-layout` : target;
        for (const edition of bundledEditions) {
          if (edition.id === deliverable.id) continue;
          const siblingKey = receiptKeyOf(task.job, edition.id, receiptSuffix);
          const siblingReceipt: DemosReceipt = {
            key: siblingKey,
            cid: `local:${siblingKey}`,
            by: me,
            at: now,
            pending: false,
            job: task.job.slice(0, 120),
            deliverableId: edition.id.slice(0, 120),
            ...(task.bot ? { bot: task.bot.slice(0, 80) } : {}),
            role: task.role,
            scope: task.scope,
            kind: edition.kind,
            target,
            title: (edition.title || task.ask || "Deliverable").slice(0, 300),
            targetKeys: receiptTargetKeys,
          };
          await data.write(LOCAL_RECEIPTS_STORE_TYPE, siblingKey, serializeLocalReceipt(siblingReceipt, cityDid));
          input.onLocalReceipt?.(siblingReceipt);
        }
      }

      return success(keys);
    },
  });
}

export async function recordPluginActionReceipt(input: {
  readonly outcome?: DemosReceipt["outcome"];
  readonly data: AppServices["data"];
  readonly city: CityView;
  readonly now: number;
  readonly job: string;
  readonly bot: string;
  readonly role: DemosTaskDetail["role"];
  readonly scope: DemosTaskDetail["scope"];
  readonly deliverableId: string;
  readonly title: string;
  readonly targetKeys: readonly string[];
  readonly onLocalReceipt?: (receipt: DemosReceipt) => void;
}): Promise<string> {
  const me = input.city.me ?? "";
  const actionId = input.targetKeys[1];
  const receiptKey = actionReceiptKey(input.job, input.deliverableId, actionId);
  const localReceipt: DemosReceipt = {
    key: receiptKey,
    cid: `local:${receiptKey}`,
    by: me,
    at: input.now,
    pending: false,
    job: input.job.slice(0, 120),
    deliverableId: input.deliverableId.slice(0, 120),
    ...(input.bot ? { bot: input.bot.slice(0, 80) } : {}),
    role: input.role,
    scope: input.scope,
    kind: "plugin_actions",
    target: "plugin_command",
    title: (input.title || "Plugin Action").slice(0, 300),
    ...(input.outcome ? { outcome: input.outcome } : {}),
    targetKeys: input.targetKeys.map((k) => k.slice(0, 200)).slice(0, 40),
  };
  await input.data.write(LOCAL_RECEIPTS_STORE_TYPE, receiptKey, serializeLocalReceipt(localReceipt, input.city.did));
  input.onLocalReceipt?.(localReceipt);
  return receiptKey;
}
