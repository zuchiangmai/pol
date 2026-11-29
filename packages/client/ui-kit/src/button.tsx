import type { ButtonHTMLAttributes } from "react";
import "@pol/ui-theme/tokens.css";
import "./button.css";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
};

export function Button({ variant = "secondary", type = "button", className, ...rest }: ButtonProps) {
  return <button type={type} data-variant={variant} className={className ? `ui-button ${className}` : "ui-button"} {...rest} />;
}
