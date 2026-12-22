import type { CommitPublication, ConversationId, Harness } from "@earendil-works/pi-durable";
import { recapArticles } from "@pol/app-kit";
import type { AgentProviderOptions } from "./agent.ts";
import { deliveryReceipt, readableDraft } from "./article-tools.ts";
import { markGardenRevisionIfSelected, snapshotGardenDoc } from "./garden-direction.ts";
import type { createAssignments } from "./job-assignments.ts";
import { PolGardenDoc } from "./pi-extensions.ts";
import { checkRecapDelivery } from "./recap-delivery.ts";
import { recapStillPublic } from "./recap-sources.ts";
import { personalArticle } from "./recap-tracks.ts";
import { isPersonalBotOwner } from "./roles.ts";
import type { BackgroundBotTrigger } from "./runner.ts";
import type { AgentJobRow } from "./store.ts";
import { checkPublication } from "./tools.ts";
import { privateTurn, taskProject } from "./turn-context.ts";

export function createDelivery(
  { store, city, storage, is: isFn }: Pick<AgentProviderOptions, "store" | "city" | "storage" | "is">,
  assignments: ReturnType<typeof createAssignments>,
  canUsePersonal: (asker: string) => boolean,
  now: () => number,
) {
  function check(
    targetJob: AgentJobRow,
    candidateText: string,
    pending?: string,
  ): { readonly ok: true } | { readonly ok: false; readonly reason: string } {
    if (pending) return { ok: false, reason: pending };
    const article = checkRecapDelivery(store, targetJob);
    if (!article.ok) return article;
    const publication = checkPublication(store.requestEvents(targetJob.id));
    if (!publication.ok) return publication;
    if (candidateText.trim().length === 0) {
      return { ok: false, reason: "No final answer was delivered." };
    }
    return { ok: true };
  }

  async function plan(job: AgentJobRow, id: ConversationId, rawFinalText: string) {
    const recap = store.recap(job.id);
    const gardenSnap = await snapshotGardenDoc(store.runtime.harness, id, job.plugins);
    const verdict = check(job, rawFinalText, gardenSnap?.pending);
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
      if (postCkptJob.bot && !job.holder && !job.cap && privateTurn(job.clientId) && !taskProject(job.clientId).projectId && !recap) {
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
    async isolated(harness: Harness | undefined, job: AgentJobRow | undefined) {
      const doc = await snapshotGardenDoc(harness, job?.conversationId, job?.plugins);
      return !!(doc?.revision || doc?.commission);
    },
    project(change: Extract<CommitPublication["changes"][number], { type: "document" }>, previous?: string) {
      if (change.record.kind !== PolGardenDoc.definition.kind) return previous;
      return change.kind === "change" && typeof change.value.pending === "string" ? change.value.pending : undefined;
    },
    async pending(id: ConversationId, job: AgentJobRow) {
      return (await snapshotGardenDoc(store.runtime.harness, id, job.plugins))?.pending;
    },
  };
}
