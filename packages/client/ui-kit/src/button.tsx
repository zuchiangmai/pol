/* 按钮：全城邦一个。不写 type 时是 type="button"，放在表单里不会替表单提交 */
import type { ButtonHTMLAttributes } from "react";
import "@pol/ui-theme/tokens.css";
import "./button.css";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
};

export function Button({ variant = "secondary", type = "button", className, ...rest }: ButtonProps) {
  return <button type={type} data-variant={variant} className={className ? `ui-button ${className}` : "ui-button"} {...rest} />;
}
