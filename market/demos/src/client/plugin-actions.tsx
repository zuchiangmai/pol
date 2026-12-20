import type { AppCommandSummary } from "@pol/app-kit";
import { interactionFormSchema, normalizeFormAnswers, readInteraction, requiresSecretInput, validateFormAnswers } from "@pol/app-kit";
import { lang } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Icon } from "@pol/ui-kit/figures";
import {
  applySurface,
  GeneratedCard,
  GeneratedDateRange,
  GeneratedField,
  type GeneratedFieldSpec,
  type GeneratedFile,
  GeneratedFilePicker,
  GeneratedPeoplePicker,
  GeneratedPlacePicker,
  GeneratedQuestionnaire,
  GeneratedSurface,
  POL_CATALOG,
} from "@pol/ui-kit/generative";
import { Unsent } from "@pol/ui-kit/unsent";
import type { FieldDescription } from "@pol/zu";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  type DemosDeliverable,
  type DemosPluginActionItem,
  type DemosPluginActionsPreview,
  type DemosReceipt,
  hasPrivateValue,
  isActionField,
  isPlainRecord,
  pluginOutcome,
} from "../model.ts";
import { actionName, fieldNameOf, ReviewValue } from "./action-review.tsx";
import { type DemosFace, type DemosTranslator, outcomeErrorMessage, pluginTitleOf } from "./shared.ts";
import { useVenueOptions, venueRequest } from "./use-venue-options.ts";
import "./plugin-actions.css";

function own<T>(values: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(values, key) ? values[key] : undefined;
}

function extractEnumChoices(fieldDesc: FieldDescription | undefined): readonly string[] {
  if (!fieldDesc || !("enum" in fieldDesc)) return [];
  const rawEnum: unknown = Reflect.get(fieldDesc, "enum");
  if (Array.isArray(rawEnum) && rawEnum.every((v): v is string => typeof v === "string")) {
    return rawEnum;
  }
  return [];
}

function validField(type: string, value: unknown, choices: readonly string[]): boolean {
  if (choices.length) return typeof value === "string" && choices.includes(value);
  if (type === "integer" || type === "number") {
    if (typeof value !== "number" && typeof value !== "string") return false;
    return type === "integer" ? Number.isSafeInteger(Number(value)) : Number.isFinite(Number(value));
  }
  if (type === "boolean") return typeof value === "boolean";
  if (type === "list") return Array.isArray(value);
  if (type === "map") return typeof value === "object" && value !== null && !Array.isArray(value);
  return type !== "string" || typeof value === "string";
}

function choiceSurface(act: DemosPluginActionItem, selected: string | undefined, id: string, args: Record<string, unknown>) {
  if (!act.choices?.length) return;
  const slot = act.app === "spaces" && act.command === "book";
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
            style: slot ? "slots" : "cards",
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

type Lookup = {
  key: string;
  id?: string;
  start?: number;
  end?: number;
  name?: string;
  detail?: string;
  definition?: unknown;
  failed?: boolean;
};
function actionForm(
  act: DemosPluginActionItem,
  plugin: AppCommandSummary | undefined,
  values: Record<string, unknown>,
  file: GeneratedFile | undefined,
  lookup: Lookup | undefined,
) {
  const schema = plugin?.commands[act.command]?.args;
  const properties = schema?.fields ?? {};
  const declaration = readInteraction(schema);
  const hintsByKey = declaration?.fields;
  const attachment = Object.entries(hintsByKey ?? {}).find(([, v]) => v.control === "file");
  const formHint = Object.entries(hintsByKey ?? {}).find(([, v]) => v.control === "form");
  const hidden = new Set<string>();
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
  const defaults = declaration
    ? Object.keys(declaration.fields).filter((key) => required.has(key) || ["end", "place", "answers"].includes(key))
    : Object.keys(properties);
  const order = new Set([...(hints.size ? hints.keys() : defaults), ...Object.keys(values), ...required]);
  if (declaration?.action === "publish" && hintsByKey?.scope?.control === "slots") order.add("scope");
  if (formHint && def) order.add(formHint[0]);
  if (order.has("start") && hintsByKey?.end?.after === "start") order.add("end");
  if (attachment) order.add(attachment[0]);
  const args = new Map<string, unknown>();
  for (const [key, hint] of Object.entries(hintsByKey ?? {})) {
    if (hint.control !== "place") continue;
    order.add(key);
    if (!hint.binding) continue;
    hidden.add(hint.binding);
    if (typeof values[hint.binding] === "string" && values[hint.binding]) args.set(hint.binding, values[hint.binding]);
  }
  const fields = [...order]
    .filter((key) => isActionField(key) && !hidden.has(key))
    .map((key) => {
      const rule = hintsByKey?.[key];
      const value = Object.hasOwn(values, key) ? values[key] : undefined;
      const desc = properties[key];
      const hint = hints.get(key);
      const initial = act.args[key] ?? value;
      const type = desc && desc.type !== "any" ? desc.type : typeof initial;
      const choices = extractEnumChoices(desc);
      const boolean = type === "boolean";
      const numeric = type === "integer" || type === "number";
      const complex = value !== null && typeof value === "object";
      const text = value == null || complex ? "" : String(value);
      const missing = !complex && !text.trim();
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
            : rule?.control === "people" && Array.isArray(value)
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
      return {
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
      };
    });
  const blocked =
    requiresSecretInput(act.app, act.command) ||
    hasPrivateValue(act.choices) ||
    [...Object.keys(values), ...required].some((key) => !isActionField(key)) ||
    hasPrivateValue(values);
  if (defKey && def) args.set(defKey, def);
  if (defKey && lookupSpec && !properties[lookupSpec.argument]) args.delete(lookupSpec.argument);
  const invalidTime =
    (act.app === "events" || act.app === "spaces") &&
    args.has("start") &&
    args.has("end") &&
    Number(args.get("end")) <= Number(args.get("start"));
  return {
    act,
    fields,
    blocked,
    invalidTime,
    ref,
    current,
    def,
    attachment,
    declaration,
    valid:
      (!ref || (!!current && !current.failed)) &&
      (!defKey || !!def) &&
      (!def || def.open) &&
      !invalidTime &&
      fields.every((field) => field.valid),
    args: Object.fromEntries(args),
  };
}

function when(start: unknown, end: unknown) {
  if (typeof start !== "number" || !Number.isFinite(new Date(start).getTime())) return "";
  const date = new Intl.DateTimeFormat(lang(), {
    month: "long",
    day: "numeric",
    weekday: "short",
    ...(new Date().getFullYear() === new Date(start).getFullYear() ? {} : { year: "numeric" }),
  });
  const time = new Intl.DateTimeFormat(lang(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const from = [date.format(start), time.format(start)].join(" · ");
  if (typeof end !== "number" || end <= start || !Number.isFinite(new Date(end).getTime())) return from;
  if (new Date(start).toDateString() === new Date(end).toDateString()) return `${from}–${time.format(end)}`;
  return `${from} – ${date.format(end)} · ${time.format(end)}`;
}
function bookingSummary(args: Record<string, unknown>) {
  const { space, title, start, end } = args;
  if (typeof space !== "string" || typeof title !== "string" || typeof start !== "number") return;
  if (!when(start, end)) return;

  return (
    <div className="dm-booked">
      <span dir="auto">
        {space} · {title}
      </span>
      <span>{when(start, end)}</span>
    </div>
  );
}

interface PluginActionsProps {
  readonly job: string;
  readonly people?: readonly import("@pol/ui-kit/generative").GeneratedOption[];
  readonly cards?: DemosFace["cards"];
  readonly deliverable: DemosDeliverable;
  readonly preview: DemosPluginActionsPreview;
  readonly plugins: readonly AppCommandSummary[];
  readonly receipts: readonly DemosReceipt[];
  readonly cityClosed: boolean;
  readonly busy: boolean;
  readonly runAction: DemosFace["runAction"];
  readonly t: DemosTranslator;
}

export function InlinePluginActionsCard(props: PluginActionsProps): ReactNode {
  const { job, deliverable } = props;
  return (
    <ActionProposal
      key={JSON.stringify([
        job,
        deliverable.id,
        props.preview.actions.map((a) => [a.id, a.app, a.command, Object.keys(a.args).sort(), a.choices?.map((c) => c.id)]),
      ])}
      {...props}
    />
  );
}

function ActionProposal({
  people = [],
  cards,
  job,
  deliverable,
  preview,
  plugins,
  receipts,
  cityClosed,
  busy,
  runAction,
  t,
}: PluginActionsProps): ReactNode {
  const pluginMap = new Map(plugins.map((p) => [p.app, p]));
  const matchingReceipts = receipts.filter((r) => r.target === "plugin_command" && r.job === job && r.deliverableId === deliverable.id);
  const [signedHere, setSignedHere] = useState<ReadonlySet<string>>(() => new Set());
  const signed = (act: DemosPluginActionItem) =>
    signedHere.has(act.id) ||
    matchingReceipts.some(
      (receipt) =>
        receipt.targetKeys[0] === `${act.app}.${act.command}` &&
        (receipt.targetKeys[1] === act.id || (receipt.targetKeys.length === 1 && preview.actions.length === 1)),
    );

  const [selectedIds, setSelectedIds] = useState<Readonly<Record<string, boolean>>>({});
  const selected = (id: string) => (Object.hasOwn(selectedIds, id) ? selectedIds[id] === true : preview.actions.length === 1);
  const inFlight = useRef(false);
  const [running, setRunning] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [changedSpace, setChangedSpace] = useState(false);
  const [files, setFiles] = useState<Record<string, GeneratedFile | undefined>>({});
  const [reading, setReading] = useState<Record<string, boolean>>({});
  const [lookups, setLookups] = useState<Record<string, Lookup>>({});
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, DemosReceipt["outcome"]>>>({});
  const statuses = [...matchingReceipts.map((r) => r.outcome), ...Object.values(outcomes)];
  const warning = statuses.includes("declined")
    ? t("Booking Declined")
    : statuses.includes("partial")
      ? t("Event created. Some settings still need attention.")
      : undefined;
  const [editing, setEditing] = useState<Record<string, boolean>>({});
  const [blockedSlot, setBlockedSlot] = useState<string>();
  const [uncertain, setUncertain] = useState(false);
  const locked = busy || running || cityClosed || uncertain;
  const feedback = (
    act: DemosPluginActionItem,
    phase: "edited" | "selected" | "cancelled" | "resumed" | "confirmed",
    args: Record<string, unknown>,
    choice?: string,
  ) => {
    cards?.change({ job, surface: deliverable.id, action: act.id, phase, args, ...(choice ? { choice } : {}) });
  };
  const [selectedChoiceByAction, setSelectedChoiceByAction] = useState<Readonly<Record<string, string>>>(() =>
    Object.fromEntries(
      preview.actions.filter((act) => act.choices && act.choices.length > 0).map((act) => [act.id, act.choices?.[0]?.id ?? ""]),
    ),
  );
  const [editedArgsByAction, setEditedArgsByAction] = useState<Readonly<Record<string, Readonly<Record<string, unknown>>>>>({});

  const effectiveArgsFor = (act: DemosPluginActionItem): Record<string, unknown> => {
    const chosenId = own(selectedChoiceByAction, act.id);
    const chosen = act.choices?.find((c) => c.id === chosenId);
    const edits = own(editedArgsByAction, act.id) ?? {};
    return {
      ...act.args,
      ...(chosen?.args ?? {}),
      ...edits,
    };
  };

  const setField = (act: DemosPluginActionItem, field: string, value: unknown, related: Record<string, unknown> = {}): void => {
    setFailure(undefined);
    setChangedSpace(false);
    const declaration = readInteraction(pluginMap.get(act.app)?.commands[act.command]?.args);
    const clear =
      declaration?.lookup?.field === field
        ? Object.fromEntries(
            Object.entries(declaration.fields)
              .filter(([, hint]) => hint.control === "form")
              .map(([k]) => [k, undefined]),
          )
        : {};
    feedback(act, "edited", { ...effectiveArgsFor(act), [field]: value, ...related, ...clear });
    setEditedArgsByAction((prev) => ({
      ...prev,
      [act.id]: { ...own(prev, act.id), [field]: value, ...related, ...clear },
    }));
  };
  const proposals = preview.actions.map((act) => {
    const form = actionForm(act, pluginMap.get(act.app), effectiveArgsFor(act), own(files, act.id), own(lookups, act.id));
    const places = form.fields.flatMap(({ key, rule }) =>
      rule?.control === "place" && rule.source ? [venueRequest(job, act, key, rule, form.args, form.current?.name, form.current?.id)] : [],
    );
    return {
      ...form,
      places,
      surface: choiceSurface(act, own(selectedChoiceByAction, act.id), `${deliverable.id}-${act.id}`, form.args),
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
  const queries = JSON.stringify(
    forms
      .filter((f) => !signed(f.act) && f.ref && own(lookups, f.act.id)?.key !== f.ref)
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
          (details) => finish({ key, ...details }),
          () => finish({ key, failed: true }),
        );
      }
    }, 200);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cards, job, queries, dismissed]);
  const ids = new Set(preview.actions.map((act) => act.id));
  if (
    forms.some((form) => !signed(form.act) && (form.blocked || (!!form.act.choices?.length && !form.surface))) ||
    !ids.size ||
    ids.size !== preview.actions.length ||
    preview.actions.some((act) => act.choices && new Set(act.choices.map((c) => c.id)).size !== act.choices.length)
  ) {
    return (
      <section className="dm-action-box" role="alert" data-deliverable-id={deliverable.id}>
        {t("This action couldn’t be displayed. Ask the Bot to prepare it again.")}
      </section>
    );
  }

  const checkedActions = forms.filter(({ act }) => !signed(act) && selected(act.id));
  const single = preview.actions.length === 1 ? preview.actions[0] : undefined;
  const verb = single ? forms[0]?.declaration?.action : undefined;
  const actionLabel =
    verb === "upload"
      ? t("Upload Image")
      : verb === "save"
        ? t("Submit")
        : verb === "cancel"
          ? t("Confirm")
          : verb === "book" || (single?.app === "spaces" && single.command === "book")
            ? t("Confirm Booking")
            : verb === "signup" || (single?.app === "events" && single.command === "join")
              ? t("Confirm Signup")
              : verb === "publish" || (single?.app === "events" && single.command === "create")
                ? t("Publish Event")
                : t("Sign & Run");
  const slotKey = (id: string, args: Record<string, unknown>) => JSON.stringify([id, args.space, args.place, args.start, args.end]);
  const slotTaken = !!blockedSlot && checkedActions.some(({ act, args }) => slotKey(act.id, args) === blockedSlot);
  const receiptLabel =
    verb === "book"
      ? t("Booked")
      : verb === "signup"
        ? t("Registered")
        : verb === "publish"
          ? t("Created")
          : verb === "upload"
            ? t("Uploaded")
            : verb === "cancel"
              ? t("Cancelled")
              : t("Signed Off");
  const canRun =
    !slotTaken &&
    !venues.open &&
    !uncertain &&
    !dismissed &&
    !locked &&
    checkedActions.length > 0 &&
    checkedActions.every((form) => form.valid && !own(reading, form.act.id));

  const handleSignAndRun = async (): Promise<void> => {
    if (!canRun || inFlight.current) return;
    inFlight.current = true;
    setRunning(true);
    setChangedSpace(false);
    setFailure(undefined);
    try {
      for (const { act, args, places, selections } of checkedActions) {
        const file = own(files, act.id);
        feedback(act, "confirmed", args);
        for (const place of places) {
          const selected = selections.get(place.source.field)?.selected;
          if (!selected || !cards?.venues) continue;
          const fresh = await cards.venues(place.source, { ...place.filter, id: selected.id }).catch(() => []);
          const latest = fresh.find((v) => v.id === selected.id);
          if (!latest || latest.state !== selected.state || latest.name !== selected.name || latest.capacity !== selected.capacity) {
            venues.retry();
            cards.change({ job, surface: deliverable.id, action: act.id, phase: "failed", args });
            setChangedSpace(true);
            return;
          }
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
          if (
            res.error.code === "conflict" &&
            (res.error.field === "start" ||
              ("conflict" in res.error && isPlainRecord(res.error.conflict) && res.error.conflict.space === args.space)) &&
            (act.command === "book" || act.command === "create") &&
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
        try {
          const result: unknown = JSON.parse(res.data.resultJson);
          const status = pluginOutcome(act.app, act.command, result);
          if (status) setOutcomes((prev) => ({ ...prev, [act.id]: status }));
        } catch {}
        setSignedHere((previous) => new Set([...previous, act.id]));
      }
    } catch {
      setFailure(t("Couldn’t sign off deliverable. Try again."));
    } finally {
      inFlight.current = false;
      setRunning(false);
    }
  };

  const isSignedOff = preview.actions.length > 0 && preview.actions.every(signed);
  if (dismissed && !isSignedOff)
    return (
      <GeneratedCard kind="receipt" state="cancelled" className="dm-paused" data-deliverable-id={deliverable.id}>
        <span dir="auto">{preview.title}</span>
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
  return (
    <GeneratedCard
      kind="approval"
      state={isSignedOff ? "ready" : running ? "working" : failure ? "failed" : "pending"}
      className="dm-action-box"
      aria-busy={running}
      data-control="actions"
      data-committed={isSignedOff ? "true" : "false"}
      data-deliverable-id={deliverable.id}
      tabIndex={-1}
      aria-label={preview.title}
    >
      <div className="dm-action-head">
        <h3 className="dm-action-title" dir="auto">
          {preview.title}
        </h3>
        {isSignedOff ? (
          <span className="dm-acts">
            <span className="dm-badge" data-tone={warning ? "warn" : statuses.includes("waiting") ? undefined : "ok"}>
              {warning ?? (statuses.includes("waiting") ? t("Awaiting Approval") : receiptLabel)}
            </span>
            <Unsent pending={matchingReceipts.some((receipt) => receipt.pending)} />
          </span>
        ) : null}
      </div>

      {!isSignedOff && preview.summary && preview.summary !== preview.title ? (
        <p className="dm-page-excerpt" dir="auto">
          {preview.summary}
        </p>
      ) : null}

      {forms.map(({ act, fields, surface, invalidTime, args, ref, current, def, declaration, selections }) => {
        const done = signed(act);
        const multi = forms.length > 1;
        const clash = [...selections.values()].find((v) => v.invalid && !v.props.loading && !v.props.failed);
        const target = (
          <span className="dm-action-target">
            {pluginTitleOf(act.app, pluginMap.get(act.app)?.title, undefined, t)} · {actionName(act.command, t)}
          </span>
        );
        if (done && !multi) {
          if (signedHere.has(act.id) && (declaration?.action === "publish" || (act.app === "spaces" && act.command === "book"))) {
            const summary = bookingSummary({ ...args, space: current?.name ?? args.place });
            if (summary) return <div key={act.id}>{summary}</div>;
          }
          if (current?.name)
            return (
              <div className="dm-booked" key={act.id}>
                <span dir="auto">{[current.name, current.detail].filter(Boolean).join(" · ")}</span>
                {current.start !== undefined && <span>{when(current.start, current.end)}</span>}
              </div>
            );
          const first = signedHere.has(act.id) && fields.find((field) => !field.complex && field.text.trim());
          return (
            <div className="dm-row" key={act.id}>
              {target}
              {first && (
                <span className="dm-committed-v" dir="auto">
                  {first.text}
                </span>
              )}
            </div>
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
            {(multi || !declaration) && (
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
                  {current.name !== preview.title && !preview.title.endsWith(current.name) && <strong dir="auto">{current.name}</strong>}
                  {current.start !== undefined && <span>{when(current.start, current.end)}</span>}
                  {current.detail && current.detail !== current.name ? <span dir="auto">{current.detail}</span> : null}
                </div>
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
              <div className="dm-schema-fields">
                {fields.map(({ rule, key, label, required, choices, numeric, boolean, multiline, complex, text, valid, value }) => {
                  if (
                    rule?.control !== "place" &&
                    (key === declaration?.lookup?.field || (declaration?.lookup?.form && key === declaration.lookup.argument)) &&
                    ref &&
                    !own(editing, act.id) &&
                    !current?.failed &&
                    (current?.name || !current)
                  )
                    return null;
                  const caption =
                    label ??
                    (key === "attendees"
                      ? t("People")
                      : key === "cap"
                        ? t("Capacity")
                        : act.app === "events" && key === "plan"
                          ? t("Expected Attendance")
                          : act.app === "events" && key === "approve"
                            ? t("Review Signups")
                            : fieldNameOf(key, t));
                  const update = (next: unknown) => setField(act, key, next);
                  const props = { label: caption, required, t, className: "dm-schema-field" };
                  if (key === "title" && declaration?.action === "publish" && rule?.control === "text") {
                    return (
                      <div className="dm-action-name" key={key} data-field="text">
                        <input
                          type="text"
                          dir="auto"
                          value={text}
                          required={required}
                          aria-label={caption}
                          placeholder={caption}
                          maxLength={rule.maxLength}
                          onChange={(e) => update(e.target.value)}
                        />
                      </div>
                    );
                  }
                  if (key === "scope" && declaration?.action === "publish" && rule?.control === "slots") {
                    const labels = new Map([
                      ["public", t("Public")],
                      ["polis", t("Residents only")],
                      ["link", t("Anyone with the link")],
                    ]);
                    return (
                      <GeneratedField
                        key={key}
                        className="dm-schema-field dm-audience"
                        field={{
                          type: "slots",
                          label: t("Visibility"),
                          required: true,
                          options: choices.map((value) => ({ value, label: labels.get(value) ?? value })),
                        }}
                        value={value === undefined ? "public" : text}
                        invalid={!valid}
                        onChange={update}
                      />
                    );
                  }
                  if (rule?.control === "file")
                    return (
                      <GeneratedFilePicker
                        key={key}
                        {...props}
                        label={label ?? t("Image")}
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
                        label={label ?? t("Questions")}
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
                        value={rule.localOnly ? (current?.name ?? "") : text}
                        search={rule.search && read ? (query) => read(source, query, lang()) : undefined}
                        onChange={(name, id) => setField(act, key, rule.localOnly ? id : name, rule.binding ? { [rule.binding]: id } : {})}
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
                    if (key === "end") return null;
                    if (key === "start") {
                      const rangeControl = (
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
                      if (typeof args.start !== "number" || !Number.isFinite(new Date(args.start).getTime())) return rangeControl;
                      const date = when(args.start, args.end);
                      return (
                        <details className="dm-edit-time" key={key} open={invalidTime || undefined}>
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
                        <ReviewValue value={value} label={caption} t={t} change={update} />
                      </div>
                    );
                  const schedule = (act.app === "events" || act.app === "spaces") && numeric && (key === "start" || key === "end");
                  const timestamp = schedule && text ? new Date(Number(text)) : undefined;
                  const local =
                    timestamp && Number.isFinite(timestamp.getTime())
                      ? new Date(timestamp.getTime() - timestamp.getTimezoneOffset() * 60000).toISOString().slice(0, 16)
                      : "";
                  const control: GeneratedFieldSpec = boolean
                    ? { type: "boolean", label: caption }
                    : choices.length
                      ? { type: "select", label: caption, required, options: choices.map((opt) => ({ value: opt, label: opt })) }
                      : schedule
                        ? { type: "datetime-local", label: t("{field} (your time)", { field: caption }), required }
                        : numeric && rule?.control === "stepper"
                          ? { type: "stepper", label: caption, required, min: rule.min ?? 1, max: rule.max ?? 999999 }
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
                      value={boolean ? value === true : schedule ? local : text}
                      invalid={!valid && text !== ""}
                      onChange={(v) =>
                        update(schedule ? (v ? new Date(String(v)).getTime() : undefined) : choices.length && !v ? undefined : v)
                      }
                    />
                  );
                })}
              </div>
            ) : null}
            {!done && !slotTaken && !failure && !venues.open && changedSpace && !clash && (
              <small className="dm-time-conflict" role="alert">
                {t("Check the updated space before confirming.")}
              </small>
            )}
            {!done && !slotTaken && !failure && !venues.open && clash && (
              <small role="status" className="dm-time-conflict">
                {clash.missing ? t("Choose Space") : t("Choose a different time or space.")}
              </small>
            )}
            {def && !def.open && !done ? <div role="alert">{t("Form unavailable.")}</div> : null}
            {ref && !done && !selections.has(declaration?.lookup?.field ?? "") && own(lookups, act.id)?.key !== ref ? (
              <small role="status">{t("Checking…")}</small>
            ) : null}
            {ref && !done && own(lookups, act.id)?.key === ref && own(lookups, act.id)?.failed ? (
              <div role="alert">
                {t("Couldn’t load questions.")}{" "}
                <Button onClick={() => setLookups((p) => Object.fromEntries(Object.entries(p).filter(([id]) => id !== act.id)))}>
                  {t("Retry")}
                </Button>
              </div>
            ) : null}
            {invalidTime && declaration?.fields.end?.after !== "start" && !done ? (
              <div role="alert">{t("Choose an end time after the start time.")}</div>
            ) : null}
          </fieldset>
        );
      })}

      {(slotTaken || failure) && !isSignedOff ? (
        <div role="alert">{slotTaken ? t("This time slot is already booked.") : failure}</div>
      ) : null}
      {!cityClosed && !isSignedOff && !uncertain ? (
        <div className="dm-acts dm-action-submit">
          <Button type="button" variant="primary" data-generated-primary="" disabled={!canRun} onClick={() => void handleSignAndRun()}>
            {running ? t("Signing…") : failure ? t("Try Again") : actionLabel}
          </Button>
          <Button
            type="button"
            disabled={locked}
            onClick={() => {
              if (!inFlight.current) {
                for (const f of checkedActions) feedback(f.act, "cancelled", f.args);
                venues.close();
                setDismissed(true);
              }
            }}
          >
            {t("Cancel")}
          </Button>
          {preview.actions.length > 1 ? (
            <span className="dm-badge" role="status">
              {t("{count} selected", { count: checkedActions.length })}
            </span>
          ) : null}
        </div>
      ) : null}
    </GeneratedCard>
  );
}
