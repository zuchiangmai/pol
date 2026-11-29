import type { TextareaHTMLAttributes } from "react";
import { Field, type FieldProps } from "./field.tsx";

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement> & FieldProps;

export function Textarea({ label, error, className, ...rest }: TextareaProps) {
  return (
    <Field label={label} error={error}>
      <textarea className={className ? `ui-field-box ${className}` : "ui-field-box"} {...rest} />
    </Field>
  );
}
