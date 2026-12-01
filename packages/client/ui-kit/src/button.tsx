import type { ComponentPropsWithRef } from "react";
import "@pol/ui-theme/tokens.css";
import "./button.css";

export type ButtonProps = ComponentPropsWithRef<"button"> & {
  variant?: "primary" | "secondary" | "ghost" | "danger";
};

export function Button({ variant = "secondary", type = "button", className, ...rest }: ButtonProps) {
  return <button type={type} data-variant={variant} className={className ? `ui-button ${className}` : "ui-button"} {...rest} />;
}

/** A link that looks like a Button: navigation stays an anchor, so it opens in a new tab and reads as a link. */
export type ButtonLinkProps = ComponentPropsWithRef<"a"> & {
  variant?: "primary" | "secondary" | "ghost";
};

export function ButtonLink({ variant = "secondary", className, ...rest }: ButtonLinkProps) {
  return <a data-variant={variant} className={className ? `ui-button ${className}` : "ui-button"} {...rest} />;
}
