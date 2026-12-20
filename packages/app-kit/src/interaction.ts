import { FORM_FIELD_KINDS, FORM_SCOPES, type ResolvedFormDef } from "./kinds/forms.ts";
import { type Infer, type ObjectSchema, s } from "./schema.ts";

const interactionField = s.object({
  control: s.oneOf("text", "textarea", "datetime", "people", "place", "stepper", "file", "form", "boolean", "slots"),
  min: s.optional(s.int()),
  max: s.optional(s.int()),
  maxLength: s.optional(s.int()),
  maxItems: s.optional(s.int()),
  accept: s.optional(s.oneOf("image/*")),
  maxBytes: s.optional(s.int()),
  nameField: s.optional(s.text(64)),
  typeField: s.optional(s.text(64)),
  after: s.optional(s.text(64)),
  definitionField: s.optional(s.text(64)),
});

const lookupSchema = s.object({
  field: s.text(64),
  command: s.text(64),
  argument: s.text(64),
  name: s.text(192),
  detail: s.optional(s.text(192)),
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
  place: ["string", "maxLength"],
  people: ["list", "maxItems", "maxLength"],
  stepper: ["integer", "min", "max"],
  datetime: ["integer", "after"],
  slots: ["string"],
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
    for (const path of [lookup.name, lookup.detail, lookup.form]) {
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
    if (!record(field) || field.type !== type || Object.keys(hint).some((k) => k !== "control" && !allowed.includes(k))) return;
    if (hint.control === "people" && (!record(field.items) || field.items.type !== "string")) return;
    if (hint.maxBytes !== undefined && (hint.maxBytes < 1 || hint.maxBytes > 10_000_000)) return;
    if (hint.control === "file" && (!hint.accept || !hint.maxBytes || !hint.typeField || hint.nameField === hint.typeField)) return;
    if (hint.maxLength !== undefined && (hint.maxLength < 1 || hint.maxLength > 20_000)) return;
    if (hint.maxItems !== undefined && (hint.maxItems < 1 || hint.maxItems > 1000)) return;
    if (hint.min !== undefined && hint.max !== undefined && hint.min > hint.max) return;
    for (const [ref, kind] of [
      [hint.after, "integer"],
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
