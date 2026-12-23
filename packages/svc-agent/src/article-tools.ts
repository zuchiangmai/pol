import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { ConversationId, Harness } from "@earendil-works/pi-durable";
import { hashCommandInput, type RecapSource } from "@pol/app-kit";
import type { Storage } from "@pol/host";
import { asObject, SvcFailure } from "@pol/svc-kit";
import type { HostAttachmentStore } from "./deck-audio.ts";
import { type DurableToolStateAccess, PolSessionMetaDoc } from "./pi-extensions.ts";
import { matchesRecap, RecapWait, recapReferences, recapStillPublic, recapVersion } from "./recap-sources.ts";
import { personalArticle, trackPath } from "./recap-tracks.ts";
import type { AgentRunner } from "./runner.ts";
import type { AgentJobRow, AgentStore, DeliverableItem } from "./store.ts";
import type { ToolRunContext } from "./tools.ts";
import { type TurnContext, taskProject } from "./turn-context.ts";

interface Styles {
  readonly readStyledArticle: DurableToolStateAccess["readStyledArticle"];
  readonly writeStyledArticle: (job: string) => Promise<void>;
}

interface Source {
  readonly context?: TurnContext;
  readonly promptSeq?: number;
  readonly bgTriggers?: readonly unknown[];
  readonly directOwnerTurn?: boolean;
  readonly directOwnerResume?: boolean;
}

export interface ArticleHost {
  readonly city: string;
  readonly store: AgentStore;
  readonly storage: Storage | undefined;
  readonly attachments: HostAttachmentStore;
  readonly start: AgentRunner["start"];
  readonly isCoordinator: (asker: string) => boolean;
  readonly canUseChatMemory: (parent: AgentJobRow) => boolean;
  readonly canRead: (child: AgentJobRow) => Promise<boolean>;
  readonly source: () => Source | undefined;
  readonly foreground: boolean;
  readonly signal: AbortSignal | undefined;
  readonly styles: Styles | undefined;
}

export function articleHarnessAccess(harness: Harness | undefined, id: ConversationId | undefined): Styles | undefined {
  if (id === undefined || !harness) return;
  return {
    readStyledArticle: async () => (await harness.snapshot(PolSessionMetaDoc, id, BACKGROUND_CONTEXT))?.styledArticle,
    writeStyledArticle: (job) =>
      harness.commit(async (tx) => {
        (await tx.doc(PolSessionMetaDoc, id)).styledArticle = job;
      }, BACKGROUND_CONTEXT),
  };
}

export function deliveryReceipt(deliverable: DeliverableItem, job: AgentJobRow, model: string | undefined) {
  return deliverable.kind === "post_article"
    ? { ...deliverable, ...(model ? { model } : {}), ...(job.bot ? { botOwner: job.owner } : {}) }
    : deliverable;
}

export async function readableDraft(
  child: AgentJobRow,
  store: AgentStore,
  storage: Storage | undefined,
  city: string,
  now: () => number,
  is: ToolRunContext["is"],
) {
  const source = store.recap(child.id);
  return (
    !!source &&
    !!storage &&
    recapStillPublic(
      { storage, city, now: now(), ...(is ? { is } : {}) },
      source,
      child.state === "done" ? "history" : personalArticle(store.recapTrigger(child.id))?.existingArticle ? "privateDraft" : "delivery",
    ).catch(() => false)
  );
}

function copyTracks(
  { store, attachments }: ArticleHost,
  history: ReturnType<AgentStore["recapHistory"]>,
  source: RecapSource,
  bot: string,
  target: string,
  languages: readonly string[],
) {
  const prior = history.find((h) => h.from[0] === source.from[0] && h.from[1] === source.from[1] && store.getJob(h.job)?.bot === bot);
  if (!prior) return;
  const cached = languages.flatMap((lang) => {
    const path = trackPath(lang);
    const bytes = attachments.readFile(prior.job, path);
    return bytes ? [{ path, bytes }] : [];
  });
  const previousSource = store.recap(prior.job);
  if (
    previousSource?.audio &&
    source.audio &&
    source.transcript === previousSource.transcript &&
    JSON.stringify(source.transcriptPatches) === JSON.stringify(previousSource.transcriptPatches) &&
    source.durationMs === previousSource.durationMs &&
    source.audio === previousSource.audio &&
    JSON.stringify(source.parts) === JSON.stringify(previousSource.parts)
  ) {
    for (const path of attachments.listFiles(prior.job)) {
      if (!/^inputs\/(recap-audio-\d+-\d+|recap-captions)\.json$/.test(path)) continue;
      const bytes = attachments.readFile(prior.job, path);
      if (bytes) cached.push({ path, bytes });
    }
  }
  attachments.stageFiles(target, cached);
}

export function articleTools(job: AgentJobRow, host: ArticleHost): Pick<ToolRunContext, "onArticleStatus" | "onArticle"> {
  const { city, store, storage, signal, foreground } = host;
  return {
    onArticleStatus: async (id) => {
      const parent = store.getOwnedJob(city, job.owner, job.id);
      if (!parent || !host.canUseChatMemory(parent) || !host.isCoordinator(parent.asker)) return;
      const child = store.getOwnedJob(city, job.owner, id);
      if (!child || !store.recapsForChat(parent, id).length) return;
      const seq = store.maxEventSeq(id);
      const status = await store.reviewStatus(parent, id);
      const visible = status && (await host.canRead(child));
      const live = store.getOwnedJob(city, job.owner, job.id);
      const current = live && store.recapsForChat(live, id)[0];
      return visible && current && store.maxEventSeq(id) === seq ? status : current;
    },
    onArticle: async (selection, request, prepare) => {
      const bot = job.bot;
      const allowed = () => {
        const parent = store.getJob(job.id);
        return (
          !signal?.aborted &&
          job.owner === job.asker &&
          host.isCoordinator(job.asker) &&
          parent?.state === "running" &&
          parent.plugins?.includes("archive") &&
          parent.plugins.includes("post") &&
          !store.recap(job.id)
        );
      };
      if (!storage || !bot || !allowed()) throw new SvcFailure("deny", "Check access to your personal assistant.");
      const waitingFor = typeof selection === "string" ? undefined : selection;
      const latest = waitingFor ? undefined : await prepare?.(!request.subtitleLanguages.length);
      const requireCurrent = () => {
        if (!allowed() || (!waitingFor && (latest?.source.id !== selection || recapVersion(storage, city) !== latest.version)))
          throw new SvcFailure("bad", "The event materials changed. Check them again.");
      };
      requireCurrent();
      if (latest && !latest.source.recording && !request.allowTranscriptOnly)
        throw new SvcFailure("bad", "Only a transcript is available. Ask whether to write from text without audio verification.");
      const { brief, ...article } = request;
      const turn = host.source();
      const owner = foreground && !job.holder && !job.cap && turn && !turn.bgTriggers?.length ? turn : undefined;
      const useOpening = owner?.directOwnerTurn === true;
      const published = latest?.published || waitingFor?.existingArticle;
      if (published && !useOpening && !owner?.directOwnerResume)
        throw new SvcFailure("deny", "Ask your personal assistant directly to draft from an event with an existing article.");
      const candidate = latest ? recapReferences(latest.source) : waitingFor;
      const currentStyledArticle = !article.keepOriginal && host.styles && (await host.styles.readStyledArticle());
      requireCurrent();
      const prior = currentStyledArticle ? store.getJob(currentStyledArticle) : undefined;
      const activeStyled = prior && prior.state !== "failed" && prior.state !== "stopped" ? prior : undefined;
      const articleStyles = useOpening && !activeStyled ? owner.context?.articleStyles : undefined;
      if (useOpening && activeStyled) {
        const trigger = store.recapTrigger(activeStyled.id);
        const target = asObject(JSON.parse(trigger ?? "null"))?.waitingFor;
        if (
          (store.recap(activeStyled.id)?.id === selection || (candidate && RecapWait.is(target) && matchesRecap(candidate, target))) &&
          personalArticle(trigger)?.language === request.language
        )
          return {
            job: activeStyled.id,
            state: activeStyled.state,
            ...(RecapWait.is(target) ? { waitingFor: target.status } : {}),
          };
      }
      const project = taskProject(job.clientId).projectId;
      const intent = { parentJob: job.id, requestSeq: turn?.promptSeq ?? job.submittedEventSeq };
      const preferences = {
        ...(article.keepOriginal ? intent : {}),
        bot,
        request,
        useOpening,
        ...(project ? { project } : {}),
        ...(articleStyles ? { articleStyles } : {}),
      };
      const key = hashCommandInput({
        ...preferences,
        selection,
        ...(waitingFor ? intent : {}),
      });
      const requestKey = hashCommandInput(preferences);
      const history = store.recapHistory(city, job.owner);
      if (candidate) {
        for (const prior of store.listQueuedJobs(city)) {
          if (!prior.queuedRoutine || prior.owner !== job.owner || prior.bot !== bot) continue;
          const payload = asObject(JSON.parse(store.recapTrigger(prior.id) ?? "null"));
          const target = payload?.waitingFor;
          if (payload?.requestKey === requestKey && RecapWait.is(target) && matchesRecap(candidate, target))
            return { job: prior.id, state: prior.state, waitingFor: target.status };
        }
      }
      const resumed = history.find(
        (h) =>
          h.id === selection &&
          h.state !== "failed" &&
          h.state !== "stopped" &&
          asObject(JSON.parse(store.recapTrigger(h.job) ?? "null"))?.requestKey === requestKey,
      );
      if (resumed) return { job: resumed.job, state: resumed.state };
      const projectSuffix = project ? `-${project}` : "";
      let retries =
        typeof selection === "string"
          ? history.filter(
              (h) =>
                h.id === selection &&
                (h.state === "failed" || h.state === "stopped") &&
                store.getJob(h.job)?.clientId?.startsWith(`personal-${key}-`),
            ).length
          : 0;
      let id = `personal-${key}-${retries}${projectSuffix}`;
      let previous = store.findJobByClientId(city, job.asker, id);
      while (previous && (previous.state === "failed" || previous.state === "stopped")) {
        retries += 1;
        id = `personal-${key}-${retries}${projectSuffix}`;
        previous = store.findJobByClientId(city, job.asker, id);
      }
      if (
        previous &&
        previous.state !== "failed" &&
        previous.state !== "stopped" &&
        previous.owner === job.owner &&
        previous.bot === bot &&
        (waitingFor || store.recap(previous.id)?.id === selection)
      )
        return {
          job: previous.id,
          state: previous.state,
          ...(waitingFor && previous.state === "queued" ? { waitingFor: waitingFor.status } : {}),
        };
      const started = host.start(
        job.asker,
        {
          id,
          owner: job.owner,
          bot,
          continueBot: false,
          role: "editor",
          profile: "writing",
          plugins: [],
          uses: ["blobs", "vision"],
          ask: brief,
          ...(latest ? { attachments: latest.attachments } : {}),
        },
        {
          kind: "routine",
          eventPayload: {
            parentJob: job.id,
            manual: true,
            followUp: !!owner && (useOpening || !!owner.directOwnerResume),
            requestKey,
            ...(latest ? { recap: latest.source } : { waitingFor }),
            article: {
              ...article,
              useOpening,
              ...(published ? { existingArticle: true } : {}),
              ...(articleStyles ? { articleStyles } : {}),
            },
          },
          incrementUnreadOnDone: true,
        },
      );
      if (articleStyles && host.styles) await host.styles.writeStyledArticle(started.job);
      if (!latest) return { job: started.job, state: started.state, ...(waitingFor ? { waitingFor: waitingFor.status } : {}) };
      copyTracks(host, history, latest.source, bot, started.job, article.subtitleLanguages);
      return { job: started.job, state: started.state };
    },
  };
}
