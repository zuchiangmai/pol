import { FORM_FIELD_KINDS, FORM_SCOPES, type ResolvedFormDef } from "./kinds/forms.ts";
import { type Infer, type ObjectSchema, s } from "./schema.ts";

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
  ),
  purpose: s.optional(s.oneOf("estimate", "limit")),
  defaultChoice: s.optional(s.text(64)),
  section: s.optional(s.oneOf("details", "registration", "features")),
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

const interaction = s.object({
  lookup: s.optional(lookupSchema),
  action: s.oneOf("publish", "signup", "book", "upload", "save", "cancel"),
  fields: s.record(interactionField),
  selfOnly: s.optional(s.boolean()),
});

export type InteractionField = Infer<typeof interactionField>;
export type CommandInteraction = Infer<typeof interaction>;
const rules: Record<InteractionField["control"], readonly [string, ...string[]]> = {
  text: ["string", "maxLength"],
  textarea: ["string", "maxLength"],
  place: ["string", "maxLength", "source", "binding", "search", "countField", "expectedField", "localOnly"],
  people: ["list", "maxItems", "maxLength"],
  stepper: ["integer", "min", "max", "purpose"],
  datetime: ["integer", "after"],
  slots: ["string", "defaultChoice"],
  tags: ["list", "maxItems", "maxLength"],
  agenda: ["list", "maxItems"],
  timezone: ["string"],
  form: ["map", "definitionField"],
  boolean: ["boolean"],
  file: ["bytes", "maxBytes", "nameField", "typeField", "accept"],
};

function record(raw: unknown): raw is Record<string, unknown> {
  if (!raw || typeof raw !== "object") return false;
  const proto = Object.getPrototypeOf(raw);
  return proto === Object.prototype || proto === null;
}

function identifier(key: string) {
  return /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(key) && key !== "prototype" && key !== "constructor";
}

export function readInteraction(args: unknown): CommandInteraction | undefined {
  if (!record(args) || args.type !== "map" || !record(args.fields)) return;
  const fields = args.fields;
  const declaration = args.interaction;
  if (!interaction.is(declaration) || Object.keys(declaration).some((k) => !Object.hasOwn(interaction.shape ?? {}, k))) return;
  const entries = Object.entries(declaration.fields);
  if (!entries.length || entries.length > 64) return;
  function fieldOf(key: string) {
    return identifier(key) && Object.hasOwn(fields, key) ? fields[key] : undefined;
  }
  const lookup = declaration.lookup;
  if (lookup) {
    if (Object.keys(lookup).some((key) => !Object.hasOwn(lookupSchema.shape ?? {}, key))) return;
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
    if (!record(field) || field.type !== type || Object.keys(hint).some((k) => k !== "control" && k !== "section" && !allowed.includes(k)))
      return;
    if (
      hint.defaultChoice !== undefined &&
      (!identifier(hint.defaultChoice) || !Array.isArray(field.enum) || !field.enum.includes(hint.defaultChoice))
    )
      return;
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
    if ((hint.control === "people" || hint.control === "tags") && (!record(field.items) || field.items.type !== "string")) return;
    if (hint.maxBytes !== undefined && (hint.maxBytes < 1 || hint.maxBytes > 10_000_000)) return;
    if (hint.control === "file" && (!hint.accept || !hint.maxBytes || !hint.typeField || hint.nameField === hint.typeField)) return;
    if (hint.maxLength !== undefined && (hint.maxLength < 1 || hint.maxLength > 20_000)) return;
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
  const field = { ...schema.field, interaction: hints };
  if (!readInteraction(field)) throw new Error("The interaction declaration does not match the command.");
  return { ...schema, field };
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
