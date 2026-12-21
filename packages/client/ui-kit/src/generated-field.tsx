import { type ReactNode, useId, useRef, useState } from "react";

export type GeneratedValue = string | boolean | number;
export type GeneratedOption = {
  readonly value: string;
  readonly label: string;
  readonly detail?: string;
  readonly disabled?: boolean;
};
export type GeneratedFieldSpec = {
  readonly label: string;
  readonly required?: boolean;
  readonly disabled?: boolean;
} & (
  | { readonly type: "text" | "textarea" | "number" | "datetime-local"; readonly maxLength?: number; readonly prefix?: string }
  | { readonly type: "readonly" | "boolean" }
  | { readonly type: "select" | "slots" | "cards"; readonly options: readonly GeneratedOption[] }
  | { readonly type: "stepper"; readonly placeholder?: string; readonly min: number; readonly max: number }
);
export function generatedFieldValid(field: GeneratedFieldSpec, value: GeneratedValue | undefined): boolean {
  if (value === undefined || value === "") return !field.required;
  if (field.type === "boolean") return typeof value === "boolean";
  if (field.type === "stepper") return typeof value === "number" && Number.isSafeInteger(value) && value >= field.min && value <= field.max;
  if (field.type === "number") return typeof value !== "boolean" && String(value).trim() !== "" && Number.isFinite(Number(value));
  if (field.type === "select" || field.type === "cards" || field.type === "slots")
    return field.options.some((o) => o.value === value && !o.disabled);
  if (field.type === "readonly") return true;
  if (typeof value !== "string" || (field.required && !value.trim())) return false;
  if (field.type === "datetime-local" && !Number.isFinite(new Date(value).getTime())) return false;
  return !("maxLength" in field) || field.maxLength === undefined || value.length <= field.maxLength;
}

type FieldProps = {
  readonly field: GeneratedFieldSpec;
  readonly value: GeneratedValue;
  readonly onChange: (value: GeneratedValue) => void;
  readonly invalid?: boolean;
  readonly className?: string;
  readonly action?: ReactNode;
  readonly describedBy?: string;
};

export function GeneratedField({ field, value, invalid, onChange, action, describedBy, className = "" }: FieldProps) {
  const id = useId();
  const { label, disabled, required, type } = field;
  const text = String(value);
  const common = { id, disabled, required, "aria-invalid": invalid, "aria-describedby": describedBy };
  const style = "ui-gen-field " + className;
  if (type === "boolean") {
    return (
      <label className={style} data-field={type}>
        <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />
        <span dir="auto">{label}</span>
      </label>
    );
  }
  if (type === "slots" || type === "cards") {
    return (
      <fieldset className={style} data-field={type} disabled={disabled} aria-invalid={invalid}>
        <legend>{label}</legend>
        <div className="ui-gen-picks">
          {field.options.map((opt) => (
            <label key={opt.value} data-selected={text === opt.value} data-disabled={!!opt.disabled}>
              <input
                type="radio"
                name={id}
                value={opt.value}
                required={required}
                checked={text === opt.value}
                disabled={opt.disabled}
                onChange={() => onChange(opt.value)}
              />
              <span dir="auto">{opt.label}</span>
              {opt.detail && <small dir="auto">{opt.detail}</small>}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  const content = () => {
    switch (field.type) {
      case "readonly":
        return (
          <output id={id} dir="auto">
            {text}
          </output>
        );
      case "select":
        return (
          <select {...common} value={text} onChange={(e) => onChange(e.target.value)}>
            {(!required || !text) && !field.options.some((o) => !o.value) && (
              <option value="" disabled={required}>
                —
              </option>
            )}
            {text && !field.options.some((o) => o.value === text) && (
              <option value={text} disabled>
                {text}
              </option>
            )}
            {field.options.map((opt) => (
              <option value={opt.value} key={opt.value} disabled={opt.disabled}>
                {opt.label}
              </option>
            ))}
          </select>
        );
      case "stepper": {
        const n = Number(value);
        const step = (delta: number) => onChange(Math.max(field.min, Math.min(field.max, (Number.isFinite(n) ? n : field.min) + delta)));
        return (
          <div className="ui-gen-counter">
            <button type="button" disabled={disabled || n <= field.min} aria-label={`${label} −1`} onClick={() => step(-1)}>
              −
            </button>
            <input
              {...common}
              type="number"
              inputMode="numeric"
              placeholder={field.placeholder}
              min={field.min}
              max={field.max}
              value={text}
              onChange={(e) => onChange(e.target.value === "" ? "" : e.target.valueAsNumber)}
            />
            <button type="button" disabled={disabled || n >= field.max} aria-label={`${label} +1`} onClick={() => step(1)}>
              +
            </button>
          </div>
        );
      }
      case "textarea":
        return (
          <textarea {...common} dir="auto" rows={3} maxLength={field.maxLength} value={text} onChange={(e) => onChange(e.target.value)} />
        );
      case "datetime-local":
      case "number":
      case "text":
        return (
          <div className="ui-gen-input">
            {field.prefix && <span aria-hidden="true">{field.prefix}</span>}
            <input
              {...common}
              type={field.type}
              maxLength={field.maxLength}
              value={text}
              dir={field.prefix ? "ltr" : "auto"}
              spellCheck={field.prefix ? false : undefined}
              autoCapitalize={field.prefix ? "none" : undefined}
              onChange={(e) => onChange(e.target.value)}
            />
            {action}
          </div>
        );
      default:
        return null;
    }
  };
  return (
    <div className={style} data-field={field.type} data-required={!!required}>
      <label htmlFor={id}>
        <span>{label}</span>
      </label>
      {content()}
    </div>
  );
}

type SecretProps = {
  readonly label: string;
  readonly invalidMessage: string;
  readonly disabled: boolean;
  readonly validate: (secret: string) => boolean;
  readonly submit: (secret: string) => Promise<void>;
  readonly children: ReactNode;
};

export function SecretControl({ label, invalidMessage, disabled, validate, submit, children }: SecretProps) {
  const [invalid, setInvalid] = useState(false);
  const locked = useRef(false);
  const field = useRef<HTMLInputElement>(null);
  const id = useId();
  return (
    <form
      className="ui-gen-secret"
      onSubmit={async (e) => {
        e.preventDefault();
        if (locked.current || disabled || !field.current) return;
        const secret = field.current.value.trim();
        field.current.value = "";
        if (!validate(secret)) {
          setInvalid(true);
          field.current.focus();
          return;
        }
        setInvalid(false);
        locked.current = true;
        try {
          await submit(secret);
        } finally {
          locked.current = false;
        }
      }}
    >
      <input
        ref={field}
        type="password"
        aria-label={label}
        aria-invalid={invalid}
        aria-describedby={invalid ? id : undefined}
        autoComplete="off"
        spellCheck={false}
        required
        disabled={disabled}
        onChange={() => setInvalid(false)}
      />
      {invalid && (
        <div role="alert" id={id}>
          {invalidMessage}
        </div>
      )}
      {children}
    </form>
  );
}
