/* 输入框：一行字。label 是框上面的字（不写就要自己给 aria-label），error 有字就标红、念给读屏 */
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
