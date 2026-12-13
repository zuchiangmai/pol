import {
  type ActionOutcome,
  type CommandDefinition,
  defineCommands,
  FORM_FIELD_KINDS,
  FORM_REVIEW_STATUSES,
  FORM_SCOPES,
  type FormReviewStatus,
  formDefKey,
  isAccountHost,
  latestHostApplyOf,
  type ResolvedFormDef,
  recordCodeMap,
  refused,
  resolveCityDid,
  resolvePersonSlug,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import { type CurateEvent, type CurateFormsSnap, type CurateSnap, PLACE_MAX, WHY_MAX } from "./model.ts";

export interface CurateCommandOps {
  readSnap(): Promise<CurateSnap>;
  readForms(): Promise<CurateFormsSnap>;
  handles?(): Promise<ReadonlyMap<string, string>>;
  isClosed?(): boolean;
  pass(list: readonly CurateEvent[], note?: string): Promise<void>;
  decline(list: readonly CurateEvent[], why: string, note?: string): Promise<void>;
  bin(e: CurateEvent, on: boolean): Promise<void>;
  setHosts(e: CurateEvent, hosts: readonly string[]): Promise<void>;
  addPlace(name: string): Promise<void>;
  removePlace(name: string): Promise<void>;
  setAllowVisitors(on: boolean): Promise<void>;
  reviewEvent(input: {
    readonly key: { readonly city: string; readonly event: string };
    readonly decision: "approve" | "decline";
    readonly reason?: string;
  }): Promise<ActionOutcome<void>>;
  reviewApplication?(entryId: string, status: FormReviewStatus, note?: string): Promise<void>;
  setFormOpen?(def: Pick<ResolvedFormDef, "scope" | "target" | "title" | "fields">, open: boolean): Promise<void>;
}

const formFieldSchema = s.object({
  id: s.text(64),
  kind: s.oneOf(...FORM_FIELD_KINDS),
  label: s.text(120),
  required: s.optional(s.boolean()),
  placeholder: s.optional(s.string(160)),
  options: s.optional(s.array(s.text(80), 40)),
});

const eventSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  host: s.string(),
  hosts: s.array(s.string()),
  at: s.int(),
  title: s.string(),
  place: s.string(),
  start: s.int(),
  end: s.optional(s.int()),
  tz: s.string(),
  scope: s.oneOf("public", "polis", "link"),
  state: s.oneOf("", "cancelled"),
  review: s.oneOf("wait", "ok", "no", ""),
  why: s.string(),
  reviewBy: s.string(),
  reviewAt: s.int(),
  trashed: s.boolean(),
  goingCount: s.int(),
  pending: s.boolean(),
  archived: s.optional(s.boolean()),
});

const applicationSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  by: s.string(),
  at: s.int(),
  status: s.oneOf(...FORM_REVIEW_STATUSES),
  note: s.string(),
  ref: s.optional(s.string()),
});

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf?: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = keyOf ? all.findIndex((item) => keyOf(item) === trimmed) : -1;
    if (matched >= 0) {
      start = matched + 1;
    } else {
      const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = match ? Math.min(all.length, Number.parseInt(match[1] ?? "0", 10)) : all.length;
    }
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const last = page.at(-1);
  const lastKey = last !== undefined && keyOf ? keyOf(last) : "";
  return { items: page, nextCursor: lastKey !== "" ? lastKey : String(start + page.length) };
}

const forbiddenOffice = () =>
  refused(
    "forbidden",
    "Only coordinators and curators can open this.",
    undefined,
    "Sign in with a coordinator or curator identity before running curation writes.",
  );

const cityClosedError = () =>
  refused(
    "forbidden",
    "This city has closed. You can no longer review events.",
    undefined,
    "Switch to an active city before running curation writes.",
  );

const archivedEventError = (nextStep: string) =>
  refused(
    "forbidden",
    "This event is from the old version. Its host hasn’t upgraded yet, so the old version’s review stands.",
    undefined,
    nextStep,
  );

function matchesQuery(e: CurateEvent, rawQuery: string): boolean {
  const needle = rawQuery.trim().toLowerCase();
  if (needle === "") return true;
  const hay = [e.title, e.place, e.host, ...e.hosts, e.src?.host ?? "", e.src?.group ?? ""].join("\n").toLowerCase();
  return hay.includes(needle);
}

function resolveEvent(
  target: string,
  world: ReadonlyMap<string, CurateEvent>,
  codes: ReadonlyMap<string, string>,
): CurateEvent | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  return (
    world.get(trimmed) ??
    resolveRecordSlug(
      trimmed,
      world.values(),
      (e) => e.id,
      (e) => e.title,
      codes,
    )
  );
}

function serializeEvent(e: CurateEvent, codes: ReadonlyMap<string, string>) {
  return {
    id: e.id,
    code: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
    host: e.host,
    hosts: e.hosts,
    at: e.at,
    title: e.title,
    place: e.place,
    start: e.start,
    ...(e.end !== null ? { end: e.end } : {}),
    tz: e.tz,
    scope: e.scope,
    state: e.state,
    review: e.review,
    why: e.why,
    reviewBy: e.reviewBy,
    reviewAt: e.reviewAt,
    trashed: e.trash !== null,
    goingCount: e.going.size,
    pending: e.pending,
    ...(e.archived === true ? { archived: true } : {}),
  };
}

function serializeApp(
  entry: {
    readonly id: string;
    readonly by: string;
    readonly at: number;
    readonly status: FormReviewStatus;
    readonly note: string;
    readonly ref?: string;
  },
  codes: ReadonlyMap<string, string>,
) {
  return {
    id: entry.id,
    code: codes.get(entry.id) ?? shortCodeOfId(entry.id, codes),
    by: entry.by,
    at: entry.at,
    status: entry.status,
    note: entry.note,
    ...(entry.ref !== undefined ? { ref: entry.ref } : {}),
  };
}

async function resolveBatchEvents(ops: CurateCommandOps, rawIds: readonly string[], archivedNextStep: string) {
  if (rawIds.length === 0) {
    return { error: refused("invalid", "Choose at least one event.", "ids", "Pass one or more event codes or IDs from curate.inbox.") };
  }
  const snap = await ops.readSnap();
  if (snap.city === null || snap.office === "") return { error: forbiddenOffice() };
  if (ops.isClosed?.()) return { error: cityClosedError() };
  const codes = recordCodeMap(snap.world.keys());
  const targets: CurateEvent[] = [];
  for (const rawId of rawIds) {
    const ev = resolveEvent(rawId, snap.world, codes);
    if (!ev || ev.trash !== null) {
      return {
        error: refused("not_found", "This event can’t be found.", "ids", "Run curate.inbox to inspect pending event codes and IDs."),
      };
    }
    if (ev.archived === true) return { error: archivedEventError(archivedNextStep) };
    targets.push(ev);
  }
  return { targets, codes };
}

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export const settingsCommands = ["setAllowVisitors", "setFormOpen", "setHosts"] as const satisfies readonly (keyof ReturnType<
  typeof curateCommands
>)[];

export function curateCommands(ops: CurateCommandOps) {
  const defs = {
    inbox: cmd({
      doc: "List pending events awaiting curation review and pending host application count.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(160), "Filter inbox events by title, place, or host")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        office: s.oneOf("coordinator", "curator", ""),
        waiting: s.int(),
        pendingApplications: s.int(),
        events: s.array(eventSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry curate.inbox.",
      async run(args) {
        const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
        const codes = recordCodeMap(snap.world.keys());
        const pending = [...snap.world.values()]
          .filter((e) => e.trash === null && e.scope !== "link" && e.review === "wait")
          .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
        const filtered = args.q ? pending.filter((e) => matchesQuery(e, args.q ?? "")) : pending;
        const page = paginateItems(filtered, args.limit, args.cursor, (e) => e.id);
        return {
          ok: true,
          data: {
            ...(snap.city ? { city: { id: snap.city.id, name: snap.city.name } } : {}),
            office: snap.office,
            waiting: pending.length,
            pendingApplications: forms.applications.filter((a) => a.status === "wait").length,
            events: page.items.map((e) => serializeEvent(e, codes)),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    list: cmd({
      doc: "List curated city events by status, scope, or search query along with city venues and visitor policy.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(160), "Filter events by title, place, or host")),
        status: s.optional(s.doc(s.oneOf("all", "wait", "ok", "no", "trash"), "Review status filter (default all)")),
        scope: s.optional(s.doc(s.oneOf("public", "polis", "link"), "Visibility scope filter")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        office: s.oneOf("coordinator", "curator", ""),
        counts: s.object({ wait: s.int(), ok: s.int(), no: s.int(), trash: s.int() }),
        places: s.array(s.string()),
        allowVisitors: s.boolean(),
        events: s.array(eventSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry curate.list.",
      async run(args) {
        const snap = await ops.readSnap();
        const codes = recordCodeMap(snap.world.keys());
        const all = [...snap.world.values()];
        const active = all.filter((e) => e.trash === null && e.scope !== "link");
        const trashed = all.filter((e) => e.trash !== null);
        const counts = {
          wait: active.filter((e) => e.review === "wait").length,
          ok: active.filter((e) => e.review === "ok").length,
          no: active.filter((e) => e.review === "no").length,
          trash: trashed.length,
        };
        const status = args.status ?? "all";
        let list: CurateEvent[] =
          status === "trash"
            ? trashed.sort((a, b) => (b.trash?.at ?? 0) - (a.trash?.at ?? 0))
            : status === "all"
              ? active
              : active.filter((e) => e.review === status);
        if (args.scope !== undefined) {
          list = (status === "all" && args.scope === "link" ? all.filter((e) => e.trash === null) : list).filter(
            (e) => e.scope === args.scope,
          );
        }
        if (args.q !== undefined && args.q.trim() !== "") list = list.filter((e) => matchesQuery(e, args.q ?? ""));
        if (status !== "trash") list = [...list].sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1));
        const page = paginateItems(list, args.limit, args.cursor, (e) => e.id);
        return {
          ok: true,
          data: {
            ...(snap.city ? { city: { id: snap.city.id, name: snap.city.name } } : {}),
            office: snap.office,
            counts,
            places: snap.city?.places ?? [],
            allowVisitors: snap.city?.allowVisitors ?? false,
            events: page.items.map((e) => serializeEvent(e, codes)),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    show: cmd({
      doc: "Inspect a single event in curation along with its host vetting application by short code, slug, or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
      }),
      ret: s.object({
        event: eventSummarySchema,
        about: s.string(),
        application: s.optional(applicationSummarySchema),
      }),
      errs: { not_found: "This event can’t be found." },
      nextStep: "Run curate.list to check event IDs and retry curate.show.",
      async run({ id }) {
        const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
        const codes = recordCodeMap(snap.world.keys());
        const ev = resolveEvent(id, snap.world, codes);
        if (!ev) {
          return refused(
            "not_found",
            "This event can’t be found.",
            "id",
            "Run curate.list or curate.inbox to inspect event short codes and IDs.",
          );
        }
        const vetting = forms.vetting ?? forms.applications;
        const app = latestHostApplyOf(vetting, ev.host, ev.id);
        const appCodes = recordCodeMap(vetting.map((a) => a.id));
        return {
          ok: true,
          data: {
            event: serializeEvent(ev, codes),
            about: ev.about,
            ...(app ? { application: serializeApp(app, appCodes) } : {}),
          },
        };
      },
    }),
    applications: cmd({
      doc: "List host vetting applications awaiting or completed in curation.",
      effect: "read",
      args: s.object({
        status: s.optional(s.doc(s.oneOf("all", ...FORM_REVIEW_STATUSES), "Application status filter (default all)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of applications to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        waiting: s.int(),
        applications: s.array(applicationSummarySchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry curate.applications.",
      async run(args) {
        const forms = await ops.readForms();
        const codes = recordCodeMap(forms.applications.map((a) => a.id));
        const waiting = forms.applications.filter((a) => a.status === "wait").length;
        let list = forms.applications;
        if (args.status !== undefined && args.status !== "all") list = list.filter((a) => a.status === args.status);
        const page = paginateItems(list, args.limit, args.cursor, (a) => a.id);
        return {
          ok: true,
          data: {
            waiting,
            applications: page.items.map((a) => serializeApp(a, codes)),
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    review: cmd({
      doc: "Approve or decline a single event for the city calendar by short code, slug, or ID (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        decision: s.doc(s.oneOf("approve", "decline"), "Review decision"),
        reason: s.optional(s.doc(s.string(WHY_MAX), "Reason required when declining")),
        city: s.optional(s.doc(s.string(128), "Optional city DID guard")),
      }),
      ret: s.object({
        ids: s.array(s.string()),
        codes: s.array(s.string()),
        decision: s.oneOf("approve", "decline"),
        reason: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
        invalid: "Choose approve or decline with a valid reason when declining.",
      },
      nextStep: "Run curate.inbox to inspect pending event codes and verify curator role.",
      async run(args) {
        const snap = await ops.readSnap();
        const codes = recordCodeMap(snap.world.keys());
        const eventId = resolveEvent(args.id, snap.world, codes)?.id ?? args.id;
        const out = await ops.reviewEvent({
          key: { city: args.city ?? snap.city?.id ?? "", event: eventId },
          decision: args.decision,
          ...(args.reason !== undefined ? { reason: args.reason } : {}),
        });
        if (!out.ok) return out;
        return {
          ok: true,
          data: {
            ids: [eventId],
            codes: [codes.get(eventId) ?? shortCodeOfId(eventId, codes)],
            decision: args.decision,
            ...(args.reason !== undefined ? { reason: args.reason } : {}),
          },
        };
      },
    }),
    approve: cmd({
      doc: "Approve one or more events for the city calendar and optionally record a host-vetting note.",
      effect: "write",
      args: s.object({
        ids: s.doc(s.array(s.text(256), 100), "One or more event short codes, slugs, or IDs"),
        note: s.optional(s.doc(s.string(1000), "Optional host-vetting review note")),
      }),
      ret: s.object({ ids: s.array(s.string()), codes: s.array(s.string()), decision: s.oneOf("approve", "decline") }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
        invalid: "Choose at least one event.",
      },
      nextStep: "Verify curator permissions and event codes via curate.inbox, then retry curate.approve.",
      async run(args) {
        const resolved = await resolveBatchEvents(ops, args.ids, "Only non-archived events can be approved.");
        if ("error" in resolved) return resolved.error;
        await (args.note !== undefined ? ops.pass(resolved.targets, args.note) : ops.pass(resolved.targets));
        return {
          ok: true,
          data: {
            ids: resolved.targets.map((e) => e.id),
            codes: resolved.targets.map((e) => resolved.codes.get(e.id) ?? shortCodeOfId(e.id, resolved.codes)),
            decision: "approve" as const,
          },
        };
      },
    }),
    reject: cmd({
      doc: "Decline one or more events from the city calendar with a reason and optional host-vetting note.",
      effect: "write",
      args: s.object({
        ids: s.doc(s.array(s.text(256), 100), "One or more event short codes, slugs, or IDs"),
        reason: s.doc(s.string(WHY_MAX), "Reason shown to the host"),
        note: s.optional(s.doc(s.string(1000), "Optional host-vetting review note")),
      }),
      ret: s.object({
        ids: s.array(s.string()),
        codes: s.array(s.string()),
        decision: s.oneOf("approve", "decline"),
        reason: s.optional(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
        invalid: "Choose at least one event.",
      },
      nextStep: "Verify curator permissions and event codes via curate.inbox, then retry curate.reject.",
      async run(args) {
        const resolved = await resolveBatchEvents(ops, args.ids, "Only non-archived events can be declined.");
        if ("error" in resolved) return resolved.error;
        await (args.note !== undefined
          ? ops.decline(resolved.targets, args.reason, args.note)
          : ops.decline(resolved.targets, args.reason));
        return {
          ok: true,
          data: {
            ids: resolved.targets.map((e) => e.id),
            codes: resolved.targets.map((e) => resolved.codes.get(e.id) ?? shortCodeOfId(e.id, resolved.codes)),
            decision: "decline" as const,
            ...(args.reason !== "" ? { reason: args.reason } : {}),
          },
        };
      },
    }),
    bin: cmd({
      doc: "Move an event to or from the curation bin (trash) by short code, slug, or ID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        on: s.doc(s.boolean(), "True to move to bin, false to restore"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), trashed: s.boolean() }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
      },
      nextStep: "Verify curator permissions and event ID via curate.list, then retry curate.bin.",
      async run(args) {
        const snap = await ops.readSnap();
        if (snap.city === null || snap.office === "") return forbiddenOffice();
        const codes = recordCodeMap(snap.world.keys());
        const ev = resolveEvent(args.id, snap.world, codes);
        if (!ev) return refused("not_found", "This event can’t be found.", "id", "Run curate.list to inspect event codes and IDs.");
        await ops.bin(ev, args.on);
        return { ok: true, data: { id: ev.id, code: codes.get(ev.id) ?? shortCodeOfId(ev.id, codes), trashed: args.on } };
      },
    }),
    setHosts: cmd({
      doc: "Replace the list of hosts for an event (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        hosts: s.doc(s.array(s.text(256), 50), "Non-empty list of host DIDs or @handles"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), hosts: s.array(s.string()) }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
        invalid: "Provide at least one host.",
      },
      nextStep: "Verify curator permissions and host DIDs, then retry curate.setHosts.",
      async run(args) {
        const snap = await ops.readSnap();
        if (snap.city === null || snap.office === "") return forbiddenOffice();
        const codes = recordCodeMap(snap.world.keys());
        const ev = resolveEvent(args.id, snap.world, codes);
        if (!ev) return refused("not_found", "This event can’t be found.", "id", "Run curate.list to inspect event codes and IDs.");
        if (ev.archived === true) return archivedEventError("Only non-archived events can update hosts.");
        const members = [...(snap.city?.members ?? [])];
        const handles = (await ops.handles?.()) ?? new Map<string, string>();
        const byHandle = new Map<string, string>();
        for (const [did, h] of handles) {
          const clean = h.trim().replace(/^@+/, "").toLowerCase();
          if (clean !== "") byHandle.set(clean, did);
        }
        const candidates = [...new Set([...members, ...handles.keys()])];
        const resolvedHosts = [
          ...new Set(
            args.hosts.map((raw) => {
              const trimmed = raw.trim();
              if (trimmed === "") return "";
              const found =
                resolvePersonSlug(trimmed, candidates, {
                  handleOf: (did) => handles.get(did),
                  didOfHandle: (h) => byHandle.get(h),
                }) ??
                byHandle.get(trimmed.replace(/^@+/, "").toLowerCase()) ??
                trimmed;
              return isAccountHost(found) ? resolveCityDid(snap.city, found) : found;
            }),
          ),
        ].filter((who) => who !== "");
        if (resolvedHosts.length === 0) {
          return refused("invalid", "Provide at least one host.", "hosts", "Pass one or more host DIDs in --hosts.");
        }
        await ops.setHosts(ev, resolvedHosts);
        return { ok: true, data: { id: ev.id, code: codes.get(ev.id) ?? shortCodeOfId(ev.id, codes), hosts: resolvedHosts } };
      },
    }),
    addPlace: cmd({
      doc: "Add a usual venue name to the city's curated places list.",
      effect: "write",
      args: s.object({ name: s.doc(s.text(PLACE_MAX), "Venue name to add") }),
      ret: s.object({ name: s.string(), places: s.array(s.string()) }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        invalid: "Enter a venue name.",
        conflict: "Usual places limit reached.",
      },
      nextStep: "Verify curator permissions and place limit via curate.list, then retry curate.addPlace.",
      async run({ name }) {
        const before = await ops.readSnap();
        if (before.city === null || before.office === "") return forbiddenOffice();
        const clean = name.trim().slice(0, PLACE_MAX);
        if (clean === "") return refused("invalid", "Enter a venue name.", "name", "Pass a non-empty venue name in --name.");
        await ops.addPlace(clean);
        const snap = await ops.readSnap();
        return { ok: true, data: { name: clean, places: snap.city?.places ?? [] } };
      },
    }),
    removePlace: cmd({
      doc: "Remove a usual venue name from the city's curated places list.",
      effect: "write",
      args: s.object({ name: s.doc(s.text(PLACE_MAX), "Venue name to remove") }),
      ret: s.object({ name: s.string(), places: s.array(s.string()) }),
      errs: { forbidden: "Only coordinators and curators can open this." },
      nextStep: "Run curate.list to check current places and retry curate.removePlace.",
      async run({ name }) {
        const before = await ops.readSnap();
        if (before.city === null || before.office === "") return forbiddenOffice();
        await ops.removePlace(name);
        const snap = await ops.readSnap();
        return { ok: true, data: { name, places: snap.city?.places ?? [] } };
      },
    }),
    setAllowVisitors: cmd({
      doc: "Toggle whether non-resident visitors can submit events for review.",
      effect: "write",
      args: s.object({ on: s.doc(s.boolean(), "True to allow visitor event submissions") }),
      ret: s.object({ allowVisitors: s.boolean() }),
      errs: { forbidden: "Only coordinators and curators can open this." },
      nextStep: "Verify curator permissions and retry curate.setAllowVisitors.",
      async run({ on }) {
        const snap = await ops.readSnap();
        if (snap.city === null || snap.office === "") return forbiddenOffice();
        await ops.setAllowVisitors(on);
        return { ok: true, data: { allowVisitors: on } };
      },
    }),
    reviewApplication: cmd({
      doc: "Approve, decline, or reset a host vetting application by short code or entry ID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Application short code or full entry ID"),
        status: s.doc(s.oneOf(...FORM_REVIEW_STATUSES), "Review status (ok, no, or wait)"),
        note: s.optional(s.doc(s.string(1000), "Optional review note")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), status: s.oneOf(...FORM_REVIEW_STATUSES) }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "Application not found.",
        unavailable: "Application review is unavailable.",
      },
      nextStep: "Run curate.applications to inspect application IDs and retry curate.reviewApplication.",
      async run(args) {
        if (!ops.reviewApplication) {
          return refused(
            "unavailable",
            "Application review is unavailable.",
            undefined,
            "Upgrade the curate plugin before reviewing host applications.",
          );
        }
        const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
        if (snap.city === null || snap.office === "") return forbiddenOffice();
        const all = forms.vetting ?? forms.applications;
        const codes = recordCodeMap(all.map((a) => a.id));
        const hit = resolveRecordSlug(args.id.trim(), all, (a) => a.id, undefined, codes);
        if (!hit) {
          return refused(
            "not_found",
            "Application not found.",
            "id",
            "Run curate.applications to inspect application short codes and IDs.",
          );
        }
        await (args.note !== undefined
          ? ops.reviewApplication(hit.id, args.status, args.note)
          : ops.reviewApplication(hit.id, args.status));
        return { ok: true, data: { id: hit.id, code: codes.get(hit.id) ?? shortCodeOfId(hit.id, codes), status: args.status } };
      },
    }),
    setFormOpen: cmd({
      doc: "Open or close a curation form definition (host application, feedback, or space screening).",
      effect: "write",
      args: s.object({
        scope: s.doc(s.oneOf(...FORM_SCOPES), "Form scope"),
        target: s.doc(s.text(600), "Target city, event, or space ID"),
        open: s.doc(s.boolean(), "True to open submissions, false to close"),
        title: s.optional(s.doc(s.text(160), "Form title (defaults to existing form title)")),
        fields: s.optional(s.doc(s.array(formFieldSchema, 40), "Form fields (defaults to existing form fields)")),
      }),
      ret: s.object({ scope: s.oneOf(...FORM_SCOPES), target: s.string(), open: s.boolean() }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "Form definition not found.",
        unavailable: "Updating form status is unavailable.",
      },
      nextStep: "Verify curator permissions and form scope/target, then retry curate.setFormOpen.",
      async run(args) {
        if (!ops.setFormOpen) {
          return refused(
            "unavailable",
            "Updating form status is unavailable.",
            undefined,
            "Upgrade the curate plugin before updating form status.",
          );
        }
        const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
        if (snap.city === null || snap.office === "") return forbiddenOffice();
        const existing = forms.defs.get(formDefKey(args.scope, args.target));
        const title = args.title ?? existing?.title;
        const fields = args.fields ?? existing?.fields;
        if (!title || !fields) {
          return refused(
            "not_found",
            "Form definition not found.",
            "target",
            "Pass --title and --fields when opening a new form definition.",
          );
        }
        await ops.setFormOpen({ scope: args.scope, target: args.target, title, fields }, args.open);
        return { ok: true, data: { scope: args.scope, target: args.target, open: args.open } };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type CurateCommands = ReturnType<typeof curateCommands>;
