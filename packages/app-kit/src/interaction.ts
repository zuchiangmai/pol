import type { MapFieldDescription } from "@pol/contract/outcome";
import type { Value } from "@pol/zu";
import { FORM_FIELD_KINDS, FORM_SCOPES, type ResolvedFormDef } from "./kinds/forms.ts";
import { type Infer, type ObjectSchema, s } from "./schema.ts";

const safeLabel = (max: number) => {
  const base = s.text(max);
  return {
    is: (value: unknown): value is string => base.is(value) && !/[\p{Cc}\p{Cf}<>]/u.test(value),
    ...(base.field ? { field: base.field } : {}),
  };
};

const interactionField = s.object({
  control: s.oneOf(
    "text",
    "textarea",
    "datetime",
    "people",
    "place",
    "stepper",
    "file",
    "form",
    "boolean",
    "slots",
    "tags",
    "agenda",
    "timezone",
    "links",
    "hidden",
  ),
  label: s.optional(safeLabel(80)),
  addLabel: s.optional(safeLabel(80)),
  hidden: s.optional(s.boolean()),
  visibility: s.optional(s.oneOf("primary", "addable")),
  placement: s.optional(s.oneOf("footer")),
  clearFlag: s.optional(s.text(64)),
  requireWhenSet: s.optional(s.boolean()),
  choiceLabels: s.optional(s.record(safeLabel(80))),
  purpose: s.optional(s.oneOf("estimate", "limit")),
  defaultChoice: s.optional(s.text(64)),
  section: s.optional(s.text(64)),
  summaryCount: s.optional(safeLabel(80)),
  summaryEmpty: s.optional(safeLabel(80)),
  summaryTrue: s.optional(safeLabel(80)),
  summaryFalse: s.optional(safeLabel(80)),
  summaryOmitChoice: s.optional(s.text(64)),
  min: s.optional(s.int()),
  max: s.optional(s.int()),
  maxLength: s.optional(s.int()),
  maxItems: s.optional(s.int()),
  accept: s.optional(s.oneOf("image/*")),
  maxBytes: s.optional(s.int()),
  nameField: s.optional(s.text(64)),
  typeField: s.optional(s.text(64)),
  source: s.optional(s.text(64)),
  binding: s.optional(s.text(64)),
  search: s.optional(s.text(64)),
  expectedField: s.optional(s.text(64)),
  countField: s.optional(s.text(64)),
  localOnly: s.optional(s.boolean()),
  after: s.optional(s.text(64)),
  definitionField: s.optional(s.text(64)),
});

const lookupSchema = s.object({
  field: s.text(64),
  command: s.text(64),
  argument: s.text(64),
  name: s.text(192),
  detail: s.optional(s.text(192)),
  start: s.optional(s.text(192)),
  end: s.optional(s.text(192)),
  id: s.optional(s.text(192)),
  form: s.optional(s.text(192)),
  editable: s.optional(s.boolean()),
});

const sectionSchema = s.object({
  id: s.text(64),
  title: safeLabel(80),
  emptySummary: s.optional(safeLabel(120)),
  summaryFields: s.optional(s.array(s.text(64), 16)),
});

const secretSchema = s.object({
  targetField: s.text(64),
  mode: s.optional(s.oneOf("direct", "record")),
  keyArg: s.optional(s.text(64)),
  keyMapField: s.optional(s.text(64)),
  keyMap: s.optional(s.record(s.text(64))),
  defaultKey: s.optional(s.text(64)),
  aliasArgs: s.optional(s.record(s.text(64))),
  label: s.optional(safeLabel(80)),
  labelArg: s.optional(s.text(64)),
});

const bundleSupersedesSchema = s.object({
  command: s.text(64),
  unlessFalseArg: s.optional(s.text(64)),
});

const bundleSchema = s.object({
  group: s.text(64),
  role: s.oneOf("fields", "artifact", "commit"),
  singleton: s.optional(s.boolean()),
  supersedes: s.optional(bundleSupersedesSchema),
  submitLabel: s.optional(safeLabel(80)),
  previewKind: s.optional(s.oneOf("garden-site")),
  handleFields: s.optional(s.array(s.text(64), 8)),
  titleField: s.optional(s.text(64)),
  formatField: s.optional(s.text(64)),
  formatLabels: s.optional(s.record(safeLabel(80))),
  defaultFormatLabel: s.optional(safeLabel(80)),
});

const editorialSchema = s.object({
  titleField: s.optional(s.text(64)),
  subtitleField: s.optional(s.text(64)),
  bodyField: s.optional(s.text(64)),
  langField: s.optional(s.text(64)),
  figuresField: s.optional(s.text(64)),
  coverField: s.optional(s.text(64)),
});

const interaction = s.object({
  lookup: s.optional(lookupSchema),
  action: s.oneOf("publish", "signup", "book", "upload", "save", "cancel"),
  fields: s.record(interactionField),
  selfOnly: s.optional(s.boolean()),
  choicesStyle: s.optional(s.oneOf("slots", "cards")),
  previewKind: s.optional(s.oneOf("garden-site", "editorial", "summary")),
  editorial: s.optional(editorialSchema),
  submitLabel: s.optional(safeLabel(80)),
  approvalSubmitLabel: s.optional(safeLabel(80)),
  declineLabel: s.optional(safeLabel(80)),
  partialWarning: s.optional(safeLabel(160)),
  receiptRoute: s.optional(s.text(160)),
  receiptLinkLabel: s.optional(safeLabel(80)),
  targetLabel: s.optional(safeLabel(80)),
  persistDraft: s.optional(s.boolean()),
  waitForLookup: s.optional(s.boolean()),
  editFields: s.optional(s.array(s.text(64), 32)),
  sections: s.optional(s.array(sectionSchema, 12)),
  secret: s.optional(secretSchema),
  bundle: s.optional(bundleSchema),
});

export type InteractionField = Infer<typeof interactionField>;
export type InteractionSection = Infer<typeof sectionSchema>;
export type SecretInteraction = Infer<typeof secretSchema>;
export type BundleInteraction = Infer<typeof bundleSchema>;
export type EditorialInteraction = Infer<typeof editorialSchema>;
export type CommandInteraction = Infer<typeof interaction>;

const COMMON_FIELD_KEYS: ReadonlySet<string> = new Set([
  "control",
  "section",
  "label",
  "hidden",
  "visibility",
  "placement",
  "clearFlag",
  "requireWhenSet",
  "summaryCount",
  "summaryEmpty",
  "summaryTrue",
  "summaryFalse",
]);

const rules: Record<InteractionField["control"], readonly [string, ...string[]]> = {
  text: ["string", "maxLength"],
  textarea: ["string", "maxLength"],
  place: ["string", "maxLength", "source", "binding", "search", "countField", "expectedField", "localOnly"],
  people: ["list", "maxItems", "maxLength"],
  stepper: ["integer", "min", "max", "purpose"],
  datetime: ["integer", "after"],
  slots: ["string", "defaultChoice", "choiceLabels", "summaryOmitChoice"],
  tags: ["list", "maxItems", "maxLength"],
  agenda: ["list", "maxItems"],
  links: ["list", "maxItems", "addLabel"],
  timezone: ["string"],
  form: ["map", "definitionField"],
  boolean: ["boolean"],
  file: ["bytes", "maxBytes", "nameField", "typeField", "accept"],
  hidden: ["*"],
};

function record(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== "object") return false;
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

function identifier(key: string) {
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key) && key !== "prototype" && key !== "constructor";
}

function onlyShape(raw: Record<string, unknown>, shape: Readonly<Record<string, unknown>> | undefined): boolean {
  return Object.keys(raw).every((k) => Object.hasOwn(shape ?? {}, k));
}

export function readInteraction(args: unknown): CommandInteraction | undefined {
  if (!record(args) || args.type !== "map" || !record(args.fields)) return;
  const fields = args.fields;
  const declaration = args.interaction;
  if (!interaction.is(declaration) || !onlyShape(declaration, interaction.shape)) return;
  const entries = Object.entries(declaration.fields);
  if (!entries.length || entries.length > 64) return;
  function fieldOf(key: string) {
    return identifier(key) && Object.hasOwn(fields, key) ? fields[key] : undefined;
  }
  const declaredSections = new Set<string>();
  if (declaration.sections) {
    for (const sec of declaration.sections) {
      if (!onlyShape(sec, sectionSchema.shape) || !identifier(sec.id) || declaredSections.has(sec.id)) return;
      if (sec.summaryFields?.some((f) => !identifier(f))) return;
      declaredSections.add(sec.id);
    }
  }
  if (declaration.receiptRoute !== undefined) {
    if (
      declaration.receiptRoute !== "{href}" &&
      (!/^\/[A-Za-z0-9_./@{}=?-]{1,159}$/.test(declaration.receiptRoute) || /\/\/|\.\./.test(declaration.receiptRoute))
    )
      return;
  }
  if (declaration.editorial) {
    const ed = declaration.editorial;
    if (!onlyShape(ed, editorialSchema.shape)) return;
    if (declaration.previewKind && declaration.previewKind !== "editorial") return;
    for (const ref of [ed.titleField, ed.subtitleField, ed.bodyField, ed.langField, ed.figuresField, ed.coverField]) {
      if (ref !== undefined && !fieldOf(ref)) return;
    }
  }
  if (declaration.waitForLookup && !declaration.lookup) return;
  if (declaration.editFields) {
    if (declaration.editFields.some((f) => !identifier(f) || !Object.hasOwn(declaration.fields, f))) return;
  }
  if (declaration.secret) {
    const sec = declaration.secret;
    if (!onlyShape(sec, secretSchema.shape) || !identifier(sec.targetField)) return;
    const target = fieldOf(sec.targetField);
    if (!record(target) || target.type !== (sec.mode === "record" ? "map" : "string")) return;
    for (const optId of [sec.keyArg, sec.keyMapField, sec.defaultKey, sec.labelArg]) {
      if (optId !== undefined && !identifier(optId)) return;
    }
    if (sec.keyMap && Object.entries(sec.keyMap).some(([k, v]) => !identifier(k) || !identifier(v))) return;
    if (sec.aliasArgs && Object.entries(sec.aliasArgs).some(([k, v]) => !identifier(k) || !identifier(v))) return;
  }
  if (declaration.bundle) {
    const b = declaration.bundle;
    if (!onlyShape(b, bundleSchema.shape) || !identifier(b.group)) return;
    if (b.supersedes) {
      if (!onlyShape(b.supersedes, bundleSupersedesSchema.shape) || !identifier(b.supersedes.command)) return;
      if (b.supersedes.unlessFalseArg !== undefined && !identifier(b.supersedes.unlessFalseArg)) return;
    }
    if (b.handleFields?.some((f) => !identifier(f))) return;
    if (b.titleField !== undefined && !identifier(b.titleField)) return;
    if (b.formatField !== undefined && !identifier(b.formatField)) return;
    if (b.formatLabels && Object.keys(b.formatLabels).some((k) => !identifier(k))) return;
  }
  const lookup = declaration.lookup;
  if (lookup) {
    if (!onlyShape(lookup, lookupSchema.shape)) return;
    if (![lookup.field, lookup.command, lookup.argument].every(identifier)) return;
    if (lookup.end && !lookup.start) return;
    for (const path of [lookup.name, lookup.detail, lookup.form, lookup.id, lookup.start, lookup.end]) {
      if (path !== undefined && (path.split(".").length > 4 || !path.split(".").every(identifier))) return;
    }
    const field = fieldOf(lookup.field);
    if (!record(field)) return;
    const nested = entries.some(([, h]) => h.control === "form" && h.definitionField === lookup.field);
    if (nested ? field.type !== "map" || !lookup.form || lookup.editable : field.type !== "string") return;
  }
  for (const [key, hint] of entries) {
    const field = fieldOf(key);
    const [type, ...allowed] = rules[hint.control];
    if (
      !record(field) ||
      (type !== "*" && field.type !== type) ||
      Object.keys(hint).some((k) => !COMMON_FIELD_KEYS.has(k) && !allowed.includes(k))
    )
      return;
    if (hint.section !== undefined) {
      if (!identifier(hint.section) || (declaration.sections && !declaredSections.has(hint.section))) return;
    }
    if (
      hint.defaultChoice !== undefined &&
      (!identifier(hint.defaultChoice) || !Array.isArray(field.enum) || !field.enum.includes(hint.defaultChoice))
    )
      return;
    if (hint.choiceLabels !== undefined) {
      if (
        Object.keys(hint.choiceLabels).some((choice) => !identifier(choice) || (Array.isArray(field.enum) && !field.enum.includes(choice)))
      )
        return;
    }
    if (hint.summaryOmitChoice !== undefined && !identifier(hint.summaryOmitChoice)) return;
    if (hint.control === "place") {
      if (hint.source && !identifier(hint.source)) return;
      if (hint.search && (!identifier(hint.search) || hint.localOnly)) return;
      if ((hint.localOnly || hint.binding || hint.countField || hint.expectedField) && !hint.source) return;
      if (hint.binding && (hint.localOnly || Object.hasOwn(declaration.fields, hint.binding))) return;
    }
    if (hint.control === "agenda") {
      const row = record(field.items) && field.items.type === "map" ? field.items.fields : undefined;
      if (
        !record(row) ||
        !record(row.at) ||
        row.at.type !== "integer" ||
        !record(row.title) ||
        row.title.type !== "string" ||
        !record(row.who) ||
        row.who.type !== "string"
      )
        return;
    }
    if (hint.control === "links") {
      if (record(field.items)) {
        const row = field.items.type === "map" ? field.items.fields : undefined;
        if (!record(row) || !record(row.url) || row.url.type !== "string") return;
      }
    }
    if ((hint.control === "people" || hint.control === "tags") && (!record(field.items) || field.items.type !== "string")) return;
    if (hint.maxBytes !== undefined && (hint.maxBytes < 1 || hint.maxBytes > 10_000_000)) return;
    if (hint.control === "file" && (!hint.accept || !hint.maxBytes || !hint.typeField || hint.nameField === hint.typeField)) return;
    if (hint.maxLength !== undefined && (hint.maxLength < 1 || hint.maxLength > 200_000)) return;
    if (hint.maxItems !== undefined && (hint.maxItems < 1 || hint.maxItems > 1000)) return;
    if (hint.min !== undefined && hint.max !== undefined && hint.min > hint.max) return;
    for (const [ref, kind] of [
      [hint.after, "integer"],
      [hint.countField, "integer"],
      [hint.expectedField, "integer"],
      [hint.binding, "string"],
      [hint.nameField, "string"],
      [hint.typeField, "string"],
      [hint.definitionField, "map"],
      [hint.clearFlag, "boolean"],
    ] as const) {
      if (!ref) continue;
      const target = fieldOf(ref);
      if (ref === key || !record(target) || target.type !== kind) return;
    }
  }
  return declaration;
}

export function withInteraction<T>(
  schema: ObjectSchema<T>,
  hints: CommandInteraction & { readonly fields: Readonly<Partial<Record<keyof NoInfer<T>, InteractionField>>> },
): ObjectSchema<T> {
  const interactionValue: Value = JSON.parse(JSON.stringify(hints));
  const field: MapFieldDescription = { ...schema.field, interaction: interactionValue };
  if (!readInteraction(field)) throw new Error("The interaction declaration does not match the command.");
  return { ...schema, field };
}

const boxEnvCommandArgs = withInteraction(
  s.object({
    name: s.text(128),
    env: s.optional(s.text(128)),
    value: s.string(4096),
  }),
  {
    action: "save",
    targetLabel: "Environment Secret",
    secret: {
      targetField: "value",
      aliasArgs: { env: "name" },
      label: "Secret",
      labelArg: "name",
    },
    fields: {
      name: { control: "text", maxLength: 128, label: "Name" },
      env: { control: "hidden" },
    },
  },
).field;

const BUILTIN_CONNECTOR_ARGS: Readonly<Record<string, MapFieldDescription>> = {
  "box-env": boxEnvCommandArgs,
};

export function resolveCommandArgs(pluginArgs: MapFieldDescription | undefined, app: string): MapFieldDescription | undefined {
  if (pluginArgs) return pluginArgs;
  return Object.hasOwn(BUILTIN_CONNECTOR_ARGS, app) ? BUILTIN_CONNECTOR_ARGS[app] : undefined;
}

export function applySecretAliases(
  secret: SecretInteraction | undefined,
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  if (!secret?.aliasArgs) return { ...values };
  const out: Record<string, unknown> = { ...values };
  for (const [from, to] of Object.entries(secret.aliasArgs)) {
    const existing = out[to];
    const hasTarget = typeof existing === "string" ? existing.trim().length > 0 : existing !== undefined;
    const alias = out[from];
    if (!hasTarget && typeof alias === "string" && alias.trim().length > 0) {
      out[to] = alias.trim();
    }
  }
  return out;
}

export function buildSecretPayload(
  secretSpec: SecretInteraction | undefined,
  nonSecretArgs: Readonly<Record<string, unknown>>,
  secretValue: string,
): Record<string, unknown> {
  const normalized = applySecretAliases(secretSpec, nonSecretArgs);
  if (!secretSpec) return { ...normalized, key: secretValue };
  if (secretSpec.mode === "record") {
    const explicitKey =
      secretSpec.keyArg && typeof normalized[secretSpec.keyArg] === "string" ? String(normalized[secretSpec.keyArg]).trim() : "";
    const selectorVal =
      secretSpec.keyMapField && typeof normalized[secretSpec.keyMapField] === "string"
        ? String(normalized[secretSpec.keyMapField]).trim()
        : "";
    const mappedKey =
      selectorVal && secretSpec.keyMap && Object.hasOwn(secretSpec.keyMap, selectorVal) ? secretSpec.keyMap[selectorVal] : undefined;
    const fieldName = explicitKey || mappedKey || secretSpec.defaultKey || "key";
    const cleaned = secretSpec.keyArg
      ? Object.fromEntries(Object.entries(normalized).filter(([k]) => k !== secretSpec.keyArg))
      : normalized;
    return { ...cleaned, [secretSpec.targetField]: { [fieldName]: secretValue } };
  }
  return { ...normalized, [secretSpec.targetField]: secretValue };
}

export const interactionFormSchema = s.object({
  id: s.text(600),
  scope: s.oneOf(...FORM_SCOPES),
  target: s.text(600),
  open: s.boolean(),
  fields: s.array(
    s.object({
      id: s.text(64),
      kind: s.oneOf(...FORM_FIELD_KINDS),
      label: s.text(200),
      required: s.optional(s.boolean()),
      placeholder: s.optional(s.string(200)),
      options: s.optional(s.array(s.string(100), 40)),
      maxLength: s.optional(s.int()),
    }),
    64,
  ),
});

export function interactionForm({ id, scope, target, open, fields }: ResolvedFormDef) {
  return {
    id,
    scope,
    target,
    open,
    fields: fields.map(({ id, kind, label, required, placeholder, options }) => ({
      id,
      kind,
      label,
      ...(required !== undefined ? { required } : {}),
      ...(placeholder !== undefined ? { placeholder } : {}),
      ...(options !== undefined ? { options } : {}),
    })),
  };
}
