import type { InputHTMLAttributes } from "react";
import { Field, type FieldProps } from "./field.tsx";

export type InputProps = InputHTMLAttributes<HTMLInputElement> & FieldProps;

export function Input({ label, error, className, ...rest }: InputProps) {
  return (
    <Field label={label} error={error}>
      <input className={className ? `ui-field-box ${className}` : "ui-field-box"} {...rest} />
    </Field>
  );
}
