/* 输入框、多行输入外面那一层：标签、出错的那行字，用 aria 连到框上 */
import { cloneElement, type ReactElement, useId } from "react";
import "@pol/ui-theme/tokens.css";
import "./field.css";

export type FieldProps = { label?: string | undefined; error?: string | undefined };

export function Field({ label, error, children }: FieldProps & { children: ReactElement<Record<string, unknown>> }) {
  const id = useId();
  const boxId = (children.props.id as string | undefined) ?? id;
  const box = cloneElement(children, {
    id: boxId,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error ? `${id}-error` : undefined,
  });
  return (
    <div className="ui-field">
      {label && (
        <label className="ui-field-label" htmlFor={boxId}>
          {label}
        </label>
      )}
      {box}
      {error && (
        <p className="ui-field-error" id={`${id}-error`}>
          {error}
        </p>
      )}
    </div>
  );
}
