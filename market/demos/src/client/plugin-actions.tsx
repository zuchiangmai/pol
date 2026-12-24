import type { AppCommandSummary, CommandInteraction } from "@pol/app-kit";
import {
  applySecretAliases,
  buildSecretPayload,
  formatEventTime,
  hashCommandInput,
  interactionFormSchema,
  normalizeFormAnswers,
  readInteraction,
  requiresSecretInput,
  resolveCommandArgs,
  validateFormAnswers,
} from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import {
  applySurface,
  GeneratedActions,
  GeneratedAgenda,
  GeneratedCard,
  GeneratedDateRange,
  GeneratedField,
  type GeneratedFieldSpec,
  type GeneratedFile,
  GeneratedFilePicker,
  GeneratedPeoplePicker,
  GeneratedPlacePicker,
  GeneratedQuestionnaire,
  GeneratedSchedule,
  GeneratedSurface,
  POL_CATALOG,
  SecretControl,
  scheduleZone,
  validAgenda,
} from "@pol/ui-kit/generative";
import { Switch } from "@pol/ui-kit/switch";
import { TagInput } from "@pol/ui-kit/tag-input";
import { Unsent } from "@pol/ui-kit/unsent";
import type { FieldDescription } from "@pol/zu";
import { type ReactNode, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { hasPrefilledSecretValue, isSecretPluginAction } from "../bus.ts";
import type { CardForm } from "../interaction-loop.ts";
import {
  type DemosDeliverable,
  type DemosPluginActionItem,
  type DemosPluginActionsPreview,
  type DemosReceipt,
  eventReceiptCode,
  hasPrivateValue,
  isActionField,
  isPlainRecord,
  pluginOutcome,
  pluginRefusalReason,
  resolveReceiptRoute,
  safeLocalRoute,
} from "../model.ts";
import { useActionDraft, useActionOwner } from "./action-drafts.tsx";
import {
  CompactReceiptCard,
  EditorialResultPreview,
  extractEditorialPreview,
  GardenSiteResultPreview,
  isPureReadOnlySummary,
  SummaryResultPreview,
} from "./action-result-preview.tsx";
import { actionName, fieldNameOf, ReviewValue } from "./action-review.tsx";
import { ActionSections, audienceLabel, SignupLimit, signupText } from "./action-sections.tsx";
import { actionTime } from "./action-time.ts";
import { AppBadge, type ShellAppLike } from "./app-badge.tsx";
import { type DemosFace, type DemosProps, type DemosTranslator, outcomeErrorMessage, pluginTitleOf } from "./shared.ts";
import { resolveVenue, useVenueOptions, venueRequest } from "./use-venue-options.ts";
import "./plugin-actions.css";

function own<T>(values: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

function extractEnumChoices(fieldDesc: FieldDescription | undefined): readonly string[] {
  if (!fieldDesc || !("enum" in fieldDesc)) return [];
  const rawEnum: unknown = Reflect.get(fieldDesc, "enum");
  return Array.isArray(rawEnum) && rawEnum.every((v): v is string => typeof v === "string") ? rawEnum : [];
}

function validField(type: string, value: unknown, choices: readonly string[]): boolean {
  if (choices.length) return typeof value === "string" && choices.includes(value);
  if (type === "integer" || type === "number") {
    if (typeof value !== "number" && typeof value !== "string") return false;
    return type === "integer" ? Number.isSafeInteger(Number(value)) : Number.isFinite(Number(value));
  }
  if (type === "boolean") return typeof value === "boolean";
  if (type === "list" || type === "array") return Array.isArray(value);
  if (type === "map" || type === "object") return isPlainRecord(value);
  return type !== "string" || typeof value === "string";
}

function hasNonEmptyFieldValue(value: unknown): boolean {
  if (value === undefined || value === null || value === "") return false;
  if (Array.isArray(value)) return value.length > 0;
  if (isPlainRecord(value)) return Object.keys(value).length > 0;
  return true;
}

function extractBundleHandle(candidates: readonly unknown[], title: string): string {
  for (const raw of candidates) {
    if (typeof raw !== "string") continue;
    const cleaned = raw.trim().replace(/^@+/, "");
    if (cleaned && !/^(?:did|visa):/i.test(cleaned) && !/^[0-9a-f]{32,}$/i.test(cleaned)) {
      return cleaned;
    }
  }
  return /@([a-z0-9_-]+)/i.exec(title)?.[1] ?? "";
}

function hostLabel(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  if (!trimmed) return "";
  try {
    const candidate = /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https:${String.fromCharCode(47, 47)}${trimmed}`;
    const host = new URL(candidate).hostname.replace(/^www\./i, "");
    if (host) return host;
  } catch {}
  return trimmed;
}

function choiceSurface(
  act: DemosPluginActionItem,
  declaration: CommandInteraction | undefined,
  selected: string | undefined,
  id: string,
  args: Record<string, unknown>,
) {
  if (!act.choices?.length) return;
  const slot =
    declaration?.choicesStyle === "slots" ||
    (!declaration && act.choices.every((c) => typeof c.args?.start === "number" && typeof c.args?.end === "number"));
  const current = slot
    ? act.choices.find((choice) => choice.args?.start === args.start && choice.args?.end === args.end)?.id
    : (selected ?? act.choices[0]?.id);
  try {
    return applySurface(undefined, {
      version: "1.0",
      createSurface: {
        surfaceId: id,
        catalogId: POL_CATALOG,
        components: [
          {
            id: "root",
            component: "Choices",
            label: act.label,
            style: declaration?.choicesStyle ?? (slot ? "slots" : "cards"),
            options: act.choices.map((c) => ({ value: c.id, label: c.label, ...(c.badge ? { detail: c.badge } : {}) })),
            value: { "@path": "/selection" },
          },
        ],
        dataModel: current ? { selection: current } : {},
      },
    });
  } catch {
    return;
  }
}

type Lookup = Partial<CardForm> & {
  key: string;
  id?: string;
  start?: number;
  end?: number;
  name?: string;
  detail?: string;
  definition?: unknown;
  failed?: boolean;
  denied?: string;
  changed?: boolean;
};

function sameSignup(previous: Lookup, next: Lookup) {
  return (
    next.signup?.state === "open" &&
    previous.signup?.state === "open" &&
    previous.signup.remaining === next.signup.remaining &&
    previous.signup.approval === next.signup.approval &&
    previous.signup.scope === next.signup.scope &&
    previous.eventSlug === next.eventSlug &&
    previous.name === next.name &&
    previous.detail === next.detail &&
    previous.tz === next.tz &&
    previous.allDay === next.allDay &&
    previous.start === next.start &&
    previous.end === next.end
  );
}

const SECRET_EXCLUDED_FIELDS = new Set(["key", "value", "values", "secret", "token", "apiKey", "password", "passphrase", "credential"]);
const VERB_SUBMIT_LABELS: Record<CommandInteraction["action"], string> = {
  upload: "Upload Image",
  save: "Submit",
  cancel: "Confirm",
  book: "Confirm Booking",
  signup: "Confirm Signup",
  publish: "Publish Event",
};
const VERB_RECEIPT_LABELS: Partial<Record<CommandInteraction["action"], string>> = {
  book: "Booked",
  signup: "Registered",
  upload: "Uploaded",
  cancel: "Cancelled",
};

function secretFieldLabel(declaration: CommandInteraction | undefined, args: Record<string, unknown>, t: DemosTranslator): string {
  const spec = declaration?.secret;
  const base = t(spec?.label ?? "Secret");
  const suffixRaw = spec?.labelArg ? args[spec.labelArg] : undefined;
  const suffix = typeof suffixRaw === "string" ? suffixRaw.trim() : "";
  return suffix ? `${base} (${suffix})` : base;
}

function actionForm(
  act: DemosPluginActionItem,
  plugin: AppCommandSummary | undefined,
  values: Record<string, unknown>,
  file: GeneratedFile | undefined,
  lookup: Lookup | undefined,
) {
  const secretAction = isSecretPluginAction(act.app, act.command);
  const schema = resolveCommandArgs(plugin?.commands[act.command]?.args, act.app);
  const properties = schema?.fields ?? {};
  const declaration = readInteraction(schema);
  if (secretAction && declaration?.secret) {
    values = applySecretAliases(declaration.secret, values);
  }
  const hintsByKey = declaration?.fields;
  const attachment = Object.entries(hintsByKey ?? {}).find(([, v]) => v.control === "file");
  const formHint = Object.entries(hintsByKey ?? {}).find(([, v]) => v.control === "form");
  const hidden = new Set<string>();
  if (secretAction) {
    for (const key of SECRET_EXCLUDED_FIELDS) hidden.add(key);
    if (declaration?.secret) hidden.add(declaration.secret.targetField);
  }
  if (attachment) {
    for (const key of [attachment[1].typeField, attachment[1].nameField]) if (key) hidden.add(key);
  }
  const defKey = formHint?.[1].definitionField;
  const defInput = defKey ? values[defKey] : undefined;
  const lookupSpec = declaration?.lookup;
  const target = !lookupSpec
    ? undefined
    : defKey && isPlainRecord(defInput)
      ? defInput.target
      : values[defKey ? lookupSpec.argument : lookupSpec.field];
  const ref = declaration && typeof target === "string" ? target.trim() : "";
  const current = ref && lookup?.key === ref ? lookup : undefined;
  const def = formHint && interactionFormSchema.is(current?.definition) ? current.definition : undefined;
  if (defKey) hidden.add(defKey);
  if (formHint && !def) hidden.add(formHint[0]);
  const required = new Set(schema?.req);
  const hints = new Map(
    act.fields?.filter(({ key }) => Object.hasOwn(properties, key) || Object.hasOwn(values, key)).map((field) => [field.key, field]),
  );
  const isPatchEdit = declaration?.waitForLookup === true;
  const lookupField = lookupSpec?.field;
  const choosingDefaults = isPatchEdit && !!lookupField && Object.keys(act.args).every((key) => key === lookupField);
  const defaults =
    isPatchEdit && declaration
      ? choosingDefaults
        ? [...(declaration.editFields ?? Object.keys(declaration.fields).filter((k) => k !== lookupField))]
        : []
      : declaration
        ? Object.keys(declaration.fields).filter((key) => {
            const rule = declaration.fields[key];
            return (
              required.has(key) ||
              rule?.after === "start" ||
              rule?.control === "place" ||
              rule?.control === "form" ||
              rule?.visibility !== undefined
            );
          })
        : Object.keys(properties);
  const order = new Set([...(hints.size ? hints.keys() : defaults), ...Object.keys(values), ...required]);
  const publishing = declaration?.action === "publish" && !declaration.bundle;
  const editTime =
    isPatchEdit && ["start", "end", "tz", "allDay"].some((key) => order.has(key) && Object.hasOwn(declaration?.fields ?? {}, key));
  const schedule =
    (publishing || editTime) && hintsByKey?.tz?.control === "timezone" && hintsByKey?.start?.control === "datetime"
      ? actionTime(values, editTime ? current : undefined)
      : undefined;
  if (publishing && declaration) {
    for (const [key, rule] of Object.entries(declaration.fields)) {
      if (rule.section || rule.placement === "footer" || key === "scope" || key === "tz") order.add(key);
    }
    if (schedule) {
      const placeEntry = Object.entries(hintsByKey ?? {}).find(([, r]) => r.control === "place");
      if (placeEntry) {
        const binding = placeEntry[1].binding;
        if (!binding || !values[binding]) required.add(placeEntry[0]);
      }
    }
  }
  if (schedule) {
    hidden.add("tz");
    hidden.add("allDay");
    order.add("start");
    required.add("start");
    if (schedule.allDay || (editTime && current?.end !== undefined) || values.end !== undefined) required.add("end");
    values = { ...values, start: schedule.start, end: schedule.end };
  }
  if (formHint && def) order.add(formHint[0]);
  if (order.has("start") && hintsByKey?.end?.after === "start") order.add("end");
  if (attachment) order.add(attachment[0]);
  const args = new Map<string, unknown>();
  if (schedule) {
    if (publishing || schedule.tz !== scheduleZone(current?.tz)) args.set("tz", schedule.tz);
    if (typeof values.allDay === "boolean" && (publishing || schedule.allDay !== !!current?.allDay)) args.set("allDay", values.allDay);
  }
  for (const [key, hint] of Object.entries(hintsByKey ?? {})) {
    if (hint.control !== "place") continue;
    if (declaration?.action !== "save" || values[key] !== undefined) order.add(key);
    if (!hint.binding) continue;
    hidden.add(hint.binding);
    if (typeof values[hint.binding] === "string" && values[hint.binding]) args.set(hint.binding, values[hint.binding]);
  }
  const genericFilter = !declaration && !act.fields;
  let missingPlumbing = false;
  const orderedKeys = [
    ...new Set([...(publishing && declaration ? Object.keys(declaration.fields).filter((k) => order.has(k)) : []), ...order]),
  ];
  const fields = orderedKeys
    .filter((key) => isActionField(key) && !hidden.has(key))
    .flatMap((key) => {
      const rule = hintsByKey?.[key];
      const original = current?.eventSettings && own(current.eventSettings, key);
      const value = Object.hasOwn(values, key) ? values[key] : (original ?? rule?.defaultChoice);
      const desc = properties[key];
      const schemaType: string | undefined = desc?.type;
      const isHiddenField =
        rule?.control === "hidden" ||
        rule?.hidden === true ||
        (rule?.control !== "file" && (schemaType === "bytes" || (!declaration && (key === "bytes" || key === "files"))));
      if (isHiddenField) {
        if (value !== undefined) args.set(key, value);
        else if (required.has(key)) missingPlumbing = true;
        return [];
      }
      if (genericFilter && !required.has(key) && !hasNonEmptyFieldValue(value) && !hasNonEmptyFieldValue(act.args[key])) {
        if (Object.hasOwn(values, key) && value !== undefined) args.set(key, value);
        return [];
      }
      if (publishing && rule?.purpose === "limit" && value === "") required.add(key);
      if (isPatchEdit && rule?.requireWhenSet && original !== undefined) required.add(key);
      const hint = hints.get(key);
      const initial = act.args[key] ?? value;
      const inferredType = Array.isArray(initial) ? "array" : typeof initial;
      const type = desc && desc.type !== "any" ? desc.type : inferredType;
      const choices = extractEnumChoices(desc);
      const boolean = type === "boolean";
      const numeric = type === "integer" || type === "number";
      const schemaComplex = schemaType === "array" || schemaType === "object" || schemaType === "list" || schemaType === "map";
      const complex = schemaComplex || Array.isArray(value) || isPlainRecord(value);
      const text = value == null || complex ? "" : String(value);
      const missing = complex ? value == null : !text.trim();
      const multiline =
        !choices.length &&
        !boolean &&
        !numeric &&
        (hint?.control === "textarea" ||
          (hint?.control === undefined && typeof initial === "string" && (initial.includes("\n") || initial.length > 96)));
      const inBounds =
        (!rule?.maxLength || text.length <= rule.maxLength) &&
        (!numeric || ((rule?.min === undefined || Number(value) >= rule.min) && (rule?.max === undefined || Number(value) <= rule.max)));
      const valid =
        rule?.control === "file"
          ? !!file
          : rule?.control === "form" && def
            ? Object.keys(validateFormAnswers(def.fields, isPlainRecord(value) ? value : {})).length === 0
            : rule?.control === "agenda" && value !== undefined
              ? validAgenda(value) &&
                value.length <= (rule.maxItems ?? 50) &&
                value.every((p) => p.title.trim() && p.title.length <= 120 && p.who.length <= 80)
              : rule?.control === "links" && Array.isArray(value)
                ? value.length <= (rule.maxItems ?? 8) &&
                  value.every((item) => isPlainRecord(item) && typeof item.url === "string" && item.url.trim().length > 0) &&
                  (!required.has(key) || value.length > 0)
                : (rule?.control === "people" || rule?.control === "tags") && Array.isArray(value)
                  ? value.every((v) => typeof v === "string" && v.length <= (rule.maxLength ?? 512)) &&
                    value.length <= (rule.maxItems ?? 200) &&
                    (!required.has(key) || value.length > 0)
                  : missing
                    ? !required.has(key) || (boolean && value === undefined)
                    : inBounds && validField(type, value, choices);
      if (rule?.control === "form" && def) args.set(key, normalizeFormAnswers(def.fields, isPlainRecord(value) ? value : {}));
      else if (rule?.control === "file") args.delete(key);
      else if (boolean && required.has(key) && value === undefined) args.set(key, false);
      else if (value !== undefined && (!numeric || !missing)) args.set(key, numeric && !complex ? Number(value) : value);
      if (isPatchEdit && original !== undefined) {
        if (args.get(key) === original) args.delete(key);
        if (rule?.clearFlag && value === "") args.set(rule.clearFlag, true);
      }
      return [
        {
          rule,
          key,
          label: hint?.label,
          value,
          required: required.has(key),
          choices,
          boolean,
          numeric,
          complex,
          text,
          multiline,
          valid,
        },
      ];
    });
  const blocked =
    (isPatchEdit && Object.keys(values).some((key) => !Object.hasOwn(properties, key))) ||
    (!secretAction && requiresSecretInput(act.app, act.command)) ||
    (secretAction && (hasPrivateValue(act.args) || hasPrefilledSecretValue(act.args))) ||
    hasPrivateValue(act.choices) ||
    [...Object.keys(values), ...required]
      .filter((key) => !(secretAction && SECRET_EXCLUDED_FIELDS.has(key)))
      .some((key) => !isActionField(key)) ||
    (!secretAction && hasPrivateValue(values));
  if (defKey && def) args.set(defKey, def);
  if (defKey && lookupSpec && !properties[lookupSpec.argument]) args.delete(lookupSpec.argument);
  const hasTimestampPair = declaration
    ? declaration.fields.start?.control === "datetime" && declaration.fields.end?.control === "datetime"
    : properties.start?.type === "integer" && properties.end?.type === "integer";
  const invalidTime = schedule
    ? schedule.start !== undefined && schedule.end !== undefined && schedule.end <= schedule.start
    : hasTimestampPair && args.has("start") && args.has("end") && Number(args.get("end")) <= Number(args.get("start"));
  if (schedule && editTime && current) {
    if (schedule.start === current.start) args.delete("start");
    if (schedule.end === current.end) args.delete("end");
  }
  const minPatchArgs = lookupField && args.has(lookupField) ? 1 : 0;
  return {
    act,
    secretAction,
    hasTimestampPair,
    fields,
    blocked,
    invalidTime,
    schedule,
    ref,
    current,
    def,
    attachment,
    declaration,
    valid:
      (!ref || (!!current && !current.failed)) &&
      (!defKey || !!def) &&
      (!def || def.open) &&
      (!isPatchEdit || (!!current?.eventSettings && args.size > minPatchArgs)) &&
      (!current?.signup || (current.signup.state === "open" && !current.denied)) &&
      !invalidTime &&
      !schedule?.past &&
      !missingPlumbing &&
      fields.every((field) => field.valid),
    args: Object.fromEntries(args),
  };
}

function when(start: unknown, end: unknown, tz?: unknown, allDay?: unknown) {
  const timeZone = scheduleZone(tz);
  if (typeof start !== "number" || !Number.isFinite(new Date(start).getTime())) return "";
  const date = new Intl.DateTimeFormat(lang(), {
    timeZone,
    month: "long",
    day: "numeric",
    weekday: "short",
    ...(formatEventTime(Date.now(), timeZone).slice(0, 4) === formatEventTime(start, timeZone).slice(0, 4) ? {} : { year: "numeric" }),
  });
  const time = new Intl.DateTimeFormat(lang(), { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  if (allDay)
    return [
      date.format(start),
      typeof end === "number" && Number.isFinite(new Date(end).getTime()) && date.format(end) !== date.format(start)
        ? date.format(end)
        : "",
    ]
      .filter((v) => v.trim())
      .join(" – ");
  const from = [date.format(start), time.format(start)].join(" · ");
  if (typeof end !== "number" || end <= start || !Number.isFinite(new Date(end).getTime())) return from;
  if (formatEventTime(start, timeZone).slice(0, 10) === formatEventTime(end, timeZone).slice(0, 10)) return `${from}–${time.format(end)}`;
  return `${from} – ${date.format(end)} · ${time.format(end)}`;
}

function scheduleText(start: unknown, end: unknown, zone: unknown, allDay: unknown, t: DemosTranslator) {
  const tz = scheduleZone(zone);
  return [when(start, end, tz, allDay), allDay ? t("All day") : "", tz !== scheduleZone(undefined) ? tz : ""].filter(Boolean).join(" · ");
}

function bookingTargetText(
  placeName: string,
  title: string,
  start: unknown,
  end: unknown,
  tz: unknown,
  allDay: unknown,
  publishing: boolean,
  t: DemosTranslator,
): string {
  const lead = publishing ? placeName : [placeName, title].filter(Boolean).join(" · ");
  const time = when(start, end) ? scheduleText(start, end, tz, allDay, t) : "";
  return [lead, time].filter(Boolean).join(" · ");
}

function resolveCohesiveGroup(
  actions: readonly DemosPluginActionItem[],
  declarationOf: (act: DemosPluginActionItem) => CommandInteraction | undefined,
): { readonly app: string; readonly group: string } | undefined {
  const first = actions[0];
  if (!first) return undefined;
  const firstBundle = declarationOf(first)?.bundle;
  if (!firstBundle) return undefined;
  const seenSingletons = new Set<string>();
  for (const act of actions) {
    const b = declarationOf(act)?.bundle;
    if (!b || act.app !== first.app || b.group !== firstBundle.group) return undefined;
    if (b.singleton) {
      if (seenSingletons.has(act.command)) return undefined;
      seenSingletons.add(act.command);
    }
  }
  return { app: first.app, group: firstBundle.group };
}

interface PluginActionsProps {
  readonly promptHistory?: ReactNode;
  readonly go?: DemosProps["go"] | undefined;
  readonly onOpenCanvas?: (() => void) | undefined;
  readonly job: string;
  readonly people?: readonly import("@pol/ui-kit/generative").GeneratedOption[];
  readonly cards?: DemosFace["cards"];
  readonly deliverable: DemosDeliverable;
  readonly preview: DemosPluginActionsPreview;
  readonly plugins: readonly AppCommandSummary[];
  readonly shellApps?: readonly ShellAppLike[] | undefined;
  readonly receipts: readonly DemosReceipt[];
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly runAction: DemosFace["runAction"];
  readonly t: DemosTranslator;
}

export function InlinePluginActionsCard(props: PluginActionsProps): ReactNode {
  const { job, deliverable } = props;
  const owner = useActionOwner();
  const revision = useMemo(() => hashCommandInput({ body: deliverable.body }), [deliverable.body]);
  const draftKey = JSON.stringify([owner, job, deliverable.id, deliverable.createdAt, revision]);
  return <ActionProposal key={draftKey} draftKey={draftKey} {...props} />;
}

function ActionProposal(props: PluginActionsProps & { draftKey: string }): ReactNode {
  const { draftKey, go, onOpenCanvas, people = [], cards, job, deliverable, preview, plugins } = props;
  const { promptHistory, shellApps, receipts, cityClosed, busy, runAction, t } = props;
  const pluginMap = new Map(plugins.map((p) => [p.app, p]));
  const nonPureReadActions = preview.actions.filter((act) => {
    const cmd = pluginMap.get(act.app)?.commands[act.command];
    return !(cmd && cmd.effect === "read" && cmd.confirm !== true);
  });
  const activeActions = nonPureReadActions.length > 0 ? nonPureReadActions : preview.actions;
  const declarationOf = (act: DemosPluginActionItem) =>
    readInteraction(resolveCommandArgs(pluginMap.get(act.app)?.commands[act.command]?.args, act.app));
  const matchingReceipts = receipts.filter((r) => r.target === "plugin_command" && r.job === job && r.deliverableId === deliverable.id);
  const receiptOf = (act: DemosPluginActionItem) =>
    matchingReceipts.find(
      (receipt) =>
        receipt.targetKeys[0] === `${act.app}.${act.command}` &&
        (receipt.targetKeys[1] === act.id || (receipt.targetKeys.length === 1 && activeActions.length === 1)),
    );
  const cohesiveBundle = resolveCohesiveGroup(activeActions, declarationOf);
  const remember = activeActions.length > 0 && activeActions.every((act) => declarationOf(act)?.persistDraft === true);
  const session = useActionDraft(draftKey, remember, activeActions.every(receiptOf));
  const [signedHere, setSignedHere] = session.field("signed");
  const [selectedIds, setSelectedIds] = session.field("selectedIds");
  const selected = (id: string) => (Object.hasOwn(selectedIds, id) ? (selectedIds[id] ?? true) : true);
  const mounted = useRef(false);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [running, setRunning] = session.field("running");
  const [dismissed, setDismissed] = session.field("dismissed");
  const [failure, setFailure] = useState<string>();
  const [changedSpace, setChangedSpace] = useState(false);
  const [files, setFiles] = useState<Record<string, GeneratedFile | undefined>>({});
  const [reading, setReading] = useState<Record<string, boolean>>({});
  const [lookups, setLookups] = useState<Record<string, Lookup>>({});
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, DemosReceipt["outcome"]>>>({});
  const [receiptLinks, setReceiptLinks] = session.field("links");
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const [blockedSlot, setBlockedSlot] = useState<string>();
  const [uncertain, setUncertain] = session.field("uncertain");
  const locked = busy || running || cityClosed || uncertain;
  const feedback = (
    act: DemosPluginActionItem,
    phase: "edited" | "selected" | "cancelled" | "resumed" | "confirmed",
    args: Record<string, unknown>,
    choice?: string,
  ) => {
    cards?.change({ job, surface: deliverable.id, action: act.id, phase, args, ...(choice ? { choice } : {}) });
  };
  const [selectedChoiceByAction, setSelectedChoiceByAction] = session.field("choices");
  const [editedArgsByAction, setEditedArgsByAction] = session.field("edits");

  const effectiveArgsFor = (act: DemosPluginActionItem): Record<string, unknown> => {
    const chosenId = own(selectedChoiceByAction, act.id) ?? act.choices?.[0]?.id;
    return { ...act.args, ...(act.choices?.find((c) => c.id === chosenId)?.args ?? {}), ...(own(editedArgsByAction, act.id) ?? {}) };
  };

  const supersedingLeaderFor = (target: DemosPluginActionItem): DemosPluginActionItem | undefined => {
    if (!cohesiveBundle) return undefined;
    return activeActions.find((candidate) => {
      if (candidate.id === target.id) return false;
      const sup = declarationOf(candidate)?.bundle?.supersedes;
      if (!sup || sup.command !== target.command) return false;
      if (sup.unlessFalseArg && effectiveArgsFor(candidate)[sup.unlessFalseArg] === false) return false;
      return true;
    });
  };

  const signed = (act: DemosPluginActionItem): boolean => {
    if (signedHere.has(act.id) || receiptOf(act)) return true;
    const leader = supersedingLeaderFor(act);
    if (leader && (signedHere.has(leader.id) || !!receiptOf(leader))) return true;
    return false;
  };

  const setField = (act: DemosPluginActionItem, field: string, value: unknown, related: Record<string, unknown> = {}): void => {
    setFailure(undefined);
    setChangedSpace(false);
    const decl = declarationOf(act);
    const clear =
      decl?.lookup?.field === field
        ? Object.fromEntries(
            Object.entries(decl.fields)
              .filter(([, h]) => h.control === "form")
              .map(([k]) => [k, undefined]),
          )
        : {};
    feedback(act, "edited", { ...effectiveArgsFor(act), [field]: value, ...related, ...clear });
    setEditedArgsByAction((prev) => ({ ...prev, [act.id]: { ...own(prev, act.id), [field]: value, ...related, ...clear } }));
  };

  const proposals = activeActions.map((act) => {
    const lookup = own(lookups, act.id);
    const values = effectiveArgsFor(act);
    const form = actionForm(act, pluginMap.get(act.app), values, own(files, act.id), lookup);
    const created =
      (!form.declaration || Boolean(form.declaration.receiptRoute)) && !own(receiptLinks, act.id)
        ? eventReceiptCode(receiptOf(act)?.targetKeys[2])
        : undefined;
    const places = form.fields.flatMap(({ key, rule }) => {
      if (rule?.control !== "place" || !rule.source) return [];
      const custom = !!rule.binding && Object.hasOwn(values, rule.binding) && !values[rule.binding];
      return [venueRequest(job, act, key, rule, form.args, form.current?.name, form.current?.id, custom)];
    });
    return {
      ...form,
      created,
      ref: created ?? form.ref,
      current: created && lookup?.key === created ? lookup : form.current,
      places,
      surface: choiceSurface(act, form.declaration, own(selectedChoiceByAction, act.id), `${deliverable.id}-${act.id}`, form.args),
    };
  });
  const venues = useVenueOptions(cards, dismissed ? [] : proposals.flatMap((p) => (signed(p.act) ? [] : p.places)));
  const forms = proposals.map((form) => {
    const args = { ...form.args };
    let valid = form.valid;
    const selections = new Map(
      form.places.map((req) => {
        const option = venues.options(req);
        const key = req.source.field;
        const hint = form.declaration?.fields[key];
        if (option.selected && hint?.binding) {
          args[hint.binding] = option.selected.id;
          args[key] = option.selected.name;
        }
        if (option.invalid && (hint?.localOnly || req.selectedId || req.name.trim())) valid = false;
        return [key, option] as const;
      }),
    );
    return { ...form, selections, args, valid };
  });

  const statuses = [...matchingReceipts.map((r) => r.outcome), ...Object.values(outcomes)];
  const customDecline = forms.map((f) => f.declaration?.declineLabel).find((v): v is string => typeof v === "string");
  const customPartial = forms.map((f) => f.declaration?.partialWarning).find((v): v is string => typeof v === "string");
  const warning = statuses.includes("declined")
    ? customDecline
      ? t(customDecline)
      : (failure ?? t("Not Confirmed"))
    : statuses.includes("partial")
      ? t(customPartial ?? "Event created. Some settings still need attention.")
      : undefined;

  const queries = JSON.stringify(
    forms
      .filter((f) => (f.created || !signed(f.act)) && f.ref && own(lookups, f.act.id)?.key !== f.ref)
      .map((f) => [f.act.id, f.act.app, f.act.command, f.ref]),
  );
  useEffect(() => {
    if (!cards || queries === "[]" || dismissed) return;
    let live = true;
    const timer = setTimeout(() => {
      const requests: unknown = JSON.parse(queries);
      if (!Array.isArray(requests)) return;
      for (const [id, app, command, key] of requests) {
        const finish = (v: Lookup) => {
          if (live) setLookups((p) => ({ ...p, [id]: v }));
        };
        void cards.form(job, app, command, key).then(
          (details) => finish(details ? { key, ...details } : { key, failed: true }),
          () => finish({ key, failed: true }),
        );
      }
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cards, job, queries, dismissed]);
  const ids = new Set(activeActions.map((act) => act.id));
  const expires = Math.min(...forms.map((f) => (signed(f.act) || f.schedule?.past ? Infinity : (f.schedule?.expires ?? Infinity))));
  const [, setClock] = useState(0);
  useEffect(() => {
    if (dismissed || !Number.isFinite(expires)) return;
    let timer: ReturnType<typeof setTimeout>;
    const check = () => {
      const remaining = expires - Date.now();
      if (remaining > 0) timer = setTimeout(check, Math.min(remaining, 2_147_483_647));
      else setClock(Date.now());
    };
    check();
    return () => clearTimeout(timer);
  }, [dismissed, expires]);
  if (
    forms.some((form) => !signed(form.act) && (form.blocked || (!!form.act.choices?.length && !form.surface))) ||
    !ids.size ||
    ids.size !== activeActions.length ||
    activeActions.some((act) => act.choices && new Set(act.choices.map((c) => c.id)).size !== act.choices.length)
  ) {
    return (
      <section className="dm-action-box" role="alert" data-deliverable-id={deliverable.id}>
        {t("This action couldn’t be displayed. Ask the Bot to prepare it again.")}
      </section>
    );
  }

  const checkedActions = forms.filter(({ act }) => !signed(act) && selected(act.id));
  const isSupersededInChecked = (act: DemosPluginActionItem): boolean => {
    const leader = supersedingLeaderFor(act);
    return Boolean(leader && checkedActions.some((f) => f.act.id === leader.id));
  };
  const bundleSubmitLabel = cohesiveBundle
    ? (forms.map((f) => f.declaration?.bundle?.submitLabel).find((v): v is string => typeof v === "string") ??
      forms[0]?.declaration?.submitLabel ??
      "Save")
    : undefined;
  const hasBundlePreview = Boolean(cohesiveBundle && forms.some((f) => f.declaration?.bundle?.previewKind !== undefined));

  const single = activeActions.length === 1 ? activeActions[0] : undefined;
  const singleDecl = single ? forms[0]?.declaration : undefined;
  const verb = singleDecl?.action;
  const signup = single ? forms[0]?.current?.signup : undefined;
  const signupClosed = signup && (signup.state !== "open" || !!forms[0]?.current?.denied);
  const actionLabel = bundleSubmitLabel
    ? t(bundleSubmitLabel)
    : signup?.approval && (singleDecl?.approvalSubmitLabel || verb === "signup")
      ? t(singleDecl?.approvalSubmitLabel ?? "Request to Join")
      : singleDecl?.submitLabel
        ? t(singleDecl.submitLabel)
        : verb
          ? t(VERB_SUBMIT_LABELS[verb])
          : t("Confirm");
  const slotKey = (id: string, args: Record<string, unknown>) => JSON.stringify([id, args.space, args.place, args.start, args.end]);
  const slotTaken = !!blockedSlot && checkedActions.some(({ act, args }) => slotKey(act.id, args) === blockedSlot);
  const receiptLabel =
    verb && VERB_RECEIPT_LABELS[verb]
      ? t(VERB_RECEIPT_LABELS[verb])
      : verb === "publish" && !cohesiveBundle
        ? t("Created")
        : t("Signed Off");
  const canRun =
    !slotTaken &&
    !venues.open &&
    !uncertain &&
    !dismissed &&
    !locked &&
    checkedActions.length > 0 &&
    checkedActions.every((form) => isSupersededInChecked(form.act) || (form.valid && !own(reading, form.act.id)));

  const refresh = (id: string) => {
    setFailure(undefined);
    setLookups((p) => Object.fromEntries(Object.entries(p).filter(([key]) => key !== id)));
  };
  const checkSignup = async (act: DemosPluginActionItem, previous: Lookup, denied?: string) => {
    const key = previous.key;
    const details = await cards?.form(job, act.app, act.command, key).catch(() => undefined);
    const latest: Lookup = details?.signup ? { key, ...details } : { key, failed: true };
    const same = sameSignup(previous, latest);
    if (same && !denied) return true;
    if (latest.signup?.state === "open") {
      if (same && denied) latest.denied = denied;
      else latest.changed = true;
    }
    setLookups((p) => ({ ...p, [act.id]: latest }));
    return false;
  };

  const handleSignAndRun = async (): Promise<void> => {
    if (!canRun || session.read().running) return;
    setRunning(true);
    setChangedSpace(false);
    setFailure(undefined);
    try {
      for (const { act, args, places, selections, current, schedule, declaration } of checkedActions) {
        if (isSupersededInChecked(act)) continue;
        if (!mounted.current) return;
        const file = own(files, act.id);
        if (current?.signup && !(await checkSignup(act, current))) return;
        if (!mounted.current) return;
        feedback(act, "confirmed", args);
        for (const place of places) {
          const selected = selections.get(place.source.field)?.selected;
          if (!cards?.venues || (!selected && (!place.binding || !place.name))) continue;
          if (selected && !place.selectedId && place.binding) {
            const bound = { [place.source.field]: selected.name, [place.binding]: selected.id };
            setEditedArgsByAction((previous) => ({ ...previous, [act.id]: { ...own(previous, act.id), ...bound } }));
          }
          const filter = selected ? { ...place.filter, id: selected.id } : place.filter;
          const fresh = await cards.venues(place.source, filter).catch(() => undefined);
          if (!mounted.current) return;
          const latest = fresh && resolveVenue(place, fresh);
          if (
            !latest ||
            latest.missing ||
            latest.selected?.id !== selected?.id ||
            latest.selected?.state !== selected?.state ||
            latest.selected?.name !== selected?.name ||
            latest.selected?.capacity !== selected?.capacity ||
            latest.selected?.detail !== selected?.detail
          ) {
            venues.retry();
            cards.change({ job, surface: deliverable.id, action: act.id, phase: "failed", args });
            setChangedSpace(true);
            return;
          }
        }
        if (schedule && Date.now() >= schedule.expires) {
          cards?.change({ job, surface: deliverable.id, action: act.id, phase: "failed", args });
          setClock(Date.now());
          return;
        }
        const request = {
          job,
          deliverableId: deliverable.id,
          actionId: act.id,
          app: act.app,
          command: act.command,
          argsJson: JSON.stringify(args),
        };
        const res = file && cards ? await cards.upload(request, file) : await runAction(request);
        if (!res.ok) {
          if (current?.signup && !res.error.retryable && res.error.code !== "outcome_unknown") {
            await checkSignup(act, current, outcomeErrorMessage(res, t("Check the selection.")));
            return;
          }
          if (
            res.error.code === "conflict" &&
            (res.error.field === "start" ||
              ("conflict" in res.error && isPlainRecord(res.error.conflict) && res.error.conflict.space === args.space)) &&
            (declaration?.action === "book" || declaration?.action === "publish") &&
            typeof args.start === "number" &&
            (args.end === undefined || typeof args.end === "number")
          ) {
            setBlockedSlot(slotKey(act.id, args));
            venues.retry();
            return;
          }
          if (res.error.code === "outcome_unknown") setUncertain(true);
          setFailure(
            res.error.code === "outcome_unknown"
              ? t("Check the destination before trying again.")
              : res.error.messageKey === "This time slot is already booked."
                ? t("This time slot is already booked.")
                : outcomeErrorMessage(res, t("Couldn’t sign off deliverable. Try again.")),
          );
          return;
        }
        if (!res.data.executed) {
          setFailure(t("Couldn’t sign off deliverable. Try again."));
          return;
        }
        if (file) setFiles((p) => ({ ...p, [act.id]: undefined }));
        let refusal: string | undefined;
        try {
          const result: unknown = JSON.parse(res.data.resultJson);
          refusal = pluginRefusalReason(result);
          if (!refusal) {
            const route = resolveReceiptRoute(declaration?.receiptRoute, result, args);
            if (route) setReceiptLinks((prev) => ({ ...prev, [act.id]: route }));
          }
          const status = pluginOutcome(act.app, act.command, result);
          if (!refusal && status) setOutcomes((prev) => ({ ...prev, [act.id]: status }));
        } catch {}
        if (refusal) {
          setFailure(refusal);
          return;
        }
        const supersededIds = checkedActions.filter((peer) => supersedingLeaderFor(peer.act)?.id === act.id).map((peer) => peer.act.id);
        setSignedHere((previous) => new Set([...previous, act.id, ...supersededIds]));
      }
    } catch {
      setFailure(t("Couldn’t sign off deliverable. Try again."));
    } finally {
      setRunning(false);
    }
  };

  const isSignedOff = activeActions.length > 0 && activeActions.every(signed);
  const singleEditorial = Boolean(single && singleDecl?.previewKind === "editorial");
  const singleEditorialMeta =
    single && singleDecl?.previewKind === "editorial"
      ? extractEditorialPreview(effectiveArgsFor(single), singleDecl.editorial, preview.title)
      : undefined;
  const draft =
    !cohesiveBundle &&
    !singleEditorial &&
    verb === "publish" &&
    forms[0]?.fields.some((f) => f.key === "title" && f.rule?.control === "text");
  const editedTitle = single && forms[0]?.created ? (forms[0]?.current?.name ?? t("Event")) : draft && forms[0]?.args.title;
  const actionHeading = cohesiveBundle
    ? hasBundlePreview
      ? t(bundleSubmitLabel ?? "Deploy")
      : actionName(activeActions[0]?.command ?? "", t)
    : "";
  const cardTitle = cohesiveBundle
    ? preview.title || actionHeading
    : typeof editedTitle === "string" && editedTitle.trim()
      ? editedTitle
      : (signup && forms[0]?.current?.name) || preview.title;
  if (dismissed && !isSignedOff)
    return (
      <GeneratedCard kind="receipt" state="cancelled" className="dm-paused" data-deliverable-id={deliverable.id}>
        <span dir="auto">{cardTitle}</span>
        <button
          type="button"
          className="dm-pill-btn"
          onClick={() => {
            for (const f of checkedActions) feedback(f.act, "resumed", f.args);
            setDismissed(false);
          }}
        >
          {t("Resume")}
        </button>
      </GeneratedCard>
    );
  const header = (
    <>
      <h3 className="dm-action-title" dir="auto">
        {cardTitle}
      </h3>
      {isSignedOff ? (
        <span className="dm-acts">
          <span className="dm-badge" data-tone={warning ? "warn" : statuses.includes("waiting") ? undefined : "ok"}>
            {warning ?? (statuses.includes("waiting") ? t("Awaiting Approval") : receiptLabel)}
          </span>
          <Unsent pending={matchingReceipts.some((receipt) => receipt.pending)} />
          {promptHistory ? <Icon name="i-down" /> : null}
        </span>
      ) : cohesiveBundle ? (
        <AppBadge app={cohesiveBundle.app} plugins={plugins} shellApps={shellApps} size="xs" />
      ) : null}
    </>
  );
  if (single && forms[0]?.secretAction) {
    const secretForm = forms[0];
    const done = isSignedOff;
    const contextFields = secretForm.fields;
    const secretReady = !locked && secretForm.valid;
    const targetBadge = (
      <span className="dm-action-target">
        <AppBadge app={single.app} plugins={plugins} shellApps={shellApps} size="xs" />
        <span>
          {secretForm.declaration?.targetLabel
            ? t(secretForm.declaration.targetLabel)
            : pluginTitleOf(single.app, pluginMap.get(single.app)?.title, shellApps?.find((item) => item.name === single.app)?.title, t)}
        </span>
      </span>
    );
    return (
      <GeneratedCard
        kind="secret_input"
        state={done ? "ready" : running ? "working" : failure ? "failed" : "pending"}
        className="dm-action-box"
        data-card="secret_input"
        data-control="actions"
        data-committed={done ? "true" : "false"}
        data-deliverable-id={deliverable.id}
        aria-label={cardTitle}
      >
        <div className="dm-action-head">
          <h3 className="dm-action-title" dir="auto">
            {cardTitle}
          </h3>
          {done ? (
            <span className="dm-badge" data-tone="ok" role="status">
              {t("Saved")}
            </span>
          ) : (
            targetBadge
          )}
        </div>
        {!done && contextFields.length > 0 ? (
          <div className="dm-schema-fields">
            {contextFields.map((f) => {
              const labelText = f.rule?.label ? t(f.rule.label) : (f.label ?? fieldNameOf(f.key, t));
              return (
                <GeneratedField
                  key={f.key}
                  className="dm-schema-field"
                  field={
                    f.choices.length
                      ? {
                          type: "select",
                          label: labelText,
                          required: f.required,
                          options: f.choices.map((opt) => ({ value: opt, label: opt })),
                        }
                      : {
                          type: f.numeric ? "number" : "text",
                          label: labelText,
                          required: f.required,
                          ...(f.rule?.maxLength ? { maxLength: f.rule.maxLength } : {}),
                        }
                  }
                  value={f.text}
                  invalid={!f.valid && f.text !== ""}
                  onChange={(v) => setField(single, f.key, f.numeric ? Number(v) : String(v))}
                />
              );
            })}
          </div>
        ) : null}
        {failure && !done ? <div role="alert">{failure}</div> : null}
        {!done && !cityClosed ? (
          <SecretControl
            label={secretFieldLabel(secretForm.declaration, secretForm.args, t)}
            invalidMessage={t("Enter a valid secret.")}
            disabled={!secretReady}
            validate={(secret) => secret.length > 0 && secret.length <= 4096}
            submit={async (secret) => {
              if (session.read().running) return;
              setRunning(true);
              setFailure(undefined);
              try {
                const argsJson = JSON.stringify(buildSecretPayload(secretForm.declaration?.secret, secretForm.args, secret));
                const res = await runAction({
                  job,
                  deliverableId: deliverable.id,
                  actionId: single.id,
                  app: single.app,
                  command: single.command,
                  argsJson,
                });
                if (!res.ok || !res.data.executed) {
                  const fallback = t("Couldn’t save secret. Try again.");
                  setFailure(!res.ok ? outcomeErrorMessage(res, fallback) : fallback);
                  return;
                }
                setSignedHere((previous) => new Set([...previous, single.id]));
              } catch {
                setFailure(t("Couldn’t save secret. Try again."));
              } finally {
                setRunning(false);
              }
            }}
          >
            <GeneratedActions className="dm-acts dm-action-submit">
              <Button type="submit" variant="primary" data-generated-primary="" disabled={!secretReady}>
                {running ? t("Saving…") : t("Save Secret")}
              </Button>
              <Button
                type="button"
                variant="ghost"
                disabled={locked}
                onClick={() => {
                  if (!session.read().running) setDismissed(true);
                }}
              >
                {t("Cancel")}
              </Button>
            </GeneratedActions>
          </SecretControl>
        ) : null}
      </GeneratedCard>
    );
  }

  if (isSignedOff && !(single && forms[0]?.secretAction)) {
    const pendingCreated = forms.find((f) => f.created && !f.current?.name);
    if (pendingCreated) {
      return (
        <GeneratedCard
          kind="approval"
          state="ready"
          className="dm-action-box dm-receipt-compact"
          data-control="actions"
          data-committed="true"
          data-deliverable-id={deliverable.id}
          tabIndex={-1}
          aria-label={cardTitle}
        >
          {promptHistory ? (
            <details className="dm-prompt-history">
              <summary className="dm-action-head" title={t("View Message")}>
                {header}
              </summary>
              {promptHistory}
            </details>
          ) : null}
          <div className="dm-issued">
            {pendingCreated.current?.failed || !cards ? (
              <Button onClick={() => refresh(pendingCreated.act.id)} disabled={!cards}>
                {t("Retry")}
              </Button>
            ) : (
              <span role="status">{t("Checking…")}</span>
            )}
          </div>
        </GeneratedCard>
      );
    }

    let openAction: { readonly route: string; readonly label: string } | undefined;
    for (const f of forms) {
      const liveRoute = safeLocalRoute(own(receiptLinks, f.act.id));
      const persistedRoute = safeLocalRoute(receiptOf(f.act)?.targetKeys[2]);
      const lookupRoute =
        f.current?.eventSlug && (f.declaration?.receiptRoute || f.act.app === "events")
          ? resolveReceiptRoute(f.declaration?.receiptRoute ?? "/events/{slug}", { slug: f.current.eventSlug }, f.args)
          : undefined;
      const fallbackRoute = f.declaration?.receiptRoute
        ? resolveReceiptRoute(f.declaration.receiptRoute, undefined, effectiveArgsFor(f.act))
        : undefined;
      const route = liveRoute ?? persistedRoute ?? lookupRoute ?? fallbackRoute;
      if (route) {
        openAction = {
          route,
          label: t(f.declaration?.receiptLinkLabel ?? (f.act.app === "events" ? "View Event" : "Open")),
        };
        break;
      }
    }

    let receiptHeading = cardTitle;
    let targetSummary = "";
    if (cohesiveBundle) {
      const bundleHandle = extractBundleHandle(
        forms.flatMap((f) => {
          const vals = effectiveArgsFor(f.act);
          return (f.declaration?.bundle?.handleFields ?? []).map((k) => vals[k]);
        }),
        preview.title,
      );
      if (bundleHandle && !receiptHeading.includes(`@${bundleHandle}`)) {
        targetSummary = `@${bundleHandle}`;
      }
    } else if (single && forms[0]) {
      const f = forms[0];
      if (f.declaration?.previewKind === "editorial" && singleEditorialMeta) {
        receiptHeading = singleEditorialMeta.headline || cardTitle;
        targetSummary = [
          singleEditorialMeta.langLabel,
          pluginTitleOf(f.act.app, pluginMap.get(f.act.app)?.title, shellApps?.find((item) => item.name === f.act.app)?.title, t),
        ]
          .filter(Boolean)
          .join(" · ");
      } else if (f.current?.name) {
        if (f.created) receiptHeading = f.current.name;
        const schedulePart =
          f.current.start !== undefined ? scheduleText(f.current.start, f.current.end, f.current.tz, f.current.allDay, t) : "";
        targetSummary = [f.current.name !== receiptHeading ? f.current.name : "", f.current.detail, schedulePart]
          .filter(Boolean)
          .join(" · ");
      } else if (f.declaration?.action === "publish" || f.declaration?.action === "book") {
        const placeName =
          f.selections.get("place")?.selected?.name ??
          f.selections.get("space")?.selected?.name ??
          (typeof f.args.place === "string" ? f.args.place : typeof f.args.space === "string" ? f.args.space : "");
        const booked = bookingTargetText(
          placeName,
          typeof f.args.title === "string" ? f.args.title : "",
          f.args.start,
          f.args.end,
          f.args.tz,
          f.args.allDay,
          f.declaration.action === "publish",
          t,
        );
        if (booked) {
          targetSummary = booked;
        } else {
          const firstScalar = f.fields.find((field) => !field.complex && field.text.trim());
          const appLabel = pluginTitleOf(
            f.act.app,
            pluginMap.get(f.act.app)?.title,
            shellApps?.find((item) => item.name === f.act.app)?.title,
            t,
          );
          targetSummary = [appLabel, firstScalar?.text.trim() !== receiptHeading ? firstScalar?.text.trim() : ""]
            .filter(Boolean)
            .join(" · ");
        }
      } else {
        const firstScalar = f.fields.find((field) => !field.complex && field.text.trim());
        const appLabel = pluginTitleOf(
          f.act.app,
          pluginMap.get(f.act.app)?.title,
          shellApps?.find((item) => item.name === f.act.app)?.title,
          t,
        );
        targetSummary = [appLabel, firstScalar?.text.trim() !== receiptHeading ? firstScalar?.text.trim() : ""].filter(Boolean).join(" · ");
      }
    } else {
      const parts = forms
        .map((f) => {
          const label = f.act.label?.trim();
          if (label && label !== receiptHeading && label !== `${f.act.app}.${f.act.command}`) return label;
          return actionName(f.act.command, t);
        })
        .filter(Boolean);
      targetSummary = [...new Set(parts)].slice(0, 3).join(" · ");
    }

    const statusTone: "ok" | "warn" | undefined = warning ? "warn" : statuses.includes("waiting") ? undefined : "ok";
    const statusText = warning ?? (statuses.includes("waiting") ? t("Awaiting Approval") : receiptLabel);

    return (
      <CompactReceiptCard
        deliverableId={deliverable.id}
        heading={receiptHeading}
        targetSummary={targetSummary || undefined}
        statusLabel={statusText}
        statusTone={statusTone}
        pending={matchingReceipts.some((receipt) => receipt.pending)}
        openRoute={openAction?.route}
        openLabel={openAction?.label ?? t("Open")}
        go={go}
        promptHistory={promptHistory}
        t={t}
      />
    );
  }

  return (
    <GeneratedCard
      kind="approval"
      state={running ? "working" : failure ? "failed" : "pending"}
      className="dm-action-box"
      aria-busy={running}
      data-control="actions"
      data-committed="false"
      data-deliverable-id={deliverable.id}
      tabIndex={-1}
      aria-label={cardTitle}
    >
      {single && singleEditorial ? (
        <div className="dm-action-head dm-editorial-head">
          <div className="dm-editorial-head-left">
            <AppBadge app={single.app} plugins={plugins} shellApps={shellApps} size="xs" />
            <h3 className="dm-action-title" dir="auto">
              {cardTitle}
            </h3>
          </div>
          {singleEditorialMeta?.langLabel ? <span className="dm-lang-pill">{singleEditorialMeta.langLabel}</span> : null}
        </div>
      ) : cohesiveBundle || !draft ? (
        <div className="dm-action-head">{header}</div>
      ) : null}

      {cohesiveBundle ? (
        (() => {
          const fieldsForm = forms.find((f) => f.declaration?.bundle?.role === "fields");
          const artifactForm = forms.find((f) => f.declaration?.bundle?.role === "artifact");
          const previewSpec = (artifactForm ?? forms.find((f) => f.declaration?.bundle?.previewKind !== undefined))?.declaration?.bundle;
          const handle = extractBundleHandle(
            forms.flatMap((f) => {
              const vals = effectiveArgsFor(f.act);
              return (f.declaration?.bundle?.handleFields ?? []).map((k) => vals[k]);
            }),
            preview.title,
          );
          const fieldValues = fieldsForm ? effectiveArgsFor(fieldsForm.act) : undefined;
          const artifactValues = artifactForm ? effectiveArgsFor(artifactForm.act) : undefined;
          const primaryFields = fieldsForm?.fields.filter((f) => f.rule?.visibility === "primary") ?? [];
          const nameField = primaryFields.find((f) => f.key === "name") ?? primaryFields[0];
          const bioField = primaryFields.find((f) => f.key === "bio") ?? primaryFields[1];
          const linksField = fieldsForm?.fields.find((f) => f.rule?.control === "links");
          const nameValue = nameField && typeof fieldValues?.[nameField.key] === "string" ? String(fieldValues[nameField.key]).trim() : "";
          const bioValue = bioField && typeof fieldValues?.[bioField.key] === "string" ? String(fieldValues[bioField.key]).trim() : "";
          const rawTitle = previewSpec?.titleField ? artifactValues?.[previewSpec.titleField] : undefined;
          const cardName = nameValue || (typeof rawTitle === "string" ? rawTitle.trim() : "") || handle || "";
          const rawFmt = previewSpec?.formatField ? artifactValues?.[previewSpec.formatField] : undefined;
          const formatSubtitle =
            (typeof rawFmt === "string" && previewSpec?.formatLabels?.[rawFmt]) || previewSpec?.defaultFormatLabel || "Static page";
          const rawLinks = linksField ? fieldValues?.[linksField.key] : undefined;
          const parsedLinks = Array.isArray(rawLinks)
            ? rawLinks.flatMap((entry) => {
                if (!isPlainRecord(entry) || typeof entry.url !== "string" || !entry.url.trim()) return [];
                return [{ label: typeof entry.label === "string" ? entry.label.trim() : "", url: entry.url.trim() }];
              })
            : [];
          return (
            <GardenSiteResultPreview
              hasSiteRow={hasBundlePreview && previewSpec?.previewKind === "garden-site"}
              handle={handle}
              cardName={cardName}
              cardBio={bioValue}
              formatSubtitle={formatSubtitle}
              onOpenCanvas={onOpenCanvas}
              nameLabel={nameField?.rule?.label ? t(nameField.rule.label) : t("Name")}
              bioLabel={bioField?.rule?.label ? t(bioField.rule.label) : t("Bio")}
              linksLabel={linksField?.rule?.label ? t(linksField.rule.label) : t("Links")}
              nameValue={nameValue}
              bioValue={bioValue}
              links={parsedLinks}
              t={t}
            />
          );
        })()
      ) : single && singleEditorial && forms[0] ? (
        <EditorialResultPreview
          job={job}
          app={single.app}
          args={effectiveArgsFor(single)}
          editorial={singleDecl?.editorial}
          fallbackTitle={cardTitle}
          cards={cards}
          t={t}
        />
      ) : (
        forms.map((form) => {
          const { act, fields, hasTimestampPair, surface, invalidTime, schedule, args } = form;
          const { ref, current, def, declaration, selections } = form;
          const done = signed(act);
          const multi = forms.length > 1;
          const clash = [...selections.values()].find((v) => v.invalid && !v.props.loading && !v.props.failed && !v.props.suggest);
          const readOnlySummary = isPureReadOnlySummary(
            declaration,
            Boolean(act.choices?.length),
            Boolean(act.fields?.length),
            Boolean(declaration?.lookup?.form),
            form.valid,
          );
          const target = (
            <span className="dm-action-target">
              <AppBadge app={act.app} plugins={plugins} shellApps={shellApps} size="xs" />
              <span>
                {pluginTitleOf(act.app, pluginMap.get(act.app)?.title, shellApps?.find((item) => item.name === act.app)?.title, t)} ·{" "}
                {actionName(act.command, t)}
              </span>
            </span>
          );
          if (declaration?.previewKind === "editorial" && !done) {
            return (
              <fieldset
                key={act.id}
                data-action={declaration.action}
                disabled={locked}
                className="dm-action-item"
                data-action-id={act.id}
                aria-label={act.label}
              >
                {multi ? (
                  <div className="dm-row">
                    <label className="dm-check-label">
                      <input
                        type="checkbox"
                        disabled={done || locked}
                        checked={done || selected(act.id)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          feedback(act, checked ? "selected" : "cancelled", args);
                          setSelectedIds((prev) => ({ ...prev, [act.id]: checked }));
                        }}
                      />
                      <span dir="auto">{act.label}</span>
                    </label>
                    {target}
                  </div>
                ) : null}
                <EditorialResultPreview
                  job={job}
                  app={act.app}
                  args={effectiveArgsFor(act)}
                  editorial={declaration.editorial}
                  fallbackTitle={act.label || cardTitle}
                  cards={cards}
                  t={t}
                />
              </fieldset>
            );
          }
          return (
            <fieldset
              key={act.id}
              data-action={declaration?.action}
              disabled={locked}
              className="dm-action-item"
              data-action-id={act.id}
              aria-label={act.label}
            >
              {(multi || !declaration || readOnlySummary) && (
                <div className="dm-row">
                  {multi ? (
                    <label className="dm-check-label">
                      <input
                        type="checkbox"
                        disabled={done || locked}
                        checked={done || selected(act.id)}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          feedback(act, checked ? "selected" : "cancelled", args);
                          setSelectedIds((prev) => ({ ...prev, [act.id]: checked }));
                        }}
                      />
                      <span dir="auto">{act.label}</span>
                    </label>
                  ) : !act.choices?.length && act.label !== preview.title && act.label !== `${act.app}.${act.command}` ? (
                    <span dir="auto">{act.label}</span>
                  ) : null}
                  {done && !isSignedOff ? (
                    <span className="dm-badge" data-tone="ok">
                      {t("Signed Off")}
                    </span>
                  ) : null}
                  {target}
                </div>
              )}
              {!done && current?.name && !selections.has(declaration?.lookup?.field ?? "") && !own(editing, act.id) ? (
                <div className="dm-place-ref">
                  <div>
                    {current.name !== cardTitle && !cardTitle.endsWith(current.name) && <strong dir="auto">{current.name}</strong>}
                    {current.start !== undefined && <span>{scheduleText(current.start, current.end, current.tz, current.allDay, t)}</span>}
                    {current.detail && current.detail !== current.name ? <span dir="auto">{current.detail}</span> : null}
                    {current.signup && <span role="status">{current.denied ?? signupText(current.signup, t)}</span>}
                    {current.changed && <span role="alert">{t("Settings changed. Check them and try again.")}</span>}
                  </div>
                  {(current.signup?.state === "full" || current.signup?.state === "pending" || current.denied) && (
                    <button type="button" className="dm-mini-link" onClick={() => refresh(act.id)}>
                      {t("Refresh")}
                    </button>
                  )}
                  {declaration?.lookup?.editable ? (
                    <button type="button" className="dm-mini-link" onClick={() => setEditing((p) => ({ ...p, [act.id]: true }))}>
                      {t("Edit")}
                    </button>
                  ) : null}
                </div>
              ) : null}
              {!done && surface ? (
                <GeneratedSurface
                  surface={surface}
                  onSelect={({ action }) => {
                    const v = action.context.selection;
                    const choice = act.choices?.find((c) => c.id === v);
                    if (!choice) return;
                    feedback(act, "selected", { ...args, ...choice.args }, choice.id);
                    setChangedSpace(false);
                    setSelectedChoiceByAction((prev) => ({ ...prev, [act.id]: choice.id }));
                    setEditedArgsByAction((prev) => ({
                      ...prev,
                      [act.id]: Object.fromEntries(
                        Object.entries(own(prev, act.id) ?? {}).filter(([k]) => !Object.hasOwn(choice.args ?? {}, k)),
                      ),
                    }));
                    setFailure(undefined);
                  }}
                />
              ) : null}

              {fields.length > 0 && !done ? (
                readOnlySummary ? (
                  <SummaryResultPreview fields={fields} formatWhen={(ts) => when(ts, undefined)} t={t} />
                ) : (
                  <div className="dm-schema-fields">
                    <ActionSections
                      fields={fields}
                      sections={declaration?.sections}
                      values={args}
                      t={t}
                      publish={declaration?.action === "publish" && !declaration.bundle}
                      render={({ rule, key, label, required, choices, numeric, boolean, multiline, complex, text, valid, value }) => {
                        if (declaration?.waitForLookup && key !== declaration.lookup?.field && !current?.eventSettings) return null;
                        if (
                          rule?.control !== "place" &&
                          (key === declaration?.lookup?.field || (declaration?.lookup?.form && key === declaration.lookup.argument)) &&
                          ref &&
                          !own(editing, act.id) &&
                          !current?.failed &&
                          (current?.name || !current)
                        )
                          return null;
                        const caption = label ?? (rule?.label ? t(rule.label) : fieldNameOf(key, t));
                        const update = (next: unknown) => setField(act, key, next);
                        const props = { label: caption, required, t, className: "dm-schema-field" };
                        if (key === "title" && declaration?.action === "publish" && rule?.control === "text") {
                          return (
                            <GeneratedField
                              key={key}
                              className="dm-action-name"
                              field={{
                                type: "text",
                                label: caption,
                                required,
                                ...(rule.maxLength ? { maxLength: rule.maxLength } : {}),
                              }}
                              value={text}
                              invalid={!valid && text !== ""}
                              onChange={update}
                            />
                          );
                        }
                        if (rule?.control === "tags")
                          return (
                            <TagInput
                              key={key}
                              label={caption}
                              placeholder={t("Add tag")}
                              removeLabel={(tag) => t("Remove {tag}", { tag })}
                              max={rule.maxItems ?? 10}
                              maxLength={rule.maxLength ?? 40}
                              value={Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []}
                              onChange={update}
                            />
                          );
                        if (rule?.control === "agenda" && (value === undefined || validAgenda(value)))
                          return (
                            <GeneratedAgenda
                              key={key}
                              parts={value ?? []}
                              max={rule.maxItems ?? 50}
                              start={typeof args.start === "number" ? args.start : current?.start}
                              tz={scheduleZone(args.tz)}
                              t={t}
                              onChange={update}
                            />
                          );
                        if (rule?.purpose === "limit" && declaration?.action === "publish")
                          return (
                            <SignupLimit key={key} t={t} fieldLabel={caption} max={rule.max ?? 999999} value={value} update={update} />
                          );
                        if (rule?.control === "boolean" && rule.section) {
                          return (
                            <div className="dm-rule-toggle" key={key}>
                              {caption}
                              <Switch aria-label={caption} checked={value === true} onCheckedChange={update} />
                            </div>
                          );
                        }
                        if (rule?.control === "slots") {
                          const fallbackChoice = rule.defaultChoice ?? (!required ? (choices[0] ?? "") : "");
                          return (
                            <GeneratedField
                              key={key}
                              className="dm-schema-field dm-audience"
                              field={{
                                type: "slots",
                                label: caption,
                                ...(required || rule.defaultChoice !== undefined ? { required: true } : {}),
                                options: choices.map((opt) => ({
                                  value: opt,
                                  label: rule.choiceLabels?.[opt] ? t(rule.choiceLabels[opt]) : audienceLabel(opt, t) || opt,
                                })),
                              }}
                              value={text || fallbackChoice}
                              invalid={!valid}
                              onChange={update}
                            />
                          );
                        }
                        if (rule?.control === "links") {
                          const firstLink = Array.isArray(value) && isPlainRecord(value[0]) ? value[0] : undefined;
                          const linkUrl = typeof firstLink?.url === "string" ? firstLink.url : "";
                          return (
                            <GeneratedField
                              key={key}
                              className="dm-schema-field"
                              field={{ type: "text", label: caption, required }}
                              value={linkUrl}
                              invalid={!valid && linkUrl !== ""}
                              onChange={(v) => {
                                const nextUrl = String(v);
                                update(nextUrl.trim() ? [{ label: hostLabel(nextUrl), url: nextUrl.trim() }] : undefined);
                              }}
                            />
                          );
                        }
                        if (rule?.control === "file")
                          return (
                            <GeneratedFilePicker
                              key={key}
                              {...props}
                              label={label ?? (rule.label ? t(rule.label) : t("Image"))}
                              value={own(files, act.id)}
                              maxBytes={rule.maxBytes ?? 0}
                              onBusyChange={(v) => setReading((p) => ({ ...p, [act.id]: v }))}
                              onChange={(v) => {
                                setFiles((p) => ({ ...p, [act.id]: v }));
                                setFailure(undefined);
                                feedback(act, "edited", args);
                              }}
                            />
                          );
                        if (rule?.control === "form" && def)
                          return (
                            <GeneratedQuestionnaire
                              key={key + def.id}
                              {...props}
                              label={label ?? (rule.label ? t(rule.label) : t("Questions"))}
                              fields={def.fields}
                              value={isPlainRecord(value) ? value : {}}
                              onChange={update}
                            />
                          );
                        if (rule?.control === "place") {
                          const selection = selections.get(key);
                          const read = cards?.addresses;
                          const source = { job, app: act.app, command: act.command, field: key };
                          return (
                            <GeneratedPlacePicker
                              key={key}
                              {...props}
                              {...selection?.props}
                              localOnly={rule.localOnly}
                              maxLength={rule.maxLength ?? 120}
                              value={
                                rule.localOnly
                                  ? (current?.name ?? "")
                                  : (selection?.selected?.name ?? (selection?.props.selectedId ? "" : text))
                              }
                              search={rule.search && read ? (query) => read(source, query, lang()) : undefined}
                              onChange={(name, id) =>
                                setField(act, key, rule.localOnly ? id : name, rule.binding ? { [rule.binding]: id } : {})
                              }
                            />
                          );
                        }
                        if (rule?.control === "people")
                          return (
                            <GeneratedPeoplePicker
                              key={key}
                              {...props}
                              max={rule.maxItems}
                              options={people}
                              value={Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : []}
                              onChange={update}
                            />
                          );
                        if (rule?.control === "datetime" && declaration?.fields.end?.after === "start") {
                          if (key === "end" && fields.some((f) => f.key === "start")) return null;
                          if (key === "start") {
                            const rangeControl = schedule ? (
                              <GeneratedSchedule
                                t={t}
                                lang={lang()}
                                value={schedule}
                                past={schedule.past}
                                onChange={(range) => {
                                  const shift =
                                    schedule.start !== undefined && range.start !== undefined ? range.start - schedule.start : 0;
                                  const agenda =
                                    shift && validAgenda(args.agenda)
                                      ? { agenda: args.agenda.map((row) => ({ ...row, at: row.at + shift })) }
                                      : {};
                                  setField(act, "start", range.start, {
                                    tz: range.tz,
                                    end: range.end,
                                    allDay: range.allDay,
                                    ...agenda,
                                  });
                                }}
                              />
                            ) : (
                              <GeneratedDateRange
                                key={key}
                                {...props}
                                label={t("Date & Time")}
                                endRequired={fields.some((f) => f.key === "end" && f.required)}
                                value={{
                                  start: typeof args.start === "number" ? args.start : undefined,
                                  end: typeof args.end === "number" ? args.end : undefined,
                                }}
                                onChange={(range) => {
                                  setFailure(undefined);
                                  setChangedSpace(false);
                                  feedback(act, "edited", { ...args, start: range.start, end: range.end });
                                  setEditedArgsByAction((prev) => ({
                                    ...prev,
                                    [act.id]: { ...own(prev, act.id), start: range.start, end: range.end },
                                  }));
                                }}
                              />
                            );
                            const { start, end, tz, allDay } = schedule ?? args;
                            if (typeof start !== "number" || !Number.isFinite(new Date(start).getTime())) return rangeControl;
                            const date = scheduleText(start, end, tz, allDay, t);
                            return (
                              <details
                                className="dm-edit-time"
                                key={key}
                                ref={(node) => {
                                  if (node && (invalidTime || schedule?.past)) node.open = true;
                                }}
                              >
                                <summary className="ui-gen-input">
                                  <Icon name="a-cal" />
                                  <span>{date}</span>
                                </summary>
                                {rangeControl}
                              </details>
                            );
                          }
                        }
                        if (complex)
                          return (
                            <div key={key} className="dm-schema-field" data-wide="true">
                              <span>{caption}</span>
                              <ReviewValue value={value} fieldKey={key} t={t} />
                            </div>
                          );
                        const timeField = !declaration && hasTimestampPair && numeric && (key === "start" || key === "end");
                        const timestamp = timeField && text ? new Date(Number(text)) : undefined;
                        const local =
                          timestamp && Number.isFinite(timestamp.getTime())
                            ? new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
                            : "";
                        const control: GeneratedFieldSpec = boolean
                          ? { type: "boolean", label: caption }
                          : choices.length
                            ? { type: "select", label: caption, required, options: choices.map((opt) => ({ value: opt, label: opt })) }
                            : timeField
                              ? { type: "datetime-local", label: t("{field} (your time)", { field: caption }), required }
                              : numeric && rule?.control === "stepper"
                                ? {
                                    type: "stepper",
                                    label: caption,
                                    required,
                                    min: rule.min ?? 1,
                                    max: rule.max ?? 999999,
                                    ...(rule.purpose === "estimate" ? { placeholder: t("Optional") } : {}),
                                  }
                                : {
                                    type: numeric ? "number" : multiline || rule?.control === "textarea" ? "textarea" : "text",
                                    label: caption,
                                    required,
                                    ...(rule?.maxLength ? { maxLength: rule.maxLength } : {}),
                                  };
                        return (
                          <GeneratedField
                            key={key}
                            className="dm-schema-field"
                            field={control}
                            value={boolean ? value === true : timeField ? local : text}
                            invalid={!valid && text !== ""}
                            onChange={(v) =>
                              update(timeField ? (v ? new Date(String(v)).getTime() : undefined) : choices.length && !v ? undefined : v)
                            }
                          />
                        );
                      }}
                    />
                  </div>
                )
              ) : null}
              {!done && !slotTaken && !failure && !venues.open && changedSpace && !clash && (
                <small className="dm-time-conflict" role="alert">
                  {t("Check the updated space before confirming.")}
                </small>
              )}
              {!done && !slotTaken && !failure && !venues.open && clash && (
                <small role="status" className="dm-time-conflict">
                  {clash.missing
                    ? t("Choose Space")
                    : clash.selected?.state === "small" && clash.selected.capacity
                      ? t("This space holds {n}. Reduce the group size or choose a larger space.", { n: clash.selected.capacity })
                      : t("Choose a different time or space.")}
                </small>
              )}
              {def && !def.open && !done ? <div role="alert">{t("Form unavailable.")}</div> : null}
              {ref && !done && !selections.has(declaration?.lookup?.field ?? "") && own(lookups, act.id)?.key !== ref ? (
                <small role="status">{t("Checking…")}</small>
              ) : null}
              {ref && !done && own(lookups, act.id)?.key === ref && own(lookups, act.id)?.failed ? (
                <div role="alert">
                  {declaration?.lookup?.form ? t("Couldn’t load questions.") : t("Check the selection.")}{" "}
                  <Button onClick={() => refresh(act.id)}>{t("Retry")}</Button>
                </div>
              ) : null}
              {invalidTime && declaration?.fields.end?.after !== "start" && !done ? (
                <div role="alert">{t("Choose an end time after the start time.")}</div>
              ) : null}
            </fieldset>
          );
        })
      )}

      {(slotTaken || failure || uncertain) && !isSignedOff ? (
        <div role="alert">
          {slotTaken ? t("This time slot is already booked.") : (failure ?? t("Check the destination before trying again."))}
        </div>
      ) : null}
      {!cityClosed && !isSignedOff && !uncertain ? (
        <div className="dm-acts dm-action-submit">
          {!signupClosed && (
            <Button type="button" variant="primary" data-generated-primary="" disabled={!canRun} onClick={() => void handleSignAndRun()}>
              {running ? t("Signing…") : failure ? t("Try Again") : actionLabel}
            </Button>
          )}
          <Button
            type="button"
            disabled={locked}
            onClick={() => {
              if (!session.read().running) {
                for (const f of checkedActions) feedback(f.act, "cancelled", f.args);
                venues.close();
                setDismissed(true);
              }
            }}
          >
            {t("Cancel")}
          </Button>
          {activeActions.length > 1 && !cohesiveBundle ? (
            <span className="dm-badge" role="status">
              {t("{count} selected", { count: checkedActions.length })}
            </span>
          ) : null}
        </div>
      ) : null}
    </GeneratedCard>
  );
}
