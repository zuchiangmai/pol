import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type { CommitPublication, ConversationId, Harness, JsonObject } from "@earendil-works/pi-durable";
import { recapArticles } from "@pol/app-kit";
import { asObject } from "@pol/svc-kit";
import type { AgentProviderOptions } from "./agent.ts";
import { deliveryReceipt, readableDraft } from "./article-tools.ts";
import { UNFINISHED_ARTICLE } from "./draft-evidence.ts";
import { markGardenRevisionIfSelected, reopenGardenReview, returnGardenSite, snapshotGardenDoc } from "./garden-direction.ts";
import type { createAssignments } from "./job-assignments.ts";
import { PolGardenDoc, PolRoutineEntry, PolSessionMetaDoc, type PolSessionMetaState } from "./pi-extensions.ts";
import { missingRecap } from "./recap-delivery.ts";
import { recapStillPublic } from "./recap-sources.ts";
import { personalArticle } from "./recap-tracks.ts";
import { isPersonalBotOwner } from "./roles.ts";
import type { BackgroundBotTrigger } from "./runner.ts";
import type { AgentJobRow } from "./store.ts";
import { checkPublication } from "./tools.ts";
import { taskProject } from "./turn-context.ts";
import { buildRecapProvenance, toRecapProvenanceState } from "./view-projection.ts";

export function createDelivery(
  { store, city, storage, is: isFn }: Pick<AgentProviderOptions, "store" | "city" | "storage" | "is">,
  assignments: ReturnType<typeof createAssignments>,
  canUsePersonal: (asker: string) => boolean,
  now: () => number,
) {
  const openReview = async (id: ConversationId, job: AgentJobRow) =>
    (await snapshotGardenDoc(store.runtime.harness, id, job.plugins))?.pending;

  function check(
    targetJob: AgentJobRow,
    candidateText: string,
    pending?: string,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: string; readonly showReply?: boolean } {
    if (missingRecap(store, targetJob)) return { ok: false, reason: UNFINISHED_ARTICLE, showReply: true };
    const publication = checkPublication(store.getTurnPublications(targetJob.id));
    if (!publication.ok) return publication;
    if (pending) return { ok: false, reason: "The website has not passed visual review and was not delivered.", showReply: true };
    if (candidateText.trim().length === 0) {
      return { ok: false, reason: "No final answer was delivered." };
    }
    return { ok: true };
  }

  async function plan(job: AgentJobRow, id: ConversationId, rawFinalText: string) {
    const recap = store.recap(job.id);
    const verdict = check(job, rawFinalText, await openReview(id, job));
    const deliveredArticles = recap ? recapArticles(job.deliverables, recap) : undefined;
    const finalText =
      recap && verdict.ok
        ? (deliveredArticles?.length ?? 0) > 1
          ? "Both language editions are ready for review."
          : "The article draft is ready for review."
        : rawFinalText;

    const recheck = recap
      ? async (postCkptJob: AgentJobRow): Promise<ReturnType<typeof check>> => {
          if (
            !storage ||
            !isPersonalBotOwner(city, postCkptJob.asker, postCkptJob.owner, canUsePersonal) ||
            (postCkptJob.payer === city &&
              postCkptJob.owner !== city &&
              !(await assignments.assignedToEditor(postCkptJob, recap.event, recap))) ||
            !(await recapStillPublic(
              { storage, city, now: now(), ...(isFn ? { is: isFn } : {}) },
              recap,
              personalArticle(store.recapTrigger(job.id))?.existingArticle ? "privateDraft" : "delivery",
            ))
          ) {
            return { ok: false, reason: "The event source changed or is no longer public. Review the materials before retrying." };
          }

          return { ok: true };
        }
      : undefined;
    function updateInbox(postCkptJob: AgentJobRow, at: number, bgTriggers?: readonly BackgroundBotTrigger[]) {
      if (postCkptJob.bot && postCkptJob.payer === city && postCkptJob.owner !== city && recap) {
        store.upsertBotHead({ city, owner: postCkptJob.owner, bot: postCkptJob.bot, unreadDelta: 1, updatedAt: at });
      }
      if (postCkptJob.bot && !job.holder && !job.cap && !taskProject(job.clientId).projectId && !recap) {
        const unreadInc = (bgTriggers ?? []).some((b) => b.incrementUnreadOnDone) ? 1 : 0;
        store.upsertBotHead({
          city,
          owner: postCkptJob.owner,
          bot: postCkptJob.bot,
          ...(finalText ? { lastSummary: finalText.slice(0, 280) } : {}),
          ...(unreadInc > 0 ? { unreadDelta: unreadInc } : {}),
          updatedAt: at,
        });
      }
    }
    return { verdict, finalText, recheck, updateInbox };
  }
  return {
    check,
    receipt: deliveryReceipt,
    canRead: (child: AgentJobRow) => readableDraft(child, store, storage, city, now, isFn),
    plan,
    selectInputs: markGardenRevisionIfSelected,
    reopenReview: (id: ConversationId, job: AgentJobRow, resumed: boolean) =>
      reopenGardenReview(store.runtime.harness, id, job.plugins, resumed),
    sendBack: (id: ConversationId, job: AgentJobRow) => returnGardenSite(store.runtime.harness, id, job.plugins),
    async isolated(harness: Harness | undefined, job: AgentJobRow | undefined) {
      const doc = await snapshotGardenDoc(harness, job?.conversationId, job?.plugins);
      return !!(doc?.revision || doc?.commission);
    },
    project(change: Extract<CommitPublication["changes"][number], { type: "document" }>, previous?: string) {
      if (change.record.kind !== PolGardenDoc.definition.kind) return previous;
      return change.kind === "change" && typeof change.value.pending === "string" ? change.value.pending : undefined;
    },
    pending: openReview,
    onToolSucceeded(jobId: string, taskId: string | undefined, toolName: string) {
      if (toolName === "event_materials" || toolName === "pol_event_materials") {
        store.markEventMaterialsSucceeded(jobId, taskId);
      }
    },
    markStatus(meta: PolSessionMetaState, payload: { readonly state: "done" | "stopped" | "failed"; readonly verified?: boolean }) {
      if (payload.state === "done" && payload.verified === true && meta.recapProvenance) {
        meta.recapProvenance = { ...meta.recapProvenance, verified: true };
      }
    },
    async syncRoutine(
      harness: Harness | undefined,
      convId: ConversationId,
      jobId: string,
      bgTriggers?: readonly BackgroundBotTrigger[],
    ): Promise<void> {
      if (!harness) return;
      const rawTrigger = store.recapTrigger(jobId);
      const hasBgOrigin = store.hasBackgroundOrigin(jobId);
      const lastRoutine = store.getLastRoutine(jobId);
      const triggerJson = rawTrigger ?? lastRoutine.json;
      const triggerAt = lastRoutine.at ?? now();
      if (!triggerJson && !hasBgOrigin && !bgTriggers?.length) return;
      await harness
        .commit(async (tx) => {
          const meta = await tx.doc(PolSessionMetaDoc, convId);
          if (hasBgOrigin) meta.hasBackgroundOrigin = true;
          if (!triggerJson) return;
          if (meta.recapProvenance?.triggerJson === triggerJson) return;
          const provenance = buildRecapProvenance(triggerJson, false);
          if (provenance) meta.recapProvenance = toRecapProvenanceState(provenance);
          let parsed: JsonObject = {};
          try {
            parsed = (asObject(JSON.parse(triggerJson)) ?? {}) as JsonObject;
          } catch {
            parsed = {};
          }
          if (Object.keys(parsed).length > 0) {
            await tx.appendEntry(PolRoutineEntry, convId, { data: { ...parsed, at: triggerAt } });
          }
        }, BACKGROUND_CONTEXT)
        .catch(() => undefined);
    },
  };
}
