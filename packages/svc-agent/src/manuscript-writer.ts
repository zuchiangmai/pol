import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  archiveFromHeld,
  archivePublicAccess,
  calendarFromHeld,
  type DeckFlipPoint,
  Materials,
  parseHeld,
  resolveCityRef,
  Takes,
  type TranscriptSeg,
  type v02FromHeld,
} from "@pol/app-kit";
import { type CityView, resolveCityDid } from "@pol/contract/city";
import type { HeldRecord } from "@pol/contract/records";
import type { Storage } from "@pol/host";
import type { Who } from "@pol/svc-kit";
import { Cid, DRISL, toHex } from "@pol/zu";
import type { CityRecordSigner } from "./city-pass.ts";
import { formatClock, type ManuscriptModel } from "./manuscript-compose.ts";
import type { AgentStore } from "./store.ts";
import type { KeptBlobRef } from "./tools.ts";

export type { ManuscriptModelMessage } from "./manuscript-compose.ts";

const MANUSCRIPT_SWEEP_INTERVAL_MS = 60_000;
const MANUSCRIPT_INITIAL_DELAY_MS = 180_000;

export interface ManuscriptWriterOptions {
  readonly city: string;
  readonly store: AgentStore;
  readonly storage?: Storage;
  readonly citySigner?: CityRecordSigner;
  readonly keepBlob?: (bytes: Uint8Array, mime: string) => Promise<KeptBlobRef> | KeptBlobRef;
  readonly hasModelBackend: () => boolean;
  readonly callModel: ManuscriptModel;
  readonly is?: (asker: string | undefined, who: Who) => boolean;
  readonly now?: () => number;
  readonly initialDelayMs?: number;
  readonly sweepIntervalMs?: number;
  readonly debounceMs?: number;
  readonly chunkChars?: number;
  readonly log?: {
    info(msg: string, ...args: unknown[]): void;
    warn(msg: string, ...args: unknown[]): void;
  };
}

function slideAtTime(flips: readonly DeckFlipPoint[] | undefined, tMs: number): number {
  if (!flips || flips.length === 0) return 0;
  let current = flips[0]?.page ?? 0;
  for (const flip of flips) {
    if (flip.t <= tMs) current = flip.page;
    else break;
  }
  return current;
}

export function buildTranscriptPromptLines(
  segs: readonly TranscriptSeg[],
  flips: readonly DeckFlipPoint[] | undefined,
  speakers: ReadonlyMap<string, string>,
): string[] {
  const lines: string[] = [];
  for (const seg of segs) {
    const clean = seg.text.replace(/\s+/g, " ").trim();
    if (!clean) continue;
    const page = slideAtTime(flips, seg.t);
    const speakerLabel = seg.sp !== "" ? (speakers.get(seg.sp) ?? seg.sp) : "";
    const sp = speakerLabel !== "" ? `[${speakerLabel}]` : "";
    const slideTag = page > 0 ? `(#${page})` : "";
    const line = `[${formatClock(seg.t)}]${slideTag}${sp} ${clean}`;
    lines.push(line);
  }
  return lines;
}

function blobLocation(storage: Storage, cid: Cid) {
  return join(storage.root, "blobs", toHex(cid.digest.subarray(0, 1)), cid.toString());
}

export function hasStoredBlob(storage: Storage, raw: string, expected?: number) {
  try {
    const cid = Cid.parse(raw);
    if (cid.codec === DRISL) return !!readStoredBlob(storage, raw);
    const file = statSync(blobLocation(storage, cid));
    return file.isFile() && file.size > 0 && (expected === undefined || file.size === expected);
  } catch {
    return false;
  }
}

export function readStoredBlob(storage: Storage, rawCid: string | undefined): Uint8Array | undefined {
  if (!rawCid) return undefined;
  let parsedCid: Cid;
  try {
    parsedCid = Cid.parse(rawCid.trim());
  } catch {
    return undefined;
  }
  if (parsedCid.codec === DRISL) {
    const bytes = storage.block(parsedCid);
    return bytes && parsedCid.matches(bytes) ? bytes : undefined;
  }
  try {
    const blobFile = blobLocation(storage, parsedCid);
    const bytes = readFileSync(blobFile);
    return parsedCid.matches(bytes) ? bytes : undefined;
  } catch {
    return undefined;
  }
}

export function publicRecordings(held: readonly HeldRecord[], view: CityView, v02: ReturnType<typeof v02FromHeld>) {
  const publicItems = new Set(archiveFromHeld(held, view, v02).map((item) => item.cid));
  const accepts = archivePublicAccess(held, view, calendarFromHeld(held, view, v02), (key) => resolveCityRef(view, v02.here(key)));
  const restrictedTakes = new Set(
    parseHeld(held, Materials, view.did)
      .filter((item) => item.key.startsWith("tape-") && !publicItems.has(item.cid))
      .map((item) => `${item.by}~${item.key.slice(5)}`),
  );
  return v02.with(Takes, parseHeld(held, Takes, view.did)).filter((take) => {
    const ref = `${take.by}~${take.key}`;
    return (
      !take.archived &&
      !restrictedTakes.has(ref) &&
      accepts(resolveCityDid(view, take.by), [ref, `${take.by}~tape-${take.key}`], take.body.event, Takes.type)
    );
  });
}

export class ManuscriptWriterScheduler {
  private readonly initialDelayMs: number;
  private readonly sweepIntervalMs: number;

  private disposed = false;
  private initialTimer: ReturnType<typeof setTimeout> | undefined;
  private sweepTimer: ReturnType<typeof setInterval> | undefined;
  private debounceTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(opts: ManuscriptWriterOptions) {
    this.initialDelayMs = opts.initialDelayMs ?? MANUSCRIPT_INITIAL_DELAY_MS;
    this.sweepIntervalMs = opts.sweepIntervalMs ?? MANUSCRIPT_SWEEP_INTERVAL_MS;
  }

  startTimer(): void {
    if (this.disposed || this.sweepTimer !== undefined || this.initialTimer !== undefined) return;
    this.initialTimer = setTimeout(() => {
      this.initialTimer = undefined;
      if (this.disposed) return;
      void this.trigger();
      this.sweepTimer = setInterval(() => {
        if (!this.disposed) void this.trigger();
      }, this.sweepIntervalMs);
      this.sweepTimer.unref?.();
    }, this.initialDelayMs);
    this.initialTimer.unref?.();
  }

  notify(_recordType: string): void {}

  dispose(): void {
    this.disposed = true;
    if (this.initialTimer !== undefined) {
      clearTimeout(this.initialTimer);
      this.initialTimer = undefined;
    }
    if (this.sweepTimer !== undefined) {
      clearInterval(this.sweepTimer);
      this.sweepTimer = undefined;
    }
    if (this.debounceTimer !== undefined) {
      clearTimeout(this.debounceTimer);
      this.debounceTimer = undefined;
    }
  }

  trigger(): Promise<number> {
    return Promise.resolve(0);
  }

  runOnce(): Promise<number> {
    return this.trigger();
  }

  drain(): Promise<void> {
    return Promise.resolve();
  }
}
