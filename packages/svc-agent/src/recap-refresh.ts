import { posix } from "node:path";
import { automaticArticle, cityArticle, groupBy, hashCommandInput, RECAP_TASK_PREFIX, type RecapSource, recapSource } from "@pol/app-kit";
import { CITY_RECAP_AGENT, CITY_REPLAY_AGENT } from "@pol/contract/svc/workflow";
import type { Storage } from "@pol/host";
import { asObject, SvcFailure, type Who } from "@pol/svc-kit";
import { RecapWait } from "@pol/svc-kit/archive-materials";
import { cityAgentReference } from "./city-work.ts";
import { articleReworkPrompt, MAX_REWORK_ROUNDS } from "./continuation.ts";
import type { HostAttachmentStore } from "./deck-audio.ts";
import { editorialInstructions } from "./editorial-skills.ts";
import { primaryEditor } from "./event-editors.ts";
import { AgentInterruption } from "./interruption.ts";
import type { createAssignments } from "./job-assignments.ts";
import { missingRecap } from "./recap-delivery.ts";
import { nextRecap, recapVersion } from "./recap-sources.ts";
import { personalArticle, siblingEdition } from "./recap-tracks.ts";
import { isPersonalBotOwner } from "./roles.ts";
import type { StartAttachmentInput } from "./runner.ts";
import type { SandboxStagedFile } from "./sandbox.ts";
import type { AgentJobRow, AgentStore } from "./store.ts";

interface PreparedInputs {
  readonly stagedFiles: readonly SandboxStagedFile[];
  readonly directory: string | undefined;
}

interface InputHost {
  readonly city: string;
  readonly storage: Storage | undefined;
  readonly store: AgentStore;
  readonly attachments: HostAttachmentStore;
  readonly is: ((asker: string | undefined, who: Who) => boolean) | undefined;
  isCoordinator(asker: string): boolean;
  canUsePersonal(asker: string): boolean;
  now(): number;
  check(owner: string): void;
  readonly assignments: Pick<ReturnType<typeof createAssignments>, "editor" | "assignedToEditor">;
  replacePublicInputs(job: AgentJobRow, files: readonly StartAttachmentInput[]): Promise<PreparedInputs | undefined>;
  bootstrap(id: string, files?: readonly SandboxStagedFile[]): void;
}

const WAITING_MATERIALS = "Waiting for complete event materials in Archive. This draft will resume automatically.";
class WaitingForMaterials extends Error {
  readonly target: RecapWait | undefined;
  constructor(target?: RecapWait) {
    super(WAITING_MATERIALS);
    this.target = target;
  }
}

function audioVersion(source: RecapSource) {
  return hashCommandInput({
    audio: source.audio,
    parts: source.parts,
    transcript: source.transcript,
    ...(source.transcriptPatches?.length ? { transcriptPatches: source.transcriptPatches } : {}),
    durationMs: source.durationMs,
  });
}

export function createJobInputs(host: InputHost) {
  async function findDraftSource(
    row: { owner: string; id: string; prompt: string },
    delay: number,
    since: number,
    now: number,
    preview: boolean,
  ) {
    if (!host.storage) throw new SvcFailure("busy", "Archive is unavailable.");
    host.check(row.owner);
    const byJob = groupBy(preview ? [] : host.store.recapHistory(host.city, row.owner), (edition) => edition.job);
    return nextRecap({
      storage: host.storage,
      city: host.city,
      manual: false,
      review: true,
      personalRule: row.prompt,
      now,
      delay,
      since,
      history: [...byJob].flatMap(([job, versions]) => {
        const trigger = host.store.recapTrigger(job);
        return trigger && (automaticArticle(trigger)?.id === row.id || cityArticle(trigger)) ? versions : [];
      }),
      ...(host.is ? { is: host.is } : {}),
    });
  }

  async function refreshSource(
    job: AgentJobRow,
    source: RecapSource | undefined,
    rewritten: boolean,
  ): Promise<{ readonly source: RecapSource; readonly changes: string } | undefined> {
    const storage = host.storage;
    const trigger = host.store.recapTrigger(job.id);
    if (!storage || !trigger) throw new AgentInterruption("materials");
    const auto = automaticArticle(trigger);
    const article = personalArticle(trigger);
    const payload = asObject(JSON.parse(trigger));
    const waiting = payload?.waitingFor;
    const cityRun = payload?.cityEditorial === true && job.payer === host.city;
    if (waiting !== undefined && (!RecapWait.is(waiting) || (!article && !cityRun))) throw new AgentInterruption("materials");
    const cityEvent = source?.event ?? waiting?.event;
    if (!cityEvent || (cityRun && !(await host.assignments.assignedToEditor(job, cityEvent, waiting ? undefined : source))))
      throw new AgentInterruption("materials");
    const authorized = () => {
      if (!isPersonalBotOwner(host.city, job.asker, job.owner, host.canUsePersonal)) return false;
      if (auto) {
        const active = host.store.getRoutine(host.city, auto.id);
        if (
          !active?.enabled ||
          active.lastJob !== job.id ||
          active.owner !== job.owner ||
          active.bot !== job.bot ||
          active.schedule !== payload?.schedule ||
          active.prompt !== payload?.draftFilter ||
          !active.plugins?.includes("archive") ||
          !active.plugins.includes("post")
        )
          throw new AgentInterruption("aborted");
      }
      if (cityRun) {
        const active = waiting
          ? host.assignments.editor.active(CITY_REPLAY_AGENT) || host.assignments.editor.active(CITY_RECAP_AGENT)
          : host.assignments.editor.active(CITY_RECAP_AGENT);
        return active && primaryEditor(host.store, host.city, job.owner) === job.bot;
      }
      if (waiting && !auto) {
        const parent = typeof payload?.parentJob === "string" && host.store.getOwnedJob(host.city, job.owner, payload.parentJob);
        if (
          !parent ||
          parent.bot !== job.bot ||
          parent.state === "stopped" ||
          !parent.plugins?.includes("archive") ||
          !parent.plugins.includes("post")
        )
          return false;
      }
      return true;
    };
    if (!authorized()) throw new AgentInterruption("materials");
    const latest = await nextRecap(
      {
        storage,
        city: host.city,
        now: host.now(),
        ...(host.is ? { is: host.is } : {}),
        manual: !cityRun,
        delay: 0,
        since: 0,
        history: [],
        review: !source || source.reviewOnly === true,
        privateDraft: article?.existingArticle === true,
        articleOnly: !auto && !article?.subtitleLanguages?.length,
        ...(cityRun ? { cityEditorial: true, event: cityEvent, selection: waiting ? undefined : source?.id } : {}),
        ...(auto && typeof payload?.draftFilter === "string" ? { personalRule: payload.draftFilter } : {}),
      },
      source,
      { waitingFor: waiting, allowTranscriptOnly: !!article?.allowTranscriptOnly, waitOnMissing: !!article && !rewritten },
    );
    if (!latest || !authorized()) throw new AgentInterruption("materials");
    if ("status" in latest) throw new WaitingForMaterials(waiting ? undefined : latest);
    if (cityRun) {
      if (waiting && host.assignments.editor.paused(CITY_RECAP_AGENT)) throw new WaitingForMaterials();
      if (!host.assignments.editor.active(CITY_RECAP_AGENT)) throw new AgentInterruption("materials");
    }
    if (recapVersion(storage, host.city) !== latest.version) throw new AgentInterruption("materials");
    if (waiting && ((!latest.source.recording && !article?.allowTranscriptOnly) || waiting.failedAudio === audioVersion(latest.source)))
      throw new WaitingForMaterials();
    const previous = host.attachments.readFile(job.id, "inputs/session.json");
    const next = latest.source;
    if (
      !waiting &&
      JSON.stringify(next) === JSON.stringify(source) &&
      previous &&
      Buffer.from(previous).toString("utf8") === latest.material
    ) {
      return undefined;
    }
    if ((auto && !waiting) || rewritten || !recapSource(JSON.stringify({ recap: next }))) {
      throw new AgentInterruption("materials");
    }
    const prepared = await host.replacePublicInputs(job, latest.attachments);
    if (!prepared) throw new AgentInterruption("materials");
    const { stagedFiles, directory } = prepared;
    const speechChanged = !!source && audioVersion(source) !== audioVersion(next);
    const changes = [
      ...(speechChanged ? ["recording or transcript"] : []),
      ...(source && JSON.stringify(source.pictures) !== JSON.stringify(next.pictures) ? ["slides or photos"] : []),
    ];
    host.store.transaction(() => {
      if (host.store.getJob(job.id)?.state === "stopped" || !authorized() || recapVersion(storage, host.city) !== latest.version)
        throw new AgentInterruption("materials");
      const events = host.store.eventsAfter(job.id, 0);
      if (
        events.some((e) => e.kind === "done" || ((e.kind === "user" || e.kind === "steer") && asObject(JSON.parse(e.data))?.attachments))
      ) {
        throw new AgentInterruption("materials", "The event changed. Start a new draft to keep your previous work separate.");
      }
      const duplicate =
        !(payload?.manual === true && article?.keepOriginal) &&
        host.store
          .recapHistory(host.city, job.owner)
          .some(
            (h) =>
              h.job !== job.id &&
              h.id === next.id &&
              h.state !== "failed" &&
              h.state !== "stopped" &&
              !siblingEdition(trigger, host.store.recapTrigger(h.job)),
          );
      if (duplicate) throw new AgentInterruption("materials", "Another draft already uses the updated event materials.");
      const retired: string[] = [];
      for (const path of host.attachments.listFiles(job.id)) {
        if (
          (/^inputs\/(?:(?:visual-\d+|slide-\d+-\d+)\.(?:png|jpe?g|webp|gif)|deck\.(?:pdf|pptx))$/.test(path) &&
            !stagedFiles.some((f) => f.path === path)) ||
          (speechChanged && /^inputs\/(?:recap-audio-\d+-\d+\.json|recap-captions\.json|recording\.txt)$/.test(path))
        ) {
          host.attachments.removeFile(job.id, path);
          if (directory) retired.push(posix.join(directory, path));
        }
      }
      host.attachments.stageFiles(job.id, stagedFiles);
      const at = host.now();
      const baseAsk =
        source && !source.reviewOnly && job.ask.startsWith(`${RECAP_TASK_PREFIX + source.id}]`)
          ? job.ask
              .replace(RECAP_TASK_PREFIX + source.id, RECAP_TASK_PREFIX + next.id)
              .replace(editorialInstructions(Boolean(source.audio)), () => editorialInstructions(Boolean(next.audio)))
          : job.ask;
      const recapRef =
        waiting && cityRun
          ? cityAgentReference(host.store, host.city, CITY_RECAP_AGENT, at, `${baseAsk}\n${String(payload?.eventTitle ?? "")}`)
          : "";
      const ask = recapRef ? `${baseAsk}${recapRef}` : baseAsk;
      host.store.appendEvent(
        job.id,
        "routine",
        {
          ...payload,
          ...(cityRun
            ? {
                name: `Prepare Recap · ${String(payload?.eventTitle ?? "")}`,
                ...(waiting
                  ? {
                      initiator: {
                        agentId: CITY_RECAP_AGENT,
                        city: host.city,
                        revision: host.assignments.editor.revisionOf(CITY_RECAP_AGENT),
                      },
                    }
                  : {}),
              }
            : {}),
          waitingFor: undefined,
          recap: next,
        },
        at,
      );
      host.store.selectWorkspace(job.id, 0);
      host.store.updateJob(job.id, { conversationId: null, beginTurn: true, ask, deliverables: [], plan: [], updatedAt: at });
      host.bootstrap(
        job.id,
        directory
          ? stagedFiles.map((file) => ({
              ...file,
              reuseIfUnchanged: true,
              ...(file.path === "inputs/session.json" && retired.length ? { clearDirs: retired } : {}),
            }))
          : undefined,
      );
    });
    await host.store.clearTurnEnvelopes(job.id);
    return { source: next, changes: changes.join(", ") || "event or source details" };
  }

  function defer(job: AgentJobRow, current: AgentJobRow | undefined, err: unknown) {
    if (!(err instanceof WaitingForMaterials)) return;
    const at = host.now();
    const retryAt = at + 60_000;
    host.store.transaction(() => {
      if (job.payer === host.city && job.owner !== host.city && job.bot && current?.error !== WAITING_MATERIALS && !current?.retryAt) {
        host.store.upsertBotHead({ city: host.city, owner: job.owner, bot: job.bot, unreadDelta: 1, updatedAt: at });
      }
      if (err.target) {
        const trigger = host.store.recapTrigger(job.id);
        if (trigger) host.store.appendEvent(job.id, "routine", { ...asObject(JSON.parse(trigger)), waitingFor: err.target }, at);
      }
      host.store.updateJob(job.id, {
        state: "queued",
        queuedRoutine: true,
        retryAt,
        error: WAITING_MATERIALS,
        updatedAt: at,
      });
    });
    return retryAt;
  }

  function forTurn(job: AgentJobRow) {
    let source = host.store.recap(job.id);
    if (!source && !(job.profile === "writing" && host.store.recapTrigger(job.id))) return;
    let rounds = 0;
    const assertCurrent = async (current: AgentJobRow) => {
      await refreshSource(current, source, true);
    };
    return {
      get bound() {
        return !!source;
      },
      get directOwnerTurn() {
        return personalArticle(host.store.recapTrigger(job.id))?.useOpening === true;
      },
      prompt: (current: AgentJobRow) => host.store.recapPrompt(current),
      assertCurrent,
      async refresh(current: AgentJobRow) {
        const fresh = await refreshSource(current, source, false);
        if (fresh) {
          source = fresh.source;
          rounds = 0;
        }
        return fresh?.changes;
      },
      async sendBack(current: AgentJobRow) {
        const missing = rounds < MAX_REWORK_ROUNDS && missingRecap(host.store, current);
        if (!missing) return undefined;
        try {
          await assertCurrent(current);
        } catch {
          return undefined;
        }
        rounds += 1;
        return articleReworkPrompt(missing, rounds);
      },
    };
  }
  return {
    findDraftSource,
    forTurn,
    defer,
    bound: (id: string) => !!host.store.recap(id),
    hasSource: (id: string) => !!host.store.recapTrigger(id),
  };
}
