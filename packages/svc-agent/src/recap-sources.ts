import { paginateEventItems, type RecapSource } from "@pol/app-kit";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import {
  type ArchiveBlobReader,
  type EventEntry,
  isRecapCandidateStillPublic,
  pendingMaterials,
  prepareRecapSession,
  RECAP_WATCHED_TYPES,
  type RecapDraftInput,
  type RecapDraftSelectionOptions,
  type RecapScanFilter,
  type RecapScanPolicy,
  type RecapScanSnapshot,
  type RecapWait,
  recapReferences,
  scanRecapCandidates,
  selectRecapDraft,
  uniqueSession,
} from "@pol/svc-kit/archive-materials";
import { createStorageCityReader, loadFoldedCityView } from "./city-reader.ts";
import { hasStoredBlob, readStoredBlob } from "./record-scope.ts";

export type { EventEntry };

interface RecapOptions extends Omit<RecapScanPolicy, "history">, RecapDraftSelectionOptions {
  readonly storage: Storage;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
}

export type EditorialScan = Pick<RecapOptions, "storage" | "city" | "now" | "since" | "is">;
type ScanOptions = EditorialScan &
  Pick<RecapOptions, "delay" | "manual" | "review" | "personalRule" | "cityEditorial"> & {
    readonly history?: readonly RecapOptions["history"][number][] | undefined;
  };
type SourceReader = Pick<RecapOptions, "city" | "storage" | "now" | "is">;
export type PrepareArticle = (articleOnly: boolean) => Promise<RecapDraftInput | undefined>;

function storageBlobs(storage: Storage): ArchiveBlobReader {
  return {
    readBlob: (cid) => readStoredBlob(storage, cid),
    hasBlob: (cid, expected) => hasStoredBlob(storage, cid, expected),
  };
}

export function recapVersion(storage: Storage, city: string): string {
  return RECAP_WATCHED_TYPES.map((type) => storage.catalog.version(city, type)).join(",");
}

export async function recapCandidates(
  opts: ScanOptions,
  filter: RecapScanFilter = {},
  photosFor: "current" | "schedule" | RecapSource = "current",
) {
  const { storage, city, now } = opts;
  const version = recapVersion(storage, city);
  const { reader, queryMany } = createStorageCityReader(storage, city, now);
  let incomplete = false;
  const checked: typeof reader.query = async (query) => {
    const rows = await reader.query(query);
    if (rows.some((row) => row.header.body !== null && row.body === undefined)) incomplete = true;
    return rows;
  };
  const cityReader = opts.cityEditorial ? { query: checked, localQuery: checked } : reader;
  const { view } = await loadFoldedCityView(storage, cityReader, city, city, city, opts.is);
  if (view.closed !== undefined || incomplete) return;
  const held = await queryMany([
    { to: city, type: "ev/*" },
    { to: city, type: "sola/auto" },
    { to: city, type: "sola/account" },
    { to: city, type: "arc/*" },
    { to: city, type: "tape/take" },
    { to: city, by: city, type: "v02/link" },
  ]);
  if (opts.cityEditorial && held.some((row) => row.body === undefined && RECAP_WATCHED_TYPES.includes(row.header.type))) return;
  const blobs = storageBlobs(storage);
  const snapshot = scanRecapCandidates({ ...opts, version, view, held, blobs, filter, photosFor });
  if (!snapshot) return;
  const prepare = async (
    event: string,
    selection: string,
    history: RecapOptions["history"],
    articleOnly = false,
  ): Promise<RecapDraftInput | undefined> => {
    if (!selection || !event || version !== recapVersion(storage, city)) return;
    return selectRecapDraft(
      snapshot,
      { ...opts, event, selection, history, articleOnly, privateDraft: filter.privateDraft === true },
      blobs,
    );
  };
  return { ...snapshot, prepare };
}

export async function eventMaterials(
  opts: SourceReader,
  filter: RecapScanFilter & { readonly stage?: boolean; readonly recording?: string; readonly deck?: string },
) {
  const snapshot = await recapCandidates({ ...opts, since: 0, delay: 0, manual: true, review: true }, filter);
  const matches = (recording?: string, deck?: string) =>
    (!filter.recording || recording === filter.recording) && (!filter.deck || deck === filter.deck);
  const items = snapshot?.items.filter((item) => matches(item.recordingRef, item.deckRef)) ?? [];
  const page = { ...paginateEventItems(items, 12, undefined), total: items.length };
  const selected = items.length === 1 && items[0]?.ready ? items[0] : undefined;
  const session = selected?.session;
  const prepare: PrepareArticle | undefined =
    filter.privateDraft && selected && session && snapshot
      ? (articleOnly) => snapshot.prepare(selected.ref, session, [], articleOnly)
      : undefined;
  if (!filter.stage || !snapshot) return { ...page, staged: undefined, prepare };
  const candidates = snapshot.candidates.filter((item) => matches(item.recording.ref, item.deckRef));
  return { ...page, prepare, staged: stageEventMaterialsForChat(opts, { ...snapshot, candidates }) };
}

export async function recapStillPublic(
  opts: SourceReader,
  source: RecapSource,
  phase: "delivery" | "privateDraft" | "history" = "history",
): Promise<boolean> {
  const snapshot = await recapCandidates(
    { ...opts, delay: 0, since: 0, manual: false, review: source.reviewOnly === true },
    { event: source.event },
    phase === "history" ? source : "current",
  );
  return (
    !!snapshot &&
    snapshot.version === recapVersion(opts.storage, opts.city) &&
    isRecapCandidateStillPublic(snapshot, storageBlobs(opts.storage), source, phase)
  );
}

interface RecapRefresh {
  readonly waitingFor?: RecapWait | undefined;
  readonly allowTranscriptOnly?: boolean;
  readonly waitOnMissing?: boolean;
}

export function nextRecap(input: RecapOptions, previous?: RecapSource): Promise<RecapDraftInput | undefined>;
export function nextRecap(
  input: RecapOptions,
  previous: RecapSource | undefined,
  refresh: RecapRefresh,
): Promise<RecapDraftInput | RecapWait | undefined>;
export async function nextRecap(
  input: RecapOptions,
  previous?: RecapSource,
  refresh?: RecapRefresh,
): Promise<RecapDraftInput | RecapWait | undefined> {
  const waiting = refresh?.waitingFor;
  if (input.cityEditorial && (!input.event || (!input.selection && !waiting) || (previous && input.event !== previous.event))) return;
  if (waiting && ((input.event && waiting.event !== input.event) || (previous && waiting.event !== previous.event))) return;
  const opts = input.cityEditorial ? { ...input, review: true } : input;
  const snapshot = await recapCandidates(
    opts,
    {
      event: waiting?.event ?? previous?.event ?? opts.event,
      privateDraft: opts.privateDraft === true,
      includeEmpty: !!refresh,
      allowTranscriptOnly: !!refresh?.allowTranscriptOnly,
    },
    previous || opts.selection || opts.review || waiting ? "current" : "schedule",
  );
  if (!snapshot || snapshot.version !== recapVersion(opts.storage, opts.city)) return;
  const { version, items } = snapshot;
  let selection = opts.selection;
  if (waiting) {
    const row = uniqueSession(items, waiting);
    if (!row) return;
    if (pendingMaterials(row) || row.status === "transcript_only") return waiting;
    if (!row.ready || !row.session || (selection && row.session !== selection)) return;
    if (waiting.failedAudio && previous?.id === row.session) return waiting;
    selection = row.session;
  }
  const draft = selectRecapDraft(snapshot, { ...opts, selection }, storageBlobs(opts.storage), waiting ? undefined : previous);
  if (draft) return draft;
  if (previous && !waiting && refresh?.waitOnMissing && recapVersion(opts.storage, opts.city) === version) {
    const row = uniqueSession(items, { ...recapReferences(previous), status: "missing_files" });
    return row && pendingMaterials(row);
  }
  return;
}

function stageEventMaterialsForChat(opts: SourceReader, snapshot: RecapScanSnapshot) {
  const blobs = storageBlobs(opts.storage);
  for (const candidate of snapshot.candidates) {
    if (candidate.url) continue;
    const session = prepareRecapSession(opts.city, blobs, snapshot, candidate);
    if (!session) continue;
    const { source, details, media, transcriptLines, speech } = session;
    const encoder = new TextEncoder();
    const files: { path: string; bytes: Uint8Array }[] = [];
    const transcriptPath = transcriptLines?.length ? "/workspace/inputs/transcript.txt" : undefined;
    if (transcriptLines?.length) {
      files.push({ path: "inputs/transcript.txt", bytes: encoder.encode(transcriptLines.join("\n")) });
    }
    for (const att of media.attachments) {
      const attBytes = blobs.readBlob(att.cid);
      if (attBytes) files.push({ path: `inputs/${att.name}`, bytes: attBytes });
    }
    const sessionJson = JSON.stringify(
      {
        ...details,
        deckRef: candidate.deckRef,
        slideCount: media.slideCount,
        ...(transcriptPath ? { transcriptPath } : {}),
        ...speech,
      },
      null,
      2,
    );
    files.unshift({ path: "inputs/session.json", bytes: encoder.encode(sessionJson) });
    return {
      source,
      files,
      summary: {
        sessionPath: "/workspace/inputs/session.json",
        ...(media.deckPath ? { deckPath: media.deckPath } : {}),
        ...(transcriptPath ? { transcriptPath } : {}),
        photoCount: media.pictures.filter((p) => !p.slide).length,
        slideCount: media.slideCount,
        hasAudioToTranscribe: Boolean(candidate.recording.audio),
        stagedFiles: files.map((f) => `/workspace/${f.path}`),
      },
    };
  }
  return;
}
