import {
  type ActionOutcome,
  type AgentContribution,
  articleDelivery,
  type Infer,
  isCitySelfCredit,
  isCreatorDid,
  type RecapSource,
  recapArticles,
  recapSource,
  s,
  translationLang,
  withInteraction,
} from "@pol/app-kit";
import { recordPluginActionReceipt } from "./adopt.ts";
import { coordinatorForbiddenOutcome, type DemosCtx } from "./bus.ts";
import {
  type DemosDeliverable,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  parseBodyJson,
  postArticleMetaOf,
  previewDeliverable,
  resolveBotConnectedPlugins,
} from "./model.ts";
import { reviewWrite, writeConflict } from "./outbox-sync.ts";
import { callAgentView } from "./remote.ts";

export const archiveRecapArgs = withInteraction(
  s.object({
    job: s.doc(s.text(120), "Completed event-writing task"),
    deliverableId: s.doc(s.text(120), "The reviewed Recap in that task, not the transcript"),
    lang: s.doc(s.text(35), "Language of the Recap"),
    editedWithAgent: s.optional(
      s.doc(s.boolean(), "Set true only if you edited this Recap with the assistant and want your DID publicly credited as Editor."),
    ),
  }),
  {
    action: "publish",
    fields: {
      lang: { control: "text", maxLength: 35 },
      editedWithAgent: { control: "boolean" },
    },
  },
);

export const archivedRecap = s.object({
  id: s.text(64),
  code: s.text(64),
  channelId: s.text(64),
  href: s.text(512),
  created: s.boolean(),
  pending: s.boolean(),
  delivery: s.optional(articleDelivery),
  articleCreated: s.boolean(),
  lang: s.text(35),
  sections: s.int(),
});

export type ArchiveRecapInput = Infer<typeof archiveRecapArgs>;
export type ArchiveRecapResult = Infer<typeof archivedRecap>;

export function draftAgentCredit(
  task: {
    readonly owner?: string;
    readonly model?: string;
    readonly entries?: readonly { readonly kind: string; readonly data?: string }[];
    readonly events?: readonly { readonly kind: string; readonly data: string }[];
  },
  draft: Pick<DemosDeliverable, "id" | "title" | "summary" | "body"> & { readonly kind: string },
  city: string,
): AgentContribution {
  const credit = { name: "Demos", roleName: "Drafting" };
  const rows = task.entries?.length ? task.entries : (task.events ?? []);
  for (const event of rows) {
    if (event.kind !== "deliverable" || !event.data) continue;
    const item = parseBodyJson(event.data);
    if (
      !item ||
      item.id !== draft.id ||
      item.kind !== draft.kind ||
      item.body !== draft.body ||
      item.title !== draft.title ||
      item.summary !== draft.summary
    )
      continue;
    const model = typeof item.model === "string" ? item.model.trim() : "";
    const owner = task.owner;
    return {
      ...credit,
      ...(model && model.length <= 512 ? { model } : {}),
      ...(owner && item.botOwner === owner && isCreatorDid(owner)
        ? { operator: { did: owner, type: owner === city ? "Organization" : "Person" } }
        : {}),
    };
  }
  const directModel = typeof task.model === "string" ? task.model.trim() : "";
  if (directModel && directModel.length <= 512) {
    return {
      ...credit,
      model: directModel,
      ...(task.owner && isCreatorDid(task.owner)
        ? { operator: { did: task.owner, type: task.owner === city ? "Organization" : "Person" } }
        : {}),
    };
  }
  return credit;
}

export async function archiveVerifiedRecap(opts: {
  ctx: DemosCtx;
  input: ArchiveRecapInput;
  snapshot: () => DemosSnapshot;
  task: () => DemosTaskDetail | undefined;
  onLocalReceipt: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<ArchiveRecapResult>> {
  const { ctx, input } = opts;
  if (!archiveRecapArgs.is(input) || Object.keys(input).some((key) => !Object.hasOwn(archiveRecapArgs.shape ?? {}, key))) {
    return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Choose a finished event Recap." } };
  }
  const task = opts.task();
  const agent = ctx["svc.demos"];
  const bus = ctx.commandBus;
  const { city, me } = opts.snapshot();
  if (!city || !task || task.job !== input.job || task.owner !== me || task.state !== "done") return writeConflict();
  const edit = input.editedWithAgent === true;
  if (edit && (!isCreatorDid(me) || isCitySelfCredit({ did: me }, ctx.city.source.getSnapshot()))) return writeConflict();
  const allowed = () => {
    const state = opts.snapshot();
    const bot = state.bots.find((b) => b.id === task.bot);
    return (
      state.canManageCity &&
      !state.cityClosed &&
      state.me === me &&
      state.city === city &&
      task.scope === "self" &&
      !!bot &&
      bot.scope === "self" &&
      resolveBotConnectedPlugins(bot, state.plugins, state.disabledPlugins).includes("archive")
    );
  };
  if (!allowed()) return coordinatorForbiddenOutcome();
  if (!agent || !bus) {
    return { ok: false, error: { code: "unavailable", retryable: true, messageKey: "Connect to the city to add this Recap." } };
  }
  const fetched = await callAgentView(agent, { job: input.job, limit: 200 }).catch(() => undefined);
  if (!fetched) return { ok: false, error: { code: "offline", retryable: true, messageKey: "Connect to the city to add this Recap." } };
  const remoteView = fetched.view;
  const remoteMeta = remoteView.meta;
  if (
    !allowed() ||
    opts.task() !== task ||
    remoteMeta.bot !== task.bot ||
    remoteView.job !== task.job ||
    remoteMeta.owner !== me ||
    (remoteMeta.profile !== "writing" && remoteMeta.profile !== "assistant") ||
    remoteMeta.state !== "done"
  )
    return writeConflict();
  const items = remoteView.deliverables ?? [];
  const draft = items.find((i) => i.id === input.deliverableId);
  const triggerEntry = remoteView.entries.findLast((e) => e.kind === "routine");
  const doneEntry = remoteView.entries.findLast((e) => e.kind === "status" && e.mode === "done");
  const triggerData = remoteView.recapProvenance?.triggerJson ?? triggerEntry?.data;
  const taskTriggerData =
    task.recapProvenance?.triggerJson ??
    task.entries?.findLast((e) => e.kind === "routine")?.data ??
    task.events.findLast((e) => e.kind === "routine")?.data;
  let source: RecapSource | undefined;
  if (remoteMeta.profile === "writing") {
    const verified =
      remoteView.recapProvenance !== undefined
        ? remoteView.recapProvenance.verified
        : Boolean(
            triggerEntry &&
              doneEntry &&
              doneEntry.entryId > triggerEntry.entryId &&
              doneEntry.data &&
              parseBodyJson(doneEntry.data)?.verified === true,
          );
    if (!triggerData || !verified || taskTriggerData !== triggerData) return writeConflict();
    source = recapSource(triggerData);
  } else {
    const hasDone = Boolean(doneEntry);
    if (!hasDone || triggerData || !draft || parseBodyJson(draft.body)?.workKind === "article") return writeConflict();
    source = recapSource(draft.body);
  }
  const candidateItems = remoteMeta.profile === "writing" ? items : draft && source ? [draft] : [];
  const articles = source && recapArticles(candidateItems, source);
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
  if (!selected) return writeConflict();
  const metadata = postArticleMetaOf(selected);
  if (metadata.lang && translationLang(metadata.lang) !== lang) return writeConflict();
  const preview = previewDeliverable(selected);
  if (preview?.kind !== "post_article") return writeConflict();

  const creditSource = {
    owner: remoteMeta.owner,
    ...(remoteMeta.model ? { model: remoteMeta.model } : {}),
    entries: remoteView.entries,
    events: task.events,
  };
  const result = await bus.invoke(
    "archive",
    "saveRecap",
    {
      lang,
      ...(edit ? { editedWithAgent: true } : {}),
      source: JSON.stringify({ recap: source }),
      deliverableId: draft.id,
      deliverables: candidateItems,
      title: preview.title,
      lead: preview.lead,
      ...(metadata.speakers?.length ? { speakers: [...metadata.speakers] } : {}),
      agent: [draftAgentCredit(creditSource, draft, city)],
    },
    { confirmed: true },
  );
  if (!result.ok) return result;
  const saved = result.data;
  if (!archivedRecap.is(saved) || !allowed() || opts.task() !== task) return reviewWrite();
  if (!saved.delivery || (saved.pending && saved.delivery.state !== "verifying")) return { ok: true, data: { ...saved, pending: true } };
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
    targetKeys: ["arc/article", saved.href],
    onLocalReceipt: opts.onLocalReceipt,
  });
  return { ok: true, data: saved };
}
