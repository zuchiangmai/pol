import type { CityView } from "@pol/contract/city";
import { compareCid, EMPTY_PATHS, entriesOf, latest, type Paths, retractPath, type Unit } from "@pol/contract/projection";
import type { HeldRecord } from "@pol/contract/records";
import { type Item, newKey, record } from "../record.ts";
import { type Infer, type Schema, s } from "../schema.ts";
import { newestByReviewers, ref, reviewerAt } from "./events.ts";
import { parseHeld } from "./v02.ts";

/** Supported functional scopes for a Pol form definition. */
export const FORM_SCOPES = ["event-feedback", "host-apply", "space-screen"] as const;
export type FormScope = (typeof FORM_SCOPES)[number];

/** Supported interactive field controls inside `<FormRenderer />` and `form/def`. */
export const FORM_FIELD_KINDS = ["rating", "text", "textarea", "select", "contact", "url"] as const;
export type FormFieldKind = (typeof FORM_FIELD_KINDS)[number];

/** Default messaging/contact channels supported by `contact` form fields. */
export const CONTACT_CHANNELS = ["WhatsApp", "Telegram", "Email"] as const;
export type ContactChannel = (typeof CONTACT_CHANNELS)[number];

/** Office review decisions recorded by coordinators or curators on submitted entries. */
export const FORM_REVIEW_STATUSES = ["wait", "ok", "no"] as const;
export type FormReviewStatus = (typeof FORM_REVIEW_STATUSES)[number];

/** Structured answer payload produced by a `contact` field. */
export const ContactAnswerSchema = s.object({
  channel: s.text(40),
  value: s.text(200),
});
export type ContactAnswer = Infer<typeof ContactAnswerSchema>;

/** Scalar or structured answer stored under `form/entry.answers[fieldId]`. */
export type FormAnswer = string | number | ContactAnswer;

const isValidRating = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 5;

const FormAnswerSchema: Schema<FormAnswer> = {
  is(value: unknown): value is FormAnswer {
    if (typeof value === "string") return value.length <= 4000;
    if (typeof value === "number") return isValidRating(value);
    return ContactAnswerSchema.is(value);
  },
};

const FormFieldSchema = s.object({
  id: s.text(64),
  kind: s.oneOf(...FORM_FIELD_KINDS),
  label: s.text(120),
  required: s.optional(s.boolean()),
  placeholder: s.optional(s.string(160)),
  options: s.optional(s.array(s.text(80), 40)),
});
export type FormField = Infer<typeof FormFieldSchema>;

const FormDefBodySchema = s.object({
  scope: s.oneOf(...FORM_SCOPES),
  target: s.text(600),
  title: s.text(160),
  open: s.boolean(),
  fields: s.array(FormFieldSchema, 40),
});
export type FormDefBody = Infer<typeof FormDefBodySchema>;
export type FormDefItem = Item<FormDefBody>;

const FormEntryBodySchema = s.object({
  form: s.text(600),
  target: s.text(600),
  answers: s.record(FormAnswerSchema),
  at: s.int(),
  ref: s.optional(s.text(600)),
});
export type FormEntryBody = Infer<typeof FormEntryBodySchema>;
export type FormEntryItem = Item<FormEntryBody>;

const FormReviewBodySchema = s.object({
  entry: s.text(600),
  status: s.oneOf(...FORM_REVIEW_STATUSES),
  note: s.optional(s.string(1000)),
});
export type FormReviewBody = Infer<typeof FormReviewBodySchema>;
export type FormReviewItem = Item<FormReviewBody>;

/** Signed form definition record (`key` is typically `${scope}:${target}`). */
export const FormDefs = record("form/def", FormDefBodySchema);

/** Member or visitor submission targeting a form and optional resource `ref` (e.g. SpaceHold). */
export const FormEntries = record("form/entry", FormEntryBodySchema);

/** Office-signed moderation status and outreach note attached to a `form/entry`. */
export const FormReviews = record("form/review", FormReviewBodySchema);

/** Effective form schema resolved from an on-chain/store `form/def` or a built-in default template. */
export interface ResolvedFormDef {
  readonly id: string;
  readonly scope: FormScope;
  readonly target: string;
  readonly title: string;
  readonly open: boolean;
  readonly fields: readonly FormField[];
  readonly custom: boolean;
  readonly by: string;
  readonly at: number;
}

/** Canonical `form/def` key convention for a scope and target entity. */
export const formDefKey = (scope: FormScope, target: string): string => `${scope}:${target}`;

/** Default post-event feedback template generated automatically for every event (#4). */
export function defaultEventFeedbackDef(eventId: string, title = "活动反馈"): ResolvedFormDef {
  return {
    id: formDefKey("event-feedback", eventId),
    scope: "event-feedback",
    target: eventId,
    title,
    open: true,
    custom: false,
    by: "",
    at: 0,
    fields: [
      { id: "overall", kind: "rating", label: "整体体验", required: true },
      { id: "communication", kind: "rating", label: "团队沟通", required: true },
      { id: "support", kind: "rating", label: "现场支持", required: true },
      { id: "highlights", kind: "textarea", label: "亮点", required: false, placeholder: "最满意或印象深刻的地方" },
      { id: "issues", kind: "textarea", label: "待解决问题", required: false, placeholder: "遇到的问题或改进建议" },
    ],
  };
}

/** Default city-wide host application template for public organizer screening (#5). */
export function defaultHostApplyDef(cityDid: string, title = "申请发起活动"): ResolvedFormDef {
  return {
    id: formDefKey("host-apply", cityDid),
    scope: "host-apply",
    target: cityDid,
    title,
    open: true,
    custom: false,
    by: "",
    at: 0,
    fields: [
      { id: "name", kind: "text", label: "称呼", required: true, placeholder: "怎么称呼你" },
      {
        id: "contact",
        kind: "contact",
        label: "联系方式",
        required: true,
        options: CONTACT_CHANNELS,
        placeholder: "账号、号码或邮箱",
      },
      {
        id: "background",
        kind: "textarea",
        label: "简介",
        required: true,
        placeholder: "做过哪些活动或你在做什么",
      },
      {
        id: "topic",
        kind: "textarea",
        label: "活动设想",
        required: true,
        placeholder: "想办什么活动、面向谁",
      },
      { id: "link", kind: "url", label: "链接", required: false, placeholder: "https://..." },
    ],
  };
}

/** Default compliance screening template for booking a city podcast studio (`#9`). */
export function defaultSpaceScreenDef(target = "podcast", title = "播客室预约合规筛查"): ResolvedFormDef {
  return {
    id: formDefKey("space-screen", target),
    scope: "space-screen",
    target,
    title,
    open: true,
    custom: false,
    by: "",
    at: 0,
    fields: [
      { id: "topic", kind: "text", label: "节目主题", required: true, placeholder: "本期录制主题或节目方向" },
      { id: "background", kind: "textarea", label: "嘉宾与团队背景", required: true, placeholder: "主理人、嘉宾简介或团队背景" },
      { id: "outline", kind: "url", label: "稿件或大纲链接", required: false, placeholder: "https://..." },
      {
        id: "equipment",
        kind: "textarea",
        label: "特殊设备需求",
        required: false,
        placeholder: "话筒数量、外接设备、机位或其他需求（选填）",
      },
      {
        id: "contact",
        kind: "contact",
        label: "联系方式",
        required: false,
        options: CONTACT_CHANNELS,
        placeholder: "方便空间管理员沟通设备或开门安排",
      },
    ],
  };
}

/** Resolves the screening `ResolvedFormDef` for a space from custom `form/def` records or the default podcast template. */
export function resolveSpaceScreenDef(
  space: { readonly id: string; readonly name?: string; readonly screenForm?: string },
  defs?: ReadonlyMap<string, ResolvedFormDef>,
): ResolvedFormDef {
  const explicit = (space.screenForm ?? "").trim();
  if (explicit !== "") {
    const direct = defs?.get(explicit);
    if (direct) return direct;
    const scoped = defs?.get(formDefKey("space-screen", explicit));
    if (scoped) return scoped;
    const target = explicit.startsWith("space-screen:") ? explicit.slice("space-screen:".length) : explicit;
    return defaultSpaceScreenDef(target || "podcast");
  }
  return (
    defs?.get(formDefKey("space-screen", space.id)) ?? defs?.get(formDefKey("space-screen", "podcast")) ?? defaultSpaceScreenDef("podcast")
  );
}

/** Formats a scalar or contact `FormAnswer` into human-readable text. */
export function formatFormAnswer(value: FormAnswer | undefined): string {
  if (value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  if (!value.value) return "";
  return value.channel ? `${value.channel} · ${value.value}` : value.value;
}

/** Returns whether `value` is a safe `http:` or `https:` URL with a hostname. */
export const isHttpUrl = (value: string): boolean => {
  try {
    const parsed = new URL(value);
    return (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "";
  } catch {
    return false;
  }
};

const readContact = (raw: unknown, allowedChannels: readonly string[]): ContactAnswer | undefined => {
  if (typeof raw !== "object" || raw === null) return undefined;
  const candidate = raw as { channel?: unknown; value?: unknown };
  const channel = typeof candidate.channel === "string" ? candidate.channel.trim() : "";
  const value = typeof candidate.value === "string" ? candidate.value.trim() : "";
  if (value === "" && channel === "") return undefined;
  const fallback = allowedChannels[0] ?? CONTACT_CHANNELS[0];
  return { channel: channel || fallback, value };
};

/** Validates raw form inputs against `fields` and returns localized field error messages. */
export function validateFormAnswers(
  fields: readonly FormField[],
  raw: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> {
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const input = raw[field.id];
    if (field.kind === "rating") {
      if (input === undefined || input === null || input === "") {
        if (field.required) errors[field.id] = "Please choose a rating from 1 to 5.";
        continue;
      }
      if (!isValidRating(input)) errors[field.id] = "Please choose a rating from 1 to 5.";
      continue;
    }

    if (field.kind === "contact") {
      const channels = field.options && field.options.length > 0 ? field.options : CONTACT_CHANNELS;
      const contact = readContact(input, channels);
      if (!contact || contact.value === "") {
        if (field.required) errors[field.id] = "Please enter complete contact details.";
        continue;
      }
      if (!channels.includes(contact.channel)) {
        errors[field.id] = "Please enter complete contact details.";
      }
      continue;
    }

    const text = typeof input === "string" ? input.trim() : "";
    if (text === "") {
      if (field.required) errors[field.id] = field.kind === "select" ? "Please select a valid option." : "Please fill out this field.";
      continue;
    }

    if (field.kind === "select" && field.options && field.options.length > 0 && !field.options.includes(text)) {
      errors[field.id] = "Please select a valid option.";
      continue;
    }

    if (field.kind === "url" && !isHttpUrl(text)) {
      errors[field.id] = "Please enter a link starting with http:// or https://.";
      continue;
    }

    const maxLen = field.kind === "textarea" ? 4000 : 300;
    if (text.length > maxLen) errors[field.id] = "Input exceeds the character limit.";
  }
  return errors;
}

/** Trims inputs, preserves valid answers according to `fields`, and drops empty optional fields. */
export function normalizeFormAnswers(fields: readonly FormField[], raw: Readonly<Record<string, unknown>>): Record<string, FormAnswer> {
  const out: Record<string, FormAnswer> = {};
  for (const field of fields) {
    const input = raw[field.id];
    if (field.kind === "rating") {
      if (isValidRating(input)) out[field.id] = input;
      continue;
    }
    if (field.kind === "contact") {
      const channels = field.options && field.options.length > 0 ? field.options : CONTACT_CHANNELS;
      const contact = readContact(input, channels);
      if (contact && contact.value !== "") out[field.id] = { channel: contact.channel, value: contact.value };
      continue;
    }
    if (typeof input === "string") {
      const trimmed = input.trim();
      if (trimmed !== "") out[field.id] = trimmed;
    }
  }
  return out;
}

/** Decoded `form/*` items extracted from a slice for a single city. */
export interface FormRecordCollection {
  readonly defs: readonly FormDefItem[];
  readonly entries: readonly FormEntryItem[];
  readonly reviews: readonly FormReviewItem[];
}

/** Order-invariant view of a submitted `form/entry` paired with its newest office review. */
export interface FoldedFormEntry {
  readonly id: string;
  readonly by: string;
  readonly key: string;
  readonly at: number;
  readonly form: string;
  readonly target: string;
  readonly scope: FormScope | "";
  readonly ref?: string;
  readonly answers: Readonly<Record<string, FormAnswer>>;
  readonly pending: boolean;
  readonly status: FormReviewStatus;
  readonly note: string;
  readonly reviewBy: string;
  readonly reviewAt: number;
  readonly reviewRec: string;
}

/** Complete pure fold result over `form/def`, `form/entry`, and `form/review` records. */
export interface FoldedForms {
  readonly defs: ReadonlyMap<string, ResolvedFormDef>;
  readonly entries: readonly FoldedFormEntry[];
}

/** Authority and resolution options for `foldForms`. */
export interface FoldFormsOptions {
  readonly allowDef?: (def: FormDefItem, city: CityView) => boolean;
}

const byOrderAsc = <T>(a: Item<T>, b: Item<T>): number => (a.at !== b.at ? a.at - b.at : compareCid(a.cid, b.cid));
const byOrderDesc = (a: FoldedFormEntry, b: FoldedFormEntry): number => (a.at !== b.at ? b.at - a.at : compareCid(b.id, a.id));

const inferScope = (formId: string): FormScope | "" => {
  for (const scope of FORM_SCOPES) {
    if (formId.startsWith(`${scope}:`)) return scope;
  }
  return "";
};

/** Decodes `form/*` records belonging to `city` in deterministic order. */
export function formRecordsOf(held: readonly HeldRecord[], city: string): FormRecordCollection {
  return {
    defs: parseHeld(held, FormDefs, city).sort(byOrderAsc),
    entries: parseHeld(held, FormEntries, city).sort(byOrderAsc),
    reviews: parseHeld(held, FormReviews, city).sort(byOrderAsc),
  };
}

/** Order-invariant pure fold combining `form/def`, `form/entry`, and `form/review` under city authority. */
export function foldForms(records: FormRecordCollection, city: CityView, options?: FoldFormsOptions): FoldedForms {
  const defs = new Map<string, ResolvedFormDef>();
  const defItems = [...records.defs].sort(byOrderAsc);
  for (const item of defItems) {
    const allowed = reviewerAt(city, item.by, item.at) || (options?.allowDef?.(item, city) ?? false);
    if (!allowed) continue;
    const key = formDefKey(item.body.scope, item.body.target);
    defs.set(key, {
      id: key,
      scope: item.body.scope,
      target: item.body.target,
      title: item.body.title,
      open: item.body.open,
      fields: item.body.fields,
      custom: true,
      by: item.by,
      at: item.at,
    });
  }

  const validReviews = [...records.reviews].filter((r) => r.key === r.body.entry).sort(byOrderAsc);
  const reviewsByEntry = newestByReviewers(city, validReviews);

  const entries: FoldedFormEntry[] = [...records.entries].sort(byOrderAsc).map((entry) => {
    const entryId = ref(entry.by, entry.key);
    const rev = reviewsByEntry.get(entryId);
    const def = defs.get(entry.body.form);
    const scope = def?.scope ?? inferScope(entry.body.form);
    return {
      id: entryId,
      by: entry.by,
      key: entry.key,
      at: entry.body.at || entry.at,
      form: entry.body.form,
      target: entry.body.target,
      scope,
      ...(entry.body.ref !== undefined ? { ref: entry.body.ref } : {}),
      answers: entry.body.answers,
      pending: entry.pending,
      status: rev?.body.status ?? "wait",
      note: rev?.body.note?.trim() ?? "",
      reviewBy: rev?.by ?? "",
      reviewAt: rev?.at ?? 0,
      reviewRec: rev?.cid ?? "",
    };
  });

  entries.sort(byOrderDesc);
  return { defs, entries };
}

/** Per-metric average scores aggregated from post-event feedback entries (#4). */
export interface FeedbackAverages {
  readonly overall: number | null;
  readonly communication: number | null;
  readonly support: number | null;
}

/** Feedback rollup for a single event target. */
export interface EventFeedbackSummary {
  readonly target: string;
  readonly count: number;
  readonly pendingCount: number;
  readonly averages: FeedbackAverages;
  readonly entries: readonly FoldedFormEntry[];
}

const averageMetric = (entries: readonly FoldedFormEntry[], fieldId: string): number | null => {
  let sum = 0;
  let count = 0;
  for (const entry of entries) {
    const val = entry.answers[fieldId];
    if (isValidRating(val)) {
      sum += val;
      count += 1;
    }
  }
  return count > 0 ? sum / count : null;
};

/** Computes exact response counts and rating averages for one event from folded entries. */
export function summarizeEventFeedback(entries: readonly FoldedFormEntry[], eventId: string): EventFeedbackSummary {
  const matching = entries.filter((e) => e.scope === "event-feedback" && e.target === eventId);
  return {
    target: eventId,
    count: matching.length,
    pendingCount: matching.filter((e) => e.pending).length,
    averages: {
      overall: averageMetric(matching, "overall"),
      communication: averageMetric(matching, "communication"),
      support: averageMetric(matching, "support"),
    },
    entries: matching,
  };
}

export interface VerifiedEventSignal {
  readonly by: string;
  readonly approved: boolean;
  readonly at?: number;
}

/** Extracts active reviewer-approved event signals (`ev/review { ok: true }`) for `verifiedHostSinceOf`. */
export function verifiedEventSignalsOf(
  reviews: readonly Item<{ readonly ok: boolean; readonly why?: string }>[],
  reviewers: ReadonlySet<string>,
): VerifiedEventSignal[] {
  const latestByEvent = new Map<string, Item<{ readonly ok: boolean; readonly why?: string }>>();
  for (const rev of reviews) {
    if (!reviewers.has(rev.by)) continue;
    const prev = latestByEvent.get(rev.key);
    if (!prev || rev.at > prev.at || (rev.at === prev.at && compareCid(rev.cid, prev.cid) > 0)) {
      latestByEvent.set(rev.key, rev);
    }
  }
  const out: VerifiedEventSignal[] = [];
  for (const [eventId, rev] of latestByEvent) {
    if (!rev.body.ok) continue;
    const sep = eventId.indexOf("~");
    if (sep > 0) out.push({ by: eventId.slice(0, sep), approved: true, at: rev.at });
  }
  return out;
}

const byEntryNewest = (a: FoldedFormEntry, b: FoldedFormEntry): number => b.at - a.at || b.id.localeCompare(a.id);

/** Returns the newest `host-apply` entry for `hostDid`, preferring entries explicitly linked to `eventId`. */
export function latestHostApplyOf(entries: readonly FoldedFormEntry[], hostDid: string, eventId?: string): FoldedFormEntry | undefined {
  if (hostDid === "") return undefined;
  const mine = entries.filter((e) => e.scope === "host-apply" && e.by === hostDid).sort(byEntryNewest);
  if (mine.length === 0) return undefined;
  if (eventId !== undefined && eventId !== "") {
    const linked = mine.find((e) => e.ref === eventId);
    if (linked) return linked;
  }
  return mine[0];
}

/** Resolves each verified external host DID to the earliest timestamp at which their active verification holds. */
export function verifiedHostSinceOf(
  entries: readonly FoldedFormEntry[],
  reviewedEvents: readonly VerifiedEventSignal[] = [],
): ReadonlyMap<string, number> {
  const latestFormDecision = new Map<
    string,
    { readonly status: "ok" | "no"; readonly reviewAt: number; readonly at: number; readonly id: string }
  >();
  const formApprovals = new Map<string, number[]>();
  for (const e of entries) {
    if (e.scope !== "host-apply" || (e.status !== "ok" && e.status !== "no")) continue;
    const decidedAt = e.reviewAt > 0 ? e.reviewAt : e.at;
    const prev = latestFormDecision.get(e.by);
    if (!prev || decidedAt > prev.reviewAt || (decidedAt === prev.reviewAt && (e.at > prev.at || (e.at === prev.at && e.id > prev.id)))) {
      latestFormDecision.set(e.by, { status: e.status, reviewAt: decidedAt, at: e.at, id: e.id });
    }
    if (e.status === "ok") {
      const list = formApprovals.get(e.by);
      if (list) list.push(decidedAt);
      else formApprovals.set(e.by, [decidedAt]);
    }
  }

  const eventApprovals = new Map<string, number[]>();
  const latestEventOkAt = new Map<string, number>();
  for (const sig of reviewedEvents) {
    if (!sig.approved || sig.by === "") continue;
    const at = sig.at ?? 0;
    const prev = latestEventOkAt.get(sig.by);
    if (prev === undefined || at > prev) latestEventOkAt.set(sig.by, at);
    const list = eventApprovals.get(sig.by);
    if (list) list.push(at);
    else eventApprovals.set(sig.by, [at]);
  }

  const out = new Map<string, number>();
  const candidates = new Set<string>([...latestFormDecision.keys(), ...latestEventOkAt.keys()]);
  for (const did of candidates) {
    const formRev = latestFormDecision.get(did);
    const evOkAt = latestEventOkAt.get(did);
    if (formRev?.status === "no" && (evOkAt === undefined || evOkAt < formRev.reviewAt)) continue;
    const floor = formRev?.status === "no" ? formRev.reviewAt : Number.NEGATIVE_INFINITY;
    let since = Number.POSITIVE_INFINITY;
    for (const at of formApprovals.get(did) ?? []) {
      if (at >= floor && at < since) since = at;
    }
    for (const at of eventApprovals.get(did) ?? []) {
      if (at >= floor && at < since) since = at;
    }
    if (Number.isFinite(since)) out.set(did, since);
  }
  return out;
}

/** Resolves the set of external host DIDs verified via approved `host-apply` forms or reviewer-approved events. */
export function verifiedHostsOf(
  entries: readonly FoldedFormEntry[],
  reviewedEvents: readonly VerifiedEventSignal[] = [],
): ReadonlySet<string> {
  return new Set(verifiedHostSinceOf(entries, reviewedEvents).keys());
}

/** View object produced by `formsUnit` once resolved against a `CityView`. */
export interface FormsUnitView {
  readonly records: FormRecordCollection;
  fold(city: CityView, options?: FoldFormsOptions): FoldedForms;
}

const isFormType = (type: string): boolean => type === "form/def" || type === "form/entry" || type === "form/review";

/** Pure order-invariant fold unit over all `form/*` records addressed to `city`. */
export function formsUnit(city: string, key = "forms"): Unit<Paths<HeldRecord>, FormsUnitView> {
  return {
    key,
    reads: [{ to: city, type: "form/*" }],
    settleMs: 32,
    version: 1,
    init: () => EMPTY_PATHS,
    apply(state, rec, draft) {
      if (rec.header.to !== city || !isFormType(rec.header.type)) return state;
      return latest(state, rec, (r) => r, draft);
    },
    retract: retractPath,
    view(state): FormsUnitView {
      const held = entriesOf(state)
        .slice()
        .sort((a, b) => (a.at !== b.at ? a.at - b.at : compareCid(a.rawCid, b.rawCid)))
        .map((e) => e.value);
      const records = formRecordsOf(held, city);
      return {
        records,
        fold: (cityView, options) => foldForms(records, cityView, options),
      };
    },
  };
}

/** Arguments accepted by `submitFormEntry`. */
export interface SubmitFormOptions {
  readonly def: Pick<ResolvedFormDef, "id" | "scope" | "target" | "open" | "fields">;
  readonly city: string;
  readonly answers: Readonly<Record<string, unknown>>;
  readonly at: number;
  readonly target?: string;
  readonly key?: string;
  readonly ref?: string;
  readonly by?: string;
}

/** Validates answers, normalizes values, and writes a `form/entry` record for `events`, `curate`, `spaces`, or `podcast`. */
export async function submitFormEntry(
  store: Parameters<typeof FormEntries.put>[0],
  options: SubmitFormOptions,
): Promise<{ readonly id: string; readonly key: string }> {
  const { def, city, answers, at } = options;
  if (!def.open) throw new Error("This form is closed.");
  const errors = validateFormAnswers(def.fields, answers);
  const firstError = Object.values(errors)[0];
  if (firstError !== undefined) throw new Error(firstError);
  const clean = normalizeFormAnswers(def.fields, answers);
  const key =
    options.key && options.key !== ""
      ? options.key
      : def.scope === "event-feedback"
        ? formDefKey("event-feedback", def.target)
        : newKey(at, `${def.scope}:${options.target || def.target}`);
  const body: FormEntryBody = {
    form: def.id,
    target: options.target && options.target !== "" ? options.target : def.target,
    answers: clean,
    at,
    ...(options.ref !== undefined && options.ref !== "" ? { ref: options.ref } : {}),
  };
  await FormEntries.put(store, { key, to: city, body });
  return { id: options.by ? ref(options.by, key) : key, key };
}
