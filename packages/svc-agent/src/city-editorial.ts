import { draftSchedule, FEED_POST_TYPE, hashCommandInput, type RecapSource } from "@pol/app-kit";
import {
  type BoardEditorial,
  CITY_FEED_AGENT,
  CITY_RECAP_AGENT,
  CITY_REPLAY_AGENT,
  type EditorialReplay,
} from "@pol/contract/svc/workflow";
import type { Storage } from "@pol/host";
import { SvcFailure, type Who } from "@pol/svc-kit";
import { pendingMaterials, type RecapWait } from "@pol/svc-kit/archive-materials";
import {
  buildFeedPostRecordBody,
  type FeedScan,
  feedScanCurrent,
  feedScanVersion,
  isFeedCandidateStillEligible,
  scanFeedPublishCandidates,
  toFeedPostValueMap,
  validateFeedBriefDraft,
} from "./city-feed.ts";
import { cityAgentReference } from "./city-work.ts";
import { type EditorialEvent, type EventEntry, editorialBatch, editorialEvents, primaryEditor } from "./event-editors.ts";
import { AgentInterruption } from "./interruption.ts";
import { recapVersion } from "./recap-sources.ts";
import type { AgentRunner } from "./runner.ts";
import type { AgentStore } from "./store.ts";

const REMIND_AFTER_MS = 30 * 60_000;
const MAX_LOOKBACK_MS = 7 * 24 * 60 * 60_000;
const MAX_DISPATCH = 4;

interface Scope {
  city: string;
  storage: Storage;
  store: AgentStore;
  is: (asker: string | undefined, who: Who) => boolean;
  enabled: () => boolean;
}

export async function stillAssigned(
  scope: Scope,
  now: number,
  event: string,
  owner: string,
  bot: string,
  source?: RecapSource,
  history = false,
) {
  const { city, store, storage, is, enabled } = scope;
  const version = recapVersion(storage, city);
  const entries = await editorialEvents({ city, storage, is, now, event, since: history ? 0 : now - MAX_LOOKBACK_MS });
  const entry = entries.find((item) => item.event === event);
  return (
    enabled() &&
    entry?.owner === owner &&
    is(owner, "coordinator") &&
    primaryEditor(store, city, owner) === bot &&
    version === recapVersion(storage, city) &&
    (!source ||
      entry.items.some((row) => row.ready && !row.reviewOnly && row.session === source.id && (history || row.article === "missing")))
  );
}

function target(row: EventEntry, event: EditorialEvent, now: number) {
  if (row.reviewOnly || row.article !== "missing") return;
  if (row.session && row.ready && row.recordingRef) return { kind: "draft" as const, session: row.session };
  if (now - event.end < REMIND_AFTER_MS || event.items.length !== 1) return;
  const wait = pendingMaterials(row);
  if (wait) return { kind: "request" as const, wait };
}

function assignmentName(title: string, wait?: RecapWait) {
  const action = !wait
    ? "Prepare Recap"
    : wait.status === "missing_recording"
      ? "Add recording"
      : wait.status === "missing_slides"
        ? "Add slides"
        : "Check recording";
  return [action, title.slice(0, 120)].join(" · ");
}

export class CityEditorial {
  private scanning = false;
  private disposed = false;
  private readonly since: number;
  private readonly scope: Scope;
  private readonly runner: AgentRunner;
  constructor(scope: Scope, runner: AgentRunner, now: number) {
    this.scope = scope;
    this.runner = runner;
    this.since = scope.store.editorialStart(scope.city, now);
    runner.assignments.editor.observeFrom(this.since);
  }

  get enabled() {
    return !this.disposed && this.scope.enabled();
  }

  dispose() {
    this.disposed = true;
  }

  async tick(now: number) {
    if (this.scanning || this.disposed || !this.runner.isReady()) return [];
    this.scanning = true;
    try {
      const results = await this.runner.assignments.editor.dispatch(this.scope, this.runner, this.since, now, () => !this.disposed);
      for (const row of results) {
        if (row.job && row.id.startsWith("city-feed-")) {
          await this.runner.waitForJob(row.job);
        }
      }
      return results;
    } finally {
      this.scanning = false;
    }
  }
}

type Assignment = ReturnType<AgentStore["editorialAssignments"]>[number];

function stage(job: Assignment) {
  if (job.state === "done") return job.delivered ? "review" : "failed";
  if (job.state === "failed" || job.state === "stopped") return job.state;
  if (job.state === "running") return "writing";
  if (job.wait === "missing_recording") return "needs_recording";
  if (job.wait === "missing_slides") return "needs_slides";
  return job.wait ? "needs_check" : "queued";
}

export class CityAssigningEditor {
  private latest?: { valid: () => boolean; events: Map<string, EditorialEvent> };
  private feed: { readonly revision: number; readonly scan: FeedScan } | undefined;
  private since?: number;
  private current: (agentId?: string) => number;
  private readonly store: AgentStore;
  private readonly city: string;
  private readonly enabled: () => boolean;

  constructor(city: string, store: AgentStore, enabled: () => boolean) {
    this.store = store;
    this.current = store.editorialManaged(city) ? () => 0 : () => 1;
    this.city = city;
    this.enabled = enabled;
  }

  observeFrom(since: number) {
    this.since = since;
  }

  manage(city: string, revision: (agentId?: string) => number) {
    if (city !== this.city) throw new Error("Wrong city for the assigning editor.");
    this.store.manageEditorial(city);
    this.current = revision;
    this.feed = undefined;
    return () => {
      if (this.current === revision) {
        this.current = () => 0;
        this.feed = undefined;
      }
    };
  }

  revisionOf(agentId: string = CITY_RECAP_AGENT) {
    return this.current(agentId);
  }

  paused(agentId: string = CITY_RECAP_AGENT) {
    return this.current(agentId) === 0;
  }

  active(agentId: string = CITY_RECAP_AGENT) {
    return this.enabled() && this.current(agentId) > 0;
  }

  progress(city: string, me: string, now: number, read: (since: number) => EditorialReplay[]): BoardEditorial[] {
    if (city !== this.city || this.since === undefined) return [];
    const since = Math.max(this.since, now - MAX_LOOKBACK_MS);
    const events = this.latest?.valid() ? this.latest.events : undefined;
    const blockOf = (agentId: string) => {
      const revision = this.revisionOf(agentId);
      return revision < 0 ? "revoked" : revision === 0 || !this.enabled() ? "paused" : "";
    };
    const recapBlocked = blockOf(CITY_RECAP_AGENT);
    const replayBlocked = blockOf(CITY_REPLAY_AGENT);
    const jobs = events && (!recapBlocked || !replayBlocked) ? this.store.editorialAssignments(city, since) : [];
    return read(since)
      .map(({ event, title, href, replay, updatedAt }) => {
        const entry = events?.get(event);
        const owner = entry?.owner ?? "";
        const bot = owner && primaryEditor(this.store, city, owner);
        const current = jobs.filter(
          (j) =>
            j.event === event &&
            j.owner === owner &&
            j.bot === bot &&
            (!j.source || entry?.items.some((i) => i.session === j.source && !i.reviewOnly && i.article === "missing")),
        );
        const job = current.sort((a, b) => Number(a.state === "done") - Number(b.state === "done") || b.updatedAt - a.updatedAt)[0];
        const published = entry?.items.length && entry.items.every((row) => row.article === "published");
        const readyToDraft = !!entry?.items.some((r) => r.ready && !r.reviewOnly && r.article === "missing");
        const waitingMaterial =
          !readyToDraft &&
          (!!job?.wait ||
            (!!entry &&
              entry.items.length === 1 &&
              now - entry.end >= REMIND_AFTER_MS &&
              !!entry.items[0] &&
              !entry.items[0].ready &&
              !!pendingMaterials(entry.items[0])));
        const blocked = waitingMaterial ? replayBlocked : recapBlocked;
        const activeJob = blocked ? undefined : job;
        const shownJob = activeJob && readyToDraft && activeJob.wait ? { ...activeJob, wait: undefined } : activeJob;
        const assignment = published
          ? "published"
          : blocked || (!events ? "checking" : shownJob ? stage(shownJob) : entry && !bot ? "unassigned" : "waiting");
        return {
          event,
          title,
          href,
          owner,
          replay,
          assignment,
          updatedAt: Math.max(updatedAt, activeJob?.updatedAt ?? job?.updatedAt ?? 0),
          canOpen: !!activeJob && !published && me === owner,
        };
      })
      .sort((a, b) => Number(b.updatedAt) - Number(a.updatedAt) || a.event.localeCompare(b.event));
  }

  issuedBy(value: unknown, expectedAgent?: string) {
    if (
      typeof value !== "object" ||
      value === null ||
      !("agentId" in value) ||
      typeof value.agentId !== "string" ||
      !("city" in value) ||
      value.city !== this.city ||
      !("revision" in value)
    )
      return false;
    const canonical = value.agentId === "assigning-editor" ? (expectedAgent ?? CITY_RECAP_AGENT) : value.agentId;
    if (canonical !== CITY_RECAP_AGENT && canonical !== CITY_REPLAY_AGENT) return false;
    if (expectedAgent && canonical !== expectedAgent) return false;
    return this.active(canonical) && value.revision === this.revisionOf(canonical);
  }

  async dispatch(scope: Scope, runner: AgentRunner, since: number, now: number, running: () => boolean) {
    const { city, store, storage, is, enabled } = scope;
    if (city !== this.city || !enabled()) {
      this.feed = undefined;
      return [];
    }
    const anyEditorialActive = () => running() && enabled() && (this.active(CITY_REPLAY_AGENT) || this.active(CITY_RECAP_AGENT));
    const feedRevision = this.revisionOf(CITY_FEED_AGENT);
    const feedActive = () => running() && enabled() && this.active(CITY_FEED_AGENT) && this.revisionOf(CITY_FEED_AGENT) === feedRevision;
    if (!feedActive()) this.feed = undefined;
    if (!anyEditorialActive() && !feedActive()) return [];
    const results = [];
    if (anyEditorialActive()) {
      const scan = { storage, city, is, now, since: Math.max(since, now - MAX_LOOKBACK_MS) };
      const version = recapVersion(storage, city);
      const batch = await editorialBatch(scan);
      const events = batch?.events ?? [];
      if (anyEditorialActive() && version === recapVersion(storage, city)) {
        this.latest = {
          valid: () => running() && version === recapVersion(storage, city),
          events: new Map(events.map((entry) => [entry.event, entry])),
        };
        const histories = new Map<string, ReturnType<AgentStore["recapHistory"]>>();
        for (const entry of events) {
          const { event, owner, title } = entry;
          if (!owner || !is(owner, "coordinator")) continue;
          const bot = primaryEditor(store, city, owner);
          if (!bot) continue;
          const personal = store
            .listRoutines(city, owner)
            .some(
              (r) =>
                r.enabled &&
                r.plugins?.includes("archive") &&
                r.plugins.includes("post") &&
                draftSchedule(r.schedule) &&
                Number(r.lastCursor?.split(":")[0]) < entry.end &&
                (r.prompt === "*" || title.toLowerCase().includes(r.prompt.toLowerCase())),
            );
          for (const row of entry.items) {
            if (personal && row.decks > 0 && row.deckRef !== row.recordingRef) continue;
            if (!anyEditorialActive() || version !== recapVersion(storage, city) || results.length >= MAX_DISPATCH) break;
            const plan = target(row, entry, now);
            if (!plan) continue;
            const agentId = plan.kind === "request" ? CITY_REPLAY_AGENT : CITY_RECAP_AGENT;
            const revision = this.revisionOf(agentId);
            const planActive = () => running() && enabled() && this.active(agentId) && this.revisionOf(agentId) === revision;
            if (!planActive()) continue;
            const id = "city-recap-" + hashCommandInput({ city, event, recording: entry.items.length > 1 ? row.recordingRef : "" });
            const assigned = () =>
              store.findJobByClientId(city, owner, id) ||
              store.hasWaitingRecap(city, owner, event, row.recordingRef, row.originalRecordingRef);
            if (assigned()) continue;
            const history = histories.get(owner) ?? store.recapHistory(city, owner);
            histories.set(owner, history);
            if (history.some((h) => h.id === row.session)) continue;
            try {
              const input = plan.kind === "draft" ? await batch?.prepare(event, plan.session, history) : undefined;
              if (plan.kind === "draft" && (!input || input.version !== version)) continue;
              const wait = plan.kind === "request" ? plan.wait : undefined;
              const baseAsk = "Prepare a private event Recap for the host. Use only the supplied public materials. Do not publish.";
              const recapRef = input ? cityAgentReference(store, city, CITY_RECAP_AGENT, now, `${baseAsk}\n${title}`) : "";
              const job = store.transaction(() => {
                if (
                  !planActive() ||
                  version !== recapVersion(storage, city) ||
                  !is(owner, "coordinator") ||
                  primaryEditor(store, city, owner) !== bot ||
                  assigned() ||
                  store.recapHistory(city, owner).some((h) => h.id === row.session)
                )
                  return;
                return runner.start(
                  owner,
                  {
                    id,
                    owner,
                    bot,
                    continueBot: false,
                    role: "editor",
                    profile: "writing",
                    plugins: [],
                    uses: ["blobs", "vision"],
                    ask: recapRef ? `${baseAsk}${recapRef}` : baseAsk,
                    ...(input ? { attachments: input.attachments } : {}),
                  },
                  {
                    kind: "routine",
                    eventPayload: {
                      manual: false,
                      initiator: { agentId, city, revision },
                      cityEditorial: true,
                      triggerKind: "event",
                      eventType: "tape/take",
                      eventTitle: title.slice(0, 120),
                      eventPath: row.path,
                      name: assignmentName(title, wait),
                      article: { language: "zh-Hans" },
                      ...(input ? { recap: input.source } : { waitingFor: wait }),
                    },
                    incrementUnreadOnDone: true,
                  },
                );
              });
              if (job) results.push({ id, bot, triggered: true, job: job.job, status: wait ? "waiting" : "running" });
            } catch {
              results.push({ id, bot, triggered: false, status: "unavailable" });
            }
          }
          if (results.length >= MAX_DISPATCH) break;
        }
      }
    }
    if (!feedActive()) {
      this.feed = undefined;
    } else if (runner.canSignCityRecords() && results.length < MAX_DISPATCH) {
      const kept = this.feed?.revision === feedRevision ? this.feed.scan : undefined;
      const feedBatch =
        kept && feedScanCurrent(storage, city, kept, now) ? kept : await scanFeedPublishCandidates({ storage, city, store, now, is });
      this.feed = { revision: feedRevision, scan: feedBatch };
      if (feedActive() && feedBatch.version === feedScanVersion(storage, city)) {
        for (const candidate of feedBatch.candidates) {
          if (!feedActive() || feedBatch.version !== feedScanVersion(storage, city) || results.length >= MAX_DISPATCH) {
            return results;
          }
          if (store.findJobByClientId(city, city, candidate.clientId)) continue;
          try {
            const started = store.transaction(() => {
              if (!feedActive() || feedBatch.version !== feedScanVersion(storage, city)) return undefined;
              if (store.findJobByClientId(city, city, candidate.clientId)) return undefined;
              const feedRef = cityAgentReference(store, city, CITY_FEED_AGENT, now, candidate.prompt);
              return runner.runCityEvidence({
                clientId: candidate.clientId,
                digest: hashCommandInput({ key: candidate.postKey, recapCid: candidate.recapCid, from: candidate.from }),
                slot: "writing",
                ask: "Draft a public feed post from the published event Recap.",
                dispatch: {
                  kind: "evidence",
                  agentId: CITY_FEED_AGENT,
                  room: false,
                  feed: true,
                },
                prompt: candidate.prompt,
                ...(feedRef ? { reference: feedRef } : {}),
                allowed: feedActive,
                finish: async ({ text, model, jobId, signer, now: runnerNow }) => {
                  const draft = validateFeedBriefDraft(text, {
                    eventTitle: candidate.eventTitle,
                    speakers: candidate.creator,
                  });
                  const liveNow = runnerNow();
                  const eligible = await isFeedCandidateStillEligible(
                    {
                      storage,
                      city,
                      now: liveNow,
                      is,
                    },
                    feedBatch,
                    candidate,
                  );
                  if (!eligible || !feedActive()) {
                    throw new AgentInterruption("materials");
                  }
                  const postBody = buildFeedPostRecordBody(candidate, draft, {
                    jobId,
                    ...(model ? { model } : {}),
                    publishedAt: Math.trunc(liveNow),
                  });
                  const written = await signer.putRecord(FEED_POST_TYPE, candidate.postKey, toFeedPostValueMap(postBody));
                  if (written.stat !== "ok" && written.stat !== "have") {
                    throw new SvcFailure("busy", "Could not publish feed post.");
                  }
                },
              });
            });
            if (started?.created) {
              results.push({
                id: candidate.clientId,
                bot: CITY_FEED_AGENT,
                triggered: true,
                job: started.job,
                status: "running",
              });
            }
          } catch {
            results.push({ id: candidate.clientId, bot: CITY_FEED_AGENT, triggered: false, status: "unavailable" });
          }
        }
      }
    }
    return results;
  }
}
