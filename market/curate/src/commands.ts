import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  FORM_FIELD_KINDS,
  FORM_REVIEW_STATUSES,
  FORM_SCOPES,
  type FormField,
  type FormReviewStatus,
  type FormScope,
  formDefKey,
  latestHostApplyOf,
  type ResolvedFormDef,
  recordCodeMap,
  resolvePersonSlug,
  resolveRecordSlug,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import { type CurateEvent, type CurateFormsSnap, type CurateOffice, type CurateSnap, PLACE_MAX, WHY_MAX } from "./model.ts";

interface CurateEventSummary {
  readonly id: string;
  readonly code: string;
  readonly host: string;
  readonly hosts: readonly string[];
  readonly at: number;
  readonly title: string;
  readonly place: string;
  readonly start: number;
  readonly end?: number;
  readonly tz: string;
  readonly scope: "public" | "polis" | "link";
  readonly state: "" | "cancelled";
  readonly review: "wait" | "ok" | "no" | "";
  readonly why: string;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly trashed: boolean;
  readonly goingCount: number;
  readonly pending: boolean;
  readonly archived?: boolean;
}

interface CurateApplicationSummary {
  readonly id: string;
  readonly code: string;
  readonly by: string;
  readonly at: number;
  readonly status: FormReviewStatus;
  readonly note: string;
  readonly ref?: string;
}

interface CurateInboxOutput {
  readonly city?: { readonly id: string; readonly name: string };
  readonly office: CurateOffice;
  readonly waiting: number;
  readonly pendingApplications: number;
  readonly events: readonly CurateEventSummary[];
}

interface CurateListOutput {
  readonly city?: { readonly id: string; readonly name: string };
  readonly office: CurateOffice;
  readonly counts: {
    readonly wait: number;
    readonly ok: number;
    readonly no: number;
    readonly trash: number;
  };
  readonly places: readonly string[];
  readonly allowVisitors: boolean;
  readonly events: readonly CurateEventSummary[];
}

interface CurateShowOutput {
  readonly event: CurateEventSummary;
  readonly about: string;
  readonly application?: CurateApplicationSummary;
}

interface CurateApplicationsOutput {
  readonly waiting: number;
  readonly applications: readonly CurateApplicationSummary[];
}

interface CurateReviewOutput {
  readonly ids: readonly string[];
  readonly codes: readonly string[];
  readonly decision: "approve" | "decline";
  readonly reason?: string;
}

interface CurateBinOutput {
  readonly id: string;
  readonly code: string;
  readonly trashed: boolean;
}

interface CurateSetHostsOutput {
  readonly id: string;
  readonly code: string;
  readonly hosts: readonly string[];
}

interface CuratePlaceOutput {
  readonly name: string;
  readonly places: readonly string[];
}

interface CurateAllowVisitorsOutput {
  readonly allowVisitors: boolean;
}

interface CurateReviewApplicationOutput {
  readonly id: string;
  readonly code: string;
  readonly status: FormReviewStatus;
}

interface CurateSetFormOpenOutput {
  readonly scope: FormScope;
  readonly target: string;
  readonly open: boolean;
}

export interface CurateCommandOps {
  readSnap(): Promise<CurateSnap>;
  readForms(): Promise<CurateFormsSnap>;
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

interface CurateCommandArgs {
  readonly inbox: {
    readonly q?: string;
    readonly limit?: number;
  };
  readonly list: {
    readonly q?: string;
    readonly status?: "all" | "wait" | "ok" | "no" | "trash";
    readonly scope?: "public" | "polis" | "link";
    readonly limit?: number;
  };
  readonly show: {
    readonly id: string;
  };
  readonly applications: {
    readonly status?: "all" | FormReviewStatus;
    readonly limit?: number;
  };
  readonly review: {
    readonly id: string;
    readonly decision: "approve" | "decline";
    readonly reason?: string;
    readonly city?: string;
  };
  readonly approve: {
    readonly ids: readonly string[];
    readonly note?: string;
  };
  readonly reject: {
    readonly ids: readonly string[];
    readonly reason: string;
    readonly note?: string;
  };
  readonly bin: {
    readonly id: string;
    readonly on: boolean;
  };
  readonly setHosts: {
    readonly id: string;
    readonly hosts: readonly string[];
  };
  readonly addPlace: {
    readonly name: string;
  };
  readonly removePlace: {
    readonly name: string;
  };
  readonly setAllowVisitors: {
    readonly on: boolean;
  };
  readonly reviewApplication: {
    readonly id: string;
    readonly status: FormReviewStatus;
    readonly note?: string;
  };
  readonly setFormOpen: {
    readonly scope: FormScope;
    readonly target: string;
    readonly open: boolean;
    readonly title?: string;
    readonly fields?: readonly FormField[];
  };
}

interface CurateCommandRet {
  readonly inbox: CurateInboxOutput;
  readonly list: CurateListOutput;
  readonly show: CurateShowOutput;
  readonly applications: CurateApplicationsOutput;
  readonly review: CurateReviewOutput;
  readonly approve: CurateReviewOutput;
  readonly reject: CurateReviewOutput;
  readonly bin: CurateBinOutput;
  readonly setHosts: CurateSetHostsOutput;
  readonly addPlace: CuratePlaceOutput;
  readonly removePlace: CuratePlaceOutput;
  readonly setAllowVisitors: CurateAllowVisitorsOutput;
  readonly reviewApplication: CurateReviewApplicationOutput;
  readonly setFormOpen: CurateSetFormOpenOutput;
}

function refusedOutcome(code: ActionErrorCode, messageKey: string, nextStep: string, field?: string): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code,
      retryable: false,
      messageKey,
      nextStep,
      ...(field !== undefined ? { field } : {}),
    },
  };
}

function forbiddenOffice(): ActionOutcome<never> {
  return refusedOutcome(
    "forbidden",
    "Only coordinators and curators can open this.",
    "Sign in with a coordinator or curator identity before running curation writes.",
  );
}

function cityClosedError(): ActionOutcome<never> {
  return refusedOutcome(
    "forbidden",
    "This city has closed. You can no longer review events.",
    "Switch to an active city before running curation writes.",
  );
}

function archivedEventError(nextStep: string): ActionOutcome<never> {
  return refusedOutcome(
    "forbidden",
    "This event is from the old version. Its host hasn’t upgraded yet, so the old version’s review stands.",
    nextStep,
  );
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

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
  const exact = world.get(trimmed);
  if (exact) return exact;
  return resolveRecordSlug(
    trimmed,
    world.values(),
    (e) => e.id,
    (e) => e.title,
    codes,
  );
}

function serializeEvent(e: CurateEvent, codes: ReadonlyMap<string, string>): CurateEventSummary {
  const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
  return {
    id: e.id,
    code,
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
): CurateApplicationSummary {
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

export function curateCommands(ops: CurateCommandOps) {
  return defineCommands<CurateCommandArgs, CurateCommandRet>({
    inbox: {
      doc: "List pending events awaiting curation review and pending host application count.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(160), "Filter inbox events by title, place, or host")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        office: s.oneOf("coordinator", "curator", ""),
        waiting: s.int(),
        pendingApplications: s.int(),
        events: s.array(eventSummarySchema),
      }),
      async run(args): Promise<ActionOutcome<CurateInboxOutput>> {
        try {
          const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
          const codes = recordCodeMap(snap.world.keys());
          const pending = [...snap.world.values()]
            .filter((e) => e.trash === null && e.scope !== "link" && e.review === "wait")
            .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1));
          let list = args.q ? pending.filter((e) => matchesQuery(e, args.q ?? "")) : pending;
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          const pendingApplications = forms.applications.filter((a) => a.status === "wait").length;
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: { id: snap.city.id, name: snap.city.name } } : {}),
              office: snap.office,
              waiting: pending.length,
              pendingApplications,
              events: list.map((e) => serializeEvent(e, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry curate.inbox.");
        }
      },
    },
    list: {
      doc: "List curated city events by status, scope, or search query along with city venues and visitor policy.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(160), "Filter events by title, place, or host")),
        status: s.optional(s.doc(s.oneOf("all", "wait", "ok", "no", "trash"), "Review status filter (default all)")),
        scope: s.optional(s.doc(s.oneOf("public", "polis", "link"), "Visibility scope filter")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        office: s.oneOf("coordinator", "curator", ""),
        counts: s.object({ wait: s.int(), ok: s.int(), no: s.int(), trash: s.int() }),
        places: s.array(s.string()),
        allowVisitors: s.boolean(),
        events: s.array(eventSummarySchema),
      }),
      async run(args): Promise<ActionOutcome<CurateListOutput>> {
        try {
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
          if (args.q !== undefined && args.q.trim() !== "") {
            list = list.filter((e) => matchesQuery(e, args.q ?? ""));
          }
          if (status !== "trash") {
            list = [...list].sort((a, b) => b.start - a.start || (a.id < b.id ? -1 : 1));
          }
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: { id: snap.city.id, name: snap.city.name } } : {}),
              office: snap.office,
              counts,
              places: snap.city?.places ?? [],
              allowVisitors: snap.city?.allowVisitors ?? false,
              events: list.map((e) => serializeEvent(e, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry curate.list.");
        }
      },
    },
    show: {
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
      errs: {
        not_found: "This event can’t be found.",
      },
      async run({ id }): Promise<ActionOutcome<CurateShowOutput>> {
        try {
          const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
          const codes = recordCodeMap(snap.world.keys());
          const ev = resolveEvent(id, snap.world, codes);
          if (!ev) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "This event can’t be found.",
                nextStep: "Run curate.list or curate.inbox to inspect event short codes and IDs.",
              },
            };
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
        } catch (err) {
          return fail(err, "Run curate.list to check event IDs and retry curate.show.");
        }
      },
    },
    applications: {
      doc: "List host vetting applications awaiting or completed in curation.",
      effect: "read",
      args: s.object({
        status: s.optional(s.doc(s.oneOf("all", ...FORM_REVIEW_STATUSES), "Application status filter (default all)")),
        limit: s.optional(s.doc(s.int(), "Maximum number of applications to return")),
      }),
      ret: s.object({
        waiting: s.int(),
        applications: s.array(applicationSummarySchema),
      }),
      async run(args): Promise<ActionOutcome<CurateApplicationsOutput>> {
        try {
          const forms = await ops.readForms();
          const codes = recordCodeMap(forms.applications.map((a) => a.id));
          const waiting = forms.applications.filter((a) => a.status === "wait").length;
          let list = forms.applications;
          if (args.status !== undefined && args.status !== "all") {
            list = list.filter((a) => a.status === args.status);
          }
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              waiting,
              applications: list.map((a) => serializeApp(a, codes)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry curate.applications.");
        }
      },
    },
    review: {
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
      async run(args): Promise<ActionOutcome<CurateReviewOutput>> {
        try {
          const snap = await ops.readSnap();
          const codes = recordCodeMap(snap.world.keys());
          const ev = resolveEvent(args.id, snap.world, codes);
          const eventId = ev?.id ?? args.id;
          const city = args.city ?? snap.city?.id ?? "";
          const out = await ops.reviewEvent({
            key: { city, event: eventId },
            decision: args.decision,
            ...(args.reason !== undefined ? { reason: args.reason } : {}),
          });
          if (!out.ok) {
            return {
              ok: false,
              error: {
                ...out.error,
                nextStep: out.error.nextStep ?? "Run curate.inbox to inspect pending event codes and verify curator role.",
              },
            };
          }
          const code = codes.get(eventId) ?? shortCodeOfId(eventId, codes);
          return {
            ok: true,
            data: {
              ids: [eventId],
              codes: [code],
              decision: args.decision,
              ...(args.reason !== undefined ? { reason: args.reason } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Run curate.inbox to check event IDs and curator role, then retry curate.review.");
        }
      },
    },
    approve: {
      doc: "Approve one or more events for the city calendar and optionally record a host-vetting note.",
      effect: "write",
      args: s.object({
        ids: s.doc(s.array(s.text(256), 100), "One or more event short codes, slugs, or IDs"),
        note: s.optional(s.doc(s.string(1000), "Optional host-vetting review note")),
      }),
      ret: s.object({
        ids: s.array(s.string()),
        codes: s.array(s.string()),
        decision: s.oneOf("approve", "decline"),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
        invalid: "Choose at least one event.",
      },
      async run(args): Promise<ActionOutcome<CurateReviewOutput>> {
        if (args.ids.length === 0) {
          return refusedOutcome("invalid", "Choose at least one event.", "Pass one or more event codes or IDs from curate.inbox.", "ids");
        }
        try {
          const snap = await ops.readSnap();
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          if (ops.isClosed?.()) return cityClosedError();
          const codes = recordCodeMap(snap.world.keys());
          const targets: CurateEvent[] = [];
          for (const rawId of args.ids) {
            const ev = resolveEvent(rawId, snap.world, codes);
            if (!ev || ev.trash !== null) {
              return refusedOutcome(
                "not_found",
                "This event can’t be found.",
                "Run curate.inbox to inspect pending event codes and IDs.",
                "ids",
              );
            }
            if (ev.archived === true) return archivedEventError("Only non-archived events can be approved.");
            targets.push(ev);
          }
          await (args.note !== undefined ? ops.pass(targets, args.note) : ops.pass(targets));
          return {
            ok: true,
            data: {
              ids: targets.map((e) => e.id),
              codes: targets.map((e) => codes.get(e.id) ?? shortCodeOfId(e.id, codes)),
              decision: "approve",
            },
          };
        } catch (err) {
          return fail(err, "Verify curator permissions and event codes via curate.inbox, then retry curate.approve.");
        }
      },
    },
    reject: {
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
      async run(args): Promise<ActionOutcome<CurateReviewOutput>> {
        if (args.ids.length === 0) {
          return refusedOutcome("invalid", "Choose at least one event.", "Pass one or more event codes or IDs from curate.inbox.", "ids");
        }
        try {
          const snap = await ops.readSnap();
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          if (ops.isClosed?.()) return cityClosedError();
          const codes = recordCodeMap(snap.world.keys());
          const targets: CurateEvent[] = [];
          for (const rawId of args.ids) {
            const ev = resolveEvent(rawId, snap.world, codes);
            if (!ev || ev.trash !== null) {
              return refusedOutcome(
                "not_found",
                "This event can’t be found.",
                "Run curate.inbox to inspect pending event codes and IDs.",
                "ids",
              );
            }
            if (ev.archived === true) return archivedEventError("Only non-archived events can be declined.");
            targets.push(ev);
          }
          await (args.note !== undefined ? ops.decline(targets, args.reason, args.note) : ops.decline(targets, args.reason));
          return {
            ok: true,
            data: {
              ids: targets.map((e) => e.id),
              codes: targets.map((e) => codes.get(e.id) ?? shortCodeOfId(e.id, codes)),
              decision: "decline",
              ...(args.reason !== "" ? { reason: args.reason } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Verify curator permissions and event codes via curate.inbox, then retry curate.reject.");
        }
      },
    },
    bin: {
      doc: "Move an event to or from the curation bin (trash) by short code, slug, or ID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        on: s.doc(s.boolean(), "True to move to bin, false to restore"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        trashed: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
      },
      async run(args): Promise<ActionOutcome<CurateBinOutput>> {
        try {
          const snap = await ops.readSnap();
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          const codes = recordCodeMap(snap.world.keys());
          const ev = resolveEvent(args.id, snap.world, codes);
          if (!ev) {
            return refusedOutcome("not_found", "This event can’t be found.", "Run curate.list to inspect event codes and IDs.", "id");
          }
          await ops.bin(ev, args.on);
          return {
            ok: true,
            data: {
              id: ev.id,
              code: codes.get(ev.id) ?? shortCodeOfId(ev.id, codes),
              trashed: args.on,
            },
          };
        } catch (err) {
          return fail(err, "Verify curator permissions and event ID via curate.list, then retry curate.bin.");
        }
      },
    },
    setHosts: {
      doc: "Replace the list of hosts for an event (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        hosts: s.doc(s.array(s.text(256), 50), "Non-empty list of host DIDs or @handles"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        hosts: s.array(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "This event can’t be found.",
        invalid: "Provide at least one host.",
      },
      async run(args): Promise<ActionOutcome<CurateSetHostsOutput>> {
        try {
          const snap = await ops.readSnap();
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          const codes = recordCodeMap(snap.world.keys());
          const ev = resolveEvent(args.id, snap.world, codes);
          if (!ev) {
            return refusedOutcome("not_found", "This event can’t be found.", "Run curate.list to inspect event codes and IDs.", "id");
          }
          if (ev.archived === true) return archivedEventError("Only non-archived events can update hosts.");
          const members = [...(snap.city?.members ?? [])];
          const resolvedHosts = [...new Set(args.hosts.map((raw) => resolvePersonSlug(raw.trim(), members) ?? raw.trim()))].filter(
            (who) => who !== "",
          );
          if (resolvedHosts.length === 0) {
            return refusedOutcome("invalid", "Provide at least one host.", "Pass one or more host DIDs in --hosts.", "hosts");
          }
          await ops.setHosts(ev, resolvedHosts);
          return {
            ok: true,
            data: {
              id: ev.id,
              code: codes.get(ev.id) ?? shortCodeOfId(ev.id, codes),
              hosts: resolvedHosts,
            },
          };
        } catch (err) {
          return fail(err, "Verify curator permissions and host DIDs, then retry curate.setHosts.");
        }
      },
    },
    addPlace: {
      doc: "Add a usual venue name to the city's curated places list.",
      effect: "write",
      args: s.object({
        name: s.doc(s.text(PLACE_MAX), "Venue name to add"),
      }),
      ret: s.object({
        name: s.string(),
        places: s.array(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        invalid: "Enter a venue name.",
        conflict: "Usual places limit reached.",
      },
      async run({ name }): Promise<ActionOutcome<CuratePlaceOutput>> {
        try {
          const before = await ops.readSnap();
          if (before.city === null || before.office === "") return forbiddenOffice();
          const clean = name.trim().slice(0, PLACE_MAX);
          if (clean === "") {
            return refusedOutcome("invalid", "Enter a venue name.", "Pass a non-empty venue name in --name.", "name");
          }
          await ops.addPlace(clean);
          const snap = await ops.readSnap();
          return { ok: true, data: { name: clean, places: snap.city?.places ?? [] } };
        } catch (err) {
          return fail(err, "Verify curator permissions and place limit via curate.list, then retry curate.addPlace.");
        }
      },
    },
    removePlace: {
      doc: "Remove a usual venue name from the city's curated places list.",
      effect: "write",
      args: s.object({
        name: s.doc(s.text(PLACE_MAX), "Venue name to remove"),
      }),
      ret: s.object({
        name: s.string(),
        places: s.array(s.string()),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
      },
      async run({ name }): Promise<ActionOutcome<CuratePlaceOutput>> {
        try {
          const before = await ops.readSnap();
          if (before.city === null || before.office === "") return forbiddenOffice();
          await ops.removePlace(name);
          const snap = await ops.readSnap();
          return { ok: true, data: { name, places: snap.city?.places ?? [] } };
        } catch (err) {
          return fail(err, "Run curate.list to check current places and retry curate.removePlace.");
        }
      },
    },
    setAllowVisitors: {
      doc: "Toggle whether non-resident visitors can submit events for review.",
      effect: "write",
      args: s.object({
        on: s.doc(s.boolean(), "True to allow visitor event submissions"),
      }),
      ret: s.object({
        allowVisitors: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
      },
      async run({ on }): Promise<ActionOutcome<CurateAllowVisitorsOutput>> {
        try {
          const snap = await ops.readSnap();
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          await ops.setAllowVisitors(on);
          return { ok: true, data: { allowVisitors: on } };
        } catch (err) {
          return fail(err, "Verify curator permissions and retry curate.setAllowVisitors.");
        }
      },
    },
    reviewApplication: {
      doc: "Approve, decline, or reset a host vetting application by short code or entry ID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Application short code or full entry ID"),
        status: s.doc(s.oneOf(...FORM_REVIEW_STATUSES), "Review status (ok, no, or wait)"),
        note: s.optional(s.doc(s.string(1000), "Optional review note")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        status: s.oneOf(...FORM_REVIEW_STATUSES),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "Application not found.",
        unavailable: "Application review is unavailable.",
      },
      async run(args): Promise<ActionOutcome<CurateReviewApplicationOutput>> {
        if (!ops.reviewApplication) {
          return refusedOutcome(
            "unavailable",
            "Application review is unavailable.",
            "Upgrade the curate plugin before reviewing host applications.",
          );
        }
        try {
          const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          const all = forms.vetting ?? forms.applications;
          const codes = recordCodeMap(all.map((a) => a.id));
          const hit = resolveRecordSlug(args.id.trim(), all, (a) => a.id, undefined, codes);
          if (!hit) {
            return refusedOutcome(
              "not_found",
              "Application not found.",
              "Run curate.applications to inspect application short codes and IDs.",
              "id",
            );
          }
          await (args.note !== undefined
            ? ops.reviewApplication(hit.id, args.status, args.note)
            : ops.reviewApplication(hit.id, args.status));
          return {
            ok: true,
            data: {
              id: hit.id,
              code: codes.get(hit.id) ?? shortCodeOfId(hit.id, codes),
              status: args.status,
            },
          };
        } catch (err) {
          return fail(err, "Run curate.applications to inspect application IDs and retry curate.reviewApplication.");
        }
      },
    },
    setFormOpen: {
      doc: "Open or close a curation form definition (host application, feedback, or space screening).",
      effect: "write",
      args: s.object({
        scope: s.doc(s.oneOf(...FORM_SCOPES), "Form scope"),
        target: s.doc(s.text(600), "Target city, event, or space ID"),
        open: s.doc(s.boolean(), "True to open submissions, false to close"),
        title: s.optional(s.doc(s.text(160), "Form title (defaults to existing form title)")),
        fields: s.optional(s.doc(s.array(formFieldSchema, 40), "Form fields (defaults to existing form fields)")),
      }),
      ret: s.object({
        scope: s.oneOf(...FORM_SCOPES),
        target: s.string(),
        open: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can open this.",
        not_found: "Form definition not found.",
        unavailable: "Updating form status is unavailable.",
      },
      async run(args): Promise<ActionOutcome<CurateSetFormOpenOutput>> {
        if (!ops.setFormOpen) {
          return refusedOutcome(
            "unavailable",
            "Updating form status is unavailable.",
            "Upgrade the curate plugin before updating form status.",
          );
        }
        try {
          const [snap, forms] = await Promise.all([ops.readSnap(), ops.readForms()]);
          if (snap.city === null || snap.office === "") return forbiddenOffice();
          const existing = forms.defs.get(formDefKey(args.scope, args.target));
          const title = args.title ?? existing?.title;
          const fields = args.fields ?? existing?.fields;
          if (!title || !fields) {
            return refusedOutcome(
              "not_found",
              "Form definition not found.",
              "Pass --title and --fields when opening a new form definition.",
              "target",
            );
          }
          await ops.setFormOpen({ scope: args.scope, target: args.target, title, fields }, args.open);
          return { ok: true, data: { scope: args.scope, target: args.target, open: args.open } };
        } catch (err) {
          return fail(err, "Verify curator permissions and form scope/target, then retry curate.setFormOpen.");
        }
      },
    },
  });
}

export type CurateCommands = ReturnType<typeof curateCommands>;
