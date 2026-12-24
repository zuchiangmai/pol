import { automaticArticle, type RecapSource, recapSource } from "@pol/app-kit";
import { CITY_RECAP_AGENT, CITY_REPLAY_AGENT } from "@pol/contract/svc/workflow";
import { SvcFailure } from "@pol/svc-kit";
import { RecapWait } from "@pol/svc-kit/archive-materials";
import type { AgentProviderOptions } from "./agent.ts";
import { CityAssigningEditor, stillAssigned } from "./city-editorial.ts";
import { primaryEditor } from "./event-editors.ts";
import { AgentInterruption } from "./interruption.ts";
import type { BackgroundBotTrigger, StartJobInput } from "./runner.ts";
import { type AgentJobRow, isEditorialJob } from "./store.ts";

interface Request {
  input: StartJobInput;
  asker: string;
  owner: string;
  bot: string | undefined;
  cleanClientId: string | undefined;
  role: string;
  profileId: string | undefined;
  plugins: readonly string[] | undefined;
}

export function createAssignments(
  { city, store, storage, is }: Pick<AgentProviderOptions, "city" | "store" | "storage" | "is">,
  now: () => number,
  isCoordinator: (asker: string) => boolean,
  editorialEnabled: () => boolean,
) {
  const editor = new CityAssigningEditor(city, store, editorialEnabled);
  function waitingOnly(job: Pick<AgentJobRow, "id">) {
    if (store.recap(job.id)) return false;
    const raw = store.recapTrigger(job.id);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as { waitingFor?: unknown; recap?: unknown } | null;
    return parsed?.waitingFor !== undefined && parsed.recap === undefined;
  }
  function activeForJob(job: Pick<AgentJobRow, "id">, source?: RecapSource) {
    if (source || !waitingOnly(job)) return editor.active(CITY_RECAP_AGENT);
    return editor.active(CITY_REPLAY_AGENT) || editor.active(CITY_RECAP_AGENT);
  }
  async function assignedToEditor(job: AgentJobRow, event: string, source?: RecapSource, history = false) {
    if (!storage || !job.bot || job.payer !== city || job.owner !== job.asker) return false;
    return stillAssigned(
      { is, storage, city, store, enabled: () => activeForJob(job, source) },
      now(),
      event,
      job.owner,
      job.bot,
      source,
      history,
    );
  }

  async function verify(job: AgentJobRow | undefined) {
    if (!isEditorialJob(job)) return;
    const source = store.recap(job.id);
    if (!source || !(await assignedToEditor(job, source.event, source))) throw new AgentInterruption("materials");
  }

  return {
    editor,
    assignedToEditor,
    verify,
    requiresVerification: isEditorialJob,
    prepare(bgTrigger?: BackgroundBotTrigger) {
      const editorial =
        bgTrigger?.kind === "routine" && (bgTrigger.eventPayload.recap !== undefined || bgTrigger.eventPayload.waitingFor !== undefined);
      if (editorial && !RecapWait.is(bgTrigger.eventPayload.waitingFor) && !recapSource(JSON.stringify(bgTrigger.eventPayload)))
        throw new SvcFailure("bad", "Invalid event source.");

      return editorial ? bgTrigger.eventPayload : undefined;
    },
    authorize(
      assignment: Record<string, unknown> | undefined,
      { input, asker, owner, bot, cleanClientId, role, profileId, plugins }: Request,
    ) {
      const sponsored = assignment?.cityEditorial === true;
      if (cleanClientId?.startsWith("city-recap-") && !sponsored) throw new SvcFailure("bad", "Reserved task identifier.");
      const expectedAgent = assignment?.waitingFor !== undefined ? CITY_REPLAY_AGENT : CITY_RECAP_AGENT;
      if (
        sponsored &&
        (!editor.issuedBy(assignment?.initiator, expectedAgent) ||
          !bot ||
          !cleanClientId ||
          input.continueBot ||
          input.fromJob ||
          input.holder ||
          input.cap ||
          role !== "editor" ||
          profileId !== "writing" ||
          plugins?.length ||
          primaryEditor(store, city, owner) !== bot)
      )
        throw new SvcFailure("deny", "Invalid event assignment.");
      return sponsored ? { payer: city, dispatch: { kind: "editorial" as const, initiator: city } } : { payer: asker };
    },
    requester(job: AgentJobRow | undefined, payer: string) {
      if (!isEditorialJob(job) || payer !== city || job.payer !== city || job.owner === city) return payer;
      if (!activeForJob(job) || primaryEditor(store, city, job.owner) !== job.bot)
        throw new SvcFailure("deny", "Event assignment is no longer active.");
      return job.asker;
    },
    paused(job: AgentJobRow) {
      if (job.payer !== city || !isEditorialJob(job)) return false;
      if (waitingOnly(job)) {
        return (
          (editor.paused(CITY_REPLAY_AGENT) && !editor.active(CITY_RECAP_AGENT)) ||
          (editor.paused(CITY_RECAP_AGENT) && !editor.active(CITY_REPLAY_AGENT))
        );
      }
      return editor.paused(CITY_RECAP_AGENT);
    },
    checkInputs(assignment: Record<string, unknown> | undefined, allPublic: boolean) {
      if (assignment && !allPublic) throw new SvcFailure("deny", "Event drafts require public materials.");
    },
    checkCheckpoint(id: string, seq: number) {
      if (store.supersededRecapCheckpoint(id, seq))
        throw new SvcFailure("bad", "This checkpoint uses earlier event materials. Continue from the latest version.");
    },
    canRestore(job: AgentJobRow) {
      return !isEditorialJob(job);
    },
    checkContinuation(job: AgentJobRow, action: "resume" | "restore") {
      if (action === "restore" ? isEditorialJob(job) : job.payer === city && job.owner !== city)
        throw new SvcFailure("deny", "Edit the delivered draft in Post or start a personal request.");
    },
    revoked(id: string) {
      const row = store.getRoutine(city, id);
      if (!row?.lastJob || row.enabled || row.asker !== row.owner || row.owner === city || isCoordinator(row.owner)) return;
      const job = store.getOwnedJob(city, row.owner, row.lastJob);
      if (!job || job.bot !== row.bot || job.asker !== row.owner || !["running", "queued", "waiting_approval"].includes(job.state)) return;
      const trigger = store.recapTrigger(job.id);
      if (trigger && automaticArticle(trigger)?.id === row.id) return job;
    },
  };
}
