export const MAX_TAINT_SOURCES = 16;
export const MAX_TAINT_SESSIONS = 4_096;
export const DRAFT_TAINT_WARNING =
  "Draft incorporates context after reading restricted records; verify no private data is disclosed before publishing.";

export type ReaderScope =
  | { readonly kind: "public" }
  | {
      readonly kind: "readers";
      readonly dids: ReadonlySet<string>;
      readonly sources: readonly string[];
    };

export const PUBLIC_SCOPE: ReaderScope = Object.freeze({ kind: "public" });

export interface RecordScopeInput {
  readonly by?: string;
  readonly type?: string;
  readonly body?: Record<string, unknown>;
}

export interface ClassifiedRecordScope {
  readonly readers: ReadonlySet<string> | "public";
  readonly label: string;
}

export interface TaintPersistence {
  load(sessionId: string): ReaderScope | undefined;
  save(sessionId: string, scope: ReaderScope): void;
}

export type FlowDecision =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: "destination_widens_readers";
      readonly reason: string;
      readonly sources: readonly string[];
    };

export class TaintFlowError extends Error {
  override readonly name = "TaintFlowError";
  readonly code = "destination_widens_readers" as const;
  readonly sources: readonly string[];

  constructor(reason: string, sources: readonly string[]) {
    super(reason.startsWith("destination_widens_readers") ? reason : `destination_widens_readers: ${reason}`);
    this.sources = Object.freeze([...sources]);
  }
}

function extractDidStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("did:")) out.push(trimmed);
    }
  }
  return out;
}

function extractSingleDid(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  return trimmed.startsWith("did:") ? [trimmed] : [];
}

function cloneReaders(dids: Iterable<string>): ReadonlySet<string> {
  return new Set(dids);
}

function mergeSources(left: readonly string[], right: readonly string[], maxSources: number): readonly string[] {
  const cap = Math.max(1, Math.trunc(maxSources));
  const merged: string[] = [];
  for (const item of left) {
    if (merged.length >= cap) break;
    if (item && !merged.includes(item)) merged.push(item);
  }
  for (const item of right) {
    if (merged.length >= cap) break;
    if (item && !merged.includes(item)) merged.push(item);
  }
  return Object.freeze(merged);
}

export function classifyRecordScope(record: RecordScopeInput): ClassifiedRecordScope {
  const by = typeof record.by === "string" && record.by.trim() !== "" ? record.by.trim() : undefined;
  const type = typeof record.type === "string" && record.type.trim() !== "" ? record.type.trim() : undefined;
  const body = record.body;

  if (type === "me" || type?.startsWith("me/")) {
    return {
      readers: new Set(by ? [by] : []),
      label: `${type} (${by ?? "private"})`,
    };
  }

  if (body?.visibility === "private") {
    return {
      readers: new Set(by ? [by] : []),
      label: `${type ?? "record"} (${by ?? "private"})`,
    };
  }

  const explicitReaders = [
    ...extractDidStrings(body?.readers),
    ...extractDidStrings(body?.recipients),
    ...extractSingleDid(body?.recipient),
  ];
  const memberDids = extractDidStrings(body?.members);
  const isRestrictedVisibility = body?.visibility === "restricted" || body?.visibility === "circle";
  const isRestrictedType = type !== undefined && (type.startsWith("dm/") || type.startsWith("mail/") || type.startsWith("circle/"));

  if (isRestrictedVisibility || isRestrictedType) {
    const toDid = extractSingleDid(body?.to);
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders, ...memberDids, ...toDid]);
    return {
      readers: all,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  if (explicitReaders.length > 0) {
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders]);
    return {
      readers: all,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  return {
    readers: "public",
    label: `${type ?? "record"} (${by ?? "public"})`,
  };
}

export function intersectReaderScopes(left: ReaderScope, right: ReaderScope, maxSources = MAX_TAINT_SOURCES): ReaderScope {
  if (left.kind === "public" && right.kind === "public") return PUBLIC_SCOPE;
  if (left.kind === "public" && right.kind === "readers") {
    return Object.freeze({
      kind: "readers",
      dids: cloneReaders(right.dids),
      sources: mergeSources([], right.sources, maxSources),
    });
  }
  if (left.kind === "readers" && right.kind === "public") {
    return Object.freeze({
      kind: "readers",
      dids: cloneReaders(left.dids),
      sources: mergeSources(left.sources, [], maxSources),
    });
  }
  if (left.kind === "readers" && right.kind === "readers") {
    const intersection = new Set<string>();
    for (const did of left.dids) {
      if (right.dids.has(did)) intersection.add(did);
    }
    return Object.freeze({
      kind: "readers",
      dids: intersection,
      sources: mergeSources(left.sources, right.sources, maxSources),
    });
  }
  return PUBLIC_SCOPE;
}

export function observeRecord(current: ReaderScope, record: RecordScopeInput, maxSources = MAX_TAINT_SOURCES): ReaderScope {
  const classified = classifyRecordScope(record);
  if (classified.readers === "public") {
    return current.kind === "public" ? PUBLIC_SCOPE : current;
  }
  const observed: ReaderScope = Object.freeze({
    kind: "readers",
    dids: cloneReaders(classified.readers),
    sources: Object.freeze([classified.label]),
  });
  return intersectReaderScopes(current, observed, maxSources);
}

export function canFlowTo(current: ReaderScope, destination: "public" | ReadonlySet<string>): FlowDecision {
  if (current.kind === "public") return { ok: true };
  if (destination === "public") {
    return {
      ok: false,
      code: "destination_widens_readers",
      reason: "destination_widens_readers: public destination widens restricted reader scope",
      sources: current.sources,
    };
  }
  let unauthorizedCount = 0;
  for (const did of destination) {
    if (!current.dids.has(did)) unauthorizedCount += 1;
  }
  if (unauthorizedCount > 0) {
    return {
      ok: false,
      code: "destination_widens_readers",
      reason:
        current.dids.size === 0
          ? "destination_widens_readers: disjoint reader sets collapsed to empty set"
          : `destination_widens_readers: destination widens scope by ${unauthorizedCount} unauthorized reader(s)`,
      sources: current.sources,
    };
  }
  return { ok: true };
}

export function assertCanFlowTo(current: ReaderScope, destination: "public" | ReadonlySet<string>): void {
  const decision = canFlowTo(current, destination);
  if (!decision.ok) {
    throw new TaintFlowError(decision.reason, decision.sources);
  }
}

export function serializeReaderScope(scope: ReaderScope): string {
  if (scope.kind === "public") {
    return JSON.stringify({ kind: "public" });
  }
  return JSON.stringify({
    kind: "readers",
    dids: [...scope.dids],
    sources: [...scope.sources],
  });
}

export function deserializeReaderScope(raw: string | null | undefined, maxSources = MAX_TAINT_SOURCES): ReaderScope {
  if (raw === null || raw === undefined || raw.trim() === "") {
    return PUBLIC_SCOPE;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return Object.freeze({
      kind: "readers",
      dids: new Set<string>(),
      sources: Object.freeze(["corrupted_taint_state"]),
    });
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return Object.freeze({
      kind: "readers",
      dids: new Set<string>(),
      sources: Object.freeze(["corrupted_taint_state"]),
    });
  }
  const rec = parsed as Record<string, unknown>;
  if (rec.kind === "public") {
    return PUBLIC_SCOPE;
  }
  if (rec.kind === "readers" && Array.isArray(rec.dids)) {
    const dids = new Set<string>();
    for (const item of rec.dids) {
      if (typeof item === "string" && item.trim() !== "") {
        dids.add(item.trim());
      }
    }
    const rawSources = Array.isArray(rec.sources) ? rec.sources.filter((s): s is string => typeof s === "string") : [];
    return Object.freeze({
      kind: "readers",
      dids,
      sources: mergeSources([], rawSources, maxSources),
    });
  }
  return Object.freeze({
    kind: "readers",
    dids: new Set<string>(),
    sources: Object.freeze(["corrupted_taint_state"]),
  });
}

function scopesEqual(a: ReaderScope, b: ReaderScope): boolean {
  if (a.kind === "public" && b.kind === "public") return true;
  if (a.kind !== "readers" || b.kind !== "readers") return false;
  if (a.dids.size !== b.dids.size || a.sources.length !== b.sources.length) return false;
  for (const did of a.dids) {
    if (!b.dids.has(did)) return false;
  }
  for (let i = 0; i < a.sources.length; i++) {
    if (a.sources[i] !== b.sources[i]) return false;
  }
  return true;
}

export class SessionTaint {
  private scope: ReaderScope;
  private readonly maxSources: number;

  constructor(initial: ReaderScope = PUBLIC_SCOPE, maxSources = MAX_TAINT_SOURCES) {
    this.scope = initial.kind === "public" ? PUBLIC_SCOPE : intersectReaderScopes(PUBLIC_SCOPE, initial, maxSources);
    this.maxSources = Math.max(1, Math.trunc(maxSources));
  }

  get current(): ReaderScope {
    return this.scope;
  }

  get isTainted(): boolean {
    return this.scope.kind === "readers";
  }

  get sources(): readonly string[] {
    return this.scope.kind === "readers" ? this.scope.sources : [];
  }

  observe(record: RecordScopeInput): ReaderScope {
    this.scope = observeRecord(this.scope, record, this.maxSources);
    return this.scope;
  }

  merge(scope: ReaderScope): ReaderScope {
    this.scope = intersectReaderScopes(this.scope, scope, this.maxSources);
    return this.scope;
  }

  canFlowTo(destination: "public" | ReadonlySet<string>): FlowDecision {
    return canFlowTo(this.scope, destination);
  }

  assertCanFlowTo(destination: "public" | ReadonlySet<string>): void {
    assertCanFlowTo(this.scope, destination);
  }
}

export class SessionTaintTracker {
  private readonly sessions = new Map<string, SessionTaint>();
  private readonly maxSessions: number;
  private readonly maxSources: number;
  private persistence: TaintPersistence | undefined;

  constructor(maxSessions = MAX_TAINT_SESSIONS, maxSources = MAX_TAINT_SOURCES, persistence?: TaintPersistence) {
    this.maxSessions = Math.max(1, Math.trunc(maxSessions));
    this.maxSources = Math.max(1, Math.trunc(maxSources));
    this.persistence = persistence;
  }

  bindPersistence(persistence: TaintPersistence): void {
    this.persistence = persistence;
    for (const [sessionId, entry] of this.sessions) {
      if (entry.isTainted) {
        persistence.save(sessionId, entry.current);
      }
    }
  }

  current(sessionId: string): ReaderScope {
    const key = sessionId.trim();
    if (!key) return PUBLIC_SCOPE;
    const entry = this.sessions.get(key);
    if (entry) {
      this.touch(key, entry);
      return entry.current;
    }
    const persisted = this.persistence?.load(key);
    if (persisted && persisted.kind === "readers") {
      this.evictIfFull();
      const hydrated = new SessionTaint(persisted, this.maxSources);
      this.sessions.set(key, hydrated);
      return hydrated.current;
    }
    return PUBLIC_SCOPE;
  }

  isTainted(sessionId: string): boolean {
    return this.current(sessionId).kind === "readers";
  }

  get(sessionId: string): SessionTaint {
    const key = sessionId.trim();
    if (!key) return new SessionTaint(PUBLIC_SCOPE, this.maxSources);
    let entry = this.sessions.get(key);
    if (!entry) {
      const persisted = this.persistence?.load(key) ?? PUBLIC_SCOPE;
      this.evictIfFull();
      entry = new SessionTaint(persisted, this.maxSources);
      this.sessions.set(key, entry);
    } else {
      this.touch(key, entry);
    }
    return entry;
  }

  hydrate(sessionId: string, scope: ReaderScope): ReaderScope {
    const key = sessionId.trim();
    if (!key) return intersectReaderScopes(PUBLIC_SCOPE, scope, this.maxSources);
    const prev = this.current(key);
    const next = intersectReaderScopes(prev, scope, this.maxSources);
    if (next.kind === "public") return PUBLIC_SCOPE;
    let entry = this.sessions.get(key);
    if (!entry) {
      this.evictIfFull();
      entry = new SessionTaint(next, this.maxSources);
      this.sessions.set(key, entry);
    } else {
      entry.merge(next);
      this.touch(key, entry);
    }
    if (!scopesEqual(prev, entry.current)) {
      this.persistence?.save(key, entry.current);
    }
    return entry.current;
  }

  observe(sessionId: string, record: RecordScopeInput): ReaderScope {
    const key = sessionId.trim();
    if (!key) return observeRecord(PUBLIC_SCOPE, record, this.maxSources);
    const prev = this.current(key);
    const next = observeRecord(prev, record, this.maxSources);
    if (next.kind === "public") return PUBLIC_SCOPE;
    let entry = this.sessions.get(key);
    if (!entry) {
      this.evictIfFull();
      entry = new SessionTaint(next, this.maxSources);
      this.sessions.set(key, entry);
    } else {
      entry.merge(next);
      this.touch(key, entry);
    }
    if (!scopesEqual(prev, entry.current)) {
      this.persistence?.save(key, entry.current);
    }
    return entry.current;
  }

  canFlowTo(sessionId: string, destination: "public" | ReadonlySet<string>): FlowDecision {
    return canFlowTo(this.current(sessionId), destination);
  }

  assertCanFlowTo(sessionId: string, destination: "public" | ReadonlySet<string>): void {
    assertCanFlowTo(this.current(sessionId), destination);
  }

  deleteSession(sessionId: string): void {
    const key = sessionId.trim();
    if (key) this.sessions.delete(key);
  }

  private evictIfFull(): void {
    while (this.sessions.size >= this.maxSessions) {
      const oldest = this.sessions.keys().next().value;
      if (oldest === undefined) break;
      this.sessions.delete(oldest);
    }
  }

  private touch(key: string, entry: SessionTaint): void {
    this.sessions.delete(key);
    this.sessions.set(key, entry);
  }
}
