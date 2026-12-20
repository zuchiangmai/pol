import { type FormField, validateFormAnswers } from "@pol/app-kit";
import { useId } from "react";
import { FormRenderer } from "./form-renderer.tsx";
import { GeneratedField } from "./generated-field.tsx";
import "./form-renderer.css";

export type ControlProps = {
  readonly label: string;
  readonly required?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly t?: ((text: string) => string) | undefined;
  readonly className?: string | undefined;
};

type DateRange = { start?: number | undefined; end?: number | undefined };
type RangeProps = ControlProps & {
  readonly value: DateRange;
  readonly onChange: (range: DateRange) => void;
  readonly endRequired?: boolean | undefined;
  readonly startLabel?: string | undefined;
  readonly endLabel?: string | undefined;
};

function local(value: number | undefined) {
  if (value === undefined) return "";
  const date = new Date(value);
  const shifted = new Date(value - date.getTimezoneOffset() * 60000);
  return shifted.getUTCFullYear() >= 1 && shifted.getUTCFullYear() <= 9999 ? shifted.toISOString().slice(0, 16) : "";
}

export function GeneratedDateRange({
  label,
  value,
  onChange,
  disabled = false,
  required = false,
  endRequired = false,
  t = (s) => s,
  startLabel,
  endLabel,
  className = "",
}: RangeProps) {
  const errorId = useId();
  const invalid = value.start !== undefined && value.end !== undefined && value.end <= value.start;
  return (
    <fieldset className={`ui-gen-field ui-gen-control ${className}`} disabled={disabled} data-field="range">
      <legend>{label}</legend>
      <div className="ui-gen-range">
        {(["start", "end"] as const).map((key) => (
          <GeneratedField
            key={key}
            field={{
              type: "datetime-local",
              label: key === "start" ? (startLabel ?? t("Start")) : (endLabel ?? t("End")),
              required: key === "start" ? required : endRequired,
              disabled,
            }}
            invalid={invalid && key === "end"}
            {...(invalid ? { describedBy: errorId } : {})}
            value={local(value[key])}
            onChange={(raw) => {
              const ms = new Date(String(raw)).getTime();
              const next = { ...value };
              if (Number.isFinite(ms)) next[key] = ms;
              else delete next[key];
              onChange(next);
            }}
          />
        ))}
      </div>
      {invalid && (
        <div id={errorId} role="alert">
          {t("Choose an end time after the start time.")}
        </div>
      )}
    </fieldset>
  );
}

type QuestionnaireProps = ControlProps & {
  readonly fields: readonly FormField[];
  readonly value: Readonly<Record<string, unknown>>;
  readonly onChange: (answers: Record<string, unknown>) => void;
  readonly showErrors?: boolean | undefined;
};
export function GeneratedQuestionnaire({ fields, label, value, onChange, disabled, t, className = "", showErrors }: QuestionnaireProps) {
  const id = useId();
  const current = Object.fromEntries(fields.filter((f) => Object.hasOwn(value, f.id)).map((f) => [f.id, value[f.id]]));
  const errors = Object.entries(validateFormAnswers(fields, current)).filter(([key]) => showErrors || Object.hasOwn(current, key));
  return (
    <fieldset className={`ui-gen-field ui-gen-control ${className}`} disabled={disabled} data-field="questionnaire">
      <legend>{label}</legend>
      <FormRenderer
        embedded
        hideHeader
        hideSubmit
        def={{ id, title: label, open: true, fields }}
        values={current}
        disabled={disabled}
        t={t}
        errors={Object.fromEntries(errors)}
        onValuesChange={(answers) => onChange({ ...answers })}
      />
    </fieldset>
  );
}
