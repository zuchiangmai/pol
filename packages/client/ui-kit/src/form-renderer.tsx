import {
  CONTACT_CHANNELS,
  type ContactAnswer,
  type FormAnswer,
  type FormField,
  normalizeFormAnswers,
  type ResolvedFormDef,
  validateFormAnswers,
} from "@pol/app-kit";
import { Star } from "lucide-react";
import { type FormEvent, type ReactNode, useState } from "react";
import { Button } from "./button.tsx";
import { Field } from "./field.tsx";
import { Input } from "./input.tsx";
import { Textarea } from "./textarea.tsx";

const RATINGS = [1, 2, 3, 4, 5] as const;

/** Props accepted by `<FormRenderer />` for standalone or embedded form capture (`#4`, `#5`, `#9`). */
export interface FormRendererProps {
  readonly def: Pick<ResolvedFormDef, "id" | "title" | "open" | "fields">;
  readonly initial?: Readonly<Record<string, FormAnswer>> | undefined;
  readonly values?: Readonly<Record<string, unknown>> | undefined;
  readonly onValuesChange?: ((values: Readonly<Record<string, unknown>>) => void) | undefined;
  readonly onSubmit?: ((answers: Readonly<Record<string, FormAnswer>>) => Promise<void> | void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly busy?: boolean | undefined;
  readonly submitLabel?: string | undefined;
  readonly closedText?: string | undefined;
  readonly header?: ReactNode | undefined;
  readonly footer?: ReactNode | undefined;
  readonly hideHeader?: boolean | undefined;
  readonly hideSubmit?: boolean | undefined;
  readonly embedded?: boolean | undefined;
  readonly errors?: Readonly<Record<string, string>> | undefined;
  readonly t?: ((text: string) => string) | undefined;
  readonly className?: string | undefined;
}

const seedDraft = (fields: readonly FormField[], initial?: Readonly<Record<string, FormAnswer>>): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const field of fields) {
    const existing = initial?.[field.id];
    if (existing !== undefined) {
      out[field.id] = existing;
      continue;
    }
    if (field.kind === "contact") {
      const channel = field.options?.[0] ?? CONTACT_CHANNELS[0];
      out[field.id] = { channel, value: "" };
    }
  }
  return out;
};

const readContactDraft = (raw: unknown, field: FormField): ContactAnswer => {
  const channels = field.options && field.options.length > 0 ? field.options : CONTACT_CHANNELS;
  const fallback = channels[0] ?? CONTACT_CHANNELS[0];
  if (typeof raw === "object" && raw !== null) {
    const item = raw as { channel?: unknown; value?: unknown };
    return {
      channel: typeof item.channel === "string" && item.channel !== "" ? item.channel : fallback,
      value: typeof item.value === "string" ? item.value : "",
    };
  }
  return { channel: fallback, value: "" };
};

/** Reusable schema-driven form renderer supporting `rating`, `text`, `textarea`, `select`, `contact`, and `url`. */
export function FormRenderer({
  def,
  initial,
  values,
  onValuesChange,
  onSubmit,
  disabled = false,
  busy = false,
  submitLabel,
  closedText,
  header,
  footer,
  hideHeader = false,
  hideSubmit = false,
  embedded = false,
  errors: externalErrors,
  t = (s) => s,
  className,
}: FormRendererProps) {
  const controlled = values !== undefined;
  const [draft, setDraft] = useState<Record<string, unknown>>(() => seedDraft(def.fields, initial));
  const [localErrors, setLocalErrors] = useState<Readonly<Record<string, string>>>({});
  const [submitError, setSubmitError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [prevDefId, setPrevDefId] = useState(def.id);
  if (!controlled && prevDefId !== def.id) {
    setPrevDefId(def.id);
    setDraft(seedDraft(def.fields, initial));
    setLocalErrors({});
    setSubmitError("");
  }

  const current = controlled ? values : draft;
  const shownErrors = externalErrors ?? localErrors;
  const locked = disabled || !def.open || busy || submitting;

  const setField = (fieldId: string, value: unknown) => {
    const next = { ...current, [fieldId]: value };
    if (!controlled) setDraft(next);
    if (localErrors[fieldId]) {
      const cleaned = { ...localErrors };
      delete cleaned[fieldId];
      setLocalErrors(cleaned);
    }
    if (submitError !== "") setSubmitError("");
    onValuesChange?.(next);
  };

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (locked) return;
    const found = validateFormAnswers(def.fields, current);
    if (Object.keys(found).length > 0) {
      setLocalErrors(found);
      return;
    }
    setLocalErrors({});
    setSubmitError("");
    if (!onSubmit) return;
    setSubmitting(true);
    try {
      await onSubmit(normalizeFormAnswers(def.fields, current));
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const classes = className ? `ui-form ${className}` : "ui-form";
  const fields = (
    <>
      {hideHeader ? null : (
        <div className="ui-form-head">
          <h2 className="ui-form-title">{t(def.title)}</h2>
          {header}
        </div>
      )}

      {!def.open ? (
        <p className="ui-form-closed" role="status">
          {closedText ?? t("This form is closed for new responses.")}
        </p>
      ) : null}

      <div className="ui-form-fields">
        {def.fields.map((field) => {
          const baseLabel = t(field.label);
          const label = field.required ? `${baseLabel} *` : baseLabel;
          const rawErr = shownErrors[field.id];
          const err = rawErr ? t(rawErr) : undefined;
          const placeholder = field.placeholder ? t(field.placeholder) : undefined;
          const val = current[field.id];

          if (field.kind === "rating") {
            const picked = typeof val === "number" ? val : 0;
            return (
              <Field key={field.id} label={label} error={err}>
                <fieldset className="ui-form-rating" aria-label={baseLabel}>
                  {RATINGS.map((score) => {
                    const active = picked === score;
                    return (
                      <button
                        key={score}
                        type="button"
                        aria-pressed={active}
                        aria-label={`${baseLabel} ${score}`}
                        data-field={field.id}
                        data-score={String(score)}
                        data-active={active ? "1" : undefined}
                        className="ui-form-star"
                        disabled={locked}
                        onClick={() => setField(field.id, score)}
                      >
                        <Star size={14} aria-hidden />
                        <span>{score}</span>
                      </button>
                    );
                  })}
                </fieldset>
              </Field>
            );
          }

          if (field.kind === "textarea") {
            return (
              <Textarea
                key={field.id}
                label={label}
                error={err}
                data-field={field.id}
                rows={3}
                disabled={locked}
                placeholder={placeholder}
                value={typeof val === "string" ? val : ""}
                onChange={(e) => setField(field.id, e.target.value)}
              />
            );
          }

          if (field.kind === "select") {
            const options = field.options ?? [];
            return (
              <Field key={field.id} label={label} error={err}>
                <select
                  className="ui-field-box"
                  data-field={field.id}
                  disabled={locked}
                  value={typeof val === "string" ? val : ""}
                  onChange={(e) => setField(field.id, e.target.value)}
                >
                  <option value="">{placeholder ?? t("Select…")}</option>
                  {options.map((opt) => (
                    <option key={opt} value={opt}>
                      {t(opt)}
                    </option>
                  ))}
                </select>
              </Field>
            );
          }

          if (field.kind === "contact") {
            const channels = field.options && field.options.length > 0 ? field.options : CONTACT_CHANNELS;
            const contact = readContactDraft(val, field);
            return (
              <Field key={field.id} label={label} error={err}>
                <div className="ui-form-contact">
                  <select
                    className="ui-field-box ui-form-channel"
                    aria-label={`${baseLabel} · ${t("Channel")}`}
                    data-field={`${field.id}-channel`}
                    disabled={locked}
                    value={contact.channel}
                    onChange={(e) => setField(field.id, { channel: e.target.value, value: contact.value })}
                  >
                    {channels.map((ch) => (
                      <option key={ch} value={ch}>
                        {ch}
                      </option>
                    ))}
                  </select>
                  <input
                    className="ui-field-box ui-form-contact-val"
                    aria-label={baseLabel}
                    type={contact.channel === "Email" ? "email" : "text"}
                    data-field={`${field.id}-value`}
                    disabled={locked}
                    placeholder={placeholder}
                    value={contact.value}
                    onChange={(e) => setField(field.id, { channel: contact.channel, value: e.target.value })}
                  />
                </div>
              </Field>
            );
          }

          return (
            <Input
              key={field.id}
              label={label}
              error={err}
              type={field.kind === "url" ? "url" : "text"}
              inputMode={field.kind === "url" ? "url" : undefined}
              data-field={field.id}
              disabled={locked}
              placeholder={placeholder}
              value={typeof val === "string" ? val : ""}
              onChange={(e) => setField(field.id, e.target.value)}
            />
          );
        })}
      </div>

      {submitError !== "" ? (
        <p className="ui-form-err" role="alert">
          {t(submitError)}
        </p>
      ) : null}

      {footer}

      {hideSubmit || embedded ? null : (
        <div className="ui-form-actions">
          <Button type="submit" variant="primary" disabled={locked}>
            {busy || submitting ? t("Submitting…") : (submitLabel ?? t("Submit"))}
          </Button>
        </div>
      )}
    </>
  );
  return embedded ? (
    <div className={classes}>{fields}</div>
  ) : (
    <form className={classes} onSubmit={handleSubmit} noValidate>
      {fields}
    </form>
  );
}
